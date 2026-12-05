#!/usr/bin/env python3
"""Run the predictor directly on images, without the HTTP server.

    python scripts/smoke_test.py samples/*.jpg
    python scripts/smoke_test.py --compare-prompts samples/*.jpg

Run it with the project venv:
    .venv\\Scripts\\python scripts\\smoke_test.py
"""

from __future__ import annotations

import argparse
import statistics
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from PIL import Image  # noqa: E402

from server.predictor import DEFAULT_PROMPT, Predictor  # noqa: E402

PROMPTS = [
    "{country}",
    "A street view photo in {country}",
    "Location: A Street View photo in {country}",
]


def image_paths(args: list[str]) -> list[Path]:
    if args:
        return [Path(item) for item in args]
    samples = Path(__file__).resolve().parents[1] / "samples"
    paths = sorted(
        path
        for path in samples.glob("*")
        if path.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}
    )
    if not paths:
        raise SystemExit(
            "No images given and samples/ is empty.\n"
            "Put a few street-view screenshots in samples/ or pass image paths."
        )
    return paths


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("images", nargs="*")
    parser.add_argument("--top-k", type=int, default=5)
    parser.add_argument("--prompt", default=DEFAULT_PROMPT)
    parser.add_argument("--compare-prompts", action="store_true")
    parser.add_argument("--threads", type=int, default=None)
    args = parser.parse_args()

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    paths = image_paths(args.images)
    predictor = Predictor(prompt_template=args.prompt, threads=args.threads)

    if args.compare_prompts:
        for prompt in PROMPTS:
            predictor.set_prompt(prompt)
            print(f"\n=== prompt: {prompt!r} ===")
            for path in paths:
                result = predictor.predict(Image.open(path), top_k=1)
                top = result["topk"][0]
                print(
                    f"{path.name:30} {top['country']:28} "
                    f"{top['probability']:6.1%}  {result['latency_ms']} ms"
                )
        return

    latencies = []
    for path in paths:
        image = Image.open(path)
        result = predictor.predict(image, top_k=args.top_k)
        latencies.append(result["latency_ms"])
        print(f"\n{path}  ({result['latency_ms']} ms)")
        for item in result["topk"]:
            print(
                f"  {item['probability']:6.1%}  {item['country']:28} "
                f"{item['city']:24} {item['lat']:8.3f}, {item['lng']:9.3f}"
            )

    if latencies:
        print(
            f"\nlatency: median {statistics.median(latencies):.0f} ms, "
            f"max {max(latencies)} ms, threads={args.threads or 'default'}"
        )


if __name__ == "__main__":
    main()
