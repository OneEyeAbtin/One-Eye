"""REST endpoints for ONE-EYE 0-VRAM Studio Voice (Phonon-31M quants + OpenVoice V2 Neural Cloning + Silero VAD/Moonshine STT)."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/voice", tags=["voice"])


class VoiceStartRequest(BaseModel):
    tts_engine: str = Field(default="kokoro", pattern="^(instant|phonon|pocket|piper|piper_fa|kokoro|kale|pocket-tts)$")
    threads: int = Field(default=8, ge=2, le=8)


class VoiceSpeakRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2500)
    voice: str = "af_heart"
    speed: float = Field(default=1.0, ge=0.6, le=1.8)
    temperature: float = Field(default=0.72, ge=0.2, le=1.0)
    engine: Literal["auto", "instant", "phonon", "pocket", "piper", "piper_fa", "kokoro", "clone"] = "auto"
    blend: str | None = None
    phonon_quant: str | None = Field(default="q8_0")


@router.get("/status")
async def voice_status(request: Request):
    return await request.app.state.voice.status()


@router.get("/voices")
async def voice_list(request: Request):
    return await request.app.state.voice.voices_payload()


@router.post("/start")
async def voice_start(request: Request, body: VoiceStartRequest | None = None):
    req = body or VoiceStartRequest()
    return await request.app.state.voice.start(tts_engine=req.tts_engine, threads=req.threads)


@router.post("/stop")
async def voice_stop(request: Request):
    return await request.app.state.voice.stop()


@router.post("/clone")
async def voice_clone(
    request: Request,
    file: UploadFile = File(...),
    name: str = Form(...),
):
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty audio upload")
    if len(raw) > 25 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Audio sample exceeds 25 MiB limit")
    res = await request.app.state.voice.clone_voice(
        audio_bytes=raw,
        name=name.strip() or "Custom Voice",
        filename=file.filename or "sample.wav",
    )
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error") or "Voice cloning failed")
    return res


@router.delete("/voices/{voice_id}")
async def voice_delete(request: Request, voice_id: str):
    ok, msg = request.app.state.voice.delete_voice(voice_id)
    if not ok:
        raise HTTPException(status_code=404, detail=msg)
    return {"ok": True, "deleted_id": voice_id, "message": msg}


@router.post("/transcribe")
async def voice_transcribe(
    request: Request,
    file: UploadFile = File(...),
    model: str = Form("tinyasr"),
):
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty audio upload")
    return await request.app.state.voice.transcribe(
        audio_bytes=raw,
        filename=file.filename or "mic.wav",
        content_type=file.content_type or "audio/wav",
        model=model,
    )


@router.post("/speak")
async def voice_speak(request: Request, body: VoiceSpeakRequest):
    ok, wav_bytes, err, used_engine, elapsed_ms = await request.app.state.voice.synthesize(
        text=body.text,
        voice=body.voice,
        speed=body.speed,
        engine=body.engine,
        blend=body.blend,
        phonon_quant=body.phonon_quant,
        temperature=body.temperature,
    )
    if not ok:
        raise HTTPException(status_code=503, detail=err or "Voice synthesis failed")
    return Response(
        content=wav_bytes,
        media_type="audio/wav",
        headers={
            "X-Voice-Engine": used_engine,
            "X-Voice-Elapsed-Ms": str(elapsed_ms),
            "Access-Control-Expose-Headers": "X-Voice-Engine, X-Voice-Elapsed-Ms",
        },
    )


@router.post("/speak/stream")
async def voice_speak_stream(request: Request, body: VoiceSpeakRequest):
    try:
        used_engine, sr, chunk_iter = request.app.state.voice.stream_wav_chunks(
            text=body.text,
            voice=body.voice,
            speed=body.speed,
            engine=body.engine,
            blend=body.blend,
            phonon_quant=body.phonon_quant,
            temperature=body.temperature,
        )
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    return StreamingResponse(
        chunk_iter,
        media_type="audio/wav",
        headers={
            "X-Voice-Engine": used_engine,
            "X-Voice-Sample-Rate": str(sr),
            "Cache-Control": "no-cache",
            "Access-Control-Expose-Headers": "X-Voice-Engine, X-Voice-Sample-Rate",
        },
    )
