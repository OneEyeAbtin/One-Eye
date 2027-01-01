"""Real streaming SSE chat proxy (multi-turn, Vision, ONE-EYE persona, inline <think> parser, live rolling tok/s) and 2-shot benchmark runner."""
from __future__ import annotations

import collections
import json
import time
from collections.abc import AsyncIterator
from typing import Any

import httpx

from backend.schemas import BenchShotRequest, ChatStreamRequest
from backend.services.web_search import fetch_hf_models, fetch_page_text, search_web

DEFAULT_BENCH_PROMPT = (
    "Write a concise, correct Python function `lru_cache_stats(items)` that counts unique items "
    "and returns a sorted list of `(item, count)` tuples in descending frequency order. "
    "Include a 1-line complexity note."
)

_THINKING_PROFILES: dict[str, dict[str, Any]] = {
    "off": {
        "reasoning_effort": "none",
        "chat_template_kwargs": {"enable_thinking": False},
        "min_max_tokens": 2048,
        "system_note": None,
    },
    "low": {
        "reasoning_effort": "low",
        "chat_template_kwargs": {"enable_thinking": True},
        "min_max_tokens": 3072,
        "system_note": None,
    },
    "medium": {
        "reasoning_effort": "medium",
        "chat_template_kwargs": {"enable_thinking": True},
        "min_max_tokens": 4096,
        "system_note": None,
    },
    "high": {
        "reasoning_effort": "high",
        "chat_template_kwargs": {"enable_thinking": True, "reasoning_effort": "high"},
        "min_max_tokens": 12288,
        "system_note": (
            "[Thinking Effort: HIGH] Think deeply step-by-step, check edge cases, "
            "and verify logic carefully before giving your final answer."
        ),
    },
    "xhigh": {
        "reasoning_effort": "xhigh",
        "chat_template_kwargs": {"enable_thinking": True, "reasoning_effort": "xhigh"},
        "min_max_tokens": 24576,
        "system_note": (
            "[Thinking Effort: XHIGH] Use maximum reasoning depth: decompose the problem thoroughly, "
            "test alternative hypotheses, verify all details, and double-check your final answer."
        ),
    },
}


def _resolve_thinking_config(effort: str | None, requested_max_tokens: int) -> dict[str, Any]:
    """Normalize thinking level (off/low/medium/high/xhigh) into OpenAI/Qwen payload kwargs + token budget."""
    raw = (effort or "").strip().lower()
    if raw in ("none", "disabled", "false", "0"):
        raw = "off"
    elif raw in ("med", "normal", "default"):
        raw = "medium"
    elif raw in ("max", "extra_high", "extra-high", "ultra"):
        raw = "xhigh"
    if raw not in _THINKING_PROFILES:
        return {
            "level": None,
            "reasoning_effort": effort,
            "chat_template_kwargs": None,
            "max_tokens": max(128, int(requested_max_tokens or 512)),
            "system_note": None,
        }
    prof = _THINKING_PROFILES[raw]
    return {
        "level": raw,
        "reasoning_effort": prof["reasoning_effort"],
        "chat_template_kwargs": dict(prof["chat_template_kwargs"]),
        "max_tokens": max(int(requested_max_tokens or 512), int(prof["min_max_tokens"])),
        "system_note": prof["system_note"],
    }


def _build_runtime_context_suffix(active_tool_names: list[str] | None = None) -> str:
    """Dynamic live date + exact active tools appendix injected into every non-neutral prompt mode."""
    from datetime import date
    today = date.today()
    iso = today.isoformat()
    pretty = today.strftime("%B %d, %Y")
    mon_yr = today.strftime("%B %Y")
    parts = [f"Today's date is {iso} ({pretty})."]
    if active_tool_names:
        listed = ", ".join(f"`{n}`" for n in active_tool_names)
        parts.append(
            f"You have live access to these tools ONLY on this turn: {listed}. "
            "Use them proactively via native tool calls when relevant—never claim you lack a tool listed here, "
            "and never invoke or print tool calls for tools not listed here. Keep tool calls concise (1–2 focused calls)."
        )
        if "web_search" in active_tool_names or "hf_models" in active_tool_names:
            parts.append(
                f"Whenever the user asks about 'latest', 'newest', 'best right now', or current news, "
                f"ALWAYS search using {today.year} / {mon_yr} and ground your answer ONLY in the fresh tool results "
                "(never cite outdated 2025 models as 'latest')."
            )
    else:
        parts.append(
            "No external tools are enabled on this turn—answer directly in plain natural language "
            "and NEVER emit `<tool_call>` tags."
        )
    return "\n\n[Live Runtime Context]\n" + " ".join(parts)


def _build_one_eye_system_prompt(active_tool_names: list[str] | None = None, prompt_id: str = "one-eye") -> str:
    """Load the chosen prompt file from Prompt Vault and append dynamic date + active tool list."""
    from backend.services.prompts_mgr import get_prompt_text
    base = get_prompt_text(prompt_id)
    if not base:
        base = (
            "You are ONE-EYE, a sharp, loyal, precision local AI core running directly on the user's PC. "
            "Keep spoken replies concise, crisp, natural, and free of filler or markdown clutter unless code/lists are genuinely requested. "
            "Be direct, calm, and intensely capable."
        )
    return base + _build_runtime_context_suffix(active_tool_names)


