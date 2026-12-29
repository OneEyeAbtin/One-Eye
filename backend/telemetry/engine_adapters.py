"""Async HTTP telemetry pollers for PolyStrata, RustingStrata, and llama.cpp."""
from __future__ import annotations

import collections
import time
from typing import Any

import httpx

from backend.telemetry.log_parsers import ParsedEngineMetrics, parse_prometheus_llamacpp


class EngineHttpPoller:
    """Short-timeout async poller against the active inference server on 127.0.0.1:<port>."""

    def __init__(self) -> None:
        # trust_env=False prevents Windows system proxy/VPN vars from breaking 127.0.0.1 loopback!
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(0.5, connect=0.3), trust_env=False)
        self._counter_hist: collections.deque[tuple[float, int]] = collections.deque(maxlen=12)
        self._last_counter_val: int | None = None
        self._last_delta_tps: float | None = None
        self._last_delta_mono: float = 0.0

    def reset_counters(self) -> None:
        self._counter_hist.clear()
        self._last_counter_val = None
        self._last_delta_tps = None
        self._last_delta_mono = 0.0

    def record_token_counter(self, total_tokens: int, now_mono: float | None = None) -> float | None:
        """Compute rolling dTokens/dt from a monotonic server output token counter."""
        now = time.monotonic() if now_mono is None else now_mono
        if self._last_counter_val is not None and total_tokens < self._last_counter_val:
            # Server restarted / counter reset
            self._counter_hist.clear()
        self._last_counter_val = total_tokens

        if self._counter_hist and self._counter_hist[-1][1] == total_tokens:
            # No new tokens on this tick — hold previous rate briefly (1.5s) then clear
            if self._last_delta_mono > 0 and (now - self._last_delta_mono) <= 1.5:
                return self._last_delta_tps
            self._last_delta_tps = None
            return None

        self._counter_hist.append((now, total_tokens))
        # Trim samples older than 1.5s (always keep at least 2 when advancing)
        while len(self._counter_hist) > 2 and (now - self._counter_hist[0][0]) > 1.5:
            self._counter_hist.popleft()

        if len(self._counter_hist) >= 2:
            t0, c0 = self._counter_hist[0]
            t1, c1 = self._counter_hist[-1]
            dt = t1 - t0
            dc = c1 - c0
            if dt >= 0.05 and dc > 0:
                rate = round(float(dc) / dt, 1)
                if 0.1 <= rate <= 2000.0:
                    self._last_delta_tps = rate
                    self._last_delta_mono = now
                    return rate
        return self._last_delta_tps if (now - self._last_delta_mono) <= 1.5 else None

    async def close(self) -> None:
        await self._client.aclose()

    async def probe_alive(self, port: int) -> tuple[bool, str | None, str | None]:
        """Return (is_alive, detected_kind, active_model_id)."""
        base = f"http://127.0.0.1:{port}"
        try:
            r = await self._client.get(f"{base}/v1/status")
            if r.status_code == 200:
                data = r.json()
                model_id = data.get("model") or data.get("model_name") or data.get("active_model")
                return True, "polystrata-18", str(model_id) if model_id else None
        except Exception:
            pass
        try:
            r = await self._client.get(f"{base}/v1/models")
            if r.status_code == 200:
                data = r.json()
                items = data.get("data") or []
                model_id = items[0].get("id") if items and isinstance(items[0], dict) else None
                return True, None, str(model_id) if model_id else None
        except Exception:
            pass
        try:
            r = await self._client.get(f"{base}/health")
            if r.status_code in (200, 503):
                return r.status_code == 200, None, None
        except Exception:
            pass
        return False, None, None

    async def poll_metrics(
        self, port: int, engine_kind: str | None, metrics: ParsedEngineMetrics
    ) -> dict[str, Any]:
        """Poll engine-specific endpoints and update metrics in-place. Returns metadata dict."""
        base = f"http://127.0.0.1:{port}"
        info: dict[str, Any] = {
            "reachable": False,
            "streaming": False,
            "model_id": None,
            "live_tg_tps": None,
        }

        if engine_kind in ("polystrata-18", "polystrata-hotswap", None):
            try:
                r = await self._client.get(f"{base}/v1/telemetry")
                if r.status_code == 200:
                    info["reachable"] = True
                    snap = r.json()
                    if isinstance(snap, dict):
                        self._ingest_polystrata_telemetry(snap, metrics, info)
            except Exception:
                pass
            try:
                r = await self._client.get(f"{base}/v1/status")
                if r.status_code == 200:
                    info["reachable"] = True
                    st = r.json()
                    if isinstance(st, dict):
                        if st.get("model"):
                            info["model_id"] = str(st["model"])
                        if st.get("busy") or st.get("generating") or st.get("state") == "generating":
                            info["streaming"] = True
            except Exception:
                pass
            try:
                r = await self._client.get(f"{base}/slots")
                if r.status_code == 200:
                    slots = r.json()
                    if isinstance(slots, list):
                        if any(s.get("is_processing") or s.get("state") == 1 for s in slots if isinstance(s, dict)):
                            info["streaming"] = True
            except Exception:
                pass

        if engine_kind == "llamacpp" or not info["reachable"]:
            try:
                r = await self._client.get(f"{base}/metrics", headers={"Accept": "text/plain"})
                if r.status_code == 200 and "llamacpp:" in r.text:
                    info["reachable"] = True
                    prom = parse_prometheus_llamacpp(r.text)
                    if "llamacpp:prompt_tokens_seconds" in prom and prom["llamacpp:prompt_tokens_seconds"] > 0:
                        metrics.pp_tps = round(prom["llamacpp:prompt_tokens_seconds"], 2)
                    if "llamacpp:predicted_tokens_seconds" in prom and prom["llamacpp:predicted_tokens_seconds"] > 0:
                        metrics.tg_tps = round(prom["llamacpp:predicted_tokens_seconds"], 2)
                    if "llamacpp:tokens_predicted_total" in prom:
                        dtps = self.record_token_counter(int(prom["llamacpp:tokens_predicted_total"]))
                        if dtps is not None:
                            info["live_tg_tps"] = dtps
                            info["streaming"] = True
                    if "llamacpp:kv_cache_usage_ratio" in prom:
                        metrics.extra["kv_fill_pct"] = round(prom["llamacpp:kv_cache_usage_ratio"] * 100.0, 1)
                    if prom.get("llamacpp:requests_processing", 0) > 0:
                        info["streaming"] = True
            except Exception:
                pass

        if engine_kind == "rustingstrata-cuda13" or not info["reachable"]:
            try:
                r = await self._client.get(f"{base}/v1/models")
                if r.status_code == 200:
                    info["reachable"] = True
                    data = r.json()
                    items = data.get("data") or []
                    if items and isinstance(items[0], dict) and items[0].get("id"):
                        info["model_id"] = str(items[0]["id"])
            except Exception:
                pass

        return info

    def _ingest_polystrata_telemetry(
        self, snap: dict[str, Any], metrics: ParsedEngineMetrics, info: dict[str, Any]
    ) -> None:
        # 1. Model ID (real nested schema: {"model": {"id": "..."}} + legacy flat fallback)
        mdl = snap.get("model")
        if isinstance(mdl, dict) and mdl.get("id"):
            info["model_id"] = str(mdl["id"])
        else:
            for key in ("model", "model_name", "active_model"):
                if isinstance(snap.get(key), str) and snap[key]:
                    info["model_id"] = str(snap[key])
                    break

        # 2. Live slot activity & real per-slot tok_s (PolyStrata /v1/telemetry contract)
        work = snap.get("work") if isinstance(snap.get("work"), dict) else {}
        slots = work.get("slots") if isinstance(work.get("slots"), list) else []
        slot_tps_sum = 0.0
        slot_tps_count = 0
        active_slot = False
        for s in slots:
            if not isinstance(s, dict):
                continue
            st = str(s.get("state") or "").lower()
            if st in ("generating", "decoding", "reading", "prefill", "processing"):
                active_slot = True
            if st in ("generating", "decoding") and isinstance(s.get("tok_s"), (int, float)) and s["tok_s"] > 0:
                slot_tps_sum += float(s["tok_s"])
                slot_tps_count += 1
        if active_slot or (isinstance(work.get("active"), (int, float)) and work["active"] > 0):
            info["streaming"] = True
        if slot_tps_count > 0:
            info["live_tg_tps"] = round(slot_tps_sum, 1)

        # 3. Monotonic server output token counter -> real rolling dTokens/dt for pi/OpenCode/external
        rates = snap.get("rates") if isinstance(snap.get("rates"), dict) else {}
        out_ctr = rates.get("output_tokens_server_counter")
        if isinstance(out_ctr, (int, float)) and not isinstance(out_ctr, bool) and out_ctr >= 0:
            delta_tps = self.record_token_counter(int(out_ctr))
            if delta_tps is not None:
                info["streaming"] = True
                if info["live_tg_tps"] is None:
                    info["live_tg_tps"] = delta_tps

        # 4. Recent finished request timings -> accurate last_tg_tps & pp_tps
        reqs = snap.get("requests") if isinstance(snap.get("requests"), list) else []
        if reqs and isinstance(reqs[-1], dict):
            last = reqs[-1]
            out_tok = last.get("output_tokens")
            dec_ms = last.get("decode_ms")
            if isinstance(out_tok, (int, float)) and out_tok >= 2 and isinstance(dec_ms, (int, float)) and dec_ms > 0:
                metrics.tg_tps = round(float(out_tok) / (float(dec_ms) / 1000.0), 1)
            pp_tok = last.get("prompt_tokens")
            pp_ms = last.get("prompt_ms")
            if isinstance(pp_tok, (int, float)) and pp_tok > 0 and isinstance(pp_ms, (int, float)) and pp_ms > 0:
                metrics.pp_tps = round(float(pp_tok) / (float(pp_ms) / 1000.0), 1)

        # 5. Legacy flat fallback fields (only if still unset)
        if snap.get("generating") or snap.get("busy") or snap.get("active_requests", 0) > 0:
            info["streaming"] = True
        perf = snap.get("perf") if isinstance(snap.get("perf"), dict) else snap
        for src, dst in (
            ("pp_tps", "pp_tps"),
            ("prompt_tps", "pp_tps"),
            ("tg_tps", "tg_tps"),
            ("decode_tps", "tg_tps"),
            ("gen_tps", "tg_tps"),
            ("vram_expert_hit_pct", "vram_expert_hit_pct"),
            ("expert_hit_pct", "vram_expert_hit_pct"),
            ("cpu_ms_per_tok", "cpu_ms_per_tok"),
            ("mtp_accept_pct", "mtp_accept_pct"),
        ):
            val = perf.get(src)
            if isinstance(val, (int, float)) and val > 0:
                setattr(metrics, dst, round(float(val), 2))
        kv = snap.get("kv") if isinstance(snap.get("kv"), dict) else {}
        if isinstance(kv.get("fill_pct"), (int, float)):
            metrics.extra["kv_fill_pct"] = round(float(kv["fill_pct"]), 1)
        elif isinstance(snap.get("kv_fill_pct"), (int, float)):
            metrics.extra["kv_fill_pct"] = round(float(snap["kv_fill_pct"]), 1)
        if isinstance(kv.get("mode"), str):
            metrics.kv_mode = kv["mode"]

    async def fetch_expert_heat(self, port: int) -> tuple[int, dict[str, Any] | None]:
        try:
            r = await self._client.get(f"http://127.0.0.1:{port}/api/expert-heat", timeout=1.5)
            return r.status_code, r.json()
        except Exception:
            return 0, None

    async def post_control(self, port: int, path: str, payload: dict[str, Any] | None = None) -> tuple[int, Any]:
        """Server-side JSON POST satisfying PolyStrata serve.server._own_page() (no foreign Origin)."""
        try:
            r = await self._client.post(
                f"http://127.0.0.1:{port}{path}",
                json=payload if payload is not None else {},
                headers={"Content-Type": "application/json"},
                timeout=30.0,
            )
            try:
                body = r.json()
            except Exception:
                body = r.text
            return r.status_code, body
        except Exception as exc:
            return 0, str(exc)
