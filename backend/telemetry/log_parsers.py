"""Verified regex parsers for PolyStrata poly.18, RustingStrata CUDA 13, and llama.cpp logs."""
from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass, field

ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


def strip_ansi(text: str) -> str:
    return ANSI_RE.sub("", text)


# --- PolyStrata v0.2.20-poly.18 ---
RE_POLY_SERVE_TURN = re.compile(
    r"strata serve:\s+prompt\s+(\d+)\s+tokens\s*=\s*(\d+)\s+reused\s*\+\s*(\d+)\s+read\s+in\s+(\d+)\s+ms\s*\(([\d.]+)\s+tok/s\),\s*"
    r"(\d+)\s+generated\s+in\s+(\d+)\s+ms\s*\(([\d.]+)\s+tok/s\)(?:,\s*drafts\s+accepted\s+(\d+)\s+of\s+(\d+))?"
)
RE_POLY_CACHE_RESIZE = re.compile(
    r"the expert cache\s+(\d+)\s*->\s*(\d+)\s+experts\s*\(([\d.]+)\s+GiB\)"
)
RE_POLY_LOADED = re.compile(
    r"loaded in\s+([\d.]+)\s*s;\s*(\d+)\s+of\s+(\d+)\s+routed experts in VRAM\s*\(([\d.]+)\s+GiB\)"
)
RE_POLY_PRESSURE = re.compile(
    r"VRAM pressure guard:\s*dxgi=(\d+)/(\d+)\s*MiB\s+cuda_free=(\d+)\s*MiB\s*->\s*arena=(\d+)\s*MiB\s+vpool=(\d+)\s*MiB\s+released=(\d+)\s*MiB"
)
RE_POLY_READY = re.compile(r"ready for requests\s*\(context\s+(\d+)\)")
RE_POLY_KV_NVFP4 = re.compile(r"nvfp4 KV cache", re.IGNORECASE)
RE_POLY_BASINKV = re.compile(r"BasinKV", re.IGNORECASE)
RE_POLY_CLI_SUMMARY = re.compile(
    r"prompt\s+(\d+)\s+tokens\s+([\d.]+)\s+tok/s,\s*generated\s+(\d+)\s+tokens\s+([\d.]+)\s+tok/s.*?"
    r"experts from VRAM\s+([\d.]+)%,\s*CPU experts\s+([\d.]+)\s+ms/token,\s*router wait\s+([\d.]+)\s+ms/token,\s*"
    r"(\d+)\s+experts swapped"
)
RE_POLY_GUESSED = re.compile(r"(\d+)\s+of\s+(\d+)\s+guessed tokens right")
RE_POLY_DECODE_ONLY = re.compile(
    r"decode-only:\s+experts from VRAM\s+([\d.]+)%\s*\((\d+)/(\d+)\),\s*CPU experts\s+([\d.]+)\s+ms/gen-token,\s*"
    r"router wait\s+([\d.]+)\s+ms/gen-token,\s*(\d+)\s+experts swapped"
)
RE_POLY_RAM_WARN = re.compile(r"RAM pressure|low RAM|paging", re.IGNORECASE)

# --- RustingStrata v1.8.9 ---
RE_RS_CUDA = re.compile(r"cuda device \d+:\s*(.+)")
RE_RS_VULKAN = re.compile(r"vulkan", re.IGNORECASE)
RE_RS_MTP = re.compile(r"MTP drafts accepted\s+(\d+)/(\d+)\s*\(([\d.]+)%\)")
RE_RS_EXPERT_HIT = re.compile(r"expert hit rate\s+([\d.]+)%\s*\((\d+)\s+misses\),\s*cache swaps\s+(\d+)")
RE_RS_BENCH_PP_TG = re.compile(
    r"pp\s+(\d+):\s+prefill\s+([\d.]+)\s*(?:\([^)]+\)\s*)?tok/s\s*\|\s*tg\s+(\d+):\s+decode\s+([\d.]+)"
)
RE_RS_READY = re.compile(r"listening on|serving on|http://127\.0\.0\.1:", re.IGNORECASE)

# --- llama.cpp ---
RE_LLAMA_PROMPT_EVAL = re.compile(r"prompt eval time\s*=\s*[\d.]+\s*ms\s*/\s*(\d+)\s*tokens.*?([\d.]+)\s*tokens per second")
RE_LLAMA_EVAL = re.compile(r"(?<!prompt )eval time\s*=\s*[\d.]+\s*ms\s*/\s*(\d+)\s*tokens.*?([\d.]+)\s*tokens per second")
RE_LLAMA_DRAFT = re.compile(r"draft acceptance\s*=\s*([\d.]+)\s*\(\s*(\d+)\s*accepted\s*/\s*(\d+)\s*generated\)")
RE_LLAMA_READY = re.compile(r"listening on http://|server_run_i:\s*model loaded", re.IGNORECASE)