ONE_EYE_SYSTEM_PROMPT = _build_one_eye_system_prompt(prompt_id="opus-hybrid")


class _ToolCallTagSplitter:
    """Streaming splitter that intercepts inline <tool_call>...</tool_call> blocks so raw XML never leaks into text/TTS."""

    _OPEN = "<tool_call>"
    _CLOSE = "</tool_call>"

    def __init__(self) -> None:
        self._in_tc = False
        self._buf = ""

    def feed(self, text: str) -> list[tuple[str, str]]:
        """Return list of (kind, chunk) where kind is 'text' or 'tool_call_raw'."""
        if not text:
            return []
        self._buf += text
        out: list[tuple[str, str]] = []
        while self._buf:
            tag = self._CLOSE if self._in_tc else self._OPEN
            idx = self._buf.find(tag)
            if idx != -1:
                if idx > 0:
                    out.append(("tool_call_raw" if self._in_tc else "text", self._buf[:idx]))
                self._buf = self._buf[idx + len(tag) :]
                self._in_tc = not self._in_tc
                continue
            hold = 0
            max_check = min(len(tag) - 1, len(self._buf))
            for k in range(max_check, 0, -1):
                if tag.startswith(self._buf[-k:]):
                    hold = k
                    break
            emit_len = len(self._buf) - hold
            if emit_len > 0:
                if not self._in_tc:
                    out.append(("text", self._buf[:emit_len]))
                    self._buf = self._buf[emit_len:]
                else:
                    # Wait until </tool_call> arrives so we get the full payload
                    break
            else:
                break
        return out

    def flush(self) -> list[tuple[str, str]]:
        if not self._buf:
            return []
        item = ("tool_call_raw" if self._in_tc else "text", self._buf)
        self._buf = ""
        self._in_tc = False
        return [item]


def _parse_raw_tool_call(raw: str) -> tuple[str, dict[str, Any]] | None:
    """Parse either Qwen XML <function=NAME><parameter=K>V</parameter></function> or JSON {"name":...,"arguments":...}."""
    import re
    s = (raw or "").strip()
    if not s:
        return None
    # Format 1: JSON object
    if s.startswith("{"):
        try:
            obj = json.loads(s)
            if isinstance(obj, dict) and obj.get("name"):
                args = obj.get("arguments") or obj.get("args") or {}
                if isinstance(args, str):
                    try:
                        args = json.loads(args)
                    except Exception:
                        args = {}
                if not isinstance(args, dict):
                    args = {}
                return str(obj["name"]).strip(), args
        except Exception:
            pass
    # Format 2: Qwen XML <function=NAME>...</function>
    m_fn = re.search(r"<function\s*=\s*([A-Za-z0-9_.-]+)\s*>(.*?)</function>", s, re.DOTALL | re.IGNORECASE)
    if not m_fn:
        m_fn = re.search(r"<function\s*=\s*([A-Za-z0-9_.-]+)\s*/?>", s, re.IGNORECASE)
        if not m_fn:
            return None
        return m_fn.group(1).strip(), {}
    fn_name = m_fn.group(1).strip()
    body = m_fn.group(2) or ""
    args: dict[str, Any] = {}
    for mp in re.finditer(r"<parameter\s*=\s*([A-Za-z0-9_.-]+)\s*>(.*?)</parameter>", body, re.DOTALL | re.IGNORECASE):
        key = mp.group(1).strip()
        val_raw = mp.group(2).strip()
        try:
            args[key] = json.loads(val_raw)
        except Exception:
            args[key] = val_raw
    return fn_name, args

MAX_TOOL_ROUNDS = 4

