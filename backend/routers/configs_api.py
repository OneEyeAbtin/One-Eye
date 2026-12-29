"""Profiles JSON editor and Pi / OpenCode / Atomic harness sync endpoints."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException

from backend.schemas import ProfileRecord, ProfileUpdateRequest, SyncRequest, SyncResponse
from backend.services.config_sync import (
    ProtectedPathError,
    get_profile,
    list_profiles,
    save_profile,
    sync_harness,
)

router = APIRouter()


@router.get("/api/profiles")
async def api_list_profiles():
    return {"profiles": [p.model_dump() for p in list_profiles()]}


@router.get("/api/profiles/{profile_id}", response_model=ProfileRecord)
async def api_get_profile(profile_id: str):
    rec = get_profile(profile_id)
    if not rec:
        raise HTTPException(status_code=404, detail=f"Profile not found: {profile_id}")
    return rec


@router.put("/api/profiles/{profile_id}", response_model=ProfileRecord)
async def api_save_profile(profile_id: str, req: ProfileUpdateRequest):
    try:
        return save_profile(profile_id, req.config)
    except ProtectedPathError as exc:
        raise HTTPException(status_code=403, detail=str(exc))


@router.post("/api/sync/{target}", response_model=SyncResponse)
async def api_sync_harness(target: str, req: SyncRequest):
    if target not in ("pi", "opencode", "atomic"):
        raise HTTPException(status_code=400, detail=f"Unsupported sync target: {target}")
    try:
        return sync_harness(
            target=target,
            dry_run=req.dry_run,
            profile_id=req.profile_id,
            model_id=req.model_id,
            context_window=req.context_window,
            port=req.port,
        )
    except ProtectedPathError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
