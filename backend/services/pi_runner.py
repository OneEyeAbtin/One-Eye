"""Pi Agent bridge for ONE-EYE Chat: interactive Windows Terminal launcher + live SSE headless runner."""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from backend.config import PI_CLI_PS1, PI_MODELS_JSON, RUNTIME_SCRIPTS_DIR
from backend.services.config_sync import atomic_write_utf8, read_json_safe

DEFAULT_CWD = Path(r"D:\one-eye")
PI_CLI_CMD = PI_CLI_PS1.with_suffix(".cmd")
CREATE_NEW_PROCESS_GROUP = 0x00000200
CREATE_NO_WINDOW = 0x08000000
DETACHED_PROCESS = 0x00000008


KNOWN_LOCAL_MODELS: list[dict[str, Any]] = [
    {"id": "swift-qwen4-35b-a3b-heretic-64k", "name": "Swift Qwen4 35B Heretic 64K", "contextWindow": 65536},
    {"id": "swift-qwen4-35b-a3b-heretic-dflash2", "name": "Swift Qwen4 35B Heretic DFlash2 64K", "contextWindow": 65536},
    {"id": "swift-qwen4-35b-a3b-heretic-512k", "name": "Swift Qwen4 35B Heretic 512K", "contextWindow": 524288},
    {"id": "nemotron-cascade-3-30b-a3b-heretic", "name": "Nemotron Cascade 3 30B Heretic", "contextWindow": 65536},
    {"id": "cyber-tiel-coder-35b-a3b-mtp", "name": "Cyber-Tiel Coder 35B MTP (CUDA13)", "contextWindow": 65536},
    {"id": "qwen4-35b-a3b-xxs-64k-nvfp4", "name": "Qwen4 35B XXS 64K NVFP4", "contextWindow": 65536},
]

def _build_pi_runtime_note() -> str:
    from datetime import date
    today = date.today()
    iso = today.isoformat()
    pretty = today.strftime("%B %d, %Y")
    mon_yr = today.strftime("%B %Y")
    return (
        "[Runtime Environment Note]\n"
        f"Today's date is {iso} ({pretty}). Your training cutoff is older — whenever the user asks about "
        f"'latest', 'newest', 'best right now', or current news, ALWAYS search using {today.year} / {mon_yr} "
        "and ground your answer ONLY in fresh tool results (never cite outdated 2025 models as 'latest').\n"
        "You are running on the user's local Windows PC with FULL live internet access via `curl.exe` and PowerShell (`Invoke-RestMethod`).\n"
        "Local endpoints are live: `POST http://127.0.0.1:8787/api/web/search` (JSON `{\"query\":\"...\"}`), "
        "`POST http://127.0.0.1:8787/api/web/fetch` (`{\"url\":\"...\"}`), and direct `https://huggingface.co/api/models`.\n"
        "Run at most ONE single fast `curl.exe` command — do NOT chain multiple bash calls — so you answer within seconds. Never claim you lack web/internet access—use your bash/shell tool directly to fetch live data."
    )


_PI_RUNTIME_NOTE = _build_pi_runtime_note()