AGENT_OPENAI_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "web_search",
            "description": "Search the live web using DuckDuckGo and return titles, URLs, and snippets. Always craft a specific, standalone search query (never raw follow-ups like 'do it').",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Specific web search query."},
                    "max_results": {"type": "integer", "description": "Number of results (1-10, default 5)."},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "fetch_url",
            "description": "Fetch a public http(s) URL (SSRF-safe). Returns readable text for web pages or pretty JSON for APIs (Hugging Face API, GitHub API, etc.).",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": {"type": "string", "description": "Public http:// or https:// URL to fetch."},
                    "max_chars": {"type": "integer", "description": "Max characters to return (500-16000, default 8000)."},
                },
                "required": ["url"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "hf_models",
            "description": "Query the live Hugging Face models API directly for newest, trending, or most-downloaded models with IDs, downloads, likes, tags, and lastModified timestamps.",
            "parameters": {
                "type": "object",
                "properties": {
                    "sort": {
                        "type": "string",
                        "enum": ["newest", "trending", "downloads"],
                        "description": "Ranking order (default 'newest').",
                    },
                    "search": {"type": "string", "description": "Optional model search filter (e.g. 'qwen', 'gguf', 'vision')."},
                    "limit": {"type": "integer", "description": "Number of models to return (1-25, default 10)."},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "system_telemetry",
            "description": "Read live local PC telemetry: RTX 4060 VRAM/utilization/temp/power, DDR5 RAM, C:/D:/E: disk free space, and the currently loaded local LLM engine.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
]


def _collect_system_telemetry(supervisor=None, app_state=None) -> dict[str, Any]:
    """Snapshot live hardware & engine telemetry cleanly for the system_telemetry tool."""
    out: dict[str, Any] = {"ok": True}
    try:
        collector = getattr(app_state, "collector", None) if app_state is not None else None
        latest = getattr(collector, "last_snapshot", None) if collector is not None else None
        if latest is not None:
            data = latest.model_dump() if hasattr(latest, "model_dump") else dict(latest)
            gpu = data.get("gpu") or {}
            host = data.get("host") or {}
            eng = data.get("engine") or {}
            out["gpu"] = {
                "name": gpu.get("name"),
                "vram_used_mib": gpu.get("vram_phys_used_mib"),
                "vram_total_mib": gpu.get("vram_phys_total_mib"),
                "vram_free_mib": gpu.get("vram_phys_free_mib"),
                "dxgi_budget_mib": gpu.get("dxgi_budget_mib"),
                "util_pct": gpu.get("util_gpu_pct"),
                "temp_c": gpu.get("temp_c"),
                "power_w": gpu.get("power_w"),
            }
            out["ram"] = {
                "used_gb": host.get("ram_used_gb"),
                "total_gb": host.get("ram_total_gb"),
                "avail_gb": host.get("ram_avail_gb"),
            }
            out["disks"] = host.get("disks") or []
            out["engine"] = {
                "state": eng.get("state"),
                "engine_kind": eng.get("engine_kind"),
                "model_id": eng.get("model_id"),
                "port": eng.get("port"),
                "tg_tps": eng.get("tg_tps"),
                "live_tg_tps": eng.get("live_tg_tps"),
                "last_tg_tps": eng.get("last_tg_tps"),
                "pp_tps": eng.get("pp_tps"),
            }
            return out
    except Exception as exc:
        out["collector_error"] = str(exc)

    # Lightweight fallback using psutil + supervisor
    try:
        import psutil
        vm = psutil.virtual_memory()
        out["ram"] = {
            "used_gib": round(vm.used / (1024**3), 2),
            "total_gib": round(vm.total / (1024**3), 2),
            "percent": vm.percent,
        }
        disks = []
        for drive in ("C:\\", "D:\\", "E:\\"):
            try:
                du = psutil.disk_usage(drive)
                disks.append({
                    "mount": drive[:2],
                    "free_gib": round(du.free / (1024**3), 1),
                    "total_gib": round(du.total / (1024**3), 1),
                    "percent": du.percent,
                })
            except Exception:
                pass
        out["disks"] = disks
    except Exception:
        pass
    if app_state is not None:
        nvml = getattr(app_state, "nvml", None)
        if nvml is not None and hasattr(nvml, "sample"):
            try:
                out["gpu"] = nvml.sample()
            except Exception:
                pass
    if supervisor is not None:
        try:
            out["engine"] = {
                "state": getattr(supervisor, "state", None),
                "model_id": getattr(supervisor, "active_model_id", None),
                "port": getattr(supervisor, "port", None),
            }
        except Exception:
            pass
    return out


async def _execute_agent_tool(
    name: str,
    args: dict[str, Any],
    default_max_results: int = 5,
    supervisor=None,
    app_state=None,
) -> tuple[str, str, list[dict[str, Any]] | None, str | None, bool]:
    """Execute one native tool call. Returns (content_json, summary_str, sources_list, query_label, is_error)."""
    t0 = time.perf_counter()
    try:
        if name == "web_search":
            query = str(args.get("query") or "").strip()
            if not query:
                return json.dumps({"ok": False, "error": "Missing query"}), "Missing query", None, None, True
            max_r = max(1, min(10, int(args.get("max_results") or default_max_results)))
            ws_res = await search_web(query, max_results=max_r)
            if ws_res.ok:
                sources = [r.model_dump() for r in ws_res.results]
                summary = f"{len(sources)} results ({ws_res.provider}, {ws_res.elapsed_ms:.0f}ms)"
                payload = {
                    "ok": True,
                    "query": ws_res.query,
                    "provider": ws_res.provider,
                    "results": sources,
                }
                return json.dumps(payload, ensure_ascii=False), summary, sources, ws_res.query, False
            err = ws_res.error or "No results"
            return json.dumps({"ok": False, "query": query, "error": err}), err[:160], None, query, True

        if name == "fetch_url":
            target = str(args.get("url") or "").strip()
            if not target:
                return json.dumps({"ok": False, "error": "Missing url"}), "Missing url", None, None, True
            max_c = max(500, min(16000, int(args.get("max_chars") or 8000)))
            fr = await fetch_page_text(target, max_chars=max_c)
            if fr.ok:
                sources = [{
                    "title": fr.title or fr.domain or target,
                    "url": fr.url,
                    "snippet": (fr.text or "")[:180].replace("\n", " "),
                    "domain": fr.domain,
                }]
                summary = f"{fr.char_count} chars from {fr.domain} ({fr.elapsed_ms:.0f}ms)"
                return json.dumps(fr.model_dump(), ensure_ascii=False), summary, sources, fr.url, False
            err = fr.error or "Fetch failed"
            return json.dumps({"ok": False, "url": target, "error": err}), err[:160], None, target, True

        if name == "hf_models":
            sort = str(args.get("sort") or "newest")
            search = str(args.get("search") or "").strip() or None
            limit = max(1, min(25, int(args.get("limit") or 10)))
            res = await fetch_hf_models(sort=sort, search=search, limit=limit)
            if res.get("ok"):
                models = res.get("models") or []
                sources = [
                    {
                        "title": m["id"],
                        "url": m["url"],
                        "snippet": f"dl={m['downloads']} likes={m['likes']} mod={m['lastModified'][:10]} {m.get('pipeline_tag','')}".strip(),
                        "domain": "huggingface.co",
                    }
                    for m in models[:8]
                ]
                summary = f"{len(models)} HF models ({sort}{f' · {search}' if search else ''}, {res['elapsed_ms']:.0f}ms)"
                return json.dumps(res, ensure_ascii=False), summary, sources, f"hf:{sort}{' '+search if search else ''}", False
            err = str(res.get("error") or "HF API error")
            return json.dumps(res, ensure_ascii=False), err[:160], None, "hf_models", True

        if name == "system_telemetry":
            snap = _collect_system_telemetry(supervisor=supervisor, app_state=app_state)
            gpu = snap.get("gpu") or {}
            eng = snap.get("engine") or {}
            vram_txt = f"{gpu.get('vram_used_mib')}/{gpu.get('vram_total_mib')} MiB" if gpu.get("vram_total_mib") else "n/a"
            dt = (time.perf_counter() - t0) * 1000.0
            summary = f"VRAM {vram_txt} · temp {gpu.get('temp_c','?')}C · engine {eng.get('state','?')} ({dt:.0f}ms)"
            return json.dumps(snap, ensure_ascii=False), summary, None, None, False

        return json.dumps({"ok": False, "error": f"Unknown tool: {name}"}), f"Unknown tool: {name}", None, None, True
    except Exception as exc:
        err = f"{type(exc).__name__}: {exc}"
        return json.dumps({"ok": False, "error": err}), err[:160], None, None, True


class _ThinkTagSplitter:
    """Stateful streaming splitter separating inline <think>...</think> blocks across chunk boundaries."""

    _OPEN = "<think>"
    _CLOSE = "</think>"

    def __init__(self) -> None:
        self._in_think = False
        self._buf = ""

    def feed(self, text: str) -> list[tuple[str, str]]:
        """Return list of (kind, chunk) where kind is 'thinking' or 'delta'."""
        if not text:
            return []
        self._buf += text
        out: list[tuple[str, str]] = []
        while self._buf:
            tag = self._CLOSE if self._in_think else self._OPEN
            idx = self._buf.find(tag)
            if idx != -1:
                if idx > 0:
                    out.append(("thinking" if self._in_think else "delta", self._buf[:idx]))
                self._buf = self._buf[idx + len(tag) :]
                self._in_think = not self._in_think
                continue
            # Keep trailing prefix that could be the start of a split tag
            hold = 0
            max_check = min(len(tag) - 1, len(self._buf))
            for k in range(max_check, 0, -1):
                if tag.startswith(self._buf[-k:]):
                    hold = k
                    break
            emit_len = len(self._buf) - hold
            if emit_len > 0:
                out.append(("thinking" if self._in_think else "delta", self._buf[:emit_len]))
                self._buf = self._buf[emit_len:]
            break
        return out

    def flush(self) -> list[tuple[str, str]]:
        if not self._buf:
            return []
        item = ("thinking" if self._in_think else "delta", self._buf)
        self._buf = ""
        return [item]


def _tcp_port_open(port: int, timeout: float = 0.35) -> bool:
    import socket
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout):
            return True
    except OSError:
        return False


async def _resolve_active_model(client: httpx.AsyncClient, port: int, requested: str | None) -> tuple[str | None, str | None]:
    """Query /v1/models to verify engine is online and resolve the real loaded model ID.

    Distinguishes ConnectError (nothing listening) from ReadTimeout (engine busy loading/prefilling).
    Returns (resolved_model_id, error_message).
    """
    last_conn_err: Exception | None = None
    for attempt in range(2):
        try:
            r = await client.get(f"http://127.0.0.1:{port}/v1/models", timeout=httpx.Timeout(6.0, connect=10.0))
            if r.status_code == 200:
                data = r.json()
                items = data.get("data") or []
                ids = [str(it["id"]) for it in items if isinstance(it, dict) and it.get("id")]
                if ids:
                    if requested and requested in ids:
                        return requested, None
                    # Auto-heal stale/empty/mismatched model ID to the server's actual loaded model
                    return ids[0], None
                return requested, None
            if r.status_code == 503:
                return None, f"Model engine on http://127.0.0.1:{port} is still loading (HTTP 503). Retry in a few seconds."
            return requested, None
        except (httpx.ReadTimeout, httpx.PoolTimeout):
            # Engine socket is open and busy (prefilling / decoding); do NOT falsely claim it's offline
            return requested, None
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            last_conn_err = exc
            if attempt == 0:
                import asyncio
                await asyncio.sleep(0.8)
                continue
        except Exception:
            return requested, None

    if _tcp_port_open(port):
        # Socket accepted TCP but /v1/models was momentarily saturated
        return requested, None
    return None, (
        f"No model engine is listening on http://127.0.0.1:{port} ({type(last_conn_err).__name__ if last_conn_err else 'unreachable'}). "
        "Click IGNITE SWIFT QWEN4 (or launch a mission in Launch Bay) and try again."
    )


async def stream_chat_sse(req: ChatStreamRequest, supervisor=None, app_state=None) -> AsyncIterator[str]:
    """Stream OpenAI-compatible SSE deltas + native 4-round tool calling (web_search, fetch_url, hf_models, system_telemetry) + Vision + live tok/s."""
    if supervisor is not None and hasattr(supervisor, "begin_chat_stream"):
        supervisor.begin_chat_stream()
    final_tg_tps: float | None = None
    try:
        async for chunk in _stream_chat_sse_inner(req, supervisor=supervisor, app_state=app_state):
            if chunk.startswith("data: "):
                try:
                    ev = json.loads(chunk[6:].strip())
                    if ev.get("type") == "metrics" and isinstance(ev.get("tg_tps"), (int, float)):
                        final_tg_tps = float(ev["tg_tps"])
                except Exception:
                    pass
            yield chunk
    finally:
        if supervisor is not None and hasattr(supervisor, "end_chat_stream"):
            supervisor.end_chat_stream(final_tg_tps=final_tg_tps)


async def _stream_chat_sse_inner(req: ChatStreamRequest, supervisor=None, app_state=None) -> AsyncIterator[str]:
    url = f"http://127.0.0.1:{req.port}/v1/chat/completions"
    messages: list[dict[str, Any]] = [m.model_dump() for m in req.messages]

    # Determine exact active tools list: ALWAYS include system_telemetry when agent_tools=True;
    # include all 4 tools when web_search=True AND agent_tools=True.
    if req.agent_tools and req.web_search:
        active_tools = list(AGENT_OPENAI_TOOLS)
    elif req.agent_tools:
        active_tools = [t for t in AGENT_OPENAI_TOOLS if t["function"]["name"] == "system_telemetry"]
    else:
        active_tools = []
    active_tool_names = [t["function"]["name"] for t in active_tools]

    # Resolve thinking level (off / low / medium / high / xhigh) + dynamic max_tokens budget
    thinking_cfg = _resolve_thinking_config(req.reasoning_effort, req.max_tokens)

    # Resolve chosen prompt mode (persona / prompt_id alias) and ONLY list tools actually sent in payload["tools"]
    effective_mode = (req.prompt_id or req.persona or "opus-hybrid").strip().lower()
    if effective_mode != "neutral" and not any(m.get("role") == "system" for m in messages):
        sys_text = _build_one_eye_system_prompt(active_tool_names, prompt_id=effective_mode)
        if thinking_cfg["system_note"]:
            sys_text = f"{sys_text}\n\n{thinking_cfg['system_note']}"
        messages.insert(0, {"role": "system", "content": sys_text})
    elif thinking_cfg["system_note"]:
        if messages and messages[0].get("role") == "system":
            messages[0] = {
                "role": "system",
                "content": f"{messages[0].get('content', '')}\n\n{thinking_cfg['system_note']}",
            }
        else:
            messages.insert(0, {"role": "system", "content": thinking_cfg["system_note"]})

    use_tools = bool(active_tools)

    # Legacy dumb pre-search ONLY when web_search=True AND agent_tools=False
    if req.web_search and not req.agent_tools:
        latest_user = next(
            (str(m["content"]) for m in reversed(messages) if m["role"] == "user" and str(m["content"]).strip()),
            "",
        )
        if latest_user:
            yield f"data: {json.dumps({'type': 'search_status', 'state': 'searching', 'query': latest_user[:240]})}\n\n"
            ws_res = await search_web(latest_user[:240], max_results=max(1, min(10, req.web_max_results)))
            if ws_res.ok and ws_res.results:
                results_payload = [r.model_dump() for r in ws_res.results]
                yield f"data: {json.dumps({'type': 'sources', 'query': ws_res.query, 'provider': ws_res.provider, 'elapsed_ms': ws_res.elapsed_ms, 'results': results_payload})}\n\n"
                yield f"data: {json.dumps({'type': 'search_status', 'state': 'done', 'query': ws_res.query, 'count': len(results_payload)})}\n\n"
                ctx_lines = ["Live web search results (cite with [1], [2], ... when relevant):"]
                for idx, item in enumerate(ws_res.results, start=1):
                    ctx_lines.append(f"[{idx}] {item.title} — {item.url}\n{item.snippet}")
                messages = [{"role": "system", "content": "\n\n".join(ctx_lines)}, *messages]
            elif ws_res.ok:
                yield f"data: {json.dumps({'type': 'search_status', 'state': 'empty', 'query': ws_res.query, 'count': 0})}\n\n"
            else:
                yield f"data: {json.dumps({'type': 'search_status', 'state': 'error', 'query': ws_res.query, 'error': ws_res.error})}\n\n"

    # Attach optional base64 Vision images to the latest user message (OpenAI image_url format)
    valid_imgs = [u.strip() for u in (req.image_data_urls or []) if isinstance(u, str) and u.strip().startswith("data:image/")]
    if valid_imgs:
        for i in range(len(messages) - 1, -1, -1):
            if messages[i].get("role") == "user":
                text_part = str(messages[i].get("content") or "Describe this image.")
                blocks: list[dict[str, Any]] = [{"type": "text", "text": text_part}]
                for data_url in valid_imgs[:4]:
                    blocks.append({"type": "image_url", "image_url": {"url": data_url}})
                messages[i] = {"role": "user", "content": blocks}
                break

    t0 = time.perf_counter()
    ttft_s: float | None = None
    first_tok_t: float | None = None
    token_chunks = 0
    thinking_chunks = 0
    usage: dict[str, Any] = {}
    tok_window: collections.deque[tuple[float, int]] = collections.deque(maxlen=64)
    last_live_emit_t = 0.0

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=10.0), trust_env=False) as client:
            resolved_model, resolve_err = await _resolve_active_model(client, req.port, req.model)
            if resolve_err:
                yield f"data: {json.dumps({'type': 'error', 'message': resolve_err})}\n\n"
                yield f"data: {json.dumps({'type': 'done'})}\n\n"
                return

            tools_active = use_tools
            thinking_kwargs_active = True
            max_rounds = (MAX_TOOL_ROUNDS + 1) if tools_active else 1

            for round_idx in range(max_rounds):
                splitter = _ThinkTagSplitter()
                tc_splitter = _ToolCallTagSplitter()
                raw_xml_tcs: list[str] = []
                payload: dict[str, Any] = {
                    "messages": messages,
                    "stream": True,
                    "max_tokens": thinking_cfg["max_tokens"],
                }
                if resolved_model:
                    payload["model"] = resolved_model
                if req.temperature is not None:
                    payload["temperature"] = req.temperature
                if req.top_p is not None:
                    payload["top_p"] = req.top_p
                if req.top_k is not None:
                    payload["top_k"] = req.top_k
                if thinking_kwargs_active:
                    if thinking_cfg["reasoning_effort"]:
                        payload["reasoning_effort"] = thinking_cfg["reasoning_effort"]
                    if thinking_cfg["chat_template_kwargs"]:
                        payload["chat_template_kwargs"] = thinking_cfg["chat_template_kwargs"]
                if tools_active and round_idx < MAX_TOOL_ROUNDS:
                    payload["tools"] = active_tools
                    payload["tool_choice"] = "auto"

                tc_accum: dict[int, dict[str, Any]] = {}
                assistant_text_parts: list[str] = []
                finish_reason: str | None = None
                retry_payload = False

                async with client.stream("POST", url, json=payload) as resp:
                    if resp.status_code != 200:
                        body = (await resp.aread()).decode("utf-8", errors="replace")
                        low_body = body.lower()
                        if tools_active and round_idx == 0 and resp.status_code in (400, 422) and "tool" in low_body:
                            # Server doesn't support OpenAI tools param — retry cleanly without tools
                            tools_active = False
                            retry_payload = True
                        elif thinking_kwargs_active and resp.status_code in (400, 422) and any(
                            k in low_body for k in ("reasoning_effort", "chat_template_kwargs", "enable_thinking", "extra_forbidden", "unknown")
                        ):
                            # Server rejected optional thinking kwargs — retry cleanly with system directive + scaled max_tokens
                            thinking_kwargs_active = False
                            retry_payload = True
                        else:
                            yield f"data: {json.dumps({'type': 'error', 'message': f'Engine HTTP {resp.status_code}: {body[:400]}'})}\n\n"
                            yield f"data: {json.dumps({'type': 'done'})}\n\n"
                            return
                    else:
                        async for line in resp.aiter_lines():
                            if not line.startswith("data:"):
                                continue
                            data_str = line[5:].strip()
                            if data_str == "[DONE]":
                                break
                            try:
                                chunk = json.loads(data_str)
                            except json.JSONDecodeError:
                                continue
                            if isinstance(chunk.get("usage"), dict):
                                usage = chunk["usage"]
                            choices = chunk.get("choices") or []
                            if not choices:
                                continue
                            ch0 = choices[0]
                            if ch0.get("finish_reason"):
                                finish_reason = str(ch0["finish_reason"])
                            delta = ch0.get("delta") or {}
                            reasoning = delta.get("reasoning_content") or delta.get("reasoning") or ""
                            content = delta.get("content") or ""
                            raw_tcs = delta.get("tool_calls") or []
                            now = time.perf_counter()
                            emitted_any = False

                            if isinstance(raw_tcs, list):
                                for tc in raw_tcs:
                                    if not isinstance(tc, dict):
                                        continue
                                    idx = int(tc.get("index") if tc.get("index") is not None else 0)
                                    slot = tc_accum.setdefault(
                                        idx,
                                        {"id": "", "type": "function", "function": {"name": "", "arguments": ""}},
                                    )
                                    if tc.get("id"):
                                        slot["id"] = str(tc["id"])
                                    fn = tc.get("function") or {}
                                    if isinstance(fn, dict):
                                        if fn.get("name"):
                                            slot["function"]["name"] += str(fn["name"])
                                        if fn.get("arguments"):
                                            slot["function"]["arguments"] += str(fn["arguments"])

                            if reasoning:
                                if ttft_s is None:
                                    ttft_s = now - t0
                                    first_tok_t = now
                                thinking_chunks += 1
                                emitted_any = True
                                yield f"data: {json.dumps({'type': 'thinking', 'text': reasoning})}\n\n"

                            if content:
                                for kind, piece in splitter.feed(content):
                                    if not piece:
                                        continue
                                    if kind == "thinking":
                                        if ttft_s is None:
                                            ttft_s = now - t0
                                            first_tok_t = now
                                        emitted_any = True
                                        thinking_chunks += 1
                                        yield f"data: {json.dumps({'type': 'thinking', 'text': piece})}\n\n"
                                    else:
                                        for tc_kind, tc_piece in tc_splitter.feed(piece):
                                            if not tc_piece:
                                                continue
                                            if tc_kind == "tool_call_raw":
                                                raw_xml_tcs.append(tc_piece)
                                                continue
                                            if ttft_s is None:
                                                ttft_s = now - t0
                                                first_tok_t = now
                                            emitted_any = True
                                            token_chunks += 1
                                            assistant_text_parts.append(tc_piece)
                                            yield f"data: {json.dumps({'type': 'delta', 'text': tc_piece})}\n\n"

                            if emitted_any:
                                total_so_far = token_chunks + thinking_chunks
                                tok_window.append((now, total_so_far))
                                while len(tok_window) > 2 and (now - tok_window[0][0]) > 1.0:
                                    tok_window.popleft()
                                if total_so_far >= 2 and len(tok_window) >= 2 and (now - last_live_emit_t) >= 0.15:
                                    dt = tok_window[-1][0] - tok_window[0][0]
                                    dc = tok_window[-1][1] - tok_window[0][1]
                                    if dt >= 0.02 and dc > 0:
                                        rolling_tps = round(float(dc) / dt, 1)
                                        last_live_emit_t = now
                                        if supervisor is not None and hasattr(supervisor, "report_live_stream_tps"):
                                            supervisor.report_live_stream_tps(rolling_tps, total_so_far)
                                        yield f"data: {json.dumps({'type': 'live_tps', 'tg_tps': rolling_tps, 'tokens': total_so_far})}\n\n"

                if retry_payload:
                    continue

                for kind, piece in splitter.flush():
                    if kind == "thinking":
                        thinking_chunks += 1
                        yield f"data: {json.dumps({'type': 'thinking', 'text': piece})}\n\n"
                    else:
                        for tc_kind, tc_piece in tc_splitter.feed(piece):
                            if not tc_piece:
                                continue
                            if tc_kind == "tool_call_raw":
                                raw_xml_tcs.append(tc_piece)
                            else:
                                token_chunks += 1
                                assistant_text_parts.append(tc_piece)
                                yield f"data: {json.dumps({'type': 'delta', 'text': tc_piece})}\n\n"

                for tc_kind, tc_piece in tc_splitter.flush():
                    if not tc_piece:
                        continue
                    if tc_kind == "tool_call_raw":
                        raw_xml_tcs.append(tc_piece)
                    else:
                        token_chunks += 1
                        assistant_text_parts.append(tc_piece)
                        yield f"data: {json.dumps({'type': 'delta', 'text': tc_piece})}\n\n"

                # Fold any intercepted raw <tool_call>...</tool_call> XML/JSON into tc_accum
                if raw_xml_tcs and not tc_accum:
                    next_idx = 0
                    for raw_tc in raw_xml_tcs:
                        parsed = _parse_raw_tool_call(raw_tc)
                        if parsed is not None:
                            p_name, p_args = parsed
                            if not active_tool_names or p_name in active_tool_names:
                                tc_accum[next_idx] = {
                                    "id": f"call_xml_{round_idx}_{next_idx}",
                                    "type": "function",
                                    "function": {"name": p_name, "arguments": json.dumps(p_args)},
                                }
                                next_idx += 1

                # Execute accumulated tool calls and loop back to :8080
                if (tools_active or tc_accum) and tc_accum and round_idx < MAX_TOOL_ROUNDS:
                    ordered_calls = [tc_accum[k] for k in sorted(tc_accum.keys())]
                    for i, call in enumerate(ordered_calls):
                        if not call.get("id"):
                            call["id"] = f"call_{round_idx}_{i}"
                    messages.append({
                        "role": "assistant",
                        "content": "".join(assistant_text_parts) or None,
                        "tool_calls": ordered_calls,
                    })
                    for call in ordered_calls:
                        fn_name = str(call["function"].get("name") or "").strip()
                        raw_args = str(call["function"].get("arguments") or "{}").strip()
                        try:
                            parsed_args = json.loads(raw_args) if raw_args else {}
                            if not isinstance(parsed_args, dict):
                                parsed_args = {}
                        except json.JSONDecodeError:
                            parsed_args = {}

                        yield f"data: {json.dumps({'type': 'tool', 'id': call['id'], 'name': fn_name, 'status': 'start', 'args': parsed_args})}\n\n"
                        content_json, summary, sources, qlabel, is_err = await _execute_agent_tool(
                            fn_name,
                            parsed_args,
                            default_max_results=max(1, min(10, req.web_max_results)),
                            supervisor=supervisor,
                            app_state=app_state,
                        )
                        if sources:
                            yield f"data: {json.dumps({'type': 'sources', 'query': qlabel or fn_name, 'provider': fn_name, 'results': sources})}\n\n"
                        yield f"data: {json.dumps({'type': 'tool', 'id': call['id'], 'name': fn_name, 'status': 'error' if is_err else 'end', 'args': parsed_args, 'result': summary})}\n\n"
                        messages.append({
                            "role": "tool",
                            "tool_call_id": call["id"],
                            "name": fn_name,
                            "content": content_json,
                        })
                    continue

                # Done — no more tool calls requested (or max rounds hit)
                break

    except (httpx.ConnectError, httpx.ConnectTimeout):
        yield f"data: {json.dumps({'type': 'error', 'message': f'Connection lost to http://127.0.0.1:{req.port}. Verify the model engine is running.'})}\n\n"
        yield f"data: {json.dumps({'type': 'done'})}\n\n"
        return
    except httpx.ReadTimeout:
        yield f"data: {json.dumps({'type': 'error', 'message': 'Engine timed out waiting for the next token.'})}\n\n"
        yield f"data: {json.dumps({'type': 'done'})}\n\n"
        return
    except Exception as exc:
        yield f"data: {json.dumps({'type': 'error', 'message': str(exc)})}\n\n"
        yield f"data: {json.dumps({'type': 'done'})}\n\n"
        return

    elapsed = time.perf_counter() - t0
    gen_elapsed = (time.perf_counter() - first_tok_t) if first_tok_t else elapsed
    total_chunks = token_chunks + thinking_chunks
    completion_tokens = usage.get("completion_tokens") or total_chunks
    prompt_tokens = usage.get("prompt_tokens")
    tg_tps = round(float(completion_tokens) / max(gen_elapsed, 0.001), 2) if completion_tokens else None
    pp_tps = round(float(prompt_tokens) / max(ttft_s or 0.001, 0.001), 2) if (prompt_tokens and ttft_s) else None

    yield f"data: {json.dumps({'type': 'metrics', 'ttft_s': round(ttft_s, 3) if ttft_s is not None else None, 'elapsed_s': round(elapsed, 3), 'prompt_tokens': prompt_tokens, 'completion_tokens': completion_tokens, 'pp_tps': pp_tps, 'tg_tps': tg_tps})}\n\n"
    yield f"data: {json.dumps({'type': 'done'})}\n\n"


