"""Real streaming chat SSE proxy and 2-shot warm-cache benchmark endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from backend.schemas import BenchShotRequest, ChatStreamRequest
from backend.services.bench_runner import run_two_shot_bench, stream_chat_sse

router = APIRouter()


@router.post("/api/chat/stream")
async def api_chat_stream(req: ChatStreamRequest, request: Request):
    return StreamingResponse(
        stream_chat_sse(req, supervisor=request.app.state.supervisor, app_state=request.app.state),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/api/bench/two-shot")
async def api_bench_two_shot(req: BenchShotRequest, request: Request):
    return await run_two_shot_bench(req, request.app.state.supervisor)
