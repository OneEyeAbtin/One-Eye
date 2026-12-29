"""Telemetry REST + WebSocket endpoints and PolyStrata expert-heat proxy."""
from __future__ import annotations

import asyncio
import json
import os
from typing import Any

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect

from backend.config import EXPERT_PROFILES_DIR
from backend.schemas import ExpertHeatEnableRequest, ExpertHeatResponse, LogEntry, TelemetrySnapshot
from backend.services.config_sync import get_profile, save_profile

router = APIRouter()


@router.get("/api/telemetry/snapshot", response_model=TelemetrySnapshot)
async def get_telemetry_snapshot(request: Request):
    collector = request.app.state.collector
    return await collector.collect_once()


@router.get("/api/expert-heat", response_model=ExpertHeatResponse)
async def get_expert_heat(request: Request):
    supervisor = request.app.state.supervisor
    poller = request.app.state.poller
    pid = supervisor._profile_id
    rec = get_profile(pid) if pid else get_profile("strata-qwen4-xxs-64k-nvfp4")
    save_path = rec.config.get("expert_profile_save") if rec else None
    configured = isinstance(save_path, str) and bool(save_path.strip())

    # If engine is running PolyStrata, query live endpoint
    if supervisor._proc is not None and supervisor._proc.poll() is None and (supervisor._engine_kind or "").startswith("polystrata"):
        code, data = await poller.fetch_expert_heat(supervisor.port)
        if code == 200 and isinstance(data, dict):
            if data.get("saved_at") is None:
                return ExpertHeatResponse(
                    enabled=False,
                    configured=True,
                    status="awaiting_first_save",
                    profile_id=rec.id if rec else None,
                    save_path=save_path,
                    every_min=data.get("every_min"),
                )
            if data.get("error"):
                return ExpertHeatResponse(
                    enabled=False,
                    configured=True,
                    status="error",
                    profile_id=rec.id if rec else None,
                    save_path=save_path,
                    error=str(data["error"]),
                )
            return ExpertHeatResponse(
                enabled=True,
                configured=True,
                status="ok",
                profile_id=rec.id if rec else None,
                save_path=save_path,
                every_min=data.get("every_min"),
                saved_at=data.get("saved_at"),
                layers=data.get("layers"),
                experts=data.get("experts"),
                ranked=data.get("ranked"),
                rank=data.get("rank"),
            )
        if code == 404:
            return ExpertHeatResponse(
                enabled=False,
                configured=False,
                status="not_configured",
                profile_id=rec.id if rec else None,
            )

    if not configured:
        return ExpertHeatResponse(
            enabled=False,
            configured=False,
            status="not_configured" if supervisor._proc is not None else "engine_stopped",
            profile_id=rec.id if rec else None,
        )

    return ExpertHeatResponse(
        enabled=False,
        configured=True,
        status="engine_stopped",
        profile_id=rec.id if rec else None,
        save_path=save_path,
    )


@router.post("/api/expert-heat/enable")
async def enable_expert_heat(req: ExpertHeatEnableRequest):
    pid = req.profile_id or "strata-qwen4-xxs-64k-nvfp4"
    rec = get_profile(pid)
    if not rec:
        return {"ok": False, "error": f"Profile not found: {pid}"}
    EXPERT_PROFILES_DIR.mkdir(parents=True, exist_ok=True)
    # poly.18 does NOT support --expert-profile-save (crashes with unknown option!).
    # Remove any legacy poison keys instead so existing profiles stay launchable.
    new_cfg = dict(rec.config)
    changed = False
    for bad_key in ("expert_profile_save", "expert_profile_save_every"):
        if bad_key in new_cfg:
            new_cfg.pop(bad_key, None)
            changed = True
    if changed:
        save_profile(rec.id, new_cfg)
    return {
        "ok": True,
        "profile_id": rec.id,
        "save_path": None,
        "note": "poly.18 does not support --expert-profile-save (auto-saves via --expert-profile). Legacy incompatible keys were safely stripped.",
    }


@router.websocket("/ws/telemetry")
async def ws_telemetry(ws: WebSocket):
    await ws.accept()
    collector = ws.app.state.collector
    cid = id(ws)
    q = collector.register_client(cid)

    async def _reader():
        try:
            while True:
                msg = await ws.receive_text()
                try:
                    data = json.loads(msg)
                    if isinstance(data, dict) and data.get("type") == "visibility":
                        collector.set_visibility(cid, bool(data.get("visible", True)))
                except json.JSONDecodeError:
                    pass
        except WebSocketDisconnect:
            pass
        except Exception:
            pass

    reader_task = asyncio.create_task(_reader())
    try:
        # Push immediate initial snapshot
        snap = collector.last_snapshot or await collector.collect_once()
        await ws.send_text(snap.model_dump_json())
        while True:
            snap = await q.get()
            await ws.send_text(snap.model_dump_json())
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        reader_task.cancel()
        collector.unregister_client(cid, q)


@router.websocket("/ws/logs")
async def ws_logs(ws: WebSocket):
    await ws.accept()
    supervisor = ws.app.state.supervisor
    loop = asyncio.get_running_loop()
    q: asyncio.Queue[LogEntry] = asyncio.Queue(maxsize=256)

    def _on_log(entry: LogEntry):
        def _push():
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                q.put_nowait(entry)
            except asyncio.QueueFull:
                pass
        try:
            loop.call_soon_threadsafe(_push)
        except RuntimeError:
            pass

    supervisor.add_log_listener(_on_log)
    try:
        # Send last 200 buffered lines immediately
        for entry in supervisor.get_recent_logs(200):
            await ws.send_text(entry.model_dump_json())
        while True:
            entry = await q.get()
            await ws.send_text(entry.model_dump_json())
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        supervisor.remove_log_listener(_on_log)
