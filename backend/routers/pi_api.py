"""Pi Agent terminal launcher and headless SSE runner endpoints for ONE-EYE Chat."""
from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/pi", tags=["pi"])


class PiOpenTerminalRequest(BaseModel):
    cwd: str | None = None
    initial_prompt: str | None = None
    model_id: str | None = None
    thinking: str | None = None
    dry_run: bool = False


class PiHistoryMessage(BaseModel):
    role: str = Field(..., min_length=1, max_length=24)
    content: str = Field(default="", max_length=8000)


class PiRunRequest(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=16000)
    cwd: str | None = None
    model_id: str | None = None
    thinking: str | None = None
    history: list[PiHistoryMessage] = Field(default_factory=list)


@router.post("/open-terminal")
async def pi_open_terminal(request: Request, body: PiOpenTerminalRequest):
    return request.app.state.pi.open_terminal(
        cwd=body.cwd,
        initial_prompt=body.initial_prompt,
        model_id=body.model_id,
        thinking=body.thinking,
        dry_run=body.dry_run,
    )


@router.post("/run")
async def pi_run(request: Request, body: PiRunRequest):
    return StreamingResponse(
        request.app.state.pi.run_sse(
            prompt=body.prompt,
            cwd=body.cwd,
            model_id=body.model_id,
            thinking=body.thinking,
            history=[m.model_dump() for m in body.history],
        ),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/stop")
async def pi_stop(request: Request):
    return await request.app.state.pi.stop()
