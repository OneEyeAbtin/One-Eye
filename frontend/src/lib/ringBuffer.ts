import type { TelemetrySnapshot } from '../types/cockpit';

/**
 * External mutable ring buffer for uPlot Canvas2D telemetry ribbons.
 * Keeps 4 Hz updates completely out of React state so forms/editors never re-render.
 */
export const RING_CAPACITY = 180; // ~45–90 s at 2–4 Hz

export interface TelemetryRingBuffer {
  timestamps: number[];
  tgTps: (number | null)[];
  mtpPct: (number | null)[];
  vramUsedMib: (number | null)[];
  dxgiBudgetMib: (number | null)[];
  pcieRxMbs: (number | null)[];
  pcieTxMbs: (number | null)[];
  gpuTempC: (number | null)[];
  gpuPowerW: (number | null)[];
  gpuUtilPct: (number | null)[];
  pCoreAvg: (number | null)[];
  eCoreAvg: (number | null)[];
  version: number;
}

export function createTelemetryRingBuffer(): TelemetryRingBuffer {
  return {
    timestamps: [],
    tgTps: [],
    mtpPct: [],
    vramUsedMib: [],
    dxgiBudgetMib: [],
    pcieRxMbs: [],
    pcieTxMbs: [],
    gpuTempC: [],
    gpuPowerW: [],
    gpuUtilPct: [],
    pCoreAvg: [],
    eCoreAvg: [],
    version: 0,
  };
}

export function pushTelemetrySample(buf: TelemetryRingBuffer, snap: TelemetrySnapshot): void {
  const sec = snap.ts_ms / 1000;
  // Ignore out-of-order duplicate timestamps
  if (buf.timestamps.length > 0 && sec <= buf.timestamps[buf.timestamps.length - 1]) {
    return;
  }

  buf.timestamps.push(sec);
  // Plot true real-time live tok/s ONLY when generating (clean 0/null when idle — never fake old turn as live!)
  const liveTg =
    snap.engine.live_tg_tps !== undefined
      ? snap.engine.live_tg_tps
      : snap.engine.is_generating || snap.engine.state === 'streaming'
        ? snap.engine.tg_tps
        : null;
  buf.tgTps.push(liveTg ?? (snap.engine.state === 'stopped' ? null : 0));
  buf.mtpPct.push(snap.engine.mtp_accept_pct);
  buf.vramUsedMib.push(snap.gpu.vram_phys_used_mib);
  buf.dxgiBudgetMib.push(snap.gpu.dxgi_budget_mib);
  buf.pcieRxMbs.push(snap.gpu.pcie_rx_mbs);
  buf.pcieTxMbs.push(snap.gpu.pcie_tx_mbs);
  buf.gpuTempC.push(snap.gpu.temp_c);
  buf.gpuPowerW.push(snap.gpu.power_w);
  buf.gpuUtilPct.push(snap.gpu.util_gpu_pct);
  buf.pCoreAvg.push(snap.host.p_core_avg_pct);
  buf.eCoreAvg.push(snap.host.e_core_avg_pct);

  if (buf.timestamps.length > RING_CAPACITY) {
    buf.timestamps.shift();
    buf.tgTps.shift();
    buf.mtpPct.shift();
    buf.vramUsedMib.shift();
    buf.dxgiBudgetMib.shift();
    buf.pcieRxMbs.shift();
    buf.pcieTxMbs.shift();
    buf.gpuTempC.shift();
    buf.gpuPowerW.shift();
    buf.gpuUtilPct.shift();
    buf.pCoreAvg.shift();
    buf.eCoreAvg.shift();
  }

  buf.version += 1;
}