def _model_entry(model_id: str, name: str | None = None, context_window: int = 65536) -> dict[str, Any]:
    return {
        "id": model_id,
        "name": name or f"{model_id} (Local PolyStrata)",
        "reasoning": True,
        "input": ["text", "image"],
        "contextWindow": context_window,
        "maxTokens": min(32768, max(4096, context_window // 2)),
        "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0},
    }


def ensure_pi_model_registered(model_id: str | None = None, context_window: int | None = None) -> None:
    """Atomically ensure KNOWN_LOCAL_MODELS + live model_id (with updated contextWindow!) exist in ~/.pi/agent/models.json (UTF-8 no-BOM + .bak)."""
    try:
        data = read_json_safe(PI_MODELS_JSON) if PI_MODELS_JSON.exists() else {}
        if not isinstance(data, dict):
            data = {}
        providers = data.setdefault("providers", {})
        poly = providers.setdefault(
            "polystrata",
            {
                "baseUrl": "http://127.0.0.1:8080/v1",
                "api": "openai-completions",
                "apiKey": "local",
                "compat": {
                    "supportsDeveloperRole": False,
                    "thinkingFormat": "openai",
                    "supportsReasoningEffort": True,
                },
                "models": [],
            },
        )
        poly["baseUrl"] = poly.get("baseUrl") or "http://127.0.0.1:8080/v1"
        poly["api"] = poly.get("api") or "openai-completions"
        poly["apiKey"] = poly.get("apiKey") or "local"
        existing = poly.get("models") if isinstance(poly.get("models"), list) else []
        by_id: dict[str, dict[str, Any]] = {}
        ordered_ids: list[str] = []
        changed = False
        target_mid = model_id.strip() if (model_id and model_id.strip()) else None
        explicit_ctx = int(context_window) if (context_window and int(context_window) >= 4096) else None

        for item in existing:
            if isinstance(item, dict) and item.get("id"):
                mid = str(item["id"])
                by_id[mid] = dict(item)
                ordered_ids.append(mid)
                if by_id[mid].get("input") != ["text", "image"]:
                    by_id[mid]["input"] = ["text", "image"]
                    changed = True
                if by_id[mid].get("reasoning") is not True:
                    by_id[mid]["reasoning"] = True
                    changed = True

        for km in KNOWN_LOCAL_MODELS:
            mid = km["id"]
            if mid not in by_id:
                use_ctx = explicit_ctx if (mid == target_mid and explicit_ctx) else km["contextWindow"]
                by_id[mid] = _model_entry(mid, km["name"], use_ctx)
                ordered_ids.append(mid)
                changed = True
            elif not by_id[mid].get("contextWindow"):
                by_id[mid]["contextWindow"] = km["contextWindow"]
                changed = True

        if target_mid:
            if target_mid not in by_id:
                by_id[target_mid] = _model_entry(target_mid, context_window=explicit_ctx or 65536)
                ordered_ids.append(target_mid)
                changed = True
            elif explicit_ctx and by_id[target_mid].get("contextWindow") != explicit_ctx:
                by_id[target_mid]["contextWindow"] = explicit_ctx
                by_id[target_mid]["maxTokens"] = min(32768, max(4096, explicit_ctx // 2))
                changed = True

        if changed or not PI_MODELS_JSON.exists():
            poly["models"] = [by_id[i] for i in ordered_ids]
            PI_MODELS_JSON.parent.mkdir(parents=True, exist_ok=True)
            atomic_write_utf8(PI_MODELS_JSON, json.dumps(data, indent=2, ensure_ascii=False) + "\n", create_backup=True)
    except Exception:
        # Never block Pi launch on config write errors
        pass


def _probe_live_8080_model() -> tuple[str | None, int]:
    """Quick loopback check (trust_env-free urllib) to detect the actual loaded model on :8080."""
    import urllib.request
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open("http://127.0.0.1:8080/v1/models", timeout=1.5) as resp:
            obj = json.loads(resp.read().decode("utf-8", errors="replace"))
            items = obj.get("data") or []
            if items and isinstance(items[0], dict) and items[0].get("id"):
                ctx = int(items[0].get("max_model_len") or items[0].get("context_length") or 65536)
                return str(items[0]["id"]), ctx
    except Exception:
        pass
    return None, 65536


def _resolve_model(requested: str | None) -> str:
    live_id, live_ctx = _probe_live_8080_model()
    if requested and requested.strip():
        req_id = requested.strip()
        if live_id and live_id == req_id:
            ensure_pi_model_registered(req_id, context_window=live_ctx)
        return req_id
    if live_id:
        ensure_pi_model_registered(live_id, context_window=live_ctx)
        return live_id
    try:
        data = read_json_safe(PI_MODELS_JSON)
        models = (((data.get("providers") or {}).get("polystrata") or {}).get("models")) or []
        if models and isinstance(models[0], dict) and models[0].get("id"):
            return str(models[0]["id"])
    except Exception:
        pass
    return "swift-qwen4-35b-a3b-heretic-dflash2"


def _resolve_cwd(cwd: str | None) -> str:
    p = Path(cwd.strip()) if (cwd and cwd.strip()) else DEFAULT_CWD
    if not p.exists() or not p.is_dir():
        return str(DEFAULT_CWD)
    return str(p)


VALID_THINKING_LEVELS = {"off", "low", "medium", "high", "xhigh"}


def _normalize_thinking_level(thinking: str | None) -> str | None:
    if not thinking:
        return None
    lvl = str(thinking).strip().lower()
    if lvl in ("none", "disabled", "false", "0"):
        return "off"
    if lvl in ("med", "normal", "default"):
        return "medium"
    if lvl in ("max", "extra_high", "extra-high", "ultra"):
        return "xhigh"
    return lvl if lvl in VALID_THINKING_LEVELS else None


def _ps_quote(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def format_prompt_with_history(
    prompt: str,
    history: list[dict[str, Any]] | None = None,
    max_items: int = 6,
    include_runtime_note: bool = False,
) -> str:
    """Prepend optional runtime web/tool note + compact [Recent Chat Context] block so Pi remembers prior turns."""
    clean_prompt = (prompt or "").strip()
    parts: list[str] = []
    if include_runtime_note:
        parts.append(_build_pi_runtime_note())
    if history:
        lines: list[str] = []
        for item in history[-max_items:]:
            if not isinstance(item, dict):
                continue
            role = str(item.get("role") or "user").strip().upper()
            content = str(item.get("content") or "").strip()
            if not content:
                continue
            if len(content) > 600:
                content = content[:597] + "..."
            lines.append(f"{role}: {content}")
        if lines:
            parts.append("[Recent Chat Context]\n" + "\n".join(lines))
    if not parts:
        return clean_prompt
    parts.append("[Current Request]\n" + clean_prompt)
    return "\n\n".join(parts)


class PiAgentManager:
    """Supervises one active headless Pi Agent run from ONE-EYE Chat (clean Stop support)."""

    def __init__(self) -> None:
        self._proc: asyncio.subprocess.Process | None = None
        self._lock = asyncio.Lock()

    async def stop(self) -> dict[str, Any]:
        async with self._lock:
            if self._proc is None or self._proc.returncode is not None:
                self._proc = None
                return {"ok": True, "stopped": False, "message": "No active Pi Agent run."}
            pid = self._proc.pid
            try:
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(pid)],
                    capture_output=True,
                    timeout=5.0,
                    creationflags=CREATE_NO_WINDOW,
                )
            except Exception:
                try:
                    self._proc.kill()
                except Exception:
                    pass
            try:
                await asyncio.wait_for(self._proc.wait(), timeout=3.0)
            except Exception:
                pass
            self._proc = None
            return {"ok": True, "stopped": True, "pid": pid, "message": f"Stopped Pi Agent (PID {pid})."}

    def open_terminal(
        self,
        cwd: str | None = None,
        initial_prompt: str | None = None,
        model_id: str | None = None,
        thinking: str | None = None,
        dry_run: bool = False,
    ) -> dict[str, Any]:
        cwd_str = _resolve_cwd(cwd)
        model = _resolve_model(model_id)
        think_lvl = _normalize_thinking_level(thinking)
        ensure_pi_model_registered(model)
        pi_exe = str(PI_CLI_PS1) if PI_CLI_PS1.exists() else (shutil.which("pi") or "pi")
        think_arg = f" --thinking {think_lvl}" if think_lvl else ""

        lines = [
            "$ErrorActionPreference = 'Continue'",
            "$env:OPENAI_BASE_URL = 'http://127.0.0.1:8080/v1'",
            "$env:OPENAI_API_KEY = 'local'",
            "$env:LOCAL_LLM_BASE_URL = 'http://127.0.0.1:8080/v1'",
            f"Set-Location -LiteralPath {_ps_quote(cwd_str)}",
            "Write-Host '========================================================' -ForegroundColor DarkRed",
            f"Write-Host {_ps_quote('  ONE-EYE -> PI AGENT // polystrata/' + model + (f' · thinking:{think_lvl}' if think_lvl else ''))} -ForegroundColor Red",
            "Write-Host '========================================================' -ForegroundColor DarkRed",
        ]
        if initial_prompt and initial_prompt.strip():
            # Pass initial prompt via a temp UTF-8 file to avoid shell-quoting issues
            prompt_file = RUNTIME_SCRIPTS_DIR / "pi_initial_prompt.txt"
            atomic_write_utf8(prompt_file, initial_prompt.strip(), create_backup=False)
            lines.append(f"$__p = Get-Content -Raw -Encoding UTF8 -LiteralPath {_ps_quote(str(prompt_file))}")
            lines.append(f"& {_ps_quote(pi_exe)} --provider polystrata --model {_ps_quote(model)}{think_arg} --offline $__p")
        else:
            lines.append(f"& {_ps_quote(pi_exe)} --provider polystrata --model {_ps_quote(model)}{think_arg} --offline")

        RUNTIME_SCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
        script_path = RUNTIME_SCRIPTS_DIR / "launch_pi_chat.ps1"
        atomic_write_utf8(script_path, "\n".join(lines) + "\n", create_backup=False)

        wt = shutil.which("wt") or shutil.which("wt.exe")
        ps_exe = shutil.which("powershell.exe") or "powershell.exe"
        if wt:
            # Zero semicolons in wt.exe argv!
            argv = [
                wt, "new-tab", "--title", "ONE-EYE // PI AGENT", "-d", cwd_str,
                ps_exe, "-NoExit", "-ExecutionPolicy", "Bypass", "-File", str(script_path),
            ]
        else:
            argv = [ps_exe, "-NoExit", "-ExecutionPolicy", "Bypass", "-File", str(script_path)]

        for part in argv:
            if ";" in part:
                return {"ok": False, "launched": False, "cwd": cwd_str, "command": "", "message": f"Refused semicolon in argv: {part!r}"}

        cmd_preview = " ".join(f'"{c}"' if (" " in c and not c.startswith('"')) else c for c in argv)
        if dry_run:
            return {
                "ok": True,
                "launched": False,
                "cwd": cwd_str,
                "model_id": model,
                "thinking": think_lvl,
                "script_path": str(script_path),
                "command": cmd_preview,
                "message": f"Dry run validated Pi terminal launch via {script_path.name} (0 semicolons).",
            }
        try:
            subprocess.Popen(argv, cwd=cwd_str, creationflags=CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS)
            return {
                "ok": True,
                "launched": True,
                "cwd": cwd_str,
                "model_id": model,
                "script_path": str(script_path),
                "command": cmd_preview,
                "message": f"Opened Pi Agent terminal in {cwd_str}.",
            }
        except Exception as exc:
            return {
                "ok": False,
                "launched": False,
                "cwd": cwd_str,
                "model_id": model,
                "command": cmd_preview,
                "message": f"Failed to open Pi Agent terminal: {exc}",
            }

    async def run_sse(
        self,
        prompt: str,
        cwd: str | None = None,
        model_id: str | None = None,
        history: list[dict[str, Any]] | None = None,
        thinking: str | None = None,
    ) -> AsyncIterator[str]:
        cwd_str = _resolve_cwd(cwd)
        model = _resolve_model(model_id)
        think_lvl = _normalize_thinking_level(thinking)
        ensure_pi_model_registered(model)
        if not prompt.strip():
            yield f"data: {json.dumps({'type': 'error', 'message': 'Empty prompt.'})}\n\n"
            yield f"data: {json.dumps({'type': 'done', 'exit_code': 1})}\n\n"
            return

        effective_prompt = format_prompt_with_history(prompt, history, include_runtime_note=True)

        # Stop any prior run before starting a new one
        if self._proc is not None and self._proc.returncode is None:
            await self.stop()

        pi_cli_js = PI_CLI_CMD.parent / "node_modules" / "@earendil-works" / "pi-coding-agent" / "dist" / "bundle" / "cli.js"
        node_exe = shutil.which("node") or str(PI_CLI_CMD.parent / "node.exe")
        pi_flags = [
            "--provider", "polystrata", "--model", model,
            "--offline", "--no-session", "--no-extensions", "--no-mcp",
            "--mode", "json",
        ]
        if think_lvl:
            pi_flags.extend(["--thinking", think_lvl])
        pi_flags.append("-p")
        if pi_cli_js.is_file() and (Path(node_exe).is_file() or shutil.which("node")):
            # Invoke node directly to bypass cmd.exe newline/&/" truncation completely
            cmd = [node_exe, str(pi_cli_js), *pi_flags, effective_prompt]
        elif PI_CLI_CMD.exists():
            safe_prompt = effective_prompt.replace("\r\n", " ").replace("\n", " ")
            cmd = [str(PI_CLI_CMD), *pi_flags, safe_prompt]
        elif PI_CLI_PS1.exists():
            cmd = [
                "powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(PI_CLI_PS1),
                *pi_flags, effective_prompt,
            ]
        else:
            pi_bin = shutil.which("pi")
            if not pi_bin:
                yield f"data: {json.dumps({'type': 'error', 'message': 'pi CLI not found on this PC.'})}\n\n"
                yield f"data: {json.dumps({'type': 'done', 'exit_code': 1})}\n\n"
                return
            cmd = [pi_bin, *pi_flags, effective_prompt]

        env = os.environ.copy()
        env["OPENAI_BASE_URL"] = "http://127.0.0.1:8080/v1"
        env["OPENAI_API_KEY"] = "local"
        env["LOCAL_LLM_BASE_URL"] = "http://127.0.0.1:8080/v1"
        env["PI_OFFLINE"] = "1"
        env["NO_COLOR"] = "1"

        t0 = time.perf_counter()
        yield f"data: {json.dumps({'type': 'stdout', 'text': f'[PI] Starting polystrata/{model} in {cwd_str}...\n\n'})}\n\n"

        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                cwd=cwd_str,
                env=env,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                creationflags=CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW,
            )
            self._proc = proc
        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'message': f'Failed to spawn Pi Agent: {exc}'})}\n\n"
            yield f"data: {json.dumps({'type': 'done', 'exit_code': 1})}\n\n"
            return

        queue: asyncio.Queue[tuple[str, str | None]] = asyncio.Queue()

        async def _pump(stream, kind: str):
            try:
                while True:
                    line = await stream.readline()
                    if not line:
                        break
                    await queue.put((kind, line.decode("utf-8", errors="replace").rstrip("\r\n")))
            finally:
                await queue.put((kind, None))

        t_out = asyncio.create_task(_pump(proc.stdout, "stdout")) if proc.stdout else None
        t_err = asyncio.create_task(_pump(proc.stderr, "stderr")) if proc.stderr else None
        done_streams = (0 if t_out else 1) + (0 if t_err else 1)

        first_tok_t: float | None = None
        ttft_s: float | None = None
        streamed_chunks = 0
        usage_in: int | None = None
        usage_out: int | None = None
        tok_window: list[tuple[float, int]] = []
        last_live_emit_t = 0.0

        try:
            while done_streams < 2:
                kind, line = await queue.get()
                if line is None:
                    done_streams += 1
                    continue
                if not line.strip():
                    continue
                if kind == "stderr":
                    yield f"data: {json.dumps({'type': 'stderr', 'text': line})}\n\n"
                    continue
                # Capture token usage if present in Pi message_end / turn_end JSON
                if line.startswith("{"):
                    try:
                        raw_obj = json.loads(line)
                        if isinstance(raw_obj, dict):
                            u = raw_obj.get("usage") or ((raw_obj.get("message") or {}).get("usage") if isinstance(raw_obj.get("message"), dict) else None)
                            if isinstance(u, dict):
                                inp = u.get("input") or u.get("prompt_tokens") or u.get("inputTokens")
                                outp = u.get("output") or u.get("completion_tokens") or u.get("outputTokens")
                                if isinstance(inp, (int, float)) and inp > 0:
                                    usage_in = int(inp)
                                if isinstance(outp, (int, float)) and outp > 0:
                                    usage_out = int(outp)
                    except Exception:
                        pass
                # Parse Pi --mode json events cleanly into stdout / tool events
                ev = self._normalize_pi_json_line(line)
                yield f"data: {json.dumps(ev)}\n\n"
                if ev.get("type") == "stdout" and ev.get("text"):
                    now = time.perf_counter()
                    if first_tok_t is None:
                        first_tok_t = now
                        ttft_s = now - t0
                    streamed_chunks += 1
                    tok_window.append((now, streamed_chunks))
                    while len(tok_window) > 2 and (now - tok_window[0][0]) > 1.0:
                        tok_window.pop(0)
                    if streamed_chunks >= 2 and len(tok_window) >= 2 and (now - last_live_emit_t) >= 0.15:
                        dt = tok_window[-1][0] - tok_window[0][0]
                        dc = tok_window[-1][1] - tok_window[0][1]
                        if dt >= 0.02 and dc > 0:
                            last_live_emit_t = now
                            yield f"data: {json.dumps({'type': 'live_tps', 'tg_tps': round(dc / dt, 1), 'tokens': streamed_chunks})}\n\n"
            rc = await proc.wait()
        finally:
            if t_out:
                t_out.cancel()
            if t_err:
                t_err.cancel()
            self._proc = None

        elapsed_s = time.perf_counter() - t0
        gen_s = (time.perf_counter() - first_tok_t) if first_tok_t else elapsed_s
        comp_tokens = usage_out if usage_out is not None else streamed_chunks
        tg_tps = round(float(comp_tokens) / max(gen_s, 0.001), 2) if comp_tokens else None
        pp_tps = round(float(usage_in) / max(ttft_s or 0.001, 0.001), 2) if (usage_in and ttft_s) else None
        yield f"data: {json.dumps({'type': 'metrics', 'ttft_s': round(ttft_s, 3) if ttft_s is not None else None, 'elapsed_s': round(elapsed_s, 3), 'prompt_tokens': usage_in, 'completion_tokens': comp_tokens, 'tokens': comp_tokens, 'pp_tps': pp_tps, 'tg_tps': tg_tps})}\n\n"
        elapsed_ms = round(elapsed_s * 1000.0, 1)
        yield f"data: {json.dumps({'type': 'done', 'exit_code': rc, 'elapsed_ms': elapsed_ms})}\n\n"

    def _normalize_pi_json_line(self, line: str) -> dict[str, Any]:
        if not line.startswith("{"):
            return {"type": "stdout", "text": line}
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            return {"type": "stdout", "text": line}
        if not isinstance(obj, dict):
            return {"type": "stdout", "text": line}
        etype = str(obj.get("type") or "")
        # Emit tool events ONLY on tool_execution_start / tool_execution_end to prevent 4x duplicate pills
        if etype == "tool_execution_start":
            tc_id = str(obj.get("toolCallId") or obj.get("id") or "")
            raw_args = obj.get("args") or obj.get("input") or {}
            return {
                "type": "tool",
                "id": tc_id,
                "name": str(obj.get("toolName") or obj.get("name") or "tool"),
                "status": "start",
                "args": raw_args,
            }
        if etype == "tool_execution_end":
            tc_id = str(obj.get("toolCallId") or obj.get("id") or "")
            raw_args = obj.get("args") or obj.get("input") or {}
            raw_res = obj.get("result")
            if isinstance(raw_res, dict):
                content = raw_res.get("content")
                if isinstance(content, list) and content:
                    texts = [str(c.get("text") or "") for c in content if isinstance(c, dict) and c.get("text")]
                    res_text = "\n".join(texts) if texts else str(raw_res)
                else:
                    res_text = str(raw_res.get("error") or raw_res.get("stderr") or raw_res.get("text") or raw_res)
            else:
                res_text = str(raw_res or "")
            return {
                "type": "tool",
                "id": tc_id,
                "name": str(obj.get("toolName") or obj.get("name") or "tool"),
                "status": "error" if obj.get("isError") else "end",
                "args": raw_args,
                "result": res_text[:600],
            }
        if etype == "message_update":
            delta = obj.get("assistantMessageEvent") or obj.get("delta") or {}
            if isinstance(delta, dict) and delta.get("type") == "text_delta" and delta.get("delta"):
                return {"type": "stdout", "text": str(delta["delta"]), "delta": True}
            if isinstance(delta, dict) and delta.get("text"):
                return {"type": "stdout", "text": str(delta["text"]), "delta": True}
        if etype == "error":
            return {"type": "error", "message": str(obj.get("message") or obj.get("error") or line)}
        # Ignore verbose internal JSON bookkeeping unless it carries text
        if isinstance(obj.get("text"), str) and obj["text"]:
            return {"type": "stdout", "text": obj["text"]}
        return {"type": "event", "event_type": etype}
