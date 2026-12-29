"""Windows Job Object engine supervisor, log tailer (stdout/stderr + profile log + usage JSONL), and hot-swap controller."""
from __future__ import annotations

import asyncio
import collections
import ctypes
import os
import subprocess
import threading
import time
from ctypes import wintypes
from pathlib import Path
from typing import Any, Callable

from backend.config import (
    COMFY_NVRTC_DIR,
    COMFY_NVRTC_DLL,
    DEFAULT_ENGINE_PORT,
    LLAMACPP_EXE,
    LOGS_DIR,
    POLYSTRATA_18_EXE,
    POLYSTRATA_CU13_DIR,
    POLYSTRATA_DRAFT_VOCAB,
    POLYSTRATA_TERMINAL_DIR,
    POLYSTRATA_VENV_PYTHON,
    RUSTINGSTRATA_EXE,
    RUSTINGSTRATA_USAGE_LOG,
)
from backend.schemas import EngineInfo, EngineStartRequest, EngineTelemetry, LogEntry
from backend.services.config_sync import get_profile, read_json_safe
from backend.telemetry.engine_adapters import EngineHttpPoller
from backend.telemetry.log_parsers import (
    ParsedEngineMetrics,
    apply_log_line,
    apply_rustingstrata_usage_jsonl,
    strip_ansi,
)

# Win32 constants
CREATE_NEW_PROCESS_GROUP = 0x00000200
CREATE_NO_WINDOW = 0x08000000
HIGH_PRIORITY_CLASS = 0x00000080
JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
JobObjectExtendedLimitInformation = 9
CTRL_BREAK_EVENT = 1


class _IO_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("ReadOperationCount", ctypes.c_uint64),
        ("WriteOperationCount", ctypes.c_uint64),
        ("OtherOperationCount", ctypes.c_uint64),
        ("ReadTransferCount", ctypes.c_uint64),
        ("WriteTransferCount", ctypes.c_uint64),
        ("OtherTransferCount", ctypes.c_uint64),
    ]


class _JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_int64),
        ("PerJobUserTimeLimit", ctypes.c_int64),
        ("LimitFlags", wintypes.DWORD),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", wintypes.DWORD),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", wintypes.DWORD),
        ("SchedulingClass", wintypes.DWORD),
    ]


class _JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ("IoInfo", _IO_COUNTERS),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


class WinJobObject:
    """Guarantees child engine trees terminate cleanly on stop or daemon exit."""

    def __init__(self) -> None:
        self._handle: int | None = None
        self._k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self._k32.CreateJobObjectW.restype = wintypes.HANDLE
        self._k32.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        self._k32.SetInformationJobObject.restype = wintypes.BOOL
        self._k32.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
        self._k32.AssignProcessToJobObject.restype = wintypes.BOOL
        self._k32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        self._k32.TerminateJobObject.restype = wintypes.BOOL
        self._k32.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
        self._k32.CloseHandle.restype = wintypes.BOOL
        self._k32.CloseHandle.argtypes = [wintypes.HANDLE]

    def create(self) -> None:
        self.close()
        h = self._k32.CreateJobObjectW(None, None)
        if not h:
            return
        info = _JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        ok = self._k32.SetInformationJobObject(
            h, JobObjectExtendedLimitInformation, ctypes.byref(info), ctypes.sizeof(info)
        )
        if ok:
            self._handle = h
        else:
            self._k32.CloseHandle(h)

    def assign(self, pid_handle: int) -> None:
        if self._handle and pid_handle:
            try:
                self._k32.AssignProcessToJobObject(self._handle, pid_handle)
            except Exception:
                pass

    def terminate(self) -> None:
        if self._handle:
            try:
                self._k32.TerminateJobObject(self._handle, 1)
            except Exception:
                pass
            self.close()

    def close(self) -> None:
        if self._handle:
            try:
                self._k32.CloseHandle(self._handle)
            except Exception:
                pass
            self._handle = None


