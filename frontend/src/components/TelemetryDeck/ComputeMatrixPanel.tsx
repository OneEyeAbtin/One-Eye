import { useEffect, useRef, useState } from 'react';
import { Flame, Cpu, Sparkles } from 'lucide-react';
import {
  subscribeTelemetry,
  useCockpitStore,
} from '../../store/cockpitStore';
import { getSafeDpr, stepEma } from '../../lib/spring';
import { readThemePalette } from '../../lib/theme';
import { api } from '../../lib/api';
import { fmtNum } from '../../lib/format';
import type { TelemetrySnapshot } from '../../types/cockpit';

function heatColorIndex(pct: number): 0 | 1 | 2 | 3 | 4 {
  if (pct < 8) return 0;
  if (pct < 28) return 1;
  if (pct < 55) return 2;
  if (pct < 80) return 3;
  return 4;
}

/**
 * 2-Tab Live Compute Matrix:
 * - Tab 1: Intel i9-14900HX 8 P-cores (0–15) vs 16 E-cores (16–31) driven by real psutil data.
 * - Tab 2: Live PolyStrata Expert Heat (GET /api/expert-heat) with graceful standby + 1-click enable.
 */
export function ComputeMatrixPanel() {
  const [tab, setTab] = useState<'cores' | 'experts'>('cores');
  const [hoverText, setHoverText] = useState<string | null>(null);
  const [enablingHeat, setEnablingHeat] = useState(false);

  const snapshot = useCockpitStore((s) => s.snapshot);
  const expertHeat = useCockpitStore((s) => s.expertHeat);
  const setExpertHeat = useCockpitStore((s) => s.setExpertHeat);
  const selectedProfileId = useCockpitStore((s) => s.selectedProfileId);
  const themeVersion = useCockpitStore((s) => s.themeVersion);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const coreCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const coreHostRef = useRef<HTMLDivElement | null>(null);
  const heatCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const heatHostRef = useRef<HTMLDivElement | null>(null);

  const coreValsRef = useRef<{
    pSmoothed: number[];
    eSmoothed: number[];
    pTarget: number[];
    eTarget: number[];
    rafId: number | null;
    lastMs: number;
    cssW: number;
    cssH: number;
    dpr: number;
    schedule: () => void;
  }>({
    pSmoothed: Array(8).fill(0),
    eSmoothed: Array(16).fill(0),
    pTarget: Array(8).fill(0),
    eTarget: Array(16).fill(0),
    rafId: null,
    lastMs: 0,
    cssW: 320,
    cssH: 175,
    dpr: 1,
    schedule: () => {},
  });

  // Subscribe to real core metrics
  useEffect(() => {
    const sync = (snap: TelemetrySnapshot) => {
      const st = coreValsRef.current;
      const p = snap.host.p_cores;
      const e = snap.host.e_cores;
      if (st.pTarget.length !== p.length) {
        st.pTarget = p.slice();
        st.pSmoothed = p.slice();
      } else {
        for (let i = 0; i < p.length; i++) st.pTarget[i] = p[i];
      }
      if (st.eTarget.length !== e.length) {
        st.eTarget = e.slice();
        st.eSmoothed = e.slice();
      } else {
        for (let i = 0; i < e.length; i++) st.eTarget[i] = e[i];
      }
      st.schedule();
    };
    const cur = useCockpitStore.getState().snapshot;
    if (cur) sync(cur);
    return subscribeTelemetry(sync);
  }, []);

  // Poll /api/expert-heat softly when experts tab is open
  useEffect(() => {
    if (tab !== 'experts') return;
    let alive = true;
    const load = () => {
      api
        .expertHeat()
        .then((res) => {
          if (alive) setExpertHeat(res);
        })
        .catch(() => {
          // ignore transient poll errors
        });
    };
    load();
    const id = window.setInterval(load, 5000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [tab, setExpertHeat]);

  // Draw i9-14900HX hybrid core matrix with dt-EMA + dirty-flag 0 FPS settled stop
  useEffect(() => {
    if (tab !== 'cores') return;
    const canvas = coreCanvasRef.current;
    const host = coreHostRef.current;
    if (!canvas || !host) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const st = coreValsRef.current;

    const resize = (w: number, h: number) => {
      const dpr = getSafeDpr();
      st.cssW = Math.max(180, w);
      st.cssH = Math.max(130, h);
      st.dpr = dpr;
      canvas.style.width = `${st.cssW}px`;
      canvas.style.height = `${st.cssH}px`;
      canvas.width = Math.round(st.cssW * dpr);
      canvas.height = Math.round(st.cssH * dpr);
    };

    const draw = (nowMs: number) => {
      st.rafId = null;
      if (document.visibilityState !== 'visible') return;
      const dtSec = st.lastMs > 0 ? Math.min((nowMs - st.lastMs) / 1000, 0.05) : 0.016;
      st.lastMs = nowMs;

      let dirty = false;
      for (let i = 0; i < st.pTarget.length; i++) {
        const next = stepEma(st.pSmoothed[i] ?? 0, st.pTarget[i], dtSec, 0.22);
        if (Math.abs(next - st.pTarget[i]) > 0.35) dirty = true;
        st.pSmoothed[i] = dirty ? next : st.pTarget[i];
      }
      for (let i = 0; i < st.eTarget.length; i++) {
        const next = stepEma(st.eSmoothed[i] ?? 0, st.eTarget[i], dtSec, 0.22);
        if (Math.abs(next - st.eTarget[i]) > 0.35) dirty = true;
        st.eSmoothed[i] = dirty ? next : st.eTarget[i];
      }

      const pal = readThemePalette();
      const { cssW, cssH, dpr } = st;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      const pCount = Math.max(1, st.pSmoothed.length);
      const eCount = Math.max(1, st.eSmoothed.length);
      const gap = 5;

      // Section 1: 8 P-cores (tall bars, logical CPUs 0–15)
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = pal.inkMuted;
      ctx.font = '500 10px "Inter", system-ui, sans-serif';
      ctx.fillText('P-Cores 0–15 (Active -t 8 Lane)', 0, 11);

      const pTop = 18;
      const pH = Math.max(46, Math.round(cssH * 0.38));
      const pW = (cssW - gap * (pCount - 1)) / pCount;

      for (let i = 0; i < pCount; i++) {
        const val = Math.max(0, Math.min(100, st.pSmoothed[i] ?? 0));
        const x = i * (pW + gap);
        ctx.fillStyle = pal.trackBg;
        ctx.beginPath();
        ctx.roundRect(x, pTop, pW, pH, 4);
        ctx.fill();

        const fillH = Math.max(2, (pH * val) / 100);
        const color = val >= 92 ? pal.warn : pal.heat[heatColorIndex(val)];
        if (val > 0.5) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.roundRect(x, pTop + (pH - fillH), pW, fillH, 3);
          ctx.fill();
        }

        ctx.strokeStyle = pal.borderSubtle;
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, pTop + 0.5, pW - 1, pH - 1);

        ctx.fillStyle = pal.inkPrimary;
        ctx.font = '500 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`P${i}`, x + pW / 2, pTop + pH + 11);
      }

      // Section 2: 16 E-cores (2 rows × 8 cols, logical CPUs 16–31)
      ctx.textAlign = 'left';
      const eLabelY = pTop + pH + 28;
      ctx.fillStyle = pal.inkMuted;
      ctx.font = '500 10px "Inter", system-ui, sans-serif';
      ctx.fillText('E-Cores 16–31 (PLE / OS Pool)', 0, eLabelY);

      const eTop = eLabelY + 7;
      const eCols = 8;
      const eRows = Math.ceil(eCount / eCols);
      const eW = (cssW - gap * (eCols - 1)) / eCols;
      const eRowH = Math.max(16, Math.floor((cssH - eTop - (eRows - 1) * gap) / eRows));

      for (let i = 0; i < eCount; i++) {
        const val = Math.max(0, Math.min(100, st.eSmoothed[i] ?? 0));
        const r = Math.floor(i / eCols);
        const c = i % eCols;
        const x = c * (eW + gap);
        const y = eTop + r * (eRowH + gap);

        ctx.fillStyle = val >= 65 ? pal.heatWarn : pal.heat[heatColorIndex(val)];
        ctx.beginPath();
        ctx.roundRect(x, y, eW, eRowH, 3);
        ctx.fill();

        ctx.strokeStyle = pal.borderSubtle;
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, eW - 1, eRowH - 1);

        ctx.fillStyle = val >= 55 ? '#080a0e' : pal.inkSecondary;
        ctx.font = '500 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${Math.round(val)}`, x + eW / 2, y + eRowH / 2 + 0.5);
        ctx.textBaseline = 'alphabetic';
      }

      if (dirty) {
        st.rafId = window.requestAnimationFrame(draw);
      } else {
        st.lastMs = 0;
      }
    };

    st.schedule = () => {
      if (document.visibilityState !== 'visible') return;
      if (st.rafId === null) {
        st.rafId = window.requestAnimationFrame(draw);
      }
    };

    const rect = host.getBoundingClientRect();
    resize(rect.width || 320, rect.height || 175);
    st.schedule();

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        resize(entry.contentRect.width, entry.contentRect.height);
        st.schedule();
      }
    });
    ro.observe(host);

    const onVis = () => {
      if (document.visibilityState === 'visible') {
        st.lastMs = 0;
        st.schedule();
      } else if (st.rafId !== null) {
        window.cancelAnimationFrame(st.rafId);
        st.rafId = null;
        st.lastMs = 0;
      }
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      if (st.rafId !== null) {
        window.cancelAnimationFrame(st.rafId);
        st.rafId = null;
      }
    };
  }, [tab, themeVersion]);

  // Draw real PolyStrata Expert Heat matrix (static redraw only when data or theme/size changes -> 0 FPS!)
  useEffect(() => {
    if (tab !== 'experts') return;
    if (!expertHeat || expertHeat.status !== 'ok' || !expertHeat.rank || !expertHeat.layers || !expertHeat.experts) {
      return;
    }
    const canvas = heatCanvasRef.current;
    const host = heatHostRef.current;
    if (!canvas || !host) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const paint = (w: number, h: number) => {
      const dpr = getSafeDpr();
      const cssW = Math.max(180, w);
      const cssH = Math.max(140, h);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);

      const pal = readThemePalette();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      const layers = expertHeat.layers ?? 40;
      const experts = expertHeat.experts ?? 256;
      const rank = expertHeat.rank ?? [];
      const ranked = expertHeat.ranked ?? rank.length;
      const maxRank = Math.max(1, ranked - 1);

      const binsX = Math.min(experts, 64);
      const binSize = experts / binsX;
      const cellW = cssW / binsX;
      const cellH = cssH / layers;

      for (let l = 0; l < layers; l++) {
        for (let bx = 0; bx < binsX; bx++) {
          const start = Math.floor(bx * binSize);
          const end = Math.max(start + 1, Math.floor((bx + 1) * binSize));
          let bestHeat = 0;
          for (let e = start; e < end; e++) {
            const idx = l * experts + e;
            const r = rank[idx];
            if (r !== undefined && r >= 0 && r < maxRank) {
              const score = 1 - r / maxRank; // rank 0 = hottest expert
              if (score > bestHeat) bestHeat = score;
            }
          }
          const cIdx = bestHeat <= 0.01 ? 0 : heatColorIndex(bestHeat * 100);
          ctx.fillStyle = pal.heat[cIdx];
          ctx.fillRect(bx * cellW, l * cellH, Math.max(1, cellW - 0.5), Math.max(1, cellH - 0.5));
        }
      }
    };

    const rect = host.getBoundingClientRect();
    paint(rect.width || 320, rect.height || 168);

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        paint(entry.contentRect.width, entry.contentRect.height);
      }
    });
    ro.observe(host);
    return () => ro.disconnect();
  }, [tab, expertHeat, themeVersion]);

  const handleEnableHeat = async () => {
    setEnablingHeat(true);
    try {
      const targetId = snapshot?.engine.profile_id ?? selectedProfileId ?? undefined;
      const res = await api.enableExpertHeat(targetId);
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'Enabled expert_profile_save — restart engine to start sampling');
      const next = await api.expertHeat();
      setExpertHeat(next);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Failed to enable expert_profile_save');
    } finally {
      setEnablingHeat(false);
    }
  };

  const pAvg = snapshot?.host.p_core_avg_pct ?? null;
  const eAvg = snapshot?.host.e_core_avg_pct ?? null;
  const eCoreSpill = eAvg !== null && snapshot?.engine.state === 'streaming' && eAvg > 45;

  return (
    <section
      className="surface-panel p-4 flex flex-col justify-between h-full min-h-[268px]"
      aria-label="CPU Hybrid Core and Expert Heatmap Matrix"
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="inline-flex items-center p-0.5 rounded-md" style={{ backgroundColor: 'var(--bg-well)', border: '1px solid var(--border-subtle)' }}>
          <button
            type="button"
            onClick={() => setTab('cores')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer transition-colors"
            style={{
              backgroundColor: tab === 'cores' ? 'var(--bg-active)' : 'transparent',
              color: tab === 'cores' ? 'var(--ink-primary)' : 'var(--ink-muted)',
            }}
          >
            <Cpu className="w-3 h-3" />
            i9-14900HX
          </button>
          <button
            type="button"
            onClick={() => setTab('experts')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer transition-colors"
            style={{
              backgroundColor: tab === 'experts' ? 'var(--bg-active)' : 'transparent',
              color: tab === 'experts' ? 'var(--ink-primary)' : 'var(--ink-muted)',
            }}
          >
            <Flame className="w-3 h-3" />
            Expert Heat
          </button>
        </div>

        {tab === 'cores' ? (
          <div className="text-[11px] font-mono-tech tnum flex items-center gap-2">
            <span style={{ color: 'var(--signal-accent)' }}>
              P {pAvg !== null ? `${fmtNum(pAvg, 0)}%` : '—'}
            </span>
            <span style={{ color: eCoreSpill ? 'var(--signal-warn)' : 'var(--ink-muted)' }}>
              E {eAvg !== null ? `${fmtNum(eAvg, 0)}%` : '—'}
            </span>
          </div>
        ) : (
          <span className="text-[11px] font-mono-tech tnum" style={{ color: 'var(--ink-muted)' }}>
            {expertHeat?.status === 'ok' && expertHeat.layers && expertHeat.experts
              ? `${expertHeat.layers}L × ${expertHeat.experts}E`
              : 'standby'}
          </span>
        )}
      </div>

      {tab === 'cores' ? (
        <div className="flex flex-col flex-1 justify-between">
          <div ref={coreHostRef} className="w-full h-[178px] relative">
            <canvas
              ref={coreCanvasRef}
              className="block w-full h-full"
              onMouseMove={(ev) => {
                const target = ev.currentTarget;
                const rect = target.getBoundingClientRect();
                const rx = ev.clientX - rect.left;
                const ry = ev.clientY - rect.top;
                const st = coreValsRef.current;
                if (ry >= 18 && ry <= 18 + Math.round(st.cssH * 0.38) + 8) {
                  const idx = Math.floor((rx / st.cssW) * st.pTarget.length);
                  if (idx >= 0 && idx < st.pTarget.length) {
                    setHoverText(`P-Core ${idx} (CPU ${idx * 2}–${idx * 2 + 1}): ${st.pTarget[idx].toFixed(1)}%`);
                    return;
                  }
                }
                const eStart = 18 + Math.round(st.cssH * 0.38) + 35;
                if (ry >= eStart) {
                  const col = Math.floor((rx / st.cssW) * 8);
                  const row = Math.floor((ry - eStart) / Math.max(16, (st.cssH - eStart) / 2));
                  const idx = row * 8 + col;
                  if (col >= 0 && col < 8 && idx >= 0 && idx < st.eTarget.length) {
                    setHoverText(`E-Core ${idx} (CPU ${16 + idx}): ${st.eTarget[idx].toFixed(1)}%`);
                    return;
                  }
                }
                setHoverText(null);
              }}
              onMouseLeave={() => setHoverText(null)}
            />
          </div>
          <div className="flex items-center justify-between text-[10px] pt-2 mt-1 border-t" style={{ borderColor: 'var(--border-subtle)', color: eCoreSpill ? 'var(--signal-warn)' : 'var(--ink-muted)' }}>
            <span>
              {hoverText
                ? hoverText
                : eCoreSpill
                  ? 'High E-core load during decode (verify -t 8, keep PLE pool unlocked)'
                  : 'Real psutil per-core utilization · 8 P-cores + 16 E-cores'}
            </span>
            <span className="font-mono-tech tnum shrink-0 ml-2">
              {snapshot?.host ? `${snapshot.host.p_core_count}P/${snapshot.host.e_core_count}E` : '—'}
            </span>
          </div>
        </div>
      ) : (
        <div className="flex flex-col flex-1 justify-between">
          {expertHeat?.status === 'ok' && expertHeat.rank ? (
            <>
              <div ref={heatHostRef} className="w-full h-[170px] rounded overflow-hidden surface-well">
                <canvas ref={heatCanvasRef} className="block w-full h-full" />
              </div>
              <div className="flex items-center justify-between text-[10px] pt-2 mt-1 border-t" style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}>
                <span>Live PolyStrata STRP rank density (bright = hottest routed experts)</span>
                <span className="font-mono-tech tnum">{fmtNum(expertHeat.ranked ?? 0)} ranked</span>
              </div>
            </>
          ) : (
            <div className="flex-1 rounded-md surface-well p-4 flex flex-col items-center justify-center text-center gap-2">
              <Sparkles className="w-5 h-5" style={{ color: 'var(--ink-muted)' }} />
              <div className="text-[12px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                {expertHeat?.status === 'not_configured'
                  ? 'Expert heat logging not enabled in profile'
                  : expertHeat?.status === 'awaiting_first_save'
                    ? 'Awaiting first STRP heat snapshot'
                    : 'Expert heatmap standby'}
              </div>
              <p className="text-[11px] max-w-[300px]" style={{ color: 'var(--ink-muted)' }}>
                {expertHeat?.status === 'not_configured'
                  ? 'PolyStrata /api/expert-heat requires "expert_profile_save" in the active profile JSON.'
                  : expertHeat?.status === 'awaiting_first_save'
                    ? 'Run a few prompts so PolyStrata writes its first learned routing snapshot.'
                    : 'Launch a PolyStrata poly.18 profile with expert_profile_save enabled to inspect live layer routing.'}
              </p>
              {(!expertHeat || expertHeat.status === 'not_configured') && (
                <button
                  type="button"
                  className="cockpit-btn cockpit-btn-primary mt-1"
                  onClick={handleEnableHeat}
                  disabled={enablingHeat}
                >
                  {enablingHeat ? 'Enabling…' : 'Enable expert_profile_save'}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
