"""Tests for persistent multi-chat storage (/api/chats) and Thinking Effort levels (off/low/medium/high/xhigh)."""
from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.services import chat_store
from backend.services.bench_runner import _resolve_thinking_config
from backend.services.pi_runner import PiAgentManager, _normalize_thinking_level


def test_thinking_config_levels():
    off = _resolve_thinking_config("off", 512)
    assert off["level"] == "off"
    assert off["reasoning_effort"] == "none"
    assert off["chat_template_kwargs"] == {"enable_thinking": False}
    assert off["max_tokens"] == 2048
    assert off["system_note"] is None

    low = _resolve_thinking_config("low", 512)
    assert low["level"] == "low"
    assert low["max_tokens"] == 3072
    assert low["chat_template_kwargs"]["enable_thinking"] is True

    med = _resolve_thinking_config("medium", 512)
    assert med["level"] == "medium"
    assert med["max_tokens"] == 4096

    high = _resolve_thinking_config("high", 768)
    assert high["level"] == "high"
    assert high["reasoning_effort"] == "high"
    assert high["chat_template_kwargs"] == {"enable_thinking": True, "reasoning_effort": "high"}
    assert high["max_tokens"] == 12288
    assert high["system_note"] and "HIGH" in high["system_note"]

    xhigh = _resolve_thinking_config("xhigh", 768)
    assert xhigh["level"] == "xhigh"
    assert xhigh["reasoning_effort"] == "xhigh"
    assert xhigh["chat_template_kwargs"] == {"enable_thinking": True, "reasoning_effort": "xhigh"}
    assert xhigh["max_tokens"] == 24576
    assert xhigh["system_note"] and "XHIGH" in xhigh["system_note"]

    # Respect higher caller-requested max_tokens
    custom = _resolve_thinking_config("high", 32768)
    assert custom["max_tokens"] == 32768


def test_pi_thinking_level_and_open_terminal_dry_run():
    assert _normalize_thinking_level("xhigh") == "xhigh"
    assert _normalize_thinking_level("HIGH") == "high"
    assert _normalize_thinking_level("none") == "off"
    assert _normalize_thinking_level("bogus") is None

    mgr = PiAgentManager()
    res = mgr.open_terminal(thinking="xhigh", dry_run=True)
    assert res["ok"] is True
    assert res["thinking"] == "xhigh"
    script_text = Path(res["script_path"]).read_text(encoding="utf-8")
    assert "--thinking xhigh" in script_text


def test_chats_crud_and_path_traversal(monkeypatch):
    import shutil
    from backend.config import RUNTIME_SCRIPTS_DIR

    test_dir = RUNTIME_SCRIPTS_DIR / "_pytest_chats_tmp"
    shutil.rmtree(test_dir, ignore_errors=True)
    monkeypatch.setattr(chat_store, "CHATS_DIR", test_dir)
    try:
        app = create_app()
        client = TestClient(app)

        # Empty initially
        r = client.get("/api/chats")
        assert r.status_code == 200
        assert r.json()["chats"] == []

        # Save a chat with auto-derived title
        payload = {
            "persona": "opus-hybrid",
            "thinking_effort": "xhigh",
            "pi_mode": False,
            "turns": [
                {"id": "u1", "role": "user", "content": "Explain CUDA warp divergence concisely"},
                {"id": "a1", "role": "assistant", "content": "Warp divergence occurs when threads in a 32-thread warp take different branches."},
            ],
        }
        r = client.put("/api/chats/chat_test_01", json=payload)
        assert r.status_code == 200
        body = r.json()
        assert body["ok"] is True
        assert body["chat"]["id"] == "chat_test_01"
        assert body["chat"]["title"] == "Explain CUDA warp divergence concisely"
        assert body["chat"]["thinking_effort"] == "xhigh"
        assert body["chat"]["turn_count"] == 2

        # List returns it
        r = client.get("/api/chats")
        assert r.status_code == 200
        chats = r.json()["chats"]
        assert len(chats) == 1
        assert chats[0]["id"] == "chat_test_01"

        # Get returns full document with turns
        r = client.get("/api/chats/chat_test_01")
        assert r.status_code == 200
        doc = r.json()
        assert len(doc["turns"]) == 2
        assert doc["thinking_effort"] == "xhigh"

        # Path traversal / invalid IDs rejected
        assert client.put("/api/chats/..evil", json=payload).status_code == 400
        assert client.get("/api/chats/bad.id!").status_code == 404
        assert client.delete("/api/chats/missing_999").status_code == 404

        # Delete removes it
        r = client.delete("/api/chats/chat_test_01")
        assert r.status_code == 200
        assert r.json()["deleted_id"] == "chat_test_01"
        assert client.get("/api/chats").json()["chats"] == []
    finally:
        shutil.rmtree(test_dir, ignore_errors=True)
