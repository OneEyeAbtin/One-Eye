import { useEffect, useRef } from 'react';
import {
  subscribeTelemetry,
  useCockpitStore,
} from '../../store/cockpitStore';
import {
  createSpring,
  getSafeDpr,
  polarPoint,
  stepSpring,
} from '../../lib/spring';
import { readThemePalette } from '../../lib/theme';
import { fmtNum } from '../../lib/format';
import type { TelemetrySnapshot } from '../../types/cockpit';

const START_ANGLE = Math.PI * 0.78;
const SWEEP_SPAN = Math.PI * 1.44; // ~259° machined instrument arc

/**
 * Precision concentric Canvas2D instrument:
 * - Outer Arc: NVML physical VRAM vs live Windows WDDM DXGI cliff marker
 * - Middle Arc: Live PolyStrata/RustingStrata Expert Cache Hit %
 * - Inner Arc: Live MTP Draft Acceptance %
 *
 * Strictly zero fake math, zero shadowBlur, DPR capped <= 1.5,
 * dt-normalized critically damped springs, dirty-flag 0 FPS idle,
 * ResizeObserver cached size (zero per-frame getBoundingClientRect),
 * and immediate RAF pause on document.hidden.
 */
export function PrecisionTelemetryRing() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const snapshot = useCockpitStore((s) => s.snapshot);
  const themeVersion = useCockpitStore((s) => s.themeVersion);

  const engineState = snapshot?.engine.state ?? 'stopped';
  const gpu = snapshot?.gpu;
  const eng = snapshot?.engine;

  const springsRef = useRef({
    vramRatio: createSpring(0),
    dxgiRatio: createSpring(0.878),
    hitRatio: createSpring(0),
    mtpRatio: createSpring(0),
    phaseAngle: 0,
    liveTg: 0,
    streaming: false,
  });

  const drawRef = useRef<{
    rafId: number | null;
    lastMs: number;
    cssW: number;
    cssH: number;
    dpr: number;
    schedule: () => void;
  }>({
    rafId: null,
    lastMs: 0,
    cssW: 220,
    cssH: 220,
    dpr: 1,
    schedule: () => {},
  });

  // Update spring targets whenever real telemetry arrives
  useEffect(() => {
    const syncTargets = (snap: TelemetrySnapshot) => {
      const sp = springsRef.current;
      const total = snap.gpu.vram_phys_total_mib ?? 8188;
      const used = snap.gpu.vram_phys_used_mib;
      const dxgi = snap.gpu.dxgi_budget_mib;
      sp.vramRatio.target = used !== null && total > 0 ? Math.max(0, Math.min(1, used / total)) : 0;
      sp.dxgiRatio.target = dxgi !== null && dxgi > 0 && total > 0
        ? Math.max(0, Math.min(1, dxgi / total))
        : 0;
      sp.hitRatio.target = snap.engine.vram_expert_hit_pct !== null
        ? Math.max(0, Math.min(1, snap.engine.vram_expert_hit_pct / 100))
        : 0;
      sp.mtpRatio.target = snap.engine.mtp_accept_pct !== null
        ? Math.max(0, Math.min(1, snap.engine.mtp_accept_pct / 100))
        : 0;
      sp.liveTg = snap.engine.tg_tps ?? 0;
      sp.streaming = snap.engine.state === 'streaming' && sp.liveTg > 0;
      drawRef.current.schedule();
    };

    const current = useCockpitStore.getState().snapshot;
    if (current) syncTargets(current);
    return subscribeTelemetry(syncTargets);
  }, []);

  // Setup ResizeObserver + dirty-flag RAF renderer + visibilitychange pause
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const state = drawRef.current;

    const resize = (w: number, h: number) => {
      const size = Math.max(150, Math.min(w, h, 260));
      const dpr = getSafeDpr();
      state.cssW = size;
      state.cssH = size;
      state.dpr = dpr;
      canvas.style.width = `${size}px`;
      canvas.style.height = `${size}px`;
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
    };

    const renderFrame = (nowMs: number) => {
      state.rafId = null;
      if (document.visibilityState !== 'visible') return;

      const dtSec = state.lastMs > 0 ? Math.min((nowMs - state.lastMs) / 1000, 0.05) : 0.016;
      state.lastMs = nowMs;

      const sp = springsRef.current;
      const m1 = stepSpring(sp.vramRatio, dtSec, 110, 0.0008);
      const m2 = stepSpring(sp.dxgiRatio, dtSec, 110, 0.0008);
      const m3 = stepSpring(sp.hitRatio, dtSec, 95, 0.0008);
      const m4 = stepSpring(sp.mtpRatio, dtSec, 95, 0.0008);

      // Phase marker moves strictly proportional to live token streaming speed (still at 0 FPS when idle)
      if (sp.streaming) {
        const radPerSec = Math.min(sp.liveTg / 40, 2.5);
        sp.phaseAngle = (sp.phaseAngle + radPerSec * dtSec) % (Math.PI * 2);
      }

      const pal = readThemePalette();
      const { cssW, cssH, dpr } = state;
      const cx = cssW / 2;
      const cy = cssH / 2 + 4;
      const outerR = Math.min(cssW, cssH) * 0.42;
      const midR = outerR - 18;
      const innerR = outerR - 34;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      // Subtle machined outer graduation ticks (static geometry, zero blur)
      ctx.lineWidth = 1;
      for (let i = 0; i <= 24; i++) {
        const frac = i / 24;
        const a = START_ANGLE + SWEEP_SPAN * frac;
        const major = i % 6 === 0;
        const p1 = polarPoint(cx, cy, outerR + (major ? 10 : 8), a);
        const p2 = polarPoint(cx, cy, outerR + 13, a);
        ctx.strokeStyle = major ? pal.inkMuted : pal.borderDefault;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }

      // Track rings
      const drawArc = (r: number, width: number, ratio: number, color: string) => {
        if (ratio <= 0.001) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(cx, cy, r, START_ANGLE, START_ANGLE + SWEEP_SPAN * Math.min(1, ratio));
        ctx.stroke();
      };

      drawArc(outerR, 10, 1, pal.trackBg);
      drawArc(midR, 8, 1, pal.trackBg);
      drawArc(innerR, 6, 1, pal.trackBg);

      // Active value arcs
      const vramBreach = sp.dxgiRatio.value > 0 && sp.vramRatio.value >= sp.dxgiRatio.value * 0.96;
      drawArc(outerR, 10, sp.vramRatio.value, vramBreach ? pal.warn : pal.accent);
      if (sp.hitRatio.value > 0.001) {
        drawArc(midR, 8, sp.hitRatio.value, pal.ok);
      }
      if (sp.mtpRatio.value > 0.001) {
        drawArc(innerR, 6, sp.mtpRatio.value, pal.mtp);
      }

      // DXGI WDDM cliff marker tick crossing outer arc
      if (sp.dxgiRatio.value > 0.05) {
        const cliffA = START_ANGLE + SWEEP_SPAN * sp.dxgiRatio.value;
        const pIn = polarPoint(cx, cy, outerR - 8, cliffA);
        const pOut = polarPoint(cx, cy, outerR + 8, cliffA);
        ctx.strokeStyle = pal.err;
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'butt';
        ctx.beginPath();
        ctx.moveTo(pIn.x, pIn.y);
        ctx.lineTo(pOut.x, pOut.y);
        ctx.stroke();
      }

      // Streaming-only subtle orbital phase pip (completely stationary when not streaming)
      if (sp.streaming) {
        const pipR = innerR - 11;
        const p1 = polarPoint(cx, cy, pipR, sp.phaseAngle);
        const p2 = polarPoint(cx, cy, pipR, sp.phaseAngle + 0.55);
        ctx.strokeStyle = pal.accent;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(cx, cy, pipR, sp.phaseAngle, sp.phaseAngle + 0.55);
        ctx.stroke();
        ctx.fillStyle = pal.inkPrimary;
        ctx.beginPath();
        ctx.arc(p2.x, p2.y, 1.8, 0, Math.PI * 2);
        ctx.fill();
        void p1;
      }

      // Keep animating strictly while dirty (springs moving OR actively streaming)
      if (m1 || m2 || m3 || m4 || sp.streaming) {
        state.rafId = window.requestAnimationFrame(renderFrame);
      } else {
        state.lastMs = 0;
      }
    };

    state.schedule = () => {
      if (document.visibilityState !== 'visible') return;
      if (state.rafId === null) {
        state.rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    const rect = host.getBoundingClientRect();
    resize(rect.width || 220, rect.height || 220);
    state.schedule();

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        resize(entry.contentRect.width, entry.contentRect.height);
        state.schedule();
      }
    });
    ro.observe(host);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        state.lastMs = 0;
        state.schedule();
      } else if (state.rafId !== null) {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = null;
        state.lastMs = 0;
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      if (state.rafId !== null) {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
    };
  }, []);

  // Re-paint cleanly when user changes theme
  useEffect(() => {
    drawRef.current.schedule();
  }, [themeVersion]);

  const vramUsed = gpu?.vram_phys_used_mib ?? null;
  const vramTotal = gpu?.vram_phys_total_mib ?? null;
  const dxgiBudget = gpu?.dxgi_budget_mib ?? null;
  const hitPct = eng?.vram_expert_hit_pct ?? null;
  const mtpPct = eng?.mtp_accept_pct ?? null;
  const tgTps = eng?.tg_tps ?? null;
  const ppTps = eng?.pp_tps ?? null;

  const centerValue =
    engineState === 'loading'
      ? 'LOAD'
      : tgTps !== null
        ? fmtNum(tgTps, tgTps >= 100 ? 0 : 1)
        : engineState === 'ready'
          ? 'IDLE'
          : '—';

  const centerSub =
    engineState === 'streaming'
      ? 'tok/s live'
      : engineState === 'loading'
        ? 'initializing'
        : engineState === 'ready'
          ? 'engine ready'
          : 'standby';

  return (
    <section
      className="surface-panel rounded-lg p-4 flex flex-col justify-between min-h-[268px]"
      aria-label="VRAM and Inference Velocity Instrument"
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        <h2 className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
          VRAM &amp; Cache Velocity
        </h2>
        <span className="text-[11px] font-mono-tech tnum" style={{ color: 'var(--ink-muted)' }}>
          {eng?.backend_label ?? gpu?.name?.replace('NVIDIA GeForce ', '') ?? 'Awaiting probe'}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-[minmax(168px,194px)_1fr] items-center gap-3.5 flex-1">
        {/* Crisp Canvas2D Ring */}
        <div
          ref={hostRef}
          className="relative flex items-center justify-center mx-auto w-full h-[192px] max-w-[194px]"
        >
          <canvas ref={canvasRef} className="block" />
          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none pt-1">
            <span
              className="text-[26px] font-semibold font-mono-tech tnum leading-none tracking-tight"
              style={{ color: 'var(--ink-primary)' }}
            >
              {centerValue}
            </span>
            <span className="text-[11px] mt-1" style={{ color: 'var(--ink-muted)' }}>
              {centerSub}
            </span>
            {ppTps !== null && (
              <span className="text-[10px] font-mono-tech tnum mt-1" style={{ color: 'var(--ink-secondary)' }}>
                PP {fmtNum(ppTps, 0)} t/s
              </span>
            )}
          </div>
        </div>

        {/* Clean Aligned Tabular Legend (Zero Overlapping Floating Callouts!) */}
        <div className="space-y-3 min-w-0">
          <LegendRow
            swatch="var(--signal-accent)"
            label="VRAM"
            value={vramUsed !== null && vramTotal !== null ? `${fmtNum(vramUsed)} / ${fmtNum(vramTotal)} MiB` : '—'}
            sub={
              dxgiBudget !== null && vramUsed !== null
                ? `DXGI cliff ${fmtNum(dxgiBudget)} (${vramUsed <= dxgiBudget ? `+${fmtNum(dxgiBudget - vramUsed)} free` : `${fmtNum(vramUsed - dxgiBudget)} over`})`
                : 'DXGI budget unavailable'
            }
            subAlert={dxgiBudget !== null && vramUsed !== null && vramUsed > dxgiBudget * 0.96}
          />
          <LegendRow
            swatch="var(--signal-ok)"
            label="Expert Hit"
            value={hitPct !== null ? `${fmtNum(hitPct, 1)}%` : '—'}
            sub={
              eng?.vram_experts_cached !== null && eng?.vram_experts_cached !== undefined
                ? `${fmtNum(eng.vram_experts_cached)} / ${fmtNum(eng.vram_experts_total)} experts in VRAM`
                : 'No active expert cache'
            }
          />
          <LegendRow
            swatch="var(--signal-mtp)"
            label="MTP Accept"
            value={mtpPct !== null ? `${fmtNum(mtpPct, 1)}%` : '—'}
            sub={
              eng?.mtp_accepted !== null && eng?.mtp_accepted !== undefined
                ? `${fmtNum(eng.mtp_accepted)} / ${fmtNum(eng.mtp_total)} drafts accepted`
                : 'Draft telemetry inactive'
            }
          />
          <div
            className="pt-2 border-t flex items-center justify-between gap-2 text-[11px]"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <span className="whitespace-nowrap" style={{ color: 'var(--ink-muted)' }}>CPU / Swaps</span>
            <span className="font-mono-tech tnum whitespace-nowrap" style={{ color: 'var(--ink-secondary)' }}>
              {eng?.cpu_ms_per_tok !== null && eng?.cpu_ms_per_tok !== undefined
                ? `${fmtNum(eng.cpu_ms_per_tok, 2)} ms · ${fmtNum(eng.experts_swapped ?? 0)} swp`
                : '—'}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}

function LegendRow({
  swatch,
  label,
  value,
  sub,
  subAlert,
}: {
  swatch: string;
  label: string;
  value: string;
  sub: string;
  subAlert?: boolean;
}) {
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] whitespace-nowrap shrink-0" style={{ color: 'var(--ink-secondary)' }}>
          <span className="w-2 h-2 rounded-xs shrink-0" style={{ backgroundColor: swatch }} />
          {label}
        </span>
        <span className="text-[11px] font-mono-tech tnum font-medium whitespace-nowrap" style={{ color: 'var(--ink-primary)' }}>
          {value}
        </span>
      </div>
      <div
        className="text-[10px] font-mono-tech tnum pl-3.5 mt-0.5 whitespace-nowrap"
        style={{ color: subAlert ? 'var(--signal-warn)' : 'var(--ink-muted)' }}
      >
        {sub}
      </div>
    </div>
  );
}
