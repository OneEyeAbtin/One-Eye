"""Tests for Sprint 5 live generation detection and expanded vision encoder scanning."""
import time

from backend.services.gguf_scanner import GgufScanner
from backend.services.process_mgr import EngineSupervisor
from backend.telemetry.engine_adapters import EngineHttpPoller


def test_generation_detection_signals():
    sup = EngineSupervisor(EngineHttpPoller())
    # Idle / stopped
    is_gen, intensity = sup._compute_generation_state(engine_alive=False, poller_streaming=False, gpu_snap={"util_gpu_pct": 0, "power_w": 4})
    assert is_gen is False
    assert intensity == 0.0

    # Signal 1: Quick Chat SSE stream active
    sup.begin_chat_stream()
    is_gen, intensity = sup._compute_generation_state(engine_alive=True, poller_streaming=False, gpu_snap={})
    assert is_gen is True
    assert intensity >= 0.28
    sup.end_chat_stream()

    # Signal 4: External client hitting :8080 causes GPU compute surge
    sup2 = EngineSupervisor(EngineHttpPoller())
    is_gen, intensity = sup2._compute_generation_state(
        engine_alive=True,
        poller_streaming=False,
        gpu_snap={"util_gpu_pct": 72, "power_w": 75.0, "pcie_rx_mbs": 600.0, "pcie_tx_mbs": 80.0},
    )
    assert is_gen is True
    assert intensity > 0.35

    # Signal 3: Fresh log line with tg_tps=31.9 (user screenshot bug scenario!)
    sup3 = EngineSupervisor(EngineHttpPoller())
    sup3.metrics.tg_tps = 31.9
    sup3.metrics.last_activity_mono = time.monotonic()
    is_gen, intensity = sup3._compute_generation_state(engine_alive=True, poller_streaming=False, gpu_snap={"util_gpu_pct": 5, "power_w": 10.0})
    assert is_gen is True
    assert intensity >= 0.28


def test_expanded_vision_scanner():
    scanner = GgufScanner()
    res = scanner.scan(force=True)
    names = {mm.name.lower(): mm for mm in res.mmprojs}
    print("VISION FOUND:", [(mm.name, mm.format, mm.projection_dim, mm.arch_hint, len(mm.compatible_models)) for mm in res.mmprojs])
    assert "mmproj-q8_0.gguf" in names
    assert "mmproj-qwen4-35b-a3b-vision-bf16.gguf" in names
    assert names["mmproj-qwen4-35b-a3b-vision-bf16.gguf"].projection_dim == 2048
    assert "mmproj-qwen3vl_8b_heretic-f16.gguf" in names


def test_vision_gpu_trap_linter_and_profile_block():
    from backend.schemas import LintRequest
    from backend.services.config_sync import get_profile
    from backend.services.linter import run_preflight_lint
    from backend.services.missions import get_qwen4_vision_block

    block = get_qwen4_vision_block()
    assert block["gpu"] is False
    assert block["threads"] == 8
    assert block["elastic"] is True
    assert block["elastic_idle_s"] == 120

    # Dedicated tuned profile exists on disk
    vis_prof = get_profile("strata-qwen4-xxs-64k-vision")
    assert vis_prof is not None
    assert vis_prof.config["vision"]["gpu"] is False

    # Linter warns if anyone sets vision.gpu = True on 8 GB VRAM
    res = run_preflight_lint(
        LintRequest(engine_kind="polystrata-18", profile_config={"vision": {"gpu": True}, "args": []}),
        GgufScanner(),
        {"dxgi_budget_mib": 7188},
        {"pagefile_total_gb": 2.0, "commit_used_gb": 10.0, "commit_limit_gb": 34.0},
    )
    assert "VISION_GPU_TRAP_8GB" in {i.code for i in res.issues}


def test_pi_vision_modality_sync_and_telemetry_field():
    from pathlib import Path
    from backend.services.config_sync import read_json_safe, sync_pi_input_modalities
    from backend.schemas import EngineTelemetry

    # EngineTelemetry exposes vision_enabled cleanly
    et = EngineTelemetry(vision_enabled=True)
    assert et.vision_enabled is True

    # Test sync_pi_input_modalities on a temporary allowlisted JSON copy
    tmp_pi = Path(r"D:\one-eye\best-run-profiles\cockpit-app\backups\_test_pi_models.json")
    try:
        tmp_pi.write_text('{"providers":{"polystrata":{"models":[{"id":"qwen4","input":["text"]}]}}}', encoding="utf-8")
        assert sync_pi_input_modalities(True, path=tmp_pi) is True
        assert read_json_safe(tmp_pi)["providers"]["polystrata"]["models"][0]["input"] == ["text", "image"]
        assert not tmp_pi.read_bytes().startswith(b"\xef\xbb\xbf")
        assert sync_pi_input_modalities(False, path=tmp_pi) is True
        assert read_json_safe(tmp_pi)["providers"]["polystrata"]["models"][0]["input"] == ["text"]
    finally:
        if tmp_pi.exists():
            tmp_pi.unlink()
