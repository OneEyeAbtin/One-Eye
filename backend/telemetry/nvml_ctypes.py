"""Zero-dependency ctypes wrapper for C:\\Windows\\System32\\nvml.dll with nvidia-smi fallback."""
from __future__ import annotations

import ctypes
import subprocess
import threading
import time
from typing import Any

NVML_SUCCESS = 0
NVML_TEMPERATURE_GPU = 0
NVML_CLOCK_SM = 1
NVML_CLOCK_MEM = 2
NVML_PCIE_UTIL_TX_BYTES = 0
NVML_PCIE_UTIL_RX_BYTES = 1
NVML_VALUE_NOT_AVAILABLE = 0xFFFFFFFFFFFFFFFF

# Throttle reason bitmasks
_THROTTLE_BITS = [
    (0x0000000000000004, "sw_power_cap"),
    (0x0000000000000008, "hw_slowdown"),
    (0x0000000000000020, "sw_thermal"),
    (0x0000000000000040, "hw_thermal"),
    (0x0000000000000080, "hw_power_brake"),
]


class _NvmlMemory(ctypes.Structure):
    _fields_ = [
        ("total", ctypes.c_ulonglong),
        ("free", ctypes.c_ulonglong),
        ("used", ctypes.c_ulonglong),
    ]


class _NvmlUtilization(ctypes.Structure):
    _fields_ = [
        ("gpu", ctypes.c_uint),
        ("memory", ctypes.c_uint),
    ]


class _NvmlProcessInfoV3(ctypes.Structure):
    _fields_ = [
        ("pid", ctypes.c_uint),
        ("usedGpuMemory", ctypes.c_ulonglong),
        ("gpuInstanceId", ctypes.c_uint),
        ("computeInstanceId", ctypes.c_uint),
    ]


