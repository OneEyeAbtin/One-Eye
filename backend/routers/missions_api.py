"""Direct 1-click Mission Launch Center and Harness terminal launch endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Body, Request

from backend.schemas import (
    HarnessLaunchRequest,
    HarnessLaunchResponse,
    MissionLaunchRequest,
    MissionsResponse,
)
from backend.services.missions import get_missions_response, launch_harness, launch_mission

router = APIRouter()


@router.get("/api/missions", response_model=MissionsResponse)
async def api_list_missions(request: Request):
    return get_missions_response(request.app.state.supervisor)


@router.post("/api/missions/{mission_id}/launch")
async def api_launch_mission(
    mission_id: str,
    request: Request,
    req: MissionLaunchRequest | None = Body(default=None),
):
    opts = req or MissionLaunchRequest()
    return await launch_mission(
        mission_id=mission_id,
        supervisor=request.app.state.supervisor,
        force_takeover=opts.force_takeover,
        ignore_lint_errors=opts.ignore_lint_errors,
        vision=opts.vision,
        context_size=opts.context_size,
    )


@router.post("/api/harness/launch", response_model=HarnessLaunchResponse)
async def api_launch_harness(req: HarnessLaunchRequest):
    return launch_harness(req)