@dataclass
class ParsedEngineMetrics:
    ready_seen: bool = False
    engine_vram_mib: int | None = None
    engine_vram_source: str | None = None
    dxgi_budget_log_mib: int | None = None
    pp_tps: float | None = None
    tg_tps: float | None = None
    reused_tokens: int | None = None
    read_tokens: int | None = None
    vram_experts_cached: int | None = None
    vram_experts_total: int | None = None
    vram_expert_hit_pct: float | None = None
    cpu_ms_per_tok: float | None = None
    router_wait_ms: float | None = None
    experts_swapped: int | None = None
    mtp_accept_pct: float | None = None
    mtp_accepted: int | None = None
    mtp_total: int | None = None
    kv_mode: str | None = None
    pressure_events: int = 0
    ram_warnings: int = 0
    backend_label: str | None = None
    last_error: str | None = None
    last_activity_mono: float = 0.0
    extra: dict = field(default_factory=dict)

    def reset(self) -> None:
        fresh = ParsedEngineMetrics()
        for k, v in fresh.__dict__.items():
            setattr(self, k, v)


def apply_log_line(metrics: ParsedEngineMetrics, raw_line: str) -> None:
    """Update ParsedEngineMetrics in-place from one engine stdout/stderr/log line."""
    line = strip_ansi(raw_line).strip()
    if not line:
        return

    # --- PolyStrata ---
    if m := RE_POLY_SERVE_TURN.search(line):
        metrics.reused_tokens = int(m.group(2))
        metrics.read_tokens = int(m.group(3))
        metrics.pp_tps = float(m.group(5))
        metrics.tg_tps = float(m.group(8))
        metrics.last_activity_mono = time.monotonic()
        if m.group(9) is not None and m.group(10) is not None:
            acc, tot = int(m.group(9)), int(m.group(10))
            metrics.mtp_accepted = acc
            metrics.mtp_total = tot
            metrics.mtp_accept_pct = round(100.0 * acc / tot, 1) if tot > 0 else 0.0
        return

    if m := RE_POLY_PRESSURE.search(line):
        metrics.engine_vram_mib = int(m.group(1))
        metrics.dxgi_budget_log_mib = int(m.group(2))
        metrics.engine_vram_source = "polystrata_log_dxgi"
        metrics.pressure_events += 1
        return

    if m := RE_POLY_CACHE_RESIZE.search(line):
        metrics.vram_experts_cached = int(m.group(2))
        return

    if m := RE_POLY_LOADED.search(line):
        metrics.vram_experts_cached = int(m.group(2))
        metrics.vram_experts_total = int(m.group(3))
        metrics.backend_label = "PolyStrata CUDA 13"
        return

    if RE_POLY_READY.search(line):
        metrics.ready_seen = True
        return

    if RE_POLY_KV_NVFP4.search(line):
        metrics.kv_mode = "nvfp4"
    elif RE_POLY_BASINKV.search(line) and metrics.kv_mode is None:
        metrics.kv_mode = "basinkv"

    if m := RE_POLY_DECODE_ONLY.search(line):
        metrics.vram_expert_hit_pct = float(m.group(1))
        metrics.cpu_ms_per_tok = float(m.group(4))
        metrics.router_wait_ms = float(m.group(5))
        metrics.experts_swapped = int(m.group(6))
        metrics.last_activity_mono = time.monotonic()
        return

    if m := RE_POLY_CLI_SUMMARY.search(line):
        metrics.pp_tps = float(m.group(2))
        metrics.tg_tps = float(m.group(4))
        metrics.vram_expert_hit_pct = float(m.group(5))
        metrics.cpu_ms_per_tok = float(m.group(6))
        metrics.router_wait_ms = float(m.group(7))
        metrics.experts_swapped = int(m.group(8))
        metrics.last_activity_mono = time.monotonic()
        if gm := RE_POLY_GUESSED.search(line):
            acc, tot = int(gm.group(1)), int(gm.group(2))
            metrics.mtp_accepted = acc
            metrics.mtp_total = tot
            metrics.mtp_accept_pct = round(100.0 * acc / tot, 1) if tot > 0 else 0.0
        return

    if RE_POLY_RAM_WARN.search(line) and "no ram pressure" not in line.lower():
        if "ram warning" in line.lower() or "ram pressure" in line.lower():
            metrics.ram_warnings += 1

    # --- RustingStrata ---
    if m := RE_RS_CUDA.search(line):
        metrics.backend_label = f"CUDA 13 ({m.group(1).strip()})"
        return
    if RE_RS_VULKAN.search(line) and "cuda" not in (metrics.backend_label or "").lower():
        metrics.backend_label = "Vulkan FALLBACK"
    if m := RE_RS_MTP.search(line):
        metrics.mtp_accepted = int(m.group(1))
        metrics.mtp_total = int(m.group(2))
        metrics.mtp_accept_pct = float(m.group(3))
        return
    if m := RE_RS_EXPERT_HIT.search(line):
        metrics.vram_expert_hit_pct = float(m.group(1))
        metrics.experts_swapped = int(m.group(3))
        return
    if m := RE_RS_BENCH_PP_TG.search(line):
        metrics.pp_tps = float(m.group(2))
        metrics.tg_tps = float(m.group(4))
        return
    if RE_RS_READY.search(line):
        metrics.ready_seen = True

    # --- llama.cpp ---
    if m := RE_LLAMA_PROMPT_EVAL.search(line):
        metrics.read_tokens = int(m.group(1))
        metrics.pp_tps = float(m.group(2))
        return
    if m := RE_LLAMA_EVAL.search(line):
        metrics.tg_tps = float(m.group(2))
        return
    if m := RE_LLAMA_DRAFT.search(line):
        metrics.mtp_accept_pct = round(float(m.group(1)) * 100.0, 1)
        metrics.mtp_accepted = int(m.group(2))
        metrics.mtp_total = int(m.group(3))
        return
    if RE_LLAMA_READY.search(line):
        metrics.ready_seen = True


