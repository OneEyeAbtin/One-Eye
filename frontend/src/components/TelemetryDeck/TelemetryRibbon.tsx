import { useEffect, useRef, useState } from 'react';
import uPlot from 'uplot';
import {
  subscribeTelemetry,
  telemetryRingBuffer,
  useCockpitStore,
} from '../../store/cockpitStore';
import { readThemePalette } from '../../lib/theme';
import { fmtNum } from '../../lib/format';

interface RibbonCardProps {
  title: string;
  primaryLabel: string;
  primaryValue: string;
  primaryColor: string;
  secondaryLabel: string;
  secondaryValue: string;
  secondaryColor: string;
  plotRef: React.RefObject<HTMLDivElement | null>;
}

function RibbonCard({
  title,
  primaryLabel,
  primaryValue,
  primaryColor,
  secondaryLabel,
  secondaryValue,
  secondaryColor,
  plotRef,
}: RibbonCardProps) {
  return (
    <div className="px-3.5 py-2.5 flex flex-col min-w-0">
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="text-[11px] font-medium truncate" style={{ color: 'var(--ink-primary)' }}>
          {title}
        </span>
        <div className="flex items-center gap-3 text-[10px] font-mono-tech tnum shrink-0">
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-0.5 rounded-full" style={{ backgroundColor: primaryColor }} />
            <span style={{ color: 'var(--ink-muted)' }}>{primaryLabel}</span>
            <span style={{ color: 'var(--ink-primary)' }}>{primaryValue}</span>
          </span>
          <span className="inline-flex items-center gap-1 hidden sm:inline-flex">
            <span className="w-2 h-0.5 rounded-full" style={{ backgroundColor: secondaryColor }} />
            <span style={{ color: 'var(--ink-muted)' }}>{secondaryLabel}</span>
            <span style={{ color: 'var(--ink-secondary)' }}>{secondaryValue}</span>
          </span>
        </div>
      </div>
      <div ref={plotRef} className="w-full h-[182px] min-w-0" />
    </div>
  );
}

/**
 * Triple Synchronized Real uPlot Canvas2D Telemetry Ribbons.
 * Driven 100% by the external mutable WebSocket ring buffer (zero fake waveforms!).
 */
