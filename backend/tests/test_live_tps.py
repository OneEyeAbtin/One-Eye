"""Tests for Sprint 6 real-time tok/s tracker (PolyStrata /v1/telemetry, counter deltas, SSE rolling live_tps, idle decay)."""
import asyncio
import json

from backend.services.process_mgr import EngineSupervisor
from backend.telemetry.engine_adapters import EngineHttpPoller
from backend.telemetry.log_parsers import ParsedEngineMetrics


def test_token_counter_delta_tps_and_decay():
    poller = EngineHttpPoller()
    # Initial counter sample cannot derive rate yet
    assert poller.record_token_counter(100, now_mono=10.0) is None
    # 20 tokens in 0.25s = 80.0 tok/s
    assert poller.record_token_counter(120, now_mono=10.25) == 80.0
    # Stalled for 0.5s -> brief hold
    assert poller.record_token_counter(120, now_mono=10.75) == 80.0
    # Stalled for 2.0s -> decays to None (never stuck showing stale live rate!)
    assert poller.record_token_counter(120, now_mono=12.5) is None
    # Server restart / counter reset -> resets cleanly
    assert poller.record_token_counter(5, now_mono=13.0) is None
    assert poller.record_token_counter(15, now_mono=13.2) == 50.0


def test_polystrata_real_nested_telemetry_parsing():
    poller = EngineHttpPoller()
    metrics = ParsedEngineMetrics()
    info = {"reachable": True, "streaming": False, "model_id": None, "live_tg_tps": None}
    payload = {
        "model": {"id": "qwen4-35b-a3b-xxs-64k-nvfp4", "loaded": True},
        "work": {
            "active": 1,
            "slots": [
                {
                    "slot": 0,
                    "state": "generating",
                    "prompt_tokens": 512,
                    "prompt_read": 512,
                    "generated": 64,
                    "elapsed_s": 0.9,
                    "tok_s": 71.1,
                }
            ],
        },
        "rates": {"output_tokens_server_counter": 200},
        "requests": [{"output_tokens": 128, "decode_ms": 2000, "prompt_tokens": 512, "prompt_ms": 500}],
    }
    poller._ingest_polystrata_telemetry(payload, metrics, info)
    assert info["model_id"] == "qwen4-35b-a3b-xxs-64k-nvfp4"
    assert info["streaming"] is True
    assert info["live_tg_tps"] == 71.1
    assert metrics.tg_tps == 64.0
    assert metrics.pp_tps == 1024.0


def test_supervisor_live_vs_last_tg_tps():
    poller = EngineHttpPoller()
    sup = EngineSupervisor(poller)

    async def _fake_poll(port, kind, metrics):
        return {"reachable": True, "streaming": True, "model_id": "qwen4", "live_tg_tps": 74.2}

    poller.poll_metrics = _fake_poll  # type: ignore[method-assign]
    snap1 = asyncio.run(sup.refresh_and_snapshot({"util_gpu_pct": 85, "power_w": 75}))
    assert snap1.is_generating is True
    assert snap1.live_tg_tps == 74.2
    assert snap1.tg_tps == 74.2
    assert snap1.tg_source == "live"

    # Quick Chat SSE rolling tok/s takes priority while active
    sup.begin_chat_stream()
    sup.report_live_stream_tps(82.5, tokens=12)
    snap2 = asyncio.run(sup.refresh_and_snapshot({"util_gpu_pct": 90, "power_w": 80}))
    assert snap2.live_tg_tps == 82.5
    assert snap2.tg_source == "live"

    # End stream + idle -> live_tg_tps clears to None, last_tg_tps preserves final speed!
    sup.end_chat_stream(final_tg_tps=79.8)
    sup._last_gen_active_mono = 0.0

    async def _fake_idle(port, kind, metrics):
        return {"reachable": True, "streaming": False, "model_id": "qwen4", "live_tg_tps": None}

    poller.poll_metrics = _fake_idle  # type: ignore[method-assign]
    snap3 = asyncio.run(sup.refresh_and_snapshot({"util_gpu_pct": 2, "power_w": 6}))
    assert snap3.is_generating is False
    assert snap3.live_tg_tps is None
    assert snap3.last_tg_tps == 79.8
    assert snap3.tg_tps == 79.8
    assert snap3.tg_source == "last"
