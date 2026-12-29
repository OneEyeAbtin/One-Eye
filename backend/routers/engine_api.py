"""Engine lifecycle, hot-swap, VRAM unload/load, and logs REST endpoints."""
from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Query, Request

from backend.schemas import (
    EngineInfo,
    EngineStartRequest,
    EngineSwitchRequest,
    EngineTelemetry,
    LintRequest,
    LogEntry,
)
from backend.services.config_sync import get_profile
from backend.services.linter import run_preflight_lint
from backend.services.process_mgr import list_registered_engines

router = APIRouter()


@router.get("/api/engines")
async def get_engines():
    return {"engines": [e.model_dump() for e in list_registered_engines()]}


@router.get("/api/engine/status", response_model=EngineTelemetry)
async def get_engine_status(request: Request):
    return await request.app.state.supervisor.refresh_and_snapshot()


@router.post("/api/engine/start")
async def start_engine(req: EngineStartRequest, request: Request):
    supervisor = request.app.state.supervisor
    if not req.ignore_lint_errors:
        cfg = None
        if req.profile_id:
            rec = get_profile(req.profile_id)
            cfg = rec.config if rec else None
        gpu_snap, host_snap = await asyncio.to_thread(request.app.state.collector.raw_gpu_and_host)
        lint_res = run_preflight_lint(
            LintRequest(
                engine_kind=req.engine_kind,
                profile_id=req.profile_id,
                profile_config=cfg,
                model_path=req.model_path,
                mmproj_path=req.mmproj_path,
                args=req.args,
                env=req.env,
            ),
            request.app.state.scanner,
            gpu_snap,
            host_snap,
        )
        if not lint_res.ok:
            return {
                "ok": False,
                "status": "lint_blocked",
                "message": f"Blocked by {lint_res.error_count} pre-flight error(s). Fix or pass ignore_lint_errors=true.",
                "lint": lint_res.model_dump(),
            }
    return await supervisor.start(req)


@router.post("/api/engine/stop")
async def stop_engine(request: Request):
    return await request.app.state.supervisor.stop()


@router.post("/api/engine/restart")
async def restart_engine(req: EngineStartRequest, request: Request):
    await request.app.state.supervisor.stop()
    return await request.app.state.supervisor.start(req)


@router.post("/api/engine/unload")
async def unload_engine(request: Request):
    supervisor = request.app.state.supervisor
    poller = request.app.state.poller
    code, body = await poller.post_control(supervisor.port, "/v1/unload", {})
    return {"ok": code == 200, "http_status": code, "response": body}


@router.post("/api/engine/load")
async def load_engine(request: Request, req: EngineSwitchRequest | None = None):
    supervisor = request.app.state.supervisor
    poller = request.app.state.poller
    payload: dict[str, Any] = {}
    if req and req.model_id:
        payload["model"] = req.model_id
    code, body = await poller.post_control(supervisor.port, "/v1/load", payload)
    return {"ok": code == 200, "http_status": code, "response": body}


@router.post("/api/engine/switch")
async def switch_engine_model(req: EngineSwitchRequest, request: Request):
    supervisor = request.app.state.supervisor
    poller = request.app.state.poller
    if (supervisor._engine_kind or "") == "rustingstrata-cuda13" and req.model_id:
        code, body = await poller.post_control(supervisor.port, "/api/load", {"model": req.model_id})
        return {"ok": code == 200, "http_status": code, "response": body}
    if req.profile_id:
        return await supervisor.start(EngineStartRequest(engine_kind="polystrata-18", profile_id=req.profile_id, force_takeover=True))
    code, body = await poller.post_control(supervisor.port, "/v1/load", {"model": req.model_id} if req.model_id else {})
    return {"ok": code == 200, "http_status": code, "response": body}


@router.get("/api/engine/logs")
async def get_engine_logs(request: Request, limit: int = Query(200, ge=1, le=2000)):
    lines: list[LogEntry] = request.app.state.supervisor.get_recent_logs(limit)
    return {"lines": [l.model_dump() for l in lines]}
