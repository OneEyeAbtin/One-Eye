"""Host CPU (real Win32 P/E-core topology), DDR5 RAM, Windows commit/pagefile, and disk probe."""
from __future__ import annotations

import ctypes
import os
import threading
import time
import winreg
from ctypes import wintypes

import psutil

from backend.config import DRIVE_CRITICAL_FREE_GB, DRIVE_WARN_FREE_GB

RelationProcessorCore = 0


class _GROUP_AFFINITY(ctypes.Structure):
    _fields_ = [
        ("Mask", ctypes.c_size_t),
        ("Group", wintypes.WORD),
        ("Reserved", wintypes.WORD * 3),
    ]


class _PERFORMANCE_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("CommitTotal", ctypes.c_size_t),
        ("CommitLimit", ctypes.c_size_t),
        ("CommitPeak", ctypes.c_size_t),
        ("PhysicalTotal", ctypes.c_size_t),
        ("PhysicalAvailable", ctypes.c_size_t),
        ("SystemCache", ctypes.c_size_t),
        ("KernelTotal", ctypes.c_size_t),
        ("KernelPaged", ctypes.c_size_t),
        ("KernelNonpaged", ctypes.c_size_t),
        ("PageSize", ctypes.c_size_t),
        ("HandleCount", wintypes.DWORD),
        ("ProcessCount", wintypes.DWORD),
        ("ThreadCount", wintypes.DWORD),
    ]


def _read_cpu_name() -> str:
    try:
        key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
        name, _ = winreg.QueryValueEx(key, "ProcessorNameString")
        winreg.CloseKey(key)
        return str(name).strip()
    except Exception:
        return "Intel Core i9-14900HX"


def _detect_pe_topology() -> tuple[list[list[int]], list[list[int]]]:
    """Query Win32 GetLogicalProcessorInformationEx for real P-core vs E-core logical CPU lists.

    Returns (p_core_groups, e_core_groups), where each item is the list of logical CPU indices
    belonging to that physical core.
    """
    p_groups: list[list[int]] = []
    e_groups: list[list[int]] = []
    try:
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        buf_len = wintypes.DWORD(0)
        k32.GetLogicalProcessorInformationEx(RelationProcessorCore, None, ctypes.byref(buf_len))
        if buf_len.value == 0:
            raise RuntimeError("Empty processor info buffer")
        buf = (ctypes.c_ubyte * buf_len.value)()
        if not k32.GetLogicalProcessorInformationEx(RelationProcessorCore, buf, ctypes.byref(buf_len)):
            raise RuntimeError("GetLogicalProcessorInformationEx failed")

        offset = 0
        raw = bytes(buf)
        # SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX:
        #   DWORD Relationship (0..4)
        #   DWORD Size (4..8)
        #   PROCESSOR_RELATIONSHIP:
        #     BYTE Flags (8)
        #     BYTE EfficiencyClass (9)
        #     BYTE Reserved[20] (10..30)
        #     WORD GroupCount (30..32)
        #     GROUP_AFFINITY GroupMask[GroupCount] (32..)
        while offset + 32 <= len(raw):
            rel = int.from_bytes(raw[offset : offset + 4], "little")
            size = int.from_bytes(raw[offset + 4 : offset + 8], "little")
            if size <= 0 or offset + size > len(raw):
                break
            if rel == RelationProcessorCore:
                eff_class = raw[offset + 9]
                group_count = int.from_bytes(raw[offset + 30 : offset + 32], "little")
                logical: list[int] = []
                g_off = offset + 32
                for _ in range(group_count):
                    if g_off + ctypes.sizeof(_GROUP_AFFINITY) > offset + size:
                        break
                    ga = _GROUP_AFFINITY.from_buffer_copy(raw[g_off : g_off + ctypes.sizeof(_GROUP_AFFINITY)])
                    base = int(ga.Group) * 64
                    mask = int(ga.Mask)
                    for bit in range(64):
                        if mask & (1 << bit):
                            logical.append(base + bit)
                    g_off += ctypes.sizeof(_GROUP_AFFINITY)
                if logical:
                    if eff_class > 0:
                        p_groups.append(sorted(logical))
                    else:
                        e_groups.append(sorted(logical))
            offset += size
    except Exception:
        pass

    # Fallback if hybrid efficiency class wasn't reported (known i9-14900HX layout)
    total_logical = psutil.cpu_count(logical=True) or 32
    if not p_groups and not e_groups:
        if total_logical >= 32:
            p_groups = [[i * 2, i * 2 + 1] for i in range(8)]
            e_groups = [[i] for i in range(16, 32)]
        else:
            p_groups = [[i] for i in range(total_logical)]
    elif not e_groups and len(p_groups) == total_logical:
        # All cores same efficiency class; keep as p_groups
        pass

    p_groups.sort(key=lambda g: g[0])
    e_groups.sort(key=lambda g: g[0])
    return p_groups, e_groups


