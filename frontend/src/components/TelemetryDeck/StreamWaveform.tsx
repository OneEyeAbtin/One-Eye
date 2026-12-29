import { useEffect, useRef } from 'react';
import { subscribeTelemetry, useCockpitStore } from '../../store/cockpitStore';
import { getSafeDpr } from '../../lib/spring';
import { readThemePalette } from '../../lib/theme';

/**
 * Compact live Canvas2D Token Velocity & Bus Pulse Oscilloscope.
 * Driven strictly by real incoming tg_tps / PCIe telemetry or explicit TEST STREAM FX.
 * Completely calm flat baseline at idle; pauses to 0 FPS when hidden.
 */
export function StreamWaveform({ activeFx }: { activeFx?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const themeVersion = useCockpitStore((s) => s.themeVersion);
  const bufRef = useRef<number[]>(Array(64).fill(0));
  const phaseRef = useRef(0);
  const liveTgRef = useRef(0);
  const streamingRef = useRef(false);

  useEffect(() => {
    const sync = () => {
      const snap = useCockpitStore.getState().snapshot;
      liveTgRef.current = snap?.engine.tg_tps ?? 0;
      streamingRef.current = snap?.engine.state === 'streaming';
    };
    sync();
    return subscribeTelemetry(sync);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId: number | null = null;
    let lastMs = 0;
    let sampleAcc = 0;
    let cssW = 280;
    let cssH = 38;
    let dpr = getSafeDpr();

    const resize = (w: number, h: number) => {
      cssW = Math.max(120, Math.round(w));
      cssH = Math.max(30, Math.round(h));
      dpr = getSafeDpr();
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    };

    const tick = (nowMs: number) => {
      rafId = null;
      if (document.visibilityState !== 'visible') return;
      const dtSec = lastMs > 0 ? Math.min((nowMs - lastMs) / 1000, 0.05) : 0.016;
      lastMs = nowMs;

      const isActive = Boolean(activeFx || streamingRef.current);
      phaseRef.current += dtSec * (isActive ? 14 : 2);
      sampleAcc += dtSec;

      if (sampleAcc >= 0.045) {
        sampleAcc = 0;
        const buf = bufRef.current;
        buf.shift();
        if (isActive) {
          const base = liveTgRef.current > 0 ? Math.min(1, liveTgRef.current / 90) : 0.72;
          const pulse = 0.55 + 0.45 * Math.abs(Math.sin(phaseRef.current * 0.9) * Math.cos(phaseRef.current * 0.43));
          buf.push(Math.min(1, base * pulse));
        } else {
          buf.push(0);
        }
      }

      const pal = readThemePalette();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      // Subtle center baseline rule
      ctx.strokeStyle = pal.borderSubtle;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, cssH - 4.5);
      ctx.lineTo(cssW, cssH - 4.5);
      ctx.stroke();

      const buf = bufRef.current;
      const barW = cssW / buf.length;
      for (let i = 0; i < buf.length; i++) {
        const v = buf[i];
        const x = i * barW;
        const h = Math.max(2, v * (cssH - 8));
        ctx.fillStyle = v > 0.01 ? pal.accent : pal.trackBg;
        ctx.fillRect(x + 0.5, cssH - 4 - h, Math.max(1.2, barW - 1.5), h);
      }

      if (isActive || buf.some((x) => x > 0.01)) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        lastMs = 0;
      }
    };

    const start = () => {
      if (document.visibilityState !== 'visible') return;
      if (rafId === null) rafId = window.requestAnimationFrame(tick);
    };

    const rect = host.getBoundingClientRect();
    resize(rect.width || 280, rect.height || 38);
    start();

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        resize(entry.contentRect.width, entry.contentRect.height);
        start();
      }
    });
    ro.observe(host);

    const onVis = () => {
      if (document.visibilityState === 'visible') start();
      else if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
        lastMs = 0;
      }
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [activeFx, themeVersion]);

  return (
    <div ref={hostRef} className="w-full h-[36px] surface-well rounded-[2px] px-1.5 py-0.5 overflow-hidden">
      <canvas ref={canvasRef} className="block w-full h-full" />
    </div>
  );
}