def list_registered_engines() -> list[EngineInfo]:
    return [
        EngineInfo(
            id="polystrata-18",
            label="PolyStrata v0.2.20-poly.18",
            exe_path=str(POLYSTRATA_18_EXE),
            exists=POLYSTRATA_18_EXE.exists() and POLYSTRATA_VENV_PYTHON.exists(),
            notes="Lossless champion for Qwen4 / Cyber-Tiel / Hermes 3.6. Uses STRATA_POLY_TRIM_STACK=0, STRATA_IO_THREADS=64, --expert-swaps 32, --mtp-window 6, High Priority.",
            default_args=["--max-context", "65536", "--kv", "nvfp4", "--vram-pool", "--vram-reserve-mib", "256", "--threads", "8", "--hc-fp8", "--draft-head-q4", "--mtp-window", "6", "--expert-swaps", "32"],
        ),
        EngineInfo(
            id="polystrata-hotswap",
            label="PolyStrata poly.18 Hot-Swap (--switch-on-request)",
            exe_path=str(POLYSTRATA_18_EXE),
            exists=POLYSTRATA_18_EXE.exists() and POLYSTRATA_VENV_PYTHON.exists(),
            notes="Serves all profiles on :8080 with automatic switch-on-request and --idle-unload 600.",
            default_args=["--switch-on-request", "--idle-unload", "600"],
        ),
        EngineInfo(
            id="rustingstrata-cuda13",
            label="RustingStrata v1.8.9 (CUDA 13)",
            exe_path=str(RUSTINGSTRATA_EXE),
            exists=RUSTINGSTRATA_EXE.exists(),
            notes="Auto-binds ComfyUI nvrtc64_130_0.dll, --addr 127.0.0.1:8080, and --usage-log JSONL.",
            default_args=["--gpu", "--backend", "cuda", "--ctx", "32768", "--kv", "q4", "--chunk", "1024", "--vram-margin", "512", "--mtp", "2", "--prefill-cpu", "--threads", "8"],
        ),
        EngineInfo(
            id="llamacpp",
            label="llama.cpp b12977 (llama-server.exe)",
            exe_path=str(LLAMACPP_EXE),
            exists=LLAMACPP_EXE.exists(),
            notes="Reference GGUF server with -fit on, --metrics, and --slots.",
            default_args=["-fit", "on", "-c", "32768", "-t", "8", "--metrics", "--slots"],
        ),
    ]


_BASINKV_FLAGS = [
    "--basinkv", "--basinkv-index", "sphere", "--basinkv-kv-quant", "wht_int4",
    "--basinkv-hot-quant", "q8_0", "--basinkv-paged",
]


def apply_context_override_to_args(args: list[str], engine_kind: str, context_size: int | None) -> list[str]:
    """Replace context window flag in CLI args for RustingStrata (--ctx), llama.cpp (-c/--ctx-size), or PolyStrata (--max-context)."""
    if not context_size:
        return list(args)
    cs = int(context_size)
    out: list[str] = []
    if engine_kind in ("polystrata-18", "polystrata-hotswap"):
        has_basinkv = "--basinkv" in args
        found_ctx = False
        i = 0
        while i < len(args):
            tok = str(args[i])
            if tok == "--max-context":
                out.extend(["--max-context", str(cs)])
                found_ctx = True
                i += 2
                continue
            if cs >= 262144 and not has_basinkv and tok == "--kv" and i + 1 < len(args) and str(args[i + 1]).lower() == "nvfp4":
                out.extend(_BASINKV_FLAGS)
                has_basinkv = True
                i += 2
                continue
            out.append(tok)
            i += 1
        if not found_ctx:
            out.extend(["--max-context", str(cs)])
        return out

    if engine_kind == "rustingstrata-cuda13":
        found_ctx = False
        i = 0
        while i < len(args):
            tok = str(args[i])
            if tok == "--ctx":
                out.extend(["--ctx", str(cs)])
                found_ctx = True
                i += 2
                continue
            out.append(tok)
            i += 1
        if not found_ctx:
            out.extend(["--ctx", str(cs)])
        return out

    if engine_kind == "llamacpp":
        found_ctx = False
        i = 0
        while i < len(args):
            tok = str(args[i])
            if tok in ("-c", "--ctx-size"):
                out.extend([tok, str(cs)])
                found_ctx = True
                i += 2
                continue
            out.append(tok)
            i += 1
        if not found_ctx:
            out.extend(["-c", str(cs)])
        return out

    return list(args)


def apply_context_override_to_polystrata_config(cfg_data: dict[str, Any], context_size: int | None) -> dict[str, Any]:
    """Return a copy of a PolyStrata JSON config with --max-context overridden (and BasinKV auto-upgrade >= 256K)."""
    merged = dict(cfg_data)
    if not context_size:
        return merged
    pargs = list(merged.get("args") or [])
    merged["args"] = apply_context_override_to_args(pargs, "polystrata-18", int(context_size))
    return merged


