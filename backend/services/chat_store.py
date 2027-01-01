"""Persistent multi-chat session storage for ONE-EYE (atomic UTF-8 JSON per chat in _runtime/chats/)."""
from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Any

from backend.config import RUNTIME_SCRIPTS_DIR
from backend.services.config_sync import atomic_write_utf8

CHATS_DIR = RUNTIME_SCRIPTS_DIR / "chats"
_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{3,64}$")
MAX_SAVED_CHATS = 120


def _ensure_dir() -> Path:
    CHATS_DIR.mkdir(parents=True, exist_ok=True)
    return CHATS_DIR


def _safe_path(chat_id: str) -> Path | None:
    cid = (chat_id or "").strip()
    if not _SAFE_ID_RE.match(cid):
        return None
    base = _ensure_dir().resolve()
    target = (base / f"{cid}.json").resolve()
    if target.parent != base:
        return None
    return target


def _derive_title(turns: list[dict[str, Any]], explicit: str | None = None) -> str:
    if explicit and explicit.strip() and explicit.strip().lower() not in ("new chat", "untitled"):
        return explicit.strip()[:80]
    for t in turns:
        if t.get("role") == "user":
            raw = re.sub(r"\s+", " ", str(t.get("content") or "")).strip()
            if raw:
                return raw[:46] + ("…" if len(raw) > 46 else "")
    return "New Chat"


def _derive_preview(turns: list[dict[str, Any]]) -> str:
    for t in reversed(turns):
        raw = re.sub(r"\s+", " ", str(t.get("content") or "")).strip()
        if raw:
            return raw[:90] + ("…" if len(raw) > 90 else "")
    return ""


def _summarize(doc: dict[str, Any]) -> dict[str, Any]:
    turns = doc.get("turns") if isinstance(doc.get("turns"), list) else []
    return {
        "id": str(doc.get("id") or ""),
        "title": _derive_title(turns, doc.get("title")),
        "preview": _derive_preview(turns),
        "turn_count": len(turns),
        "persona": doc.get("persona") or "opus-hybrid",
        "thinking_effort": doc.get("thinking_effort") or "medium",
        "pi_mode": bool(doc.get("pi_mode", False)),
        "created_at": int(doc.get("created_at") or 0),
        "updated_at": int(doc.get("updated_at") or 0),
    }


def list_chats() -> list[dict[str, Any]]:
    d = _ensure_dir()
    items: list[dict[str, Any]] = []
    for p in d.glob("*.json"):
        try:
            doc = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(doc, dict) and doc.get("id"):
                items.append(_summarize(doc))
        except Exception:
            continue
    items.sort(key=lambda x: x.get("updated_at", 0), reverse=True)
    return items[:MAX_SAVED_CHATS]


def get_chat(chat_id: str) -> dict[str, Any] | None:
    p = _safe_path(chat_id)
    if p is None or not p.is_file():
        return None
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(doc, dict):
            return doc
    except Exception:
        return None
    return None


def upsert_chat(
    chat_id: str,
    turns: list[dict[str, Any]],
    title: str | None = None,
    persona: str = "opus-hybrid",
    thinking_effort: str = "medium",
    pi_mode: bool = False,
) -> dict[str, Any] | None:
    p = _safe_path(chat_id)
    if p is None:
        return None
    now_ms = int(time.time() * 1000)
    existing = get_chat(chat_id) or {}
    created_at = int(existing.get("created_at") or now_ms)
    # Strip massive base64 image payloads if any slipped in; keep full text/thinking/tools/sources/metrics
    clean_turns: list[dict[str, Any]] = []
    for t in (turns or [])[-200:]:
        if not isinstance(t, dict):
            continue
        item = dict(t)
        if "images" in item and isinstance(item["images"], list):
            # Keep tiny thumbnails/markers only if small (< 120KB each) so JSON stays snappy
            item["images"] = [im for im in item["images"][:4] if isinstance(im, str) and len(im) <= 160_000]
        clean_turns.append(item)

    doc = {
        "id": chat_id.strip(),
        "title": _derive_title(clean_turns, title or existing.get("title")),
        "persona": persona,
        "thinking_effort": thinking_effort,
        "pi_mode": bool(pi_mode),
        "created_at": created_at,
        "updated_at": now_ms,
        "turns": clean_turns,
    }
    atomic_write_utf8(p, json.dumps(doc, indent=2, ensure_ascii=False) + "\n", create_backup=False)
    return _summarize(doc)


def delete_chat(chat_id: str) -> bool:
    p = _safe_path(chat_id)
    if p is None or not p.is_file():
        return False
    try:
        p.unlink()
        return True
    except OSError:
        return False
