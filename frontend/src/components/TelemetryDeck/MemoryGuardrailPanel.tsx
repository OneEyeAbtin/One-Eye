import { AlertTriangle, HardDrive, Thermometer, Zap, ArrowLeftRight } from 'lucide-react';
import { useCockpitStore } from '../../store/cockpitStore';
import { fmtNum } from '../../lib/format';

/**
 * Hairline-divided Memory, WDDM DXGI, Pagefile, Disk & GPU Sensor Guardrail Panel.
 * Zero nested card boxes; clean operational density.
 */
export function MemoryGuardrailPanel() {
  const snapshot = useCockpitStore((s) => s.snapshot);
  const gpu = snapshot?.gpu;
  const host = snapshot?.host;
  const eng = snapshot?.engine;

  const vramTotal = gpu?.vram_phys_total_mib ?? 8188;
  const vramUsed = gpu?.vram_phys_used_mib ?? 0;
  const dxgiBudget = gpu?.dxgi_budget_mib ?? 0;
  const engVram = gpu?.engine_vram_mib ?? 0;
  const desktopVram = Math.max(0, vramUsed - engVram);

  const engPct = vramTotal > 0 ? Math.min(100, (engVram / vramTotal) * 100) : 0;
  const deskPct = vramTotal > 0 ? Math.min(100 - engPct, (desktopVram / vramTotal) * 100) : 0;
  const dxgiPct = vramTotal > 0 && dxgiBudget > 0 ? Math.min(100, (dxgiBudget / vramTotal) * 100) : 0;

  const commitUsed = host?.commit_used_gb ?? 0;
  const commitLimit = host?.commit_limit_gb ?? 0;
  const commitPct = commitLimit > 0 ? Math.min(100, (commitUsed / commitLimit) * 100) : 0;
  const pfTotal = host?.pagefile_total_gb ?? 0;
  const pfWarn = pfTotal > 0 && pfTotal < 16;
  const commitCrit = commitPct >= 90;

  return (
    <section
      className="surface-panel rounded-lg p-4 flex flex-col justify-between min-h-[268px]"
      aria-label="Memory, Storage, and GPU Sensor Guardrails"
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
          Hardware Guardrails
        </h2>
        {gpu && gpu.throttle_flags.length > 0 ? (
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono-tech"
            style={{ backgroundColor: 'var(--signal-err-dim)', color: 'var(--signal-err)' }}
          >
            <AlertTriangle className="w-3 h-3" />
            {gpu.throttle_flags[0]}
          </span>
        ) : (
          <span className="text-[10px] font-mono-tech" style={{ color: 'var(--ink-muted)' }}>
            {gpu?.pcie_gen ? `PCIe Gen${gpu.pcie_gen} ×${gpu.pcie_width ?? '?'}` : 'PCIe —'}
          </span>
        )}
      </div>

      {/* 1. VRAM Breakdown */}
      <div className="space-y-1.5 pb-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between text-[11px]">
          <span style={{ color: 'var(--ink-secondary)' }}>VRAM Breakdown</span>
          <span className="font-mono-tech tnum" style={{ color: 'var(--ink-primary)' }}>
            {gpu ? `${fmtNum(vramUsed)} / ${fmtNum(vramTotal)} MiB` : '—'}
          </span>
        </div>
        <div className="relative h-2 rounded-full overflow-hidden flex" style={{ backgroundColor: 'var(--track-bg)' }}>
          <div
            className="h-full transition-[width] duration-200"
            style={{ width: `${engPct}%`, backgroundColor: 'var(--signal-accent)' }}
            title={`Engine VRAM: ${fmtNum(engVram)} MiB`}
          />
          <div
            className="h-full transition-[width] duration-200"
            style={{ width: `${deskPct}%`, backgroundColor: 'var(--ink-muted)', opacity: 0.65 }}
            title={`Desktop / WDDM / Other: ${fmtNum(desktopVram)} MiB`}
          />
          {dxgiPct > 0 && (
            <div
              className="absolute top-0 bottom-0 w-[2px]"
              style={{ left: `${dxgiPct}%`, backgroundColor: 'var(--signal-err)' }}
              title={`WDDM DXGI cliff budget: ${fmtNum(dxgiBudget)} MiB`}
            />
          )}
        </div>
        <div className="flex items-center justify-between text-[10px] font-mono-tech tnum" style={{ color: 'var(--ink-muted)' }}>
          <span>
            Engine {eng?.engine_kind ? `${fmtNum(engVram)} MiB` : '—'} · Other {gpu ? `${fmtNum(desktopVram)} MiB` : '—'}
          </span>
          <span style={{ color: 'var(--signal-err)' }}>
            {dxgiBudget > 0 ? `Cliff ${fmtNum(dxgiBudget)}` : 'Cliff —'}
          </span>
        </div>
      </div>

      {/* 2. DDR5 & Windows Commit / Pagefile */}
      <div className="space-y-1.5 py-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between text-[11px]">
          <span style={{ color: 'var(--ink-secondary)' }}>DDR5 &amp; Commit Charge</span>
          <span
            className="font-mono-tech tnum"
            style={{ color: commitCrit ? 'var(--signal-err)' : pfWarn ? 'var(--signal-warn)' : 'var(--ink-primary)' }}
          >
            {host ? `${fmtNum(commitUsed, 1)} / ${fmtNum(commitLimit, 1)} GB` : '—'}
          </span>
        </div>
        <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--track-bg)' }}>
          <div
            className="h-full transition-[width] duration-200"
            style={{
              width: `${commitPct}%`,
              backgroundColor: commitCrit ? 'var(--signal-err)' : pfWarn ? 'var(--signal-warn)' : 'var(--signal-ok)',
            }}
          />
        </div>
        <div className="flex items-center justify-between text-[10px] font-mono-tech tnum" style={{ color: pfWarn ? 'var(--signal-warn)' : 'var(--ink-muted)' }}>
          <span>RAM avail {host ? `${fmtNum(host.ram_avail_gb, 1)} GB` : '—'}</span>
          <span>
            Pagefile {host ? `${fmtNum(pfTotal, 2)} GB` : '—'}
            {pfWarn ? ' (<16G warn)' : ''}
          </span>
        </div>
      </div>

      {/* 3. Storage Free Space Guardrails (C:\ D:\ E:\) */}
      <div className="py-2.5 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center gap-1.5 text-[10px] mb-1.5" style={{ color: 'var(--ink-muted)' }}>
          <HardDrive className="w-3 h-3" />
          <span>Volume Free Space</span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {(host?.disks ?? []).slice(0, 3).map((d) => {
            const color = d.critical
              ? 'var(--signal-err)'
              : d.warn
                ? 'var(--signal-warn)'
                : 'var(--signal-ok)';
            const bg = d.critical
              ? 'var(--signal-err-dim)'
              : d.warn
                ? 'var(--signal-warn-dim)'
                : 'var(--bg-well)';
            return (
              <div
                key={d.drive}
                className="px-2 py-1.5 rounded text-center"
                style={{ backgroundColor: bg, border: `1px solid ${d.critical ? 'color-mix(in srgb, var(--signal-err) 40%, transparent)' : 'var(--border-subtle)'}` }}
                title={`${d.drive} ${fmtNum(d.free_gb, 2)} GB free (${fmtNum(d.pct_used, 1)}% used)`}
              >
                <div className="text-[10px] font-mono-tech font-medium" style={{ color }}>
                  {d.drive} {d.critical ? 'CRIT' : ''}
                </div>
                <div className="text-[11px] font-mono-tech tnum font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {fmtNum(d.free_gb, d.free_gb < 10 ? 2 : 1)}G
                </div>
              </div>
            );
          })}
          {!host && (
            <div className="col-span-3 text-[11px] font-mono-tech" style={{ color: 'var(--ink-muted)' }}>
              Awaiting disk telemetry…
            </div>
          )}
        </div>
      </div>

      {/* 4. Live GPU Thermals / Power / PCIe Throughput */}
      <div className="grid grid-cols-3 gap-2 pt-2.5 text-[11px]">
        <div>
          <div className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
            <Thermometer className="w-3 h-3" /> Temp / Util
          </div>
          <div className="font-mono-tech tnum mt-0.5" style={{ color: gpu?.temp_c && gpu.temp_c >= 83 ? 'var(--signal-err)' : 'var(--ink-primary)' }}>
            {gpu?.temp_c !== null && gpu?.temp_c !== undefined ? `${fmtNum(gpu.temp_c)}°C` : '—'}{' '}
            <span style={{ color: 'var(--ink-muted)' }}>
              {gpu?.util_gpu_pct !== null && gpu?.util_gpu_pct !== undefined ? `${fmtNum(gpu.util_gpu_pct)}%` : '—'}
            </span>
          </div>
        </div>
        <div>
          <div className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
            <Zap className="w-3 h-3" /> Power / SM
          </div>
          <div className="font-mono-tech tnum mt-0.5" style={{ color: 'var(--ink-primary)' }}>
            {gpu?.power_w !== null && gpu?.power_w !== undefined ? `${fmtNum(gpu.power_w, 1)}W` : '—'}{' '}
            <span style={{ color: 'var(--ink-muted)' }}>
              {gpu?.sm_clock_mhz !== null && gpu?.sm_clock_mhz !== undefined ? `${fmtNum(gpu.sm_clock_mhz)}` : ''}
            </span>
          </div>
        </div>
        <div>
          <div className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
            <ArrowLeftRight className="w-3 h-3" /> PCIe RX/TX
          </div>
          <div className="font-mono-tech tnum mt-0.5 truncate" style={{ color: 'var(--ink-primary)' }}>
            {gpu?.pcie_rx_mbs !== null && gpu?.pcie_rx_mbs !== undefined
              ? `${fmtNum(gpu.pcie_rx_mbs, 0)}/${fmtNum(gpu.pcie_tx_mbs ?? 0, 0)}`
              : '—'}
          </div>
        </div>
      </div>
    </section>
  );
}