def _get_commit_info_gb() -> tuple[float, float]:
    try:
        psapi = ctypes.WinDLL("psapi", use_last_error=True)
        pi = _PERFORMANCE_INFORMATION()
        pi.cb = ctypes.sizeof(_PERFORMANCE_INFORMATION)
        if psapi.GetPerformanceInfo(ctypes.byref(pi), pi.cb):
            page = float(pi.PageSize)
            used_gb = (float(pi.CommitTotal) * page) / (1024.0 ** 3)
            limit_gb = (float(pi.CommitLimit) * page) / (1024.0 ** 3)
            return round(used_gb, 2), round(limit_gb, 2)
    except Exception:
        pass
    vm = psutil.virtual_memory()
    sm = psutil.swap_memory()
    used_gb = (vm.used + sm.used) / (1024.0 ** 3)
    limit_gb = (vm.total + sm.total) / (1024.0 ** 3)
    return round(used_gb, 2), round(limit_gb, 2)


class HostMetricsProbe:
    """Samples real P/E-core utilization, DDR5 RAM, commit/pagefile, and C:/D:/E: disk space."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.cpu_name = _read_cpu_name()
        self.p_groups, self.e_groups = _detect_pe_topology()
        self._drives = [d for d in ("C:", "D:", "E:") if os.path.exists(d + "\\")]
        self._disk_cache: tuple[float, list[dict]] = (0.0, [])
        # Prime psutil per-cpu counters once (non-blocking)
        psutil.cpu_percent(interval=None, percpu=True)

    def _sample_disks(self) -> list[dict]:
        now = time.monotonic()
        if self._disk_cache[1] and now - self._disk_cache[0] < 10.0:
            return self._disk_cache[1]
        disks: list[dict] = []
        for drv in self._drives:
            try:
                du = psutil.disk_usage(drv + "\\")
                total_gb = round(du.total / (1024.0 ** 3), 2)
                free_gb = round(du.free / (1024.0 ** 3), 2)
                pct_used = round(float(du.percent), 1)
                disks.append(
                    {
                        "drive": drv,
                        "total_gb": total_gb,
                        "free_gb": free_gb,
                        "pct_used": pct_used,
                        "warn": free_gb < DRIVE_WARN_FREE_GB or pct_used >= 90.0,
                        "critical": free_gb < DRIVE_CRITICAL_FREE_GB or pct_used >= 98.0,
                    }
                )
            except Exception:
                pass
        self._disk_cache = (now, disks)
        return disks

    def sample(self) -> dict:
        with self._lock:
            percpu = psutil.cpu_percent(interval=None, percpu=True)
            n = len(percpu)

            p_cores = [
                round(sum(percpu[i] for i in grp if i < n) / max(1, sum(1 for i in grp if i < n)), 1)
                for grp in self.p_groups
            ]
            e_cores = [
                round(sum(percpu[i] for i in grp if i < n) / max(1, sum(1 for i in grp if i < n)), 1)
                for grp in self.e_groups
            ]
            p_avg = round(sum(p_cores) / max(1, len(p_cores)), 1) if p_cores else 0.0
            e_avg = round(sum(e_cores) / max(1, len(e_cores)), 1) if e_cores else 0.0

            vm = psutil.virtual_memory()
            sm = psutil.swap_memory()
            commit_used, commit_limit = _get_commit_info_gb()

            return {
                "cpu_name": self.cpu_name,
                "p_core_count": len(p_cores),
                "e_core_count": len(e_cores),
                "p_core_avg_pct": p_avg,
                "e_core_avg_pct": e_avg,
                "p_cores": p_cores,
                "e_cores": e_cores,
                "ram_total_gb": round(vm.total / (1024.0 ** 3), 2),
                "ram_used_gb": round(vm.used / (1024.0 ** 3), 2),
                "ram_avail_gb": round(vm.available / (1024.0 ** 3), 2),
                "commit_used_gb": commit_used,
                "commit_limit_gb": commit_limit,
                "pagefile_total_gb": round(sm.total / (1024.0 ** 3), 2),
                "pagefile_used_gb": round(sm.used / (1024.0 ** 3), 2),
                "disks": self._sample_disks(),
            }