async def _run_single_shot(prompt: str, max_tokens: int, model: str | None, port: int) -> dict[str, Any]:
    url = f"http://127.0.0.1:{port}/v1/chat/completions"
    t0 = time.perf_counter()
    ttft_s: float | None = None
    first_t: float | None = None
    chunks = 0
    text_parts: list[str] = []
    usage: dict[str, Any] = {}
    async with httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=10.0), trust_env=False) as client:
        resolved_model, resolve_err = await _resolve_active_model(client, port, model)
        if resolve_err:
            raise RuntimeError(resolve_err)
        payload: dict[str, Any] = {
            "messages": [{"role": "user", "content": prompt}],
            "max_tokens": max_tokens,
            "temperature": 0.0,
            "stream": True,
        }
        if resolved_model:
            payload["model"] = resolved_model
        async with client.stream("POST", url, json=payload) as resp:
            if resp.status_code != 200:
                body = (await resp.aread()).decode("utf-8", errors="replace")
                raise RuntimeError(f"Engine returned HTTP {resp.status_code}: {body[:300]}")
            async for line in resp.aiter_lines():
                if not line.startswith("data:"):
                    continue
                ds = line[5:].strip()
                if ds == "[DONE]":
                    break
                try:
                    obj = json.loads(ds)
                except json.JSONDecodeError:
                    continue
                if isinstance(obj.get("usage"), dict):
                    usage = obj["usage"]
                choices = obj.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}
                piece = (delta.get("content") or "") + (delta.get("reasoning_content") or "")
                if piece:
                    now = time.perf_counter()
                    if ttft_s is None:
                        ttft_s = now - t0
                        first_t = now
                    chunks += 1
                    if delta.get("content"):
                        text_parts.append(delta["content"])
    elapsed = time.perf_counter() - t0
    gen_s = (time.perf_counter() - first_t) if first_t else elapsed
    comp_toks = int(usage.get("completion_tokens") or chunks)
    pp_toks = usage.get("prompt_tokens")
    return {
        "ttft_s": round(ttft_s, 3) if ttft_s is not None else None,
        "elapsed_s": round(elapsed, 3),
        "prompt_tokens": pp_toks,
        "completion_tokens": comp_toks,
        "pp_tps": round(float(pp_toks) / max(ttft_s or 0.001, 0.001), 2) if (pp_toks and ttft_s) else None,
        "tg_tps": round(float(comp_toks) / max(gen_s, 0.001), 2) if comp_toks else None,
        "preview": "".join(text_parts)[:240],
    }