def apply_rustingstrata_usage_jsonl(metrics: ParsedEngineMetrics, json_line: str) -> None:
    """Parse one structured JSONL line from RustingStrata's --usage-log file."""
    try:
        obj = json.loads(json_line)
    except Exception:
        return
    if not isinstance(obj, dict):
        return
    for k in ("pp_tps", "prompt_tok_per_s", "prefill_tps"):
        if isinstance(obj.get(k), (int, float)):
            metrics.pp_tps = round(float(obj[k]), 2)
            break
    for k in ("tg_tps", "decode_tok_per_s", "gen_tps"):
        if isinstance(obj.get(k), (int, float)):
            metrics.tg_tps = round(float(obj[k]), 2)
            break
    if isinstance(obj.get("prompt_tokens"), int):
        metrics.read_tokens = obj["prompt_tokens"]
        metrics.last_activity_mono = time.monotonic()
    if isinstance(obj.get("expert_hit_pct"), (int, float)):
        metrics.vram_expert_hit_pct = round(float(obj["expert_hit_pct"]), 1)
    if isinstance(obj.get("mtp_accept_pct"), (int, float)):
        metrics.mtp_accept_pct = round(float(obj["mtp_accept_pct"]), 1)
    # Derive tok/s from ms timings if present
    if metrics.tg_tps is None:
        gen_tok = obj.get("completion_tokens") or obj.get("generated_tokens")
        gen_ms = obj.get("decode_ms") or obj.get("eval_ms")
        if isinstance(gen_tok, (int, float)) and isinstance(gen_ms, (int, float)) and gen_ms > 0:
            metrics.tg_tps = round(float(gen_tok) / (float(gen_ms) / 1000.0), 2)
    if metrics.pp_tps is None:
        pp_tok = obj.get("prompt_tokens")
        pp_ms = obj.get("prefill_ms") or obj.get("prompt_eval_ms")
        if isinstance(pp_tok, (int, float)) and isinstance(pp_ms, (int, float)) and pp_ms > 0:
            metrics.pp_tps = round(float(pp_tok) / (float(pp_ms) / 1000.0), 2)


def parse_prometheus_llamacpp(text: str) -> dict[str, float]:
    """Parse key llamacpp:* gauges from Prometheus /metrics output."""
    out: dict[str, float] = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) < 2:
            continue
        name = parts[0].split("{")[0]
        if name in (
            "llamacpp:prompt_tokens_seconds",
            "llamacpp:predicted_tokens_seconds",
            "llamacpp:kv_cache_usage_ratio",
            "llamacpp:requests_processing",
            "llamacpp:tokens_predicted_total",
        ):
            try:
                out[name] = float(parts[-1])
            except ValueError:
                pass
    return out