export function TelemetryRibbon() {
  const snapshot = useCockpitStore((s) => s.snapshot);
  const themeVersion = useCockpitStore((s) => s.themeVersion);

  const velRef = useRef<HTMLDivElement | null>(null);
  const vramRef = useRef<HTMLDivElement | null>(null);
  const pcieRef = useRef<HTMLDivElement | null>(null);

  const [sampleCount, setSampleCount] = useState(0);

  useEffect(() => {
    const elVel = velRef.current;
    const elVram = vramRef.current;
    const elPcie = pcieRef.current;
    if (!elVel || !elVram || !elPcie) return;

    const pal = readThemePalette();
    const syncKey = uPlot.sync('cockpit-ribbons');

    const baseAxes = (unitRight?: string): uPlot.Axis[] => [
      {
        stroke: pal.chartAxis,
        font: '10px "JetBrains Mono", monospace',
        grid: { stroke: pal.chartGrid, width: 1 },
        ticks: { show: false },
        values: (_, ticks) =>
          ticks.map((ts) => {
            const d = new Date(ts * 1000);
            return `${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
          }),
        size: 20,
      },
      {
        stroke: pal.chartAxis,
        font: '10px "JetBrains Mono", monospace',
        grid: { stroke: pal.chartGrid, width: 1 },
        ticks: { show: false },
        size: 42,
      },
      ...(unitRight
        ? [
            {
              side: 1 as const,
              stroke: pal.chartAxis,
              font: '10px "JetBrains Mono", monospace',
              grid: { show: false },
              ticks: { show: false },
              scale: 'r',
              values: (_: uPlot, ticks: number[]) => ticks.map((v) => `${Math.round(v)}${unitRight}`),
              size: 38,
            },
          ]
        : []),
    ];

    const PLOT_H = 182;
    const uVel = new uPlot(
      {
        width: Math.max(180, elVel.clientWidth),
        height: PLOT_H,
        padding: [6, 4, 0, 0],
        legend: { show: false },
        cursor: { sync: { key: syncKey.key } },
        scales: {
          x: { time: false },
          y: { auto: true, range: (_, __, max) => [0, Math.max(100, Math.ceil(((max || 0) * 1.15) / 10) * 10)] },
          r: { auto: false, range: [0, 100] },
        },
        axes: baseAxes('%'),
        series: [
          {},
          {
            label: 'tok/s',
            stroke: pal.accent,
            width: 1.8,
            fill: pal.accentDim,
            spanGaps: false,
            scale: 'y',
          },
          {
            label: 'MTP %',
            stroke: pal.mtp,
            width: 1.4,
            spanGaps: true,
            scale: 'r',
          },
        ],
      },
      [[0], [null], [null]],
      elVel,
    );

    const uVram = new uPlot(
      {
        width: Math.max(180, elVram.clientWidth),
        height: PLOT_H,
        padding: [6, 6, 0, 0],
        legend: { show: false },
        cursor: { sync: { key: syncKey.key } },
        scales: {
          x: { time: false },
          y: { auto: false, range: [0, 8400] },
        },
        axes: [
          baseAxes()[0],
          {
            stroke: pal.chartAxis,
            font: '10px "JetBrains Mono", monospace',
            grid: { stroke: pal.chartGrid, width: 1 },
            ticks: { show: false },
            values: (_, ticks) => ticks.map((v) => `${(v / 1024).toFixed(1)}G`),
            size: 40,
          },
        ],
        series: [
          {},
          {
            label: 'VRAM MiB',
            stroke: pal.accent,
            width: 1.8,
            fill: pal.accentDim,
            spanGaps: true,
          },
          {
            label: 'DXGI Cliff',
            stroke: pal.err,
            width: 1.3,
            dash: [5, 4],
            spanGaps: true,
          },
        ],
      },
      [[0], [null], [null]],
      elVram,
    );

    const uPcie = new uPlot(
      {
        width: Math.max(180, elPcie.clientWidth),
        height: PLOT_H,
        padding: [6, 4, 0, 0],
        legend: { show: false },
        cursor: { sync: { key: syncKey.key } },
        scales: {
          x: { time: false },
          y: { auto: true, range: (_, __, max) => [0, Math.max(100, Math.ceil((max || 100) / 100) * 100)] },
          r: { auto: false, range: [0, 120] },
        },
        axes: baseAxes('W'),
        series: [
          {},
          {
            label: 'PCIe MB/s',
            stroke: pal.warn,
            width: 1.7,
            fill: pal.warnDim,
            spanGaps: true,
            scale: 'y',
          },
          {
            label: 'GPU W',
            stroke: pal.ok,
            width: 1.4,
            spanGaps: true,
            scale: 'r',
          },
        ],
      },
      [[0], [null], [null]],
      elPcie,
    );

    const pushData = () => {
      if (document.visibilityState !== 'visible') return;
      const b = telemetryRingBuffer;
      if (b.timestamps.length < 2) return;
      const xs = b.timestamps;
      const pcieSum = b.pcieRxMbs.map((rx, idx) => {
        const tx = b.pcieTxMbs[idx];
        if (rx === null && tx === null) return null;
        return (rx ?? 0) + (tx ?? 0);
      });
      uVel.setData([xs, b.tgTps, b.mtpPct]);
      uVram.setData([xs, b.vramUsedMib, b.dxgiBudgetMib]);
      uPcie.setData([xs, pcieSum, b.gpuPowerW]);
      setSampleCount(xs.length);
    };

    pushData();
    const unsub = subscribeTelemetry(pushData);

    const ro = new ResizeObserver(() => {
      uVel.setSize({ width: Math.max(160, elVel.clientWidth), height: PLOT_H });
      uVram.setSize({ width: Math.max(160, elVram.clientWidth), height: PLOT_H });
      uPcie.setSize({ width: Math.max(160, elPcie.clientWidth), height: PLOT_H });
    });
    ro.observe(elVel);
    ro.observe(elVram);
    ro.observe(elPcie);

    const onVis = () => {
      if (document.visibilityState === 'visible') pushData();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      unsub();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      uVel.destroy();
      uVram.destroy();
      uPcie.destroy();
    };
  }, [themeVersion]);

  const gpu = snapshot?.gpu;
  const eng = snapshot?.engine;
  const pcieTotal =
    gpu && (gpu.pcie_rx_mbs !== null || gpu.pcie_tx_mbs !== null)
      ? (gpu.pcie_rx_mbs ?? 0) + (gpu.pcie_tx_mbs ?? 0)
      : null;

  return (
    <section
      className="surface-panel overflow-hidden h-full flex flex-col justify-between min-h-[268px]"
      aria-label="Live uPlot Telemetry Ribbons"
    >
      <div
        className="flex items-center justify-between px-3.5 py-2 border-b text-[11px]"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-well)' }}
      >
        <span className="font-display font-bold tracking-wide uppercase" style={{ color: 'var(--ink-primary)' }}>
          Real-Time Telemetry Ribbons
        </span>
        <span className="font-mono-tech tnum text-[10px]" style={{ color: 'var(--ink-muted)' }}>
          uPlot Canvas2D · {sampleCount} live samples
        </span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x flex-1 items-center" style={{ borderColor: 'var(--border-subtle)' }}>
        <div style={{ borderColor: 'var(--border-subtle)' }}>
          <RibbonCard
            title="Decode & MTP"
            primaryLabel={eng?.live_tg_tps != null ? 'LIVE' : eng?.last_tg_tps != null ? 'LAST' : 'TG'}
            primaryValue={
              eng?.live_tg_tps != null
                ? `${fmtNum(eng.live_tg_tps, 1)}`
                : eng?.last_tg_tps != null
                  ? `${fmtNum(eng.last_tg_tps, 1)}`
                  : eng?.tg_tps != null
                    ? `${fmtNum(eng.tg_tps, 1)}`
                    : '—'
            }
            primaryColor="var(--signal-accent)"
            secondaryLabel="MTP"
            secondaryValue={eng?.mtp_accept_pct !== null && eng?.mtp_accept_pct !== undefined ? `${fmtNum(eng.mtp_accept_pct, 0)}%` : '—'}
            secondaryColor="var(--signal-mtp)"
            plotRef={velRef}
          />
        </div>
        <div style={{ borderColor: 'var(--border-subtle)' }}>
          <RibbonCard
            title="VRAM vs DXGI"
            primaryLabel="Used"
            primaryValue={gpu?.vram_phys_used_mib != null ? `${(gpu.vram_phys_used_mib / 1024).toFixed(2)}G` : '—'}
            primaryColor="var(--signal-accent)"
            secondaryLabel="Cliff"
            secondaryValue={gpu?.dxgi_budget_mib != null ? `${(gpu.dxgi_budget_mib / 1024).toFixed(2)}G` : '—'}
            secondaryColor="var(--signal-err)"
            plotRef={vramRef}
          />
        </div>
        <div style={{ borderColor: 'var(--border-subtle)' }}>
          <RibbonCard
            title="PCIe Bus & Power"
            primaryLabel="BUS"
            primaryValue={pcieTotal !== null ? `${fmtNum(pcieTotal, 0)}M` : '—'}
            primaryColor="var(--signal-warn)"
            secondaryLabel="PWR"
            secondaryValue={gpu?.power_w !== null && gpu?.power_w !== undefined ? `${fmtNum(gpu.power_w, 1)}W` : '—'}
            secondaryColor="var(--signal-ok)"
            plotRef={pcieRef}
          />
        </div>
      </div>
    </section>
  );
}