async def run_two_shot_bench(req: BenchShotRequest, supervisor) -> dict[str, Any]:
    prompt = req.prompt or DEFAULT_BENCH_PROMPT
    try:
        hit_before = supervisor.metrics.vram_expert_hit_pct
        shot1 = await _run_single_shot(prompt, req.max_tokens, req.model, req.port)
        hit_mid = supervisor.metrics.vram_expert_hit_pct
        shot2 = await _run_single_shot(prompt, req.max_tokens, req.model, req.port)
        hit_after = supervisor.metrics.vram_expert_hit_pct
        shot1["expert_hit_pct"] = hit_mid
        shot2["expert_hit_pct"] = hit_after
        delta_tg = (
            round(shot2["tg_tps"] - shot1["tg_tps"], 2)
            if (shot1.get("tg_tps") is not None and shot2.get("tg_tps") is not None)
            else None
        )
        delta_hit = (
            round(hit_after - (hit_mid if hit_mid is not None else hit_before), 1)
            if (hit_after is not None and (hit_mid is not None or hit_before is not None))
            else None
        )
        return {
            "ok": True,
            "shot1": shot1,
            "shot2": shot2,
            "delta_tg_tps": delta_tg,
            "delta_hit_pct": delta_hit,
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc), "shot1": None, "shot2": None, "delta_tg_tps": None, "delta_hit_pct": None}
