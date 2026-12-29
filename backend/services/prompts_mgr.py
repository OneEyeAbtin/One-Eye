"""System Prompt Vault manager for ONE-EYE (Opus 5.6 Hybrid/Raw, ONE-EYE Core, Custom)."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from backend.config import PROFILES_ROOT
from backend.services.config_sync import atomic_write_utf8

PROMPTS_DIR = PROFILES_ROOT / "prompts"

PROMPT_REGISTRY: list[dict[str, Any]] = [
    {
        "id": "opus-hybrid",
        "filename": "opus_56_hybrid.md",
        "label": "Opus 5.6 Hybrid",
        "description": "Distilled Opus 5.6 reasoning, anti-sycophancy, adaptive register, research-first & TTS clarity tailored for local Qwen4 (no cloud/refusal bloat).",
        "editable": True,
        "recommended": True,
    },
    {
        "id": "opus-raw",
        "filename": "opus_56_raw.md",
        "label": "Opus 5.6 Raw",
        "description": "Verbatim behavioral & agentic prose extracted from CLAUDE-OPUS-5.6-WEB.txt (skips 200KB JSON tool schemas so it fits cleanly inside 64K ctx).",
        "editable": True,
        "recommended": False,
    },
    {
        "id": "one-eye",
        "filename": "oneeye_core.md",
        "label": "ONE-EYE Core",
        "description": "Lean classic ~150-token ONE-EYE persona for maximum speed and tight spoken replies.",
        "editable": True,
        "recommended": False,
    },
    {
        "id": "custom",
        "filename": "custom.md",
        "label": "Custom",
        "description": "Your editable sandbox system prompt saved locally on disk.",
        "editable": True,
        "recommended": False,
    },
]
PROMPT_BY_ID = {item["id"]: item for item in PROMPT_REGISTRY}
DEFAULT_PROMPT_ID = "opus-hybrid"


def _estimate_tokens(text: str) -> int:
    return max(0, round(len(text or "") / 4.0))


def _resolve_prompt_path(prompt_id: str) -> tuple[dict[str, Any], Path] | tuple[None, None]:
    pid = (prompt_id or "").strip().lower()
    meta = PROMPT_BY_ID.get(pid)
    if not meta:
        return None, None
    p = (PROMPTS_DIR / meta["filename"]).resolve()
    # Strict containment inside PROMPTS_DIR
    try:
        p.relative_to(PROMPTS_DIR.resolve())
    except ValueError:
        return None, None
    return meta, p


def get_prompt_text(prompt_id: str) -> str:
    """Return raw UTF-8 text for the requested prompt ID, or empty string if unknown/missing."""
    meta, path = _resolve_prompt_path(prompt_id)
    if meta is None or path is None or not path.is_file():
        return ""
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip()
    except Exception:
        return ""


def list_prompts() -> dict[str, Any]:
    PROMPTS_DIR.mkdir(parents=True, exist_ok=True)
    items: list[dict[str, Any]] = []
    for meta in PROMPT_REGISTRY:
        path = PROMPTS_DIR / meta["filename"]
        content = ""
        if path.is_file():
            try:
                content = path.read_text(encoding="utf-8", errors="replace")
            except Exception:
                content = ""
        items.append(
            {
                "id": meta["id"],
                "label": meta["label"],
                "description": meta["description"],
                "path": str(path),
                "chars": len(content),
                "tokens_est": _estimate_tokens(content),
                "editable": bool(meta["editable"]),
                "recommended": bool(meta["recommended"]),
                "content": content,
            }
        )
    return {"prompts": items, "default_id": DEFAULT_PROMPT_ID, "prompts_dir": str(PROMPTS_DIR)}


def save_prompt(prompt_id: str, content: str) -> tuple[bool, dict[str, Any] | str]:
    meta, path = _resolve_prompt_path(prompt_id)
    if meta is None or path is None:
        return False, f"Unknown or protected prompt id: {prompt_id!r}"
    if not meta.get("editable", True):
        return False, f"Prompt '{prompt_id}' is read-only."
    text = (content or "").replace("\r\n", "\n")
    if len(text) > 120_000:
        return False, "Prompt content exceeds 120,000 character safety cap."
    PROMPTS_DIR.mkdir(parents=True, exist_ok=True)
    atomic_write_utf8(path, text, create_backup=True)
    return True, {
        "ok": True,
        "id": meta["id"],
        "label": meta["label"],
        "path": str(path),
        "chars": len(text),
        "tokens_est": _estimate_tokens(text),
        "content": text,
    }