class EngineSupervisor:
    """Supervises at most ONE GPU inference engine process at a time."""

    def __init__(self, poller: EngineHttpPoller) -> None:
        self._poller = poller
        self._job = WinJobObject()
        self._proc: subprocess.Popen | None = None
        self._state: str = "stopped"
        self._engine_kind: str | None = None
        self._profile_id: str | None = None
        self._model_id: str | None = None
        self._port: int = DEFAULT_ENGINE_PORT
        self._hot_swap = False
        self._started_at: float | None = None
        self._last_error: str | None = None
        self._expert_heat_configured = False
        self._vision_enabled = False
        self._want_high_priority = True
        self._child_priority_boosted = False
        self._metrics = ParsedEngineMetrics()
        self._active_chat_streams: int = 0
        self._last_gen_active_mono: float = 0.0
        self._gen_intensity: float = 0.0
        self._last_seen_counters: tuple[Any, ...] | None = None
        self._sse_live_tps: float | None = None
        self._sse_live_tps_mono: float = 0.0
        self._live_tg_tps: float | None = None
        self._last_tg_tps: float | None = None

        self._log_buffer: collections.deque[LogEntry] = collections.deque(maxlen=2000)
        self._log_listeners: list[Callable[[LogEntry], Any]] = []
        self._stop_tail = threading.Event()
        self._tail_threads: list[threading.Thread] = []
        self._lock = asyncio.Lock()

    @property
    def metrics(self) -> ParsedEngineMetrics:
        return self._metrics

    @property
    def port(self) -> int:
        return self._port

    def begin_chat_stream(self) -> None:
        self._active_chat_streams += 1
        self._last_gen_active_mono = time.monotonic()

    def report_live_stream_tps(self, tg_tps: float, tokens: int = 0) -> None:
        """Called every ~150ms during Quick Chat SSE streaming with rolling real tok/s."""
        if tg_tps > 0 and tg_tps <= 2000.0:
            self._sse_live_tps = round(float(tg_tps), 1)
            self._sse_live_tps_mono = time.monotonic()
            self._last_gen_active_mono = self._sse_live_tps_mono

    def end_chat_stream(self, final_tg_tps: float | None = None) -> None:
        self._active_chat_streams = max(0, self._active_chat_streams - 1)
        if final_tg_tps is not None and final_tg_tps > 0:
            self._last_tg_tps = round(float(final_tg_tps), 1)
        elif self._sse_live_tps is not None:
            self._last_tg_tps = self._sse_live_tps
        if self._active_chat_streams == 0:
            self._sse_live_tps = None
            self._sse_live_tps_mono = 0.0
            if final_tg_tps is not None and final_tg_tps > 0:
                self._live_tg_tps = None
        self._last_gen_active_mono = time.monotonic()

    def _compute_generation_state(
        self,
        engine_alive: bool,
        poller_streaming: bool,
        gpu_snap: dict[str, Any] | None,
    ) -> tuple[bool, float]:
        """Detect live generation across SSE, HTTP poller, log turns, and GPU compute surges."""
        now = time.monotonic()
        active_signal = False

        # Signal 1: Quick Chat SSE stream active
        if self._active_chat_streams > 0:
            active_signal = True

        # Signal 2: Engine HTTP endpoint explicitly reports processing/streaming
        if poller_streaming:
            active_signal = True

        # Signal 3: Fresh log turn / decode metrics or advancing counters within 3.0s
        if self._metrics.last_activity_mono > 0 and (now - self._metrics.last_activity_mono) <= 3.0:
            active_signal = True

        cur_counters = (
            self._metrics.reused_tokens,
            self._metrics.read_tokens,
            self._metrics.experts_swapped,
            self._metrics.mtp_total,
            self._metrics.pp_tps,
            self._metrics.tg_tps,
        )
        if self._last_seen_counters is not None and cur_counters != self._last_seen_counters:
            if any(v is not None for v in cur_counters):
                active_signal = True
        self._last_seen_counters = cur_counters

        # Signal 4: Engine loaded & real LLM GPU compute/PCIe surge (require >=45W alongside util_gpu
        # so Chrome WebGL visualizers at ~35W NEVER falsely trigger STREAMING while idle!)
        util_gpu = float((gpu_snap or {}).get("util_gpu_pct") or 0.0)
        power_w = float((gpu_snap or {}).get("power_w") or 0.0)
        pcie_total = float((gpu_snap or {}).get("pcie_rx_mbs") or 0.0) + float((gpu_snap or {}).get("pcie_tx_mbs") or 0.0)
        if engine_alive and ((util_gpu >= 65.0 and power_w >= 45.0) or power_w >= 58.0 or pcie_total >= 500.0):
            active_signal = True

        if active_signal:
            self._last_gen_active_mono = now

        # Hold active for 1.5s grace window so brief tool-call pauses don't flicker
        is_generating = (self._active_chat_streams > 0) or (
            self._last_gen_active_mono > 0 and (now - self._last_gen_active_mono) <= 1.5
        )

        # Compute smooth intensity scalar (0.28 .. 1.0 while generating, 0.0 when stopped)
        if is_generating:
            tg = float(self._metrics.tg_tps or 0.0)
            target = max(
                0.28,
                min(1.0, tg / 90.0),
                min(1.0, util_gpu / 95.0),
                min(1.0, max(0.0, (power_w - 15.0) / 85.0)),
                min(1.0, pcie_total / 1500.0),
            )
            if self._gen_intensity < 0.28:
                self._gen_intensity = target
            else:
                self._gen_intensity = self._gen_intensity * 0.45 + target * 0.55
        else:
            self._gen_intensity = self._gen_intensity * 0.65
            if self._gen_intensity < 0.02:
                self._gen_intensity = 0.0

        return is_generating, round(self._gen_intensity, 3)

    def add_log_listener(self, cb: Callable[[LogEntry], Any]) -> None:
        self._log_listeners.append(cb)

    def remove_log_listener(self, cb: Callable[[LogEntry], Any]) -> None:
        if cb in self._log_listeners:
            self._log_listeners.remove(cb)

    def get_recent_logs(self, limit: int = 200) -> list[LogEntry]:
        return list(self._log_buffer)[-max(1, min(2000, limit)) :]

    def _emit_log(self, stream: str, raw: str) -> None:
        clean = strip_ansi(raw).rstrip("\r\n")
        entry = LogEntry(
            ts_ms=int(time.time() * 1000),
            stream="stdout" if stream not in ("stderr", "sys") else stream,  # type: ignore[arg-type]
            raw=raw.rstrip("\r\n"),
            clean=clean,
        )
        self._log_buffer.append(entry)
        if stream != "sys":
            apply_log_line(self._metrics, clean)
        for cb in list(self._log_listeners):
            try:
                cb(entry)
            except Exception:
                pass

    def _tail_pipe(self, pipe, stream_name: str) -> None:
        try:
            for raw in iter(pipe.readline, b""):
                if self._stop_tail.is_set() and not raw:
                    break
                text = raw.decode("utf-8", errors="replace")
                if text:
                    self._emit_log(stream_name, text)
        except Exception:
            pass
        finally:
            try:
                pipe.close()
            except Exception:
                pass

    def _tail_file(self, path: Path, is_usage_jsonl: bool = False) -> None:
        """Tail an engine log file from end (or start if freshly truncated)."""
        pos = 0
        # Wait briefly for file to appear
        deadline = time.monotonic() + 20.0
        while not path.exists() and not self._stop_tail.is_set() and time.monotonic() < deadline:
            time.sleep(0.25)
        if not path.exists():
            return
        try:
            pos = path.stat().st_size
        except OSError:
            pos = 0
        while not self._stop_tail.is_set():
            try:
                if not path.exists():
                    time.sleep(0.3)
                    continue
                size = path.stat().st_size
                if size < pos:
                    pos = 0  # rotated/truncated
                if size > pos:
                    with open(path, "rb") as f:
                        f.seek(pos)
                        chunk = f.read(size - pos)
                        pos = f.tell()
                    for line in chunk.decode("utf-8", errors="replace").splitlines():
                        if not line.strip():
                            continue
                        if is_usage_jsonl:
                            apply_rustingstrata_usage_jsonl(self._metrics, line)
                            self._emit_log("sys", f"[usage] {line}")
                        else:
                            self._emit_log("stderr", line)
            except Exception:
                pass
            time.sleep(0.25)

    def _build_env(self, base_extra: dict[str, str] | None = None, is_rustingstrata: bool = False) -> dict[str, str]:
        env = os.environ.copy()
        path_parts: list[str] = []
        if is_rustingstrata and COMFY_NVRTC_DIR.exists():
            path_parts.append(str(COMFY_NVRTC_DIR))
            env.setdefault("STRATA_NVRTC", str(COMFY_NVRTC_DLL))
        if POLYSTRATA_CU13_DIR.exists():
            path_parts.append(str(POLYSTRATA_CU13_DIR))
        if path_parts:
            env["PATH"] = ";".join(path_parts) + ";" + env.get("PATH", "")
        if base_extra:
            for k, v in base_extra.items():
                env[str(k)] = str(v)
        return env

    async def _takeover_external_port(self, port: int) -> None:
        """Best-effort unload + terminate any unmanaged process listening on `port`."""
        try:
            import httpx
            async with httpx.AsyncClient(timeout=httpx.Timeout(3.0, connect=1.0), trust_env=False) as client:
                await client.post(f"http://127.0.0.1:{port}/v1/unload")
        except Exception:
            pass
        killed_pids: set[int] = set()
        try:
            import psutil
            my_pid = os.getpid()
            for conn in psutil.net_connections(kind="tcp"):
                if conn.status == psutil.CONN_LISTEN and conn.laddr and conn.laddr.port == port and conn.pid and conn.pid != my_pid:
                    killed_pids.add(int(conn.pid))
        except Exception:
            pass
        for pid in killed_pids:
            self._emit_log("sys", f"[takeover] Terminating external listener PID {pid} on :{port}")
            try:
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(pid)],
                    capture_output=True,
                    timeout=5.0,
                    creationflags=CREATE_NO_WINDOW,
                )
            except Exception:
                pass
        if killed_pids:
            await asyncio.sleep(0.6)

    async def start(self, req: EngineStartRequest, config_override_path: str | None = None) -> dict[str, Any]:
        async with self._lock:
            # Check if something already holds the target port
            alive, detected_kind, detected_model = await self._poller.probe_alive(req.port)
            if alive and not req.force_takeover:
                if self._proc and self._proc.poll() is None:
                    return {"ok": False, "status": self._state, "message": f"Engine already running on :{req.port} (PID {self._proc.pid}). Stop it first or pass force_takeover."}
                self._state = "external"
                self._engine_kind = detected_kind
                self._model_id = detected_model
                self._port = req.port
                return {"ok": False, "status": "external", "message": f"External server already listening on :{req.port}. Stop it first or enable force_takeover."}

            if self._proc and self._proc.poll() is None:
                await self._stop_unlocked()
            elif alive and req.force_takeover:
                # External/unmanaged listener holds req.port — unload best-effort then kill its PID tree cleanly
                await self._takeover_external_port(req.port)

            self._stop_tail.set()
            for t in self._tail_threads:
                t.join(timeout=0.5)
            self._tail_threads.clear()
            self._stop_tail.clear()
            self._metrics.reset()
            self._last_error = None
            self._port = req.port
            self._engine_kind = req.engine_kind
            self._profile_id = req.profile_id
            self._hot_swap = req.engine_kind == "polystrata-hotswap"
            self._expert_heat_configured = False
            self._vision_enabled = False

            extra_log_files: list[tuple[Path, bool]] = []
            cwd = str(POLYSTRATA_TERMINAL_DIR)
            env_extra = dict(req.env or {})

            if req.engine_kind in ("polystrata-18", "polystrata-hotswap"):
                if not POLYSTRATA_VENV_PYTHON.exists() or not POLYSTRATA_18_EXE.exists():
                    self._state = "error"
                    self._last_error = "PolyStrata venv python or strata-poly.exe not found."
                    return {"ok": False, "status": "error", "message": self._last_error}
                pid = req.profile_id or "strata-qwen4-xxs-64k-nvfp4"
                if config_override_path and Path(config_override_path).is_file():
                    cfg_path = config_override_path
                    cfg_data = read_json_safe(Path(config_override_path))
                    self._profile_id = pid
                else:
                    rec = get_profile(pid)
                    if not rec:
                        self._state = "error"
                        self._last_error = f"Profile not found: {pid}"
                        return {"ok": False, "status": "error", "message": self._last_error}
                    cfg_path = rec.path
                    cfg_data = rec.config
                    self._profile_id = rec.id
                if req.context_size or "expert_profile_save" in cfg_data or "expert_profile_save_every" in cfg_data:
                    from backend.config import RUNTIME_SCRIPTS_DIR
                    from backend.services.config_sync import atomic_write_utf8
                    cleaned_cfg = dict(cfg_data)
                    cleaned_cfg.pop("expert_profile_save", None)
                    cleaned_cfg.pop("expert_profile_save_every", None)
                    if req.context_size:
                        cleaned_cfg = apply_context_override_to_polystrata_config(cleaned_cfg, req.context_size)
                    suffix = f"-ctx{req.context_size}" if req.context_size else "-safe"
                    cfg_data = cleaned_cfg
                    override_file = RUNTIME_SCRIPTS_DIR / f"{pid}{suffix}.json"
                    RUNTIME_SCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
                    atomic_write_utf8(override_file, json.dumps(cfg_data, indent=2, ensure_ascii=False) + "\n", create_backup=False)
                    cfg_path = str(override_file)
                self._model_id = cfg_data.get("model_name") or self._profile_id
                self._expert_heat_configured = bool(str(cfg_data.get("expert_profile_save") or "").strip())
                self._vision_enabled = isinstance(cfg_data.get("vision"), dict) and bool(cfg_data["vision"].get("mmproj"))
                log_file = cfg_data.get("log")
                if isinstance(log_file, str) and log_file.strip():
                    extra_log_files.append((Path(log_file), False))
                cmd = [
                    str(POLYSTRATA_VENV_PYTHON),
                    "-m",
                    "serve.server",
                    "--engine",
                    "strata",
                    "--config",
                    cfg_path,
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(req.port),
                ]
                if req.engine_kind == "polystrata-hotswap":
                    cmd.extend(["--switch-on-request", "--idle-unload", "600"])
                # Default winning lossless env vars (never overrides explicit profile env)
                env_extra.setdefault("STRATA_POLY_TRIM_STACK", "0")
                env_extra.setdefault("STRATA_IO_THREADS", "64")
                env_extra.setdefault("STRATA_QWEN4_PLE_AHEAD", "1")
                env = self._build_env(env_extra, is_rustingstrata=False)
                cwd = str(cfg_data.get("cwd") or POLYSTRATA_TERMINAL_DIR)

            elif req.engine_kind == "rustingstrata-cuda13":
                if not RUSTINGSTRATA_EXE.exists():
                    self._state = "error"
                    self._last_error = f"RustingStrata not found: {RUSTINGSTRATA_EXE}"
                    return {"ok": False, "status": "error", "message": self._last_error}
                LOGS_DIR.mkdir(parents=True, exist_ok=True)
                model_path = req.model_path or r"D:\models\Cyber-Tiel-Coder-35B-A3B-MTP-UD-IQ4_XS.gguf"
                self._model_id = Path(model_path).stem
                args = list(req.args) if req.args else [
                    "--gpu", "--backend", "cuda", "--ctx", "32768", "--kv", "q4",
                    "--chunk", "1024", "--vram-margin", "512", "--mtp", "2",
                    "--prefill-cpu", "--threads", "8",
                ]
                args = apply_context_override_to_args(args, "rustingstrata-cuda13", req.context_size)
                # Ensure --addr 127.0.0.1:<port> (rejects --host/--port!)
                filtered: list[str] = []
                skip_next = False
                for a in args:
                    if skip_next:
                        skip_next = False
                        continue
                    if a in ("--host", "--port", "--addr"):
                        skip_next = True
                        continue
                    filtered.append(a)
                cmd = [
                    str(RUSTINGSTRATA_EXE),
                    "serve",
                    "--model",
                    model_path,
                    *filtered,
                    "--addr",
                    f"127.0.0.1:{req.port}",
                    "--usage-log",
                    str(RUSTINGSTRATA_USAGE_LOG),
                ]
                extra_log_files.append((RUSTINGSTRATA_USAGE_LOG, True))
                env = self._build_env(env_extra, is_rustingstrata=True)
                cwd = str(RUSTINGSTRATA_EXE.parent)

            elif req.engine_kind == "llamacpp":
                if not LLAMACPP_EXE.exists():
                    self._state = "error"
                    self._last_error = f"llama-server.exe not found: {LLAMACPP_EXE}"
                    return {"ok": False, "status": "error", "message": self._last_error}
                model_path = req.model_path or r"D:\models\Cyber-Tiel-Coder-35B-A3B-MTP-UD-IQ4_XS.gguf"
                self._model_id = Path(model_path).stem
                args = list(req.args) if req.args else ["-fit", "on", "-c", "32768", "-t", "8", "--metrics", "--slots"]
                args = apply_context_override_to_args(args, "llamacpp", req.context_size)
                if req.mmproj_path:
                    args.extend(["--mmproj", req.mmproj_path])
                cmd = [
                    str(LLAMACPP_EXE),
                    "-m",
                    model_path,
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(req.port),
                    *args,
                ]
                env = self._build_env(env_extra, is_rustingstrata=False)
                cwd = str(LLAMACPP_EXE.parent)
            else:
                return {"ok": False, "status": "error", "message": f"Unknown engine_kind: {req.engine_kind}"}

            # Launch inside Win32 Job Object with KILL_ON_JOB_CLOSE
            cflags = CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
            if req.high_priority:
                cflags |= HIGH_PRIORITY_CLASS

            self._job.create()
            try:
                self._proc = subprocess.Popen(
                    cmd,
                    cwd=cwd,
                    env=env,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    creationflags=cflags,
                )
                # Assign process handle to Job Object
                self._job.assign(int(self._proc._handle))  # type: ignore[attr-defined]
            except Exception as exc:
                self._state = "error"
                self._last_error = str(exc)
                self._emit_log("sys", f"[error] Failed to spawn engine: {exc}")
                return {"ok": False, "status": "error", "message": str(exc)}

            self._state = "loading"
            self._started_at = time.monotonic()
            # Auto-sync active model + effective contextWindow to ~/.pi/agent/models.json
            try:
                from backend.services.pi_runner import ensure_pi_model_registered
                eff_ctx: int | None = int(req.context_size) if req.context_size else None
                if eff_ctx is None:
                    for flag in ("--max-context", "--ctx", "-c", "--ctx-size"):
                        if flag in cmd:
                            idx = cmd.index(flag)
                            if idx + 1 < len(cmd) and str(cmd[idx + 1]).isdigit():
                                eff_ctx = int(cmd[idx + 1])
                                break
                if eff_ctx is None and req.engine_kind in ("polystrata-18", "polystrata-hotswap"):
                    pargs = list(cfg_data.get("args") or []) if isinstance(cfg_data, dict) else []
                    if "--max-context" in pargs:
                        idx = pargs.index("--max-context")
                        if idx + 1 < len(pargs) and str(pargs[idx + 1]).isdigit():
                            eff_ctx = int(pargs[idx + 1])
                if self._model_id and eff_ctx:
                    ensure_pi_model_registered(self._model_id, context_window=eff_ctx)
            except Exception:
                pass
            self._want_high_priority = bool(req.high_priority)
            self._child_priority_boosted = False
            if self._want_high_priority:
                threading.Thread(
                    target=self._boost_child_tree_priority,
                    args=(self._proc.pid,),
                    daemon=True,
                ).start()
            self._emit_log("sys", f"[cockpit] Started {req.engine_kind} (PID {self._proc.pid}): {' '.join(cmd)}")

            if self._proc.stdout:
                t_out = threading.Thread(target=self._tail_pipe, args=(self._proc.stdout, "stdout"), daemon=True)
                t_out.start()
                self._tail_threads.append(t_out)
            if self._proc.stderr:
                t_err = threading.Thread(target=self._tail_pipe, args=(self._proc.stderr, "stderr"), daemon=True)
                t_err.start()
                self._tail_threads.append(t_err)
            for path, is_jsonl in extra_log_files:
                t_f = threading.Thread(target=self._tail_file, args=(path, is_jsonl), daemon=True)
                t_f.start()
                self._tail_threads.append(t_f)

            return {"ok": True, "status": "loading", "pid": self._proc.pid, "message": f"Launched {req.engine_kind} on :{req.port}"}

    async def _stop_unlocked(self) -> dict[str, Any]:
        self._stop_tail.set()
        if self._engine_kind in ("polystrata-18", "polystrata-hotswap"):
            try:
                await self._poller.post_control(self._port, "/v1/unload", {})
            except Exception:
                pass

        if self._proc and self._proc.poll() is None:
            try:
                os.kill(self._proc.pid, CTRL_BREAK_EVENT)
            except Exception:
                pass
            for _ in range(16):
                if self._proc.poll() is not None:
                    break
                await asyncio.sleep(0.25)

        self._job.terminate()
        if self._proc and self._proc.poll() is None:
            try:
                self._proc.kill()
                self._proc.wait(timeout=3.0)
            except Exception:
                pass

        pid = self._proc.pid if self._proc else None
        self._proc = None
        self._state = "stopped"
        self._started_at = None
        self._last_error = None
        self._vision_enabled = False
        self._metrics.reset()
        self._poller.reset_counters()
        self._sse_live_tps = None
        self._sse_live_tps_mono = 0.0
        self._live_tg_tps = None
        self._last_tg_tps = None
        self._emit_log("sys", f"[cockpit] Stopped engine (previous PID {pid}).")
        return {"ok": True, "status": "stopped", "message": "Engine stopped and job tree terminated."}

    async def stop(self) -> dict[str, Any]:
        async with self._lock:
            return await self._stop_unlocked()

    def _boost_child_tree_priority(self, parent_pid: int) -> bool:
        """Boost serve.server's child strata-poly.exe (reset to Normal by subprocess CREATE_NO_WINDOW) to HIGH_PRIORITY_CLASS."""
        import psutil
        boosted = False
        for delay in (0.5, 1.5, 3.0, 5.0):
            if self._proc is None or self._proc.poll() is not None:
                return boosted
            try:
                parent = psutil.Process(parent_pid)
                for child in parent.children(recursive=True):
                    nm = (child.name() or "").lower()
                    if any(k in nm for k in ("strata-poly", "rustingstrata", "llama-server")):
                        try:
                            if child.nice() != psutil.HIGH_PRIORITY_CLASS:
                                child.nice(psutil.HIGH_PRIORITY_CLASS)
                            boosted = True
                        except Exception:
                            pass
                if boosted:
                    self._child_priority_boosted = True
                    return True
            except Exception:
                pass
            time.sleep(delay)
        return boosted

    async def refresh_and_snapshot(self, gpu_snap: dict[str, Any] | None = None) -> EngineTelemetry:
        # Check managed process health
        if self._proc is not None:
            rc = self._proc.poll()
            if rc is not None:
                self._emit_log("sys", f"[cockpit] Engine process exited with code {rc}.")
                if rc != 0:
                    self._state = "error"
                    self._last_error = f"Process exited with code {rc}"
                else:
                    self._state = "stopped"
                self._proc = None
                self._started_at = None
                self._last_gen_active_mono = 0.0
                self._gen_intensity = 0.0
                self._job.close()

        # Poll HTTP telemetry when running or probing external server
        poll_info = await self._poller.poll_metrics(self._port, self._engine_kind, self._metrics)
        managed_alive = self._proc is not None and self._proc.poll() is None
        engine_alive = managed_alive or poll_info["reachable"]
        is_generating, gen_intensity = self._compute_generation_state(
            engine_alive=engine_alive,
            poller_streaming=bool(poll_info["streaming"]),
            gpu_snap=gpu_snap,
        )

        # Resolve accurate live_tg_tps vs last_tg_tps (never falsely label stale turn as live!)
        now_m = time.monotonic()
        if self._metrics.tg_tps is not None and self._metrics.tg_tps > 0 and not is_generating:
            self._last_tg_tps = round(float(self._metrics.tg_tps), 1)
        elif self._metrics.tg_tps is not None and self._metrics.tg_tps > 0 and self._last_tg_tps is None:
            self._last_tg_tps = round(float(self._metrics.tg_tps), 1)

        sse_fresh = (
            self._sse_live_tps is not None
            and self._sse_live_tps_mono > 0
            and (now_m - self._sse_live_tps_mono) <= 1.8
        )
        poller_live_tps = poll_info.get("live_tg_tps")
        if is_generating:
            if sse_fresh:
                live_tps: float | None = self._sse_live_tps
            elif isinstance(poller_live_tps, (int, float)) and poller_live_tps > 0:
                live_tps = round(float(poller_live_tps), 1)
            else:
                live_tps = self._live_tg_tps if (now_m - self._last_gen_active_mono) <= 0.8 else None
            self._live_tg_tps = live_tps
            if live_tps is not None:
                # Re-weight intensity with real live tok/s
                gen_intensity = round(max(gen_intensity, min(1.0, live_tps / 90.0)), 3)
        else:
            if self._live_tg_tps is not None and self._live_tg_tps > 0:
                self._last_tg_tps = self._live_tg_tps
            self._live_tg_tps = None
            live_tps = None

        if not engine_alive:
            live_tps = None
            tg_source: str | None = "last" if self._last_tg_tps is not None else None
        elif live_tps is not None:
            tg_source = "live"
        elif self._last_tg_tps is not None:
            tg_source = "last"
        else:
            tg_source = None

        display_tg_tps = live_tps if live_tps is not None else self._last_tg_tps

        if managed_alive:
            if is_generating:
                self._state = "streaming"
            elif poll_info["reachable"] or self._metrics.ready_seen:
                self._state = "ready"
            else:
                self._state = "loading"
            if poll_info.get("model_id"):
                self._model_id = poll_info["model_id"]
        elif self._proc is None and poll_info["reachable"]:
            self._state = "streaming" if is_generating else "external"
            if poll_info.get("model_id"):
                self._model_id = poll_info["model_id"]
        elif self._proc is None and self._state in ("external", "ready", "streaming", "loading"):
            self._state = "stopped"
            is_generating = False
            gen_intensity = 0.0

        uptime = round(time.monotonic() - self._started_at, 1) if self._started_at is not None else None
        return EngineTelemetry(
            state=self._state,  # type: ignore[arg-type]
            engine_kind=self._engine_kind,
            profile_id=self._profile_id,
            model_id=self._model_id,
            port=self._port,
            pid=self._proc.pid if (self._proc and self._proc.poll() is None) else None,
            hot_swap_enabled=self._hot_swap,
            pp_tps=self._metrics.pp_tps,
            tg_tps=display_tg_tps,
            live_tg_tps=live_tps,
            last_tg_tps=self._last_tg_tps,
            tg_source=tg_source,  # type: ignore[arg-type]
            reused_tokens=self._metrics.reused_tokens,
            read_tokens=self._metrics.read_tokens,
            vram_experts_cached=self._metrics.vram_experts_cached,
            vram_experts_total=self._metrics.vram_experts_total,
            vram_expert_hit_pct=self._metrics.vram_expert_hit_pct,
            cpu_ms_per_tok=self._metrics.cpu_ms_per_tok,
            router_wait_ms=self._metrics.router_wait_ms,
            experts_swapped=self._metrics.experts_swapped,
            mtp_accept_pct=self._metrics.mtp_accept_pct,
            mtp_accepted=self._metrics.mtp_accepted,
            mtp_total=self._metrics.mtp_total,
            kv_mode=self._metrics.kv_mode,
            kv_fill_pct=self._metrics.extra.get("kv_fill_pct"),
            pressure_events=self._metrics.pressure_events,
            ram_warnings=self._metrics.ram_warnings,
            backend_label=self._metrics.backend_label,
            uptime_s=uptime,
            last_error=self._last_error,
            expert_heat_configured=self._expert_heat_configured,
            vision_enabled=self._vision_enabled,
            is_generating=is_generating,
            gen_intensity=gen_intensity,
        )

    async def shutdown(self) -> None:
        await self.stop()
