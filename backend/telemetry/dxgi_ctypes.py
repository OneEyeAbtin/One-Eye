"""Direct dxgi.dll (IDXGIFactory4 + IDXGIAdapter3::QueryVideoMemoryInfo) WDDM budget probe.

NOTE: QueryVideoMemoryInfo().CurrentUsage is per-process on Windows WDDM.
We expose ONLY dxgi_budget_mib and dxgi_avail_res_mib from DXGI. Physical system VRAM
comes from NVML nvmlDeviceGetMemoryInfo; engine-specific VRAM comes from PolyStrata log
`dxgi=X/Y MiB` lines.
"""
from __future__ import annotations

import ctypes
import threading
from ctypes import wintypes

DXGI_ERROR_NOT_FOUND = 0x887A0002
DXGI_MEMORY_SEGMENT_GROUP_LOCAL = 0
NVIDIA_VENDOR_ID = 0x10DE


class _GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", wintypes.DWORD),
        ("Data2", wintypes.WORD),
        ("Data3", wintypes.WORD),
        ("Data4", ctypes.c_ubyte * 8),
    ]


class _LUID(ctypes.Structure):
    _fields_ = [
        ("LowPart", wintypes.DWORD),
        ("HighPart", wintypes.LONG),
    ]


class _DXGI_ADAPTER_DESC1(ctypes.Structure):
    _fields_ = [
        ("Description", wintypes.WCHAR * 128),
        ("VendorId", wintypes.UINT),
        ("DeviceId", wintypes.UINT),
        ("SubSysId", wintypes.UINT),
        ("Revision", wintypes.UINT),
        ("DedicatedVideoMemory", ctypes.c_size_t),
        ("DedicatedSystemMemory", ctypes.c_size_t),
        ("SharedSystemMemory", ctypes.c_size_t),
        ("AdapterLuid", _LUID),
        ("Flags", wintypes.UINT),
    ]


class _DXGI_QUERY_VIDEO_MEMORY_INFO(ctypes.Structure):
    _fields_ = [
        ("Budget", ctypes.c_uint64),
        ("CurrentUsage", ctypes.c_uint64),
        ("AvailableForReservation", ctypes.c_uint64),
        ("CurrentReservation", ctypes.c_uint64),
    ]


# {1bc6ea02-ef36-464f-bf0c-21ca39e5168a}
IID_IDXGIFactory4 = _GUID(
    0x1BC6EA02, 0xEF36, 0x464F, (ctypes.c_ubyte * 8)(0xBF, 0x0C, 0x21, 0xCA, 0x39, 0xE5, 0x16, 0x8A)
)
# {645967A4-1392-4310-A798-8053CE3E93FD}
IID_IDXGIAdapter3 = _GUID(
    0x645967A4, 0x1392, 0x4310, (ctypes.c_ubyte * 8)(0xA7, 0x98, 0x80, 0x53, 0xCE, 0x3E, 0x93, 0xFD)
)


def _vtable_fn(obj: ctypes.c_void_p, index: int, restype, *argtypes):
    vtbl = ctypes.cast(obj, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    proto = ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)
    return proto(vtbl[index])


class DxgiBudgetProbe:
    """Queries live WDDM DXGI local memory budget for the NVIDIA adapter."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._dxgi = None
        self._available = False
        try:
            self._dxgi = ctypes.WinDLL("dxgi.dll")
            self._dxgi.CreateDXGIFactory1.argtypes = [ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p)]
            self._dxgi.CreateDXGIFactory1.restype = ctypes.c_long
            self._available = True
        except Exception:
            self._available = False

    def sample(self) -> dict[str, int | None]:
        result: dict[str, int | None] = {
            "dxgi_budget_mib": None,
            "dxgi_avail_res_mib": None,
        }
        if not self._available or self._dxgi is None:
            return result
        with self._lock:
            factory = ctypes.c_void_p()
            try:
                hr = self._dxgi.CreateDXGIFactory1(ctypes.byref(IID_IDXGIFactory4), ctypes.byref(factory))
                if hr != 0 or not factory.value:
                    return result
                enum_adapters1 = _vtable_fn(factory, 12, ctypes.c_long, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p))
                seen_luids: set[tuple[int, int]] = set()
                best_ded = -1
                idx = 0
                while True:
                    adapter = ctypes.c_void_p()
                    hr_a = enum_adapters1(factory, idx, ctypes.byref(adapter))
                    idx += 1
                    if (hr_a & 0xFFFFFFFF) == DXGI_ERROR_NOT_FOUND or not adapter.value:
                        break
                    if hr_a != 0:
                        continue
                    try:
                        get_desc1 = _vtable_fn(adapter, 10, ctypes.c_long, ctypes.POINTER(_DXGI_ADAPTER_DESC1))
                        desc = _DXGI_ADAPTER_DESC1()
                        if get_desc1(adapter, ctypes.byref(desc)) != 0:
                            continue
                        luid = (int(desc.AdapterLuid.LowPart), int(desc.AdapterLuid.HighPart))
                        if luid in seen_luids:
                            continue
                        seen_luids.add(luid)
                        if desc.VendorId == NVIDIA_VENDOR_ID and int(desc.DedicatedVideoMemory) > best_ded:
                            qi = _vtable_fn(adapter, 0, ctypes.c_long, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p))
                            adapter3 = ctypes.c_void_p()
                            if qi(adapter, ctypes.byref(IID_IDXGIAdapter3), ctypes.byref(adapter3)) == 0 and adapter3.value:
                                try:
                                    qinfo = _vtable_fn(
                                        adapter3,
                                        14,
                                        ctypes.c_long,
                                        wintypes.UINT,
                                        ctypes.c_int,
                                        ctypes.POINTER(_DXGI_QUERY_VIDEO_MEMORY_INFO),
                                    )
                                    info = _DXGI_QUERY_VIDEO_MEMORY_INFO()
                                    if qinfo(adapter3, 0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, ctypes.byref(info)) == 0:
                                        best_ded = int(desc.DedicatedVideoMemory)
                                        result["dxgi_budget_mib"] = int(info.Budget // (1024 * 1024))
                                        result["dxgi_avail_res_mib"] = int(info.AvailableForReservation // (1024 * 1024))
                                finally:
                                    _vtable_fn(adapter3, 2, ctypes.c_ulong)(adapter3)
                    finally:
                        _vtable_fn(adapter, 2, ctypes.c_ulong)(adapter)
            except Exception:
                pass
            finally:
                if factory.value:
                    try:
                        _vtable_fn(factory, 2, ctypes.c_ulong)(factory)
                    except Exception:
                        pass
        return result
