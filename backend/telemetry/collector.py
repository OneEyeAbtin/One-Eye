"""Adaptive telemetry collector (4 Hz streaming / 2 Hz visible idle / 0.2 Hz hidden)."""
from __future__ import annotations

import asyncio
import time
from typing import Any

from backend.schemas import GpuSnapshot, HostSnapshot, TelemetrySnapshot
from backend.services.process_mgr import EngineSupervisor
from backend.telemetry.dxgi_ctypes import DxgiBudgetProbe
from backend.telemetry.host_metrics import HostMetricsProbe
from backend.telemetry.nvml_ctypes import NvmlProbe


class TelemetryCollector:
    def __init__(
        self,
        nvml: NvmlProbe,
        dxgi: DxgiBudgetProbe,
        host: HostMetricsProbe,
        supervisor: EngineSupervisor,
    ) -> None:
        self.nvml = nvml
        self.dxgi = dxgi
        self.host = host
        self.supervisor = supervisor
        self._last_snapshot: TelemetrySnapshot | None = None
        self._baseline_dxgi_budget_mib: int | None = None
        self._client_visibility: dict[int, bool] = {}
        self._listeners: list[asyncio.Queue[TelemetrySnapshot]] = []
        self._task: asyncio.Task | None = None
        self._stop = asyncio.Event()

    def register_client(self, client_id: int) -> asyncio.Queue[TelemetrySnapshot]:
        q: asyncio.Queue[TelemetrySnapshot] = asyncio.Queue(maxsize=4)
        self._client_visibility[client_id] = True
        self._listeners.append(q)
        return q

    def unregister_client(self, client_id: int, q: asyncio.Queue[TelemetrySnapshot]) -> None:
        self._client_visibility.pop(client_id, None)
        if q in self._listeners:
            self._listeners.remove(q)

    def set_visibility(self, client_id: int, visible: bool) -> None:
        if client_id in self._client_visibility:
            self._client_visibility[client_id] = bool(visible)

    def resolve_dxgi_budget_mib(
        self,
        live_dxgi_mib: int | None,
        phys_total_mib: int | None,
        log_dxgi_budget_mib: int | None = None,
    ) -> int | None:
        """Keep dxgi_budget_mib representing the adapter's WDDM ceiling during heavy GPU load.

        On Windows WDDM, QueryVideoMemoryInfo().Budget is per-process: when strata-poly.exe
        holds ~6.8 GiB, the FastAPI daemon's own process budget shrinks to ~1.1 GiB.
        """
        cap = (phys_total_mib - 300) if (isinstance(phys_total_mib, int) and phys_total_mib > 1300) else None

        # Prefer exact engine-reported WDDM budget from PolyStrata's live pressure guard log
        if isinstance(log_dxgi_budget_mib, int) and log_dxgi_budget_mib > 2048:
            val = min(log_dxgi_budget_mib, cap) if cap is not None else log_dxgi_budget_mib
            if self._baseline_dxgi_budget_mib is None or val > self._baseline_dxgi_budget_mib:
                self._baseline_dxgi_budget_mib = val
            return val

        # Update high-water mark from live DXGI probe (capped below physical VRAM)
        if isinstance(live_dxgi_mib, int) and live_dxgi_mib > 0:
            sane_live = min(live_dxgi_mib, cap) if cap is not None else live_dxgi_mib
            if self._baseline_dxgi_budget_mib is None or sane_live > self._baseline_dxgi_budget_mib:
                self._baseline_dxgi_budget_mib = sane_live

        # If daemon booted while an engine already occupied VRAM, seed WDDM ceiling (~1 GiB reserved)
        if isinstance(phys_total_mib, int) and phys_total_mib > 2000:
            if self._baseline_dxgi_budget_mib is None or self._baseline_dxgi_budget_mib < (phys_total_mib // 2):
                self._baseline_dxgi_budget_mib = phys_total_mib - 1000

        if self._baseline_dxgi_budget_mib is None:
            return live_dxgi_mib
        return min(self._baseline_dxgi_budget_mib, cap) if cap is not None else self._baseline_dxgi_budget_mib

    def raw_gpu_and_host(self) -> tuple[dict[str, Any], dict[str, Any]]:
        gpu = self.nvml.sample()
        dx = self.dxgi.sample()
        gpu["dxgi_budget_mib"] = self.resolve_dxgi_budget_mib(
            live_dxgi_mib=dx.get("dxgi_budget_mib"),
            phys_total_mib=gpu.get("vram_phys_total_mib"),
            log_dxgi_budget_mib=self.supervisor.metrics.dxgi_budget_log_mib,
        )
        gpu["dxgi_avail_res_mib"] = dx.get("dxgi_avail_res_mib")
        host = self.host.sample()
        return gpu, host

    async def collect_once(self) -> TelemetrySnapshot:
        gpu_dict, host_dict = await asyncio.to_thread(self.raw_gpu_and_host)
        eng = await self.supervisor.refresh_and_snapshot(gpu_dict)
        gpu_dict["engine_vram_mib"] = self.supervisor.metrics.engine_vram_mib
        gpu_dict["engine_vram_source"] = self.supervisor.metrics.engine_vram_source
        snap = TelemetrySnapshot(
            ts_ms=int(time.time() * 1000),
            gpu=GpuSnapshot(**gpu_dict),
            host=HostSnapshot(**host_dict),
            engine=eng,
        )
        self._last_snapshot = snap
        return snap

    @property
    def last_snapshot(self) -> TelemetrySnapshot | None:
        return self._last_snapshot

    def _next_interval(self) -> float:
        if not self._listeners:
            return 2.0
        any_visible = any(self._client_visibility.values())
        if not any_visible:
            return 5.0  # 0.2 Hz when hidden
        if self._last_snapshot and (
            self._last_snapshot.engine.is_generating or self._last_snapshot.engine.state == "streaming"
        ):
            return 0.25  # 4 Hz during real active generation
        return 1.0  # 1 Hz visible idle (zero unnecessary polling noise)

    async def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                snap = await self.collect_once()
                for q in list(self._listeners):
                    if q.full():
                        try:
                            q.get_nowait()
                        except asyncio.QueueEmpty:
                            pass
                    try:
                        q.put_nowait(snap)
                    except asyncio.QueueFull:
                        pass
            except Exception:
                pass
            interval = self._next_interval()
            try:
                await asyncio.wait_for(self._stop.wait(), timeout=interval)
            except asyncio.TimeoutError:
                pass

    def start(self) -> None:
        self._stop.clear()
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        self._stop.set()
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
