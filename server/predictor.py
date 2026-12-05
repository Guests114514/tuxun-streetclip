"""StreetCLIP country predictor used by the local HTTP service."""

from __future__ import annotations

import base64
import io
import json
import os
import time
from pathlib import Path
from threading import Lock
from typing import Any

import torch
from PIL import Image
from transformers import CLIPModel, CLIPProcessor

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MODEL_DIR = ROOT / "models" / "StreetCLIP"
DEFAULT_COUNTRIES = Path(__file__).resolve().parent / "data" / "countries.json"

# The model card uses bare labels, but StreetCLIP was trained on captions such
# as "Location: A Street View photo in the region of ... in <country>".
# Keep this configurable so it can be A/B tested on real screenshots.
DEFAULT_PROMPT = "Location: A Street View photo in {country}"


def decode_image(data: str) -> Image.Image:
    """Decode a data URL or raw base64 string into an RGB PIL image."""
    if data.startswith("data:"):
        _, _, data = data.partition(",")
    raw = base64.b64decode(data, validate=False)
    image = Image.open(io.BytesIO(raw))
    return image.convert("RGB")


def _feature_tensor(output: Any) -> torch.Tensor:
    """Return the projected embedding from a CLIP feature call.

    transformers < 5 returns a tensor directly; 5.x returns a
    BaseModelOutputWithPooling whose ``pooler_output`` is already projected
    (get_text_features/get_image_features replace it in place).
    """
    if isinstance(output, torch.Tensor):
        return output
    for attribute in ("pooler_output", "text_embeds", "image_embeds"):
        features = getattr(output, attribute, None)
        if isinstance(features, torch.Tensor):
            return features
    raise TypeError(f"unexpected CLIP feature output: {type(output)!r}")


class Predictor:
    def __init__(
        self,
        model_dir: Path | str = DEFAULT_MODEL_DIR,
        countries_path: Path | str = DEFAULT_COUNTRIES,
        prompt_template: str = DEFAULT_PROMPT,
        device: str = "cpu",
        threads: int | None = None,
    ) -> None:
        self.model_dir = Path(model_dir)
        self.prompt_template = prompt_template
        self.device = torch.device(device)
        self._lock = Lock()

        if threads is None:
            threads = int(os.getenv("STREETCLIP_THREADS", "6"))
        torch.set_num_threads(max(1, threads))

        with Path(countries_path).open(encoding="utf-8") as fh:
            self.countries: list[dict[str, Any]] = json.load(fh)["countries"]

        self.model = (
            CLIPModel.from_pretrained(str(self.model_dir), local_files_only=True)
            .to(self.device)
            .eval()
        )
        self.processor = CLIPProcessor.from_pretrained(
            str(self.model_dir), local_files_only=True
        )
        self.text_features = self._encode_countries()
        self._warmup()

    def _encode_countries(self) -> torch.Tensor:
        prompts = [
            self.prompt_template.format(country=country["name_en"])
            for country in self.countries
        ]
        with torch.inference_mode():
            inputs = self.processor(
                text=prompts, return_tensors="pt", padding=True, truncation=True
            )
            inputs = {key: value.to(self.device) for key, value in inputs.items()}
            features = _feature_tensor(self.model.get_text_features(**inputs))
            features = features / features.norm(dim=-1, keepdim=True)
        return features

    def set_prompt(self, prompt_template: str) -> None:
        self.prompt_template = prompt_template
        self.text_features = self._encode_countries()

    def _warmup(self) -> None:
        dummy = Image.new("RGB", (336, 336), (127, 127, 127))
        self.predict(dummy, top_k=1)

    def predict(self, image: Image.Image, top_k: int = 5) -> dict[str, Any]:
        started = time.perf_counter()
        with self._lock, torch.inference_mode():
            inputs = self.processor(images=image, return_tensors="pt")
            inputs = {key: value.to(self.device) for key, value in inputs.items()}
            features = _feature_tensor(self.model.get_image_features(**inputs))
            features = features / features.norm(dim=-1, keepdim=True)
            logits = self.model.logit_scale.exp() * features @ self.text_features.T
            probabilities = logits.squeeze(0).softmax(dim=-1)

            count = min(max(1, top_k), len(self.countries))
            scores, indices = probabilities.topk(count)

        top = []
        for score, index in zip(scores.tolist(), indices.tolist()):
            country = self.countries[index]
            top.append(
                {
                    "iso2": country["iso2"],
                    "country": country["name_en"],
                    "country_zh": country["name_zh"],
                    "city": country["city_en"],
                    "lat": country["lat"],
                    "lng": country["lng"],
                    "probability": score,
                }
            )

        result = dict(top[0])
        result["topk"] = top
        result["latency_ms"] = round((time.perf_counter() - started) * 1000)
        return result
