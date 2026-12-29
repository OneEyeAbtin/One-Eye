"""Skills Vault browser and STACKED-AGENTS.md composer endpoints."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from backend.schemas import SkillStackRequest, SkillsResponse
from backend.services.config_sync import ProtectedPathError
from backend.services.skills_vault import compose_and_save_stack, get_skills_payload, read_vault_file

router = APIRouter()


@router.get("/api/skills", response_model=SkillsResponse)
async def api_get_skills():
    return get_skills_payload()


@router.get("/api/skills/file")
async def api_read_skill_file(path: str = Query(..., min_length=1)):
    try:
        content, token_est = read_vault_file(path)
        return {"path": path, "content": content, "token_est": token_est}
    except ProtectedPathError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/api/skills/stack")
async def api_stack_skills(req: SkillStackRequest):
    try:
        return compose_and_save_stack(
            selected_ids=req.selected_ids,
            custom_markdown=req.custom_markdown,
            save=req.save,
            arm_profile_id=req.arm_profile_id,
        )
    except ProtectedPathError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
