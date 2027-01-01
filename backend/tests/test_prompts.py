"""Sprint 21 tests: System Prompt Vault (GET/PUT, path guard, token counts, bench_runner resolution)."""
from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import app
from backend.services.bench_runner import _build_one_eye_system_prompt
from backend.services.prompts_mgr import PROMPTS_DIR, list_prompts, save_prompt


def test_list_prompts_has_all_four_and_sane_token_counts():
    data = list_prompts()
    assert data["default_id"] == "opus-hybrid"
    by_id = {p["id"]: p for p in data["prompts"]}
    assert set(by_id.keys()) == {"opus-hybrid", "opus-raw", "one-eye", "custom"}
    assert 500 <= by_id["opus-hybrid"]["tokens_est"] <= 1600, f"Unexpected hybrid size: {by_id['opus-hybrid']['tokens_est']}"
    assert 5000 <= by_id["opus-raw"]["tokens_est"] <= 20000, f"Unexpected raw size: {by_id['opus-raw']['tokens_est']}"
    assert by_id["one-eye"]["tokens_est"] <= 400
    assert by_id["opus-hybrid"]["recommended"] is True
    # Reference copy exists; Downloads source untouched
    assert (PROMPTS_DIR / "opus_56_full_reference.txt").is_file()
    dl = Path(r"%USERPROFILE%\Downloads\CLAUDE-OPUS-5.6-WEB.txt")
    if dl.is_file():
        assert dl.stat().st_size == 385413


def test_put_prompt_custom_roundtrip_and_path_guard():
    client = TestClient(app)
    r_get = client.get("/api/prompts")
    assert r_get.status_code == 200
    orig_custom = next(p["content"] for p in r_get.json()["prompts"] if p["id"] == "custom")

    try:
        r_put = client.put("/api/prompts/custom", json={"content": "You are ONE-EYE test sandbox.\n"})
        assert r_put.status_code == 200
        body = r_put.json()
        assert body["ok"] is True and body["id"] == "custom"
        assert "ONE-EYE test sandbox" in (PROMPTS_DIR / "custom.md").read_text(encoding="utf-8")
        # Ensure UTF-8 no-BOM
        assert not (PROMPTS_DIR / "custom.md").read_bytes().startswith(b"\xef\xbb\xbf")
    finally:
        # Always restore original custom.md
        save_prompt("custom", orig_custom)

    # Path traversal / unknown id refused
    r_bad1 = client.put("/api/prompts/../../etc/passwd", json={"content": "hack"})
    assert r_bad1.status_code in (400, 404, 405)
    r_bad2 = client.put("/api/prompts/nonexistent-id", json={"content": "hack"})
    assert r_bad2.status_code == 400
    ok_bad, _ = save_prompt("../opus_56_full_reference.txt", "hack")
    assert ok_bad is False


def test_bench_runner_prompt_resolution_includes_live_date_and_active_tools():
    from datetime import date
    p_hyb = _build_one_eye_system_prompt(["web_search", "hf_models", "system_telemetry"], prompt_id="opus-hybrid")
    assert "Anti-Sycophancy" in p_hyb or "Accountability without self-abasement" in p_hyb
    assert "[Live Runtime Context]" in p_hyb
    assert "web_search" in p_hyb and "hf_models" in p_hyb and "system_telemetry" in p_hyb
    assert f"{date.today().year}-" in p_hyb

    p_no_tools = _build_one_eye_system_prompt([], prompt_id="one-eye")
    assert "No external tools are enabled" in p_no_tools
    assert "web_search" not in p_no_tools
    assert "hf_models" not in p_no_tools

    p_raw = _build_one_eye_system_prompt(["system_telemetry"], prompt_id="opus-raw")
    assert "<tone_and_formatting>" in p_raw
    assert "<agentic_behavior>" in p_raw
    assert "system_telemetry" in p_raw
    assert "web_search" not in p_raw
