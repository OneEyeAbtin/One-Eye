"""REST endpoints for ONE-EYE System Prompt Vault (Opus 5.6 Hybrid/Raw, ONE-EYE Core, Custom)."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from backend.services.prompts_mgr import list_prompts, save_prompt

router = APIRouter(prefix="/api/prompts", tags=["prompts"])


class PromptUpdateRequest(BaseModel):
    content: str = Field(..., max_length=120_000)


@router.get("")
async def api_list_prompts():
    return list_prompts()


@router.put("/{prompt_id}")
async def api_update_prompt(prompt_id: str, body: PromptUpdateRequest):
    ok, res = save_prompt(prompt_id, body.content)
    if not ok:
        raise HTTPException(status_code=400, detail=res)
    return res
