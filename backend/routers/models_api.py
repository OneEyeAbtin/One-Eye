"""Models scanner and Pre-Flight Conflict Linter endpoints."""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, Request

from backend.schemas import LintRequest, LintResponse, ModelsResponse
from backend.services.config_sync import get_profile
from backend.services.linter import run_preflight_lint

router = APIRouter()


@router.get("/api/models", response_model=ModelsResponse)
async def list_models(request: Request):
    scanner = request.app.state.scanner
    return await asyncio.to_thread(scanner.scan, False)


@router.post("/api/models/rescan", response_model=ModelsResponse)
async def rescan_models(request: Request):
    scanner = request.app.state.scanner
    return await asyncio.to_thread(scanner.scan, True)


@router.post("/api/lint", response_model=LintResponse)
async def lint_config(req: LintRequest, request: Request):
    scanner = request.app.state.scanner
    collector = request.app.state.collector
    if req.profile_id and not req.profile_config:
        rec = get_profile(req.profile_id)
        if rec:
            req = req.model_copy(update={"profile_config": rec.config})
    gpu_snap, host_snap = await asyncio.to_thread(collector.raw_gpu_and_host)
    return run_preflight_lint(req, scanner, gpu_snap, host_snap)
