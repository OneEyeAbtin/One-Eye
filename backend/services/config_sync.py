"""Safe atomic UTF-8 (no-BOM) JSON config reader/writer, profile manager, and Pi/OpenCode/Atomic sync."""
from __future__ import annotations

import difflib
import json
import os
import shutil
import time
from pathlib import Path
from typing import Any

from backend.config import (
    ATOMIC_CONFIG_JSON,
    BACKUPS_DIR,
    OPENCODE_CONFIG_JSON,
    PI_MODELS_JSON,
    PROFILES_ROOT,
    is_allowed_write_path,
    is_protected_path,
)
from backend.schemas import ProfileRecord, SyncResponse


class ProtectedPathError(PermissionError):
    """Raised when a write attempts to modify a protected or non-allowlisted path."""


def read_text_utf8(path: Path) -> str:
    return path.read_text(encoding="utf-8-sig")


def read_json_safe(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    return json.loads(read_text_utf8(path))


def atomic_write_utf8(path: Path, content: str, create_backup: bool = True) -> Path | None:
    """Write UTF-8 (strictly NO BOM) atomically with optional timestamped backup."""
    if is_protected_path(path):
        raise ProtectedPathError(f"Refusing write to protected path: {path}")
    if not is_allowed_write_path(path):
        raise ProtectedPathError(f"Refusing write outside allowlisted roots: {path}")

    path.parent.mkdir(parents=True, exist_ok=True)
    backup_path: Path | None = None
    if create_backup and path.exists():
        BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        backup_path = BACKUPS_DIR / f"{path.name}.{stamp}.bak"
        shutil.copy2(path, backup_path)

    tmp_path = path.with_suffix(path.suffix + ".tmp")
    data = content.encode("utf-8")  # strictly no BOM
    assert not data.startswith(b"\xef\xbb\xbf")
    with open(tmp_path, "wb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp_path, path)
    return backup_path


def atomic_write_json(path: Path, obj: Any, create_backup: bool = True) -> Path | None:
    formatted = json.dumps(obj, indent=2, ensure_ascii=False) + "\n"
    return atomic_write_utf8(path, formatted, create_backup=create_backup)


def _preset_tag(profile_id: str) -> str:
    pl = profile_id.lower()
    if "dflash2" in pl:
        return "QWEN4 64K DFLASH2"
    if "512k" in pl:
        return "QWEN4 512K PAGED"
    if "64k" in pl and "qwen4" in pl:
        return "QWEN4 64K EDGE"
    if "256k" in pl and "qwen4" in pl:
        return "QWEN4 256K TURBO"
    if "cybertiel" in pl:
        return "CYBERTIEL"
    if "hermes" in pl:
        return "HERMES 3.6"
    if "bonsai" in pl:
        return "BONSAI"
    return "CUSTOM"


def list_profiles() -> list[ProfileRecord]:
    records: list[ProfileRecord] = []
    if not PROFILES_ROOT.exists():
        return records
    for p in sorted(PROFILES_ROOT.glob("strata-*.json")):
        try:
            cfg = read_json_safe(p)
            st = p.stat()
            pid = p.stem
            has_bak = any(BACKUPS_DIR.glob(f"{p.name}.*.bak")) if BACKUPS_DIR.exists() else False
            records.append(
                ProfileRecord(
                    id=pid,
                    filename=p.name,
                    path=str(p),
                    config=cfg,
                    mtime_ms=int(st.st_mtime * 1000),
                    has_backup=has_bak,
                    preset_tag=_preset_tag(pid),
                    is_default=(pid == "strata-qwen4-xxs-64k-nvfp4"),
                )
            )
        except Exception:
            continue
    return records


def get_profile(profile_id: str) -> ProfileRecord | None:
    for r in list_profiles():
        if r.id == profile_id:
            return r
    return None


def save_profile(profile_id: str, config: dict[str, Any]) -> ProfileRecord:
    safe_id = Path(profile_id).name
    if not safe_id.startswith("strata-"):
        raise ProtectedPathError("Profile id must start with 'strata-'")
    target = PROFILES_ROOT / f"{safe_id}.json"
    atomic_write_json(target, config, create_backup=True)
    rec = get_profile(safe_id)
    assert rec is not None
    return rec


def _extract_ctx_window(cfg: dict[str, Any], fallback: int = 65536) -> int:
    args = cfg.get("args") or []
    for i, a in enumerate(args):
        if a in ("--max-context", "--ctx", "-c") and i + 1 < len(args):
            try:
                return int(args[i + 1])
            except ValueError:
                pass
    return fallback


def _make_diff(old_txt: str, new_txt: str, filename: str) -> str:
    diff = difflib.unified_diff(
        old_txt.splitlines(keepends=True),
        new_txt.splitlines(keepends=True),
        fromfile=f"a/{filename}",
        tofile=f"b/{filename}",
    )
    return "".join(diff)


def sync_pi_input_modalities(vision_enabled: bool, path: Path | None = None) -> bool:
    """Atomically toggle `input` modalities (['text', 'image'] vs ['text']) on Pi's polystrata models."""
    target_path = path or PI_MODELS_JSON
    if not target_path.exists():
        return False
    try:
        data = read_json_safe(target_path)
        models = (((data.get("providers") or {}).get("polystrata") or {}).get("models")) or []
        if not models:
            return False
        desired = ["text", "image"] if vision_enabled else ["text"]
        changed = False
        for m in models:
            if isinstance(m, dict) and m.get("input") != desired:
                m["input"] = list(desired)
                changed = True
        if changed:
            atomic_write_json(target_path, data, create_backup=True)
        return True
    except Exception:
        return False


def sync_harness(
    target: str,
    dry_run: bool = True,
    profile_id: str | None = None,
    model_id: str | None = None,
    context_window: int | None = None,
    port: int = 8080,
) -> SyncResponse:
    """Preview diff or atomically sync Pi, OpenCode, or AtomicChat config."""
    profile = get_profile(profile_id) if profile_id else get_profile("strata-qwen4-xxs-64k-nvfp4")
    cfg = profile.config if profile else {}
    resolved_model = model_id or cfg.get("model_name") or "qwen4-35b-a3b-xxs-64k-nvfp4"
    resolved_name = cfg.get("display_name") or resolved_model
    resolved_ctx = context_window or _extract_ctx_window(cfg, 65536)
    base_url = f"http://127.0.0.1:{port}/v1"

    if target == "pi":
        path = PI_MODELS_JSON
        current = read_json_safe(path) if path.exists() else {"providers": {}}
        proposed = json.loads(json.dumps(current))
        providers = proposed.setdefault("providers", {})
        has_vision = (
            isinstance(cfg.get("vision"), dict)
            or "qwen4" in resolved_model.lower()
            or "vision" in resolved_model.lower()
        )
        providers["polystrata"] = {
            "baseUrl": base_url,
            "api": "openai-completions",
            "apiKey": "local",
            "compat": {
                "supportsDeveloperRole": False,
                "thinkingFormat": "openai",
                "supportsReasoningEffort": True,
            },
            "models": [
                {
                    "id": resolved_model,
                    "name": resolved_name,
                    "reasoning": True,
                    "input": ["text", "image"] if has_vision else ["text"],
                    "contextWindow": resolved_ctx,
                    "maxTokens": min(32768, max(4096, resolved_ctx // 4)),
                    "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0},
                }
            ],
        }
    elif target == "opencode":
        path = OPENCODE_CONFIG_JSON
        current = read_json_safe(path) if path.exists() else {"$schema": "https://opencode.ai/config.json", "provider": {}}
        proposed = json.loads(json.dumps(current))
        provider_map = proposed.setdefault("provider", {})
        provider_map["polystrata"] = {
            "npm": "@ai-sdk/openai-compatible",
            "name": "PolyStrata Local",
            "options": {"baseURL": base_url, "apiKey": "local"},
            "models": {
                resolved_model: {
                    "name": resolved_name,
                    "limit": {"context": resolved_ctx, "output": min(32768, max(4096, resolved_ctx // 4))},
                }
            },
        }
        proposed["model"] = f"polystrata/{resolved_model}"
    elif target == "atomic":
        path = ATOMIC_CONFIG_JSON
        current = read_json_safe(path) if path.exists() else {}
        proposed = {
            "provider": "openai-compatible",
            "baseUrl": base_url,
            "apiKey": "local",
            "model": resolved_model,
            "contextWindow": resolved_ctx,
            "antiBloatTips": [
                "Disable unused MCP tools to avoid ~31K hidden prompt token injection",
                "Disable persistent memory injection during 2-shot warm cache benches",
            ],
        }
    else:
        raise ValueError(f"Unsupported sync target: {target}")

    cur_txt = json.dumps(current, indent=2, ensure_ascii=False) + "\n" if path.exists() else "{}\n"
    new_txt = json.dumps(proposed, indent=2, ensure_ascii=False) + "\n"
    diff_txt = _make_diff(cur_txt, new_txt, path.name)

    backup_path: str | None = None
    wrote = False
    if not dry_run:
        bp = atomic_write_utf8(path, new_txt, create_backup=True)
        backup_path = str(bp) if bp else None
        wrote = True

    return SyncResponse(
        target=target,
        path=str(path),
        exists=path.exists(),
        dry_run=dry_run,
        current_json=cur_txt,
        proposed_json=new_txt,
        diff_text=diff_txt,
        backup_path=backup_path,
        wrote=wrote,
    )
