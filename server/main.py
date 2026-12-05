"""Local HTTP service for the tuxun StreetCLIP helper."""

from __future__ import annotations

import os
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .predictor import (
    DEFAULT_MODEL_DIR,
    DEFAULT_PROMPT,
    Predictor,
    decode_image,
)

predictor: Predictor | None = None


@asynccontextmanager
async def lifespan(_: FastAPI):
    global predictor
    predictor = Predictor(
        model_dir=os.getenv("STREETCLIP_MODEL_DIR", str(DEFAULT_MODEL_DIR)),
        prompt_template=os.getenv("STREETCLIP_PROMPT", DEFAULT_PROMPT),
    )
    yield
    predictor = None


app = FastAPI(
    title="tuxun-streetclip",
    version="0.1.0",
    description="Local StreetCLIP inference for the tuxun.fun userscript.",
    lifespan=lifespan,
)

# The userscript runs on tuxun.fun and calls 127.0.0.1. Restrict CORS to the
# game origin instead of allowing every website to query the local model.
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://([a-z0-9-]+\.)?tuxun\.fun$",
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
    # Chrome requires this on the preflight when an HTTPS page calls a local
    # HTTP server (Private Network Access).
    allow_private_network=True,
)


class PredictRequest(BaseModel):
    image: str = Field(..., description="JPEG/PNG data URL or raw base64")
    top_k: int = Field(5, ge=1, le=10)


@app.get("/health")
def health() -> dict:
    if predictor is None:
        raise HTTPException(status_code=503, detail="model is still loading")
    return {
        "ok": True,
        "model": "geolocal/StreetCLIP",
        "device": str(predictor.device),
        "countries": len(predictor.countries),
        "prompt": predictor.prompt_template,
    }


@app.post("/predict")
def predict(request: PredictRequest) -> dict:
    if predictor is None:
        raise HTTPException(status_code=503, detail="model is still loading")
    try:
        image = decode_image(request.image)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"invalid image: {exc}") from exc
    try:
        return predictor.predict(image, top_k=request.top_k)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"prediction failed: {exc}") from exc


if __name__ == "__main__":
    uvicorn.run(
        "server.main:app",
        host="127.0.0.1",
        port=int(os.getenv("PORT", "8765")),
        log_level="info",
    )