class NvmlProbe:
    """Thread-safe NVML hardware probe for RTX 4060 physical VRAM, clocks, power, temp & PCIe."""

    def __init__(self, gpu_index: int = 0) -> None:
        self._gpu_index = gpu_index
        self._lock = threading.Lock()
        self._lib: ctypes.WinDLL | None = None
        self._handle = ctypes.c_void_p()
        self._name = "Unknown NVIDIA GPU"
        self._available = False
        self._init_attempted = False
        self._fallback_cache: tuple[float, dict[str, Any]] | None = None
        self._init_nvml()

    def _init_nvml(self) -> None:
        self._init_attempted = True
        try:
            lib = ctypes.WinDLL(r"C:\Windows\System32\nvml.dll")
            if lib.nvmlInit_v2() != NVML_SUCCESS:
                return
            handle = ctypes.c_void_p()
            if lib.nvmlDeviceGetHandleByIndex_v2(self._gpu_index, ctypes.byref(handle)) != NVML_SUCCESS:
                return
            name_buf = ctypes.create_string_buffer(96)
            if lib.nvmlDeviceGetName(handle, name_buf, 96) == NVML_SUCCESS:
                self._name = name_buf.value.decode("utf-8", errors="replace").strip()
            self._lib = lib
            self._handle = handle
            self._available = True
        except Exception:
            self._lib = None
            self._available = False

    def shutdown(self) -> None:
        with self._lock:
            if self._lib is not None and self._available:
                try:
                    self._lib.nvmlShutdown()
                except Exception:
                    pass
                self._available = False
                self._lib = None

    def _get_process_pids(self) -> list[int]:
        if not self._lib or not self._available:
            return []
        pids: set[int] = set()
        for fn_name in (
            "nvmlDeviceGetComputeRunningProcesses_v3",
            "nvmlDeviceGetGraphicsRunningProcesses_v3",
        ):
            fn = getattr(self._lib, fn_name, None)
            if fn is None:
                continue
            count = ctypes.c_uint(64)
            arr = (_NvmlProcessInfoV3 * 64)()
            try:
                rc = fn(self._handle, ctypes.byref(count), arr)
                if rc == NVML_SUCCESS:
                    for i in range(min(count.value, 64)):
                        pid = int(arr[i].pid)
                        if pid > 0:
                            pids.add(pid)
                elif rc == 7:  # NVML_ERROR_INSUFFICIENT_SIZE
                    n = int(count.value)
                    if 0 < n <= 512:
                        arr2 = (_NvmlProcessInfoV3 * n)()
                        if fn(self._handle, ctypes.byref(count), arr2) == NVML_SUCCESS:
                            for i in range(min(count.value, n)):
                                pid = int(arr2[i].pid)
                                if pid > 0:
                                    pids.add(pid)
            except Exception:
                pass
        return sorted(pids)

    def _nvidia_smi_fallback(self) -> dict[str, Any]:
        now = time.monotonic()
        if self._fallback_cache and now - self._fallback_cache[0] < 1.0:
            return self._fallback_cache[1]
        data: dict[str, Any] = {
            "name": self._name,
            "available": False,
            "vram_phys_total_mib": None,
            "vram_phys_used_mib": None,
            "vram_phys_free_mib": None,
            "gpu_process_pids": [],
            "util_gpu_pct": None,
            "util_mem_pct": None,
            "sm_clock_mhz": None,
            "mem_clock_mhz": None,
            "temp_c": None,
            "power_w": None,
            "pcie_gen": None,
            "pcie_width": None,
            "pcie_rx_mbs": None,
            "pcie_tx_mbs": None,
            "throttle_flags": [],
        }
        try:
            proc = subprocess.run(
                [
                    "nvidia-smi",
                    f"--id={self._gpu_index}",
                    "--query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu,utilization.memory,clocks.sm,clocks.mem,temperature.gpu,power.draw,pcie.link.gen.current,pcie.link.width.current",
                    "--format=csv,noheader,nounits",
                ],
                capture_output=True,
                text=True,
                timeout=2.0,
                creationflags=0x08000000,  # CREATE_NO_WINDOW
            )
            if proc.returncode == 0 and proc.stdout.strip():
                parts = [p.strip() for p in proc.stdout.strip().splitlines()[0].split(",")]
                if len(parts) >= 12:
                    def _num(s: str, cast=float):
                        try:
                            return cast(float(s))
                        except Exception:
                            return None
                    data.update(
                        name=parts[0],
                        available=True,
                        vram_phys_total_mib=_num(parts[1], int),
                        vram_phys_used_mib=_num(parts[2], int),
                        vram_phys_free_mib=_num(parts[3], int),
                        util_gpu_pct=_num(parts[4], float),
                        util_mem_pct=_num(parts[5], float),
                        sm_clock_mhz=_num(parts[6], int),
                        mem_clock_mhz=_num(parts[7], int),
                        temp_c=_num(parts[8], int),
                        power_w=_num(parts[9], float),
                        pcie_gen=_num(parts[10], int),
                        pcie_width=_num(parts[11], int),
                    )
        except Exception:
            pass
        self._fallback_cache = (now, data)
        return data

    def sample(self) -> dict[str, Any]:
        with self._lock:
            if not self._available or self._lib is None:
                return self._nvidia_smi_fallback()
            lib = self._lib
            h = self._handle
            out: dict[str, Any] = {
                "name": self._name,
                "available": True,
                "vram_phys_total_mib": None,
                "vram_phys_used_mib": None,
                "vram_phys_free_mib": None,
                "gpu_process_pids": [],
                "util_gpu_pct": None,
                "util_mem_pct": None,
                "sm_clock_mhz": None,
                "mem_clock_mhz": None,
                "temp_c": None,
                "power_w": None,
                "pcie_gen": None,
                "pcie_width": None,
                "pcie_rx_mbs": None,
                "pcie_tx_mbs": None,
                "throttle_flags": [],
            }
            try:
                mem = _NvmlMemory()
                if lib.nvmlDeviceGetMemoryInfo(h, ctypes.byref(mem)) == NVML_SUCCESS:
                    out["vram_phys_total_mib"] = int(mem.total // (1024 * 1024))
                    out["vram_phys_used_mib"] = int(mem.used // (1024 * 1024))
                    out["vram_phys_free_mib"] = int(mem.free // (1024 * 1024))

                util = _NvmlUtilization()
                if lib.nvmlDeviceGetUtilizationRates(h, ctypes.byref(util)) == NVML_SUCCESS:
                    out["util_gpu_pct"] = float(util.gpu)
                    out["util_mem_pct"] = float(util.memory)

                sm_clk = ctypes.c_uint()
                if lib.nvmlDeviceGetClockInfo(h, NVML_CLOCK_SM, ctypes.byref(sm_clk)) == NVML_SUCCESS:
                    out["sm_clock_mhz"] = int(sm_clk.value)
                mem_clk = ctypes.c_uint()
                if lib.nvmlDeviceGetClockInfo(h, NVML_CLOCK_MEM, ctypes.byref(mem_clk)) == NVML_SUCCESS:
                    out["mem_clock_mhz"] = int(mem_clk.value)

                temp = ctypes.c_uint()
                if lib.nvmlDeviceGetTemperature(h, NVML_TEMPERATURE_GPU, ctypes.byref(temp)) == NVML_SUCCESS:
                    out["temp_c"] = int(temp.value)

                power_mw = ctypes.c_uint()
                if lib.nvmlDeviceGetPowerUsage(h, ctypes.byref(power_mw)) == NVML_SUCCESS:
                    out["power_w"] = round(float(power_mw.value) / 1000.0, 2)

                pgen = ctypes.c_uint()
                if lib.nvmlDeviceGetCurrPcieLinkGeneration(h, ctypes.byref(pgen)) == NVML_SUCCESS:
                    out["pcie_gen"] = int(pgen.value)
                pwidth = ctypes.c_uint()
                if lib.nvmlDeviceGetCurrPcieLinkWidth(h, ctypes.byref(pwidth)) == NVML_SUCCESS:
                    out["pcie_width"] = int(pwidth.value)

                tx_kb = ctypes.c_uint()
                if lib.nvmlDeviceGetPcieThroughput(h, NVML_PCIE_UTIL_TX_BYTES, ctypes.byref(tx_kb)) == NVML_SUCCESS:
                    out["pcie_tx_mbs"] = round(float(tx_kb.value) / 1024.0, 2)
                rx_kb = ctypes.c_uint()
                if lib.nvmlDeviceGetPcieThroughput(h, NVML_PCIE_UTIL_RX_BYTES, ctypes.byref(rx_kb)) == NVML_SUCCESS:
                    out["pcie_rx_mbs"] = round(float(rx_kb.value) / 1024.0, 2)

                reasons = ctypes.c_ulonglong()
                fn_thr = getattr(lib, "nvmlDeviceGetCurrentClocksThrottleReasons", None)
                if fn_thr and fn_thr(h, ctypes.byref(reasons)) == NVML_SUCCESS:
                    mask = int(reasons.value)
                    out["throttle_flags"] = [label for bit, label in _THROTTLE_BITS if mask & bit]

                out["gpu_process_pids"] = self._get_process_pids()
            except Exception:
                return self._nvidia_smi_fallback()
            return out
