"""REST endpoints for persistent ONE-EYE chat history (/api/chats)."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from backend.services.chat_store import delete_chat, get_chat, list_chats, upsert_chat

router = APIRouter(prefix="/api/chats", tags=["chats"])


class ChatSaveRequest(BaseModel):
    title: str | None = None
    persona: str = "opus-hybrid"
    thinking_effort: str = "medium"
    pi_mode: bool = False
    turns: list[dict[str, Any]] = Field(default_factory=list)


@router.get("")
async def api_list_chats():
    return {"chats": list_chats()}


@router.get("/{chat_id}")
async def api_get_chat(chat_id: str):
    doc = get_chat(chat_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Chat not found")
    return doc


@router.put("/{chat_id}")
async def api_save_chat(chat_id: str, body: ChatSaveRequest):
    summary = upsert_chat(
        chat_id=chat_id,
        turns=body.turns,
        title=body.title,
        persona=body.persona,
        thinking_effort=body.thinking_effort,
        pi_mode=body.pi_mode,
    )
    if summary is None:
        raise HTTPException(status_code=400, detail="Invalid chat id")
    return {"ok": True, "chat": summary}


@router.delete("/{chat_id}")
async def api_delete_chat(chat_id: str):
    ok = delete_chat(chat_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Chat not found")
    return {"ok": True, "deleted_id": chat_id}
