"""Tests for PolyStrata poly.18, RustingStrata CUDA 13, and llama.cpp log parsers."""
from backend.telemetry.log_parsers import (
    ParsedEngineMetrics,
    apply_log_line,
    apply_rustingstrata_usage_jsonl,
    parse_prometheus_llamacpp,
)


def test_polystrata_serve_and_pressure():
    m = ParsedEngineMetrics()
    apply_log_line(m, "strata-poly: loaded in 9.3 s; 3996 of 10496 routed experts in VRAM (4.3 GiB), 8 CPU threads")
    assert m.vram_experts_cached == 3996
    assert m.vram_experts_total == 10496

    apply_log_line(m, "strata-poly: VRAM pressure guard: dxgi=6854/6857 MiB cuda_free=3 MiB -> arena=4272 MiB vpool=0 MiB released=126 MiB")
    assert m.engine_vram_mib == 6854
    assert m.dxgi_budget_log_mib == 6857
    assert m.engine_vram_source == "polystrata_log_dxgi"
    assert m.pressure_events == 1

    apply_log_line(m, "strata-poly: the expert cache 3996 -> 3898 experts (4.17 GiB) for the VRAM free now")
    assert m.vram_experts_cached == 3898

    apply_log_line(m, "strata serve: prompt 45 tokens = 0 reused + 45 read in 1967 ms (22.9 tok/s), 128 generated in 2727 ms (46.9 tok/s), drafts accepted 74 of 113")
    assert m.pp_tps == 22.9
    assert m.tg_tps == 46.9
    assert m.reused_tokens == 0
    assert m.read_tokens == 45
    assert m.mtp_accepted == 74
    assert m.mtp_total == 113
    assert m.mtp_accept_pct == 65.5


def test_polystrata_cli_summary():
    m = ParsedEngineMetrics()
    apply_log_line(m, "prompt 4096 tokens 1002.5 tok/s, generated 256 tokens 79.05 tok/s (length); experts from VRAM 75.8%, CPU experts 0.3 ms/token, router wait 0.4 ms/token, 1299 experts swapped into VRAM, 0 experts uploaded ahead for 0 uses, 0 left out, 157 of 199 guessed tokens right")
    assert m.pp_tps == 1002.5
    assert m.tg_tps == 79.05
    assert m.mtp_accepted == 157
    assert m.mtp_total == 199


def test_rustingstrata_logs_and_jsonl():
    m = ParsedEngineMetrics()
    apply_log_line(m, "[21:26:17] cuda device 0: NVIDIA GeForce RTX 4060 Laptop GPU, sm_89")
    assert "CUDA 13" in (m.backend_label or "")
    apply_log_line(m, "[21:28:58] MTP drafts accepted 45/67 (67.2%)")
    assert m.mtp_accept_pct == 67.2
    apply_log_line(m, "[21:28:58] expert hit rate 73.1% (9882 misses), cache swaps 1550")
    assert m.vram_expert_hit_pct == 73.1
    assert m.experts_swapped == 1550
    apply_rustingstrata_usage_jsonl(m, '{"prompt_tokens": 512, "prefill_ms": 500, "completion_tokens": 128, "decode_ms": 2000}')
    assert m.pp_tps == 1024.0
    assert m.tg_tps == 64.0


def test_llamacpp_and_prometheus():
    m = ParsedEngineMetrics()
    apply_log_line(m, "0.35.916.591 I slot print_timing: id  0 | task 0 | prompt eval time =   10502.78 ms /  4278 tokens (    2.46 ms per token,   407.32 tokens per second)")
    apply_log_line(m, "0.35.916.599 I slot print_timing: id  0 | task 0 |        eval time =    9293.88 ms /   256 tokens (   36.45 ms per token,    27.44 tokens per second)")
    apply_log_line(m, "0.35.916.607 I slot print_timing: id  0 | task 0 | draft acceptance = 0.98198 (  109 accepted /   111 generated), mean len =  1.98")
    assert m.pp_tps == 407.32
    assert m.tg_tps == 27.44
    assert m.mtp_accepted == 109

    prom = parse_prometheus_llamacpp(
        "# HELP x\nllamacpp:prompt_tokens_seconds 512.5\nllamacpp:predicted_tokens_seconds 31.2\nllamacpp:kv_cache_usage_ratio 0.42\n"
    )
    assert prom["llamacpp:prompt_tokens_seconds"] == 512.5
    assert prom["llamacpp:predicted_tokens_seconds"] == 31.2
    assert prom["llamacpp:kv_cache_usage_ratio"] == 0.42
