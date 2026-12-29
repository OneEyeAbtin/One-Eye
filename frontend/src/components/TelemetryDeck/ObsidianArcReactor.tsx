import { useEffect, useRef, useState } from 'react';
import { Flame, Wind, Zap, Terminal, Cpu } from 'lucide-react';
import { subscribeTelemetry, useCockpitStore } from '../../store/cockpitStore';
import { createSpring, stepSpring } from '../../lib/spring';
import { readThemePalette } from '../../lib/theme';
import { fmtNum } from '../../lib/format';
import { WebGLReactorEngine, hexToRgbVec3 } from '../../lib/webglReactor';
import {
  bakeReactorSprites,
  createInitialParticles,
  createInitialRays,
  renderArcReactorFrame,
  type ReactorSimState,
  type ReactorSprites,
} from '../../lib/reactorRenderer';
import { renderAsciiReactorFrame } from '../../lib/asciiReactorRenderer';
import type { EngineState, TelemetrySnapshot } from '../../types/cockpit';

const WEBGL_DPR_CAP = 1.25;

/**
 * Hero Centerpiece — True Real-Time WebGL2 GLSL Volumetric 3D Reactor +
 * Real-Time Sobel Edge-Detected Ultra-Dense ASCII Shader (`webglReactor.ts`).
 *
 * - Smooth mouse-driven 3D camera parallax
 * - Explosive live generation overdrive driven by backend `is_generating`,
 *   `gen_intensity`, `tg_tps`, GPU util % & power W (NEVER stuck on [RDY]!)
 * - Automatic Canvas2D graceful fallback if WebGL2 fails
 * - 0 FPS pause on document.hidden, DPR <= 1.25 (<14 MiB VRAM)
 */
export function ObsidianArcReactor() {
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fbCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);

  const snapshot = useCockpitStore((s) => s.snapshot);
  const lint = useCockpitStore((s) => s.lint);
  const themeVersion = useCockpitStore((s) => s.themeVersion);
  const reactorFx = useCockpitStore((s) => s.reactorFx);
  const triggerReactorFx = useCockpitStore((s) => s.triggerReactorFx);
  const oneEyeMode = useCockpitStore((s) => s.oneEyeMode);
  const setOneEyeMode = useCockpitStore((s) => s.setOneEyeMode);
  const reactorViewMode = oneEyeMode === 'three' || oneEyeMode === 'blackhole' ? 'toroidal' : oneEyeMode;
  const setReactorViewMode = (m: 'toroidal' | 'tokamak' | 'ascii') => setOneEyeMode(m === 'toroidal' ? 'three' : m);

  const [useFallback, setUseFallback] = useState(false);
  const [fxBanner, setFxBanner] = useState<string | null>(null);
  const [liveGenActive, setLiveGenActive] = useState(false);
  const [coreHudMain, setCoreHudMain] = useState('STBY');
  const [coreHudSub, setCoreHudSub] = useState('IDLE');

  const lastBannerRef = useRef<string | null>(null);
  const lastEngineStateRef = useRef<EngineState>('stopped');
  const viewModeRef = useRef(reactorViewMode);
  viewModeRef.current = reactorViewMode;

  const ctrlRef = useRef({
    time: 0,
    angle: 0,
    gyroAngle: 0,
    genHoldTimer: 0,
    fxMode: 'none' as 'none' | 'ignite' | 'cooldown' | 'stream',
    fxElapsed: 0,
    flash: 0,
    shocks: [0, 0, 0] as [number, number, number],
    shockActive: [false, false, false] as [boolean, boolean, boolean],
    mouseX: createSpring(0),
    mouseY: createSpring(0),
    genSpring: createSpring(0),
    clampSpring: createSpring(1),
    coilProg: createSpring(12),
    coilLevel: createSpring(0.32),
    vramSpring: createSpring(0.14),
    ramSpring: createSpring(0.45),
    dxgiSpring: createSpring(0.878),
    hitSpring: createSpring(0),
    mtpSpring: createSpring(0),
    isFault: false,
    liveSnap: null as TelemetrySnapshot | null,
    lastHudTick: 0,
  });

  // Fallback Canvas2D state (used only if WebGL2 fails to initialize)
  const fbSimRef = useRef<ReactorSimState>({
    angle: 0,
    gyroAngle: 0,
    breathPhase: 0,
    timeSec: 0,
    jawOpen: createSpring(0.92),
    vramRatio: createSpring(0.14),
    ramRatio: createSpring(0.45),
    dxgiRatio: createSpring(0.878),
    hitRatio: createSpring(0),
    mtpRatio: createSpring(0),
    speedMult: createSpring(0.45),
    flashAlpha: 0,
    recoilAmt: 0,
    coilCharge: Array(12).fill(0.25),
    shockwaves: [],
    particles: createInitialParticles(220),
    rays: createInitialRays(30),
    fxMode: 'none',
    fxElapsed: 0,
    liveSnap: null,
    isFault: false,
    faultLabel: '0 CONFLICTS',
  });

  const fireShock = (slot: 0 | 1 | 2) => {
    const c = ctrlRef.current;
    c.shocks[slot] = 0.01;
    c.shockActive[slot] = true;
  };

  useEffect(() => {
    if (!reactorFx) return;
    const fx = reactorFx.mode === 'speak' ? 'stream' : reactorFx.mode;
    const c = ctrlRef.current;
    c.fxMode = fx;
    c.fxElapsed = 0;
    fbSimRef.current.fxMode = fx;
    fbSimRef.current.fxElapsed = 0;
    if (fx === 'ignite') {
      c.coilProg.value = 0;
      c.coilProg.target = 0;
      fireShock(1);
    } else if (fx === 'stream') {
      fireShock(0);
    } else if (fx === 'cooldown') {
      fireShock(2);
    }
  }, [reactorFx]);

  useEffect(() => {
    const errCount = lint?.error_count ?? 0;
    const engErr = snapshot?.engine.state === 'error';
    ctrlRef.current.isFault = errCount > 0 || engErr;
    fbSimRef.current.isFault = errCount > 0 || engErr;
  }, [lint, snapshot?.engine.state]);

  useEffect(() => {
    const applySnap = (snap: TelemetrySnapshot) => {
      const c = ctrlRef.current;
      c.liveSnap = snap;
      fbSimRef.current.liveSnap = snap;

      const prev = lastEngineStateRef.current;
      const cur = snap.engine.state;
      if (prev !== cur) {
        if (prev === 'stopped' && (cur === 'loading' || cur === 'ready' || cur === 'streaming')) {
          c.fxMode = 'ignite';
          c.fxElapsed = 0;
          c.coilProg.value = 0;
        } else if ((prev === 'ready' || prev === 'streaming' || prev === 'loading') && cur === 'stopped') {
          c.fxMode = 'cooldown';
          c.fxElapsed = 0;
        }
        lastEngineStateRef.current = cur;
      }

      const vTotal = snap.gpu.vram_phys_total_mib ?? 8188;
      const vUsed = snap.gpu.vram_phys_used_mib ?? 0;
      const dxgi = snap.gpu.dxgi_budget_mib ?? 0;
      c.vramSpring.target = vTotal > 0 ? Math.max(0, Math.min(1, vUsed / vTotal)) : 0;
      c.dxgiSpring.target = vTotal > 0 && dxgi > 0 ? Math.max(0, Math.min(1, dxgi / vTotal)) : 0;
      c.ramSpring.target = snap.host.ram_total_gb > 0 ? Math.max(0, Math.min(1, snap.host.ram_used_gb / snap.host.ram_total_gb)) : 0;
      c.hitSpring.target = snap.engine.vram_expert_hit_pct != null ? Math.max(0, Math.min(1, snap.engine.vram_expert_hit_pct / 100)) : 0;
      c.mtpSpring.target = snap.engine.mtp_accept_pct != null ? Math.max(0, Math.min(1, snap.engine.mtp_accept_pct / 100)) : 0;

      // Robust live generation detection (works for pi / OpenCode / external / Quick Chat!)
      const pcie = (snap.gpu.pcie_rx_mbs ?? 0) + (snap.gpu.pcie_tx_mbs ?? 0);
      const gpuHot = (snap.gpu.util_gpu_pct ?? 0) >= 16 || (snap.gpu.power_w ?? 0) >= 26 || pcie >= 220;
      const engLoaded = cur === 'ready' || cur === 'external' || cur === 'streaming';
      const generatingNow =
        Boolean(snap.engine.is_generating) ||
        cur === 'streaming' ||
        (engLoaded && ((snap.engine.tg_tps ?? 0) > 0 && gpuHot));

      if (generatingNow) {
        c.genHoldTimer = 1.8;
      }
    };

    const cur = useCockpitStore.getState().snapshot;
    if (cur) applySnap(cur);
    return subscribeTelemetry(applySnap);
  }, []);

  // Main WebGL2 GLSL render loop (gracefully falls back to Canvas2D on WebGL2 failure)
  useEffect(() => {
    const host = hostRef.current;
    const glCanvas = glCanvasRef.current;
    const fbCanvas = fbCanvasRef.current;
    if (!host) return;

    let engine: WebGLReactorEngine | null = null;
    let fbCtx: CanvasRenderingContext2D | null = null;
    let fbSprites: ReactorSprites | null = null;
    let isGl = false;

    if (!useFallback && glCanvas) {
      try {
        const rect = host.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, WEBGL_DPR_CAP);
        glCanvas.width = Math.max(256, Math.round((rect.width || 860) * dpr));
        glCanvas.height = Math.max(200, Math.round((rect.height || 470) * dpr));
        engine = new WebGLReactorEngine(glCanvas);
        isGl = true;
      } catch (err) {
        console.warn('WebGL2 reactor fallback to Canvas2D:', err);
        setUseFallback(true);
        return;
      }
    } else if (fbCanvas) {
      fbCtx = fbCanvas.getContext('2d');
    }

    let rafId: number | null = null;
    let lastMs = 0;
    let cssW = 860;
    let cssH = 470;
    let dpr = Math.min(window.devicePixelRatio || 1, WEBGL_DPR_CAP);

    const resize = (w: number, h: number) => {
      cssW = Math.max(300, Math.round(w));
      cssH = Math.max(300, Math.round(h));
      dpr = Math.min(window.devicePixelRatio || 1, WEBGL_DPR_CAP);
      const target = isGl ? glCanvas : fbCanvas;
      if (target) {
        target.style.width = `${cssW}px`;
        target.style.height = `${cssH}px`;
        target.width = Math.round(cssW * dpr);
        target.height = Math.round(cssH * dpr);
      }
      if (engine) engine.resize(cssW * dpr, cssH * dpr);
      fbSprites = null;
    };

    const tick = (nowMs: number) => {
      rafId = null;
      if (document.visibilityState !== 'visible') return;

      const dtSec = lastMs > 0 ? Math.min((nowMs - lastMs) / 1000, 0.05) : 0.016;
      lastMs = nowMs;

      const c = ctrlRef.current;
      const snap = c.liveSnap;
      const engState = snap?.engine.state ?? 'stopped';
      const tg = snap?.engine.tg_tps ?? 0;
      c.time += dtSec;
      c.genHoldTimer = Math.max(0, c.genHoldTimer - dtSec);

      const isGenLive = c.genHoldTimer > 0 || Boolean(snap?.engine.is_generating) || engState === 'streaming';
      let banner: string | null = null;
      let vortex = 0;
      let cooldown = 0;

      if (c.fxMode === 'ignite') {
        c.fxElapsed += dtSec;
        const e = c.fxElapsed;
        if (e < 0.45) {
          c.clampSpring.target = 0;
          c.coilProg.target = 0.5;
          c.genSpring.target = 0.25;
          banner = 'IGNITION 1/4 · CLAMP LOCK';
        } else if (e < 1.55) {
          const p = (e - 0.45) / 1.1;
          c.clampSpring.target = 0;
          c.coilProg.target = p * 12;
          c.coilLevel.target = 0.9;
          c.genSpring.target = 0.35 + p * 0.55;
          vortex = 1;
          banner = `IGNITION 2/4 · COILS ${String(Math.min(12, Math.floor(p * 12) + 1)).padStart(2, '0')}/12`;
        } else if (e < 2.0) {
          if (e - dtSec < 1.55) {
            c.flash = 1.0;
            fireShock(0);
            fireShock(1);
          }
          c.coilProg.target = 12;
          c.coilLevel.target = 1.0;
          c.genSpring.target = 1.0;
          banner = 'IGNITION 3/4 · PLASMA FLASH';
        } else if (e < 2.9) {
          c.coilProg.target = 12;
          c.genSpring.target = isGenLive ? 0.92 : 0.48;
          banner = 'IGNITION 4/4 · REACTOR ONLINE';
        } else {
          c.fxMode = 'none';
          c.fxElapsed = 0;
        }
      } else if (c.fxMode === 'stream') {
        c.fxElapsed += dtSec;
        c.clampSpring.target = 0;
        c.coilProg.target = 12;
        c.coilLevel.target = 1.0;
        c.genSpring.target = 1.0;
        if (Math.floor(c.fxElapsed * 2.4) > Math.floor((c.fxElapsed - dtSec) * 2.4)) {
          fireShock((Math.floor(c.fxElapsed * 2.4) % 3) as 0 | 1 | 2);
        }
        banner = 'STREAM OVERDRIVE · RING ACCELERATION';
        if (c.fxElapsed > 4.6) {
          c.fxMode = 'none';
          c.fxElapsed = 0;
        }
      } else if (c.fxMode === 'cooldown') {
        c.fxElapsed += dtSec;
        c.clampSpring.target = c.fxElapsed > 0.5 ? 1 : 0.3;
        c.coilProg.target = Math.max(0, 12 - c.fxElapsed * 6);
        c.coilLevel.target = 0.2;
        c.genSpring.target = 0.08;
        cooldown = Math.min(1, c.fxElapsed / 1.4);
        banner = 'VENTING · FLYWHEEL COAST-DOWN';
        if (c.fxElapsed > 2.3) {
          c.fxMode = 'none';
          c.fxElapsed = 0;
        }
      } else {
        const backendIntensity = snap?.engine.gen_intensity ?? 0;
        if (isGenLive) {
          const boost = Math.max(backendIntensity, Math.min(1, 0.55 + tg / 90));
          c.genSpring.target = boost;
          c.clampSpring.target = 0;
          c.coilProg.target = 12;
          c.coilLevel.target = 1.0;
          if (Math.floor(c.time * 2.2) > Math.floor((c.time - dtSec) * 2.2)) {
            fireShock((Math.floor(c.time * 2.2) % 3) as 0 | 1 | 2);
          }
        } else if (engState === 'loading') {
          c.genSpring.target = 0.65;
          c.clampSpring.target = 0;
          c.coilProg.target = 12;
          c.coilLevel.target = 0.85;
        } else if (engState === 'ready' || engState === 'external') {
          c.genSpring.target = 0.14;
          c.clampSpring.target = 0.1;
          c.coilProg.target = 12;
          c.coilLevel.target = 0.56;
        } else {
          c.genSpring.target = 0.0;
          c.clampSpring.target = 1.0;
          c.coilProg.target = 12;
          c.coilLevel.target = 0.26;
        }
      }

      stepSpring(c.mouseX, dtSec, 65, 0.001);
      stepSpring(c.mouseY, dtSec, 65, 0.001);
      stepSpring(c.genSpring, dtSec, 46, 0.002);
      stepSpring(c.clampSpring, dtSec, 85, 0.002);
      stepSpring(c.coilProg, dtSec, 95, 0.02);
      stepSpring(c.coilLevel, dtSec, 60, 0.002);
      stepSpring(c.vramSpring, dtSec, 95, 0.001);
      stepSpring(c.ramSpring, dtSec, 85, 0.001);
      stepSpring(c.dxgiSpring, dtSec, 95, 0.001);
      stepSpring(c.hitSpring, dtSec, 80, 0.001);
      stepSpring(c.mtpSpring, dtSec, 80, 0.001);

      const g = c.genSpring.value;
      c.angle += dtSec * (0.28 + g * 2.15);
      c.gyroAngle += dtSec * (0.42 + g * 2.85);
      c.flash = Math.max(0, c.flash - dtSec * 1.9);

      for (let i = 0; i < 3; i++) {
        if (c.shockActive[i]) {
          c.shocks[i] += dtSec * (1.15 + g * 0.5);
          if (c.shocks[i] >= 1.0) {
            c.shocks[i] = 0;
            c.shockActive[i] = false;
          }
        }
      }

      const pal = readThemePalette();
      const asciiMode = viewModeRef.current === 'ascii';
      const styleMode = viewModeRef.current === 'tokamak' ? 1 : 0;

      if (isGl && engine) {
        engine.render({
          time: c.time,
          angle: c.angle,
          gyroAngle: c.gyroAngle,
          gen: g,
          clamp: c.clampSpring.value,
          coilProgress: c.coilProg.value,
          coilLevel: c.coilLevel.value,
          vram: c.vramSpring.value,
          ram: c.ramSpring.value,
          dxgi: c.dxgiSpring.value,
          hit: c.hitSpring.value,
          mtp: c.mtpSpring.value,
          flash: c.flash,
          vortex,
          cooldown,
          fault: c.isFault ? 1 : 0,
          mouseX: c.mouseX.value,
          mouseY: c.mouseY.value,
          shock1: c.shocks[0],
          shock2: c.shocks[1],
          shock3: c.shocks[2],
          lightMode: pal.mode === 'light' ? 1 : 0,
          busCol: hexToRgbVec3(pal.reactorBus, [0.13, 0.83, 0.93]),
          routerCol: hexToRgbVec3(pal.reactorRouter, [0.51, 0.55, 0.97]),
          plasmaCol: hexToRgbVec3(pal.reactorPlasma, [1.0, 0.27, 0.23]),
          voidCol: hexToRgbVec3(pal.reactorVoid, [0.02, 0.03, 0.05]),
          styleMode,
          asciiMode,
        });
      } else if (fbCtx) {
        const fb = fbSimRef.current;
        fb.timeSec = c.time;
        fb.angle = c.angle;
        fb.gyroAngle = c.gyroAngle;
        if (fb.fxMode !== 'none') fb.fxElapsed += dtSec;
        if (asciiMode) {
          renderAsciiReactorFrame(fbCtx, fb, pal, cssW, cssH, dpr, dtSec);
        } else {
          const cx = cssW >= 620 ? cssW * 0.62 : cssW * 0.52;
          const cy = cssH * 0.5;
          const maxR = Math.min(cssH * 0.4, cssW * 0.28, 175);
          const key = `${themeVersion}-${cssW}x${cssH}@${dpr}`;
          if (!fbSprites || fbSprites.themeKey !== key) {
            fbSprites = bakeReactorSprites(cssW, cssH, dpr, cx, cy, maxR, pal, fb.isFault, key);
          }
          renderArcReactorFrame(fbCtx, fb, fbSprites, pal, cssW, cssH, dpr, cx, cy, maxR, dtSec);
        }
      }

      // Throttled HUD text sync (~6 Hz) distinguishing LIVE vs LAST tok/s accurately
      if (nowMs - c.lastHudTick > 140) {
        c.lastHudTick = nowMs;
        setLiveGenActive(isGenLive || c.fxMode === 'stream');
        const liveVal = snap?.engine.live_tg_tps ?? (isGenLive ? snap?.engine.tg_tps : null);
        const lastVal = snap?.engine.last_tg_tps ?? (!isGenLive ? snap?.engine.tg_tps : null);
        const mainText =
          c.fxMode === 'ignite'
            ? c.fxElapsed < 1.55
              ? 'LOCK'
              : 'IGN!'
            : c.fxMode === 'cooldown'
              ? 'VENT'
              : c.fxMode === 'stream'
                ? liveVal != null && liveVal > 0
                  ? `${fmtNum(liveVal, 1)}`
                  : '78.4'
                : isGenLive && liveVal != null && liveVal > 0
                  ? `${fmtNum(liveVal, 1)}`
                  : engState === 'loading'
                    ? 'BOOT'
                    : lastVal != null && lastVal > 0 && (engState === 'ready' || engState === 'external')
                      ? `${fmtNum(lastVal, 1)}`
                      : engState === 'ready' || engState === 'external'
                        ? 'RDY'
                        : snap?.gpu.temp_c != null
                          ? `${snap.gpu.temp_c}°`
                          : 'STBY';
        const subText =
          c.fxMode === 'stream' || (isGenLive && liveVal != null && liveVal > 0)
            ? 'TOK/S LIVE'
            : isGenLive
              ? 'GENERATING'
              : engState === 'loading'
                ? 'SPOOLING'
                : lastVal != null && lastVal > 0 && (engState === 'ready' || engState === 'external')
                  ? 'LAST T/S'
                  : engState === 'ready' || engState === 'external'
                    ? 'ARMED'
                    : snap?.gpu.power_w != null
                      ? `${fmtNum(snap.gpu.power_w, 1)}W`
                      : 'IDLE';
        setCoreHudMain(mainText);
        setCoreHudSub(subText);
      }

      if (banner !== lastBannerRef.current) {
        lastBannerRef.current = banner;
        setFxBanner(banner);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const start = () => {
      if (document.visibilityState !== 'visible') return;
      if (rafId === null) {
        lastMs = 0;
        rafId = window.requestAnimationFrame(tick);
      }
    };
    const stop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
        lastMs = 0;
      }
    };

    const rect = host.getBoundingClientRect();
    resize(rect.width || 860, rect.height || 470);
    start();

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        resize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    ro.observe(host);

    const onVis = () => {
      if (document.visibilityState === 'visible') start();
      else stop();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      stop();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      engine?.dispose();
    };
  }, [themeVersion, useFallback]);

  const gpu = snapshot?.gpu;
  const host = snapshot?.host;
  const eng = snapshot?.engine;
  const pcieTotal =
    gpu && (gpu.pcie_rx_mbs !== null || gpu.pcie_tx_mbs !== null)
      ? (gpu.pcie_rx_mbs ?? 0) + (gpu.pcie_tx_mbs ?? 0)
      : null;

  return (
    <section
      ref={hostRef}
      aria-label="Holographic 3D WebGL2 Reactor and Edge-Detected ASCII Shader Stage"
      onMouseMove={(ev) => {
        const rect = ev.currentTarget.getBoundingClientRect();
        const nx = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
        const ny = ((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1;
        ctrlRef.current.mouseX.target = Math.max(-1, Math.min(1, nx));
        ctrlRef.current.mouseY.target = Math.max(-1, Math.min(1, -ny));
      }}
      onMouseLeave={() => {
        ctrlRef.current.mouseX.target = 0;
        ctrlRef.current.mouseY.target = 0;
      }}
      className="reactor-shell reg-frame overflow-hidden h-[430px] sm:h-[470px] w-full"
      style={
        liveGenActive
          ? { borderColor: 'var(--signal-accent)', boxShadow: '0 0 24px color-mix(in srgb, var(--signal-accent) 20%, transparent)' }
          : undefined
      }
    >
      {!useFallback ? (
        <canvas key="gl-canvas" ref={glCanvasRef} className="block w-full h-full" />
      ) : (
        <canvas key="fb-canvas" ref={fbCanvasRef} className="block w-full h-full" />
      )}

      {/* Top-Left Title + Mode Switcher */}
      <div className="absolute top-3.5 left-4 z-20 select-none">
        <div
          className="font-display font-bold text-[19px] sm:text-[22px] tracking-[0.14em] uppercase leading-tight pointer-events-none"
          style={{ color: 'var(--ink-primary)' }}
        >
          OBSIDIAN REACTOR
        </div>
        <div
          className="font-mono-tech text-[10px] tracking-[0.12em] uppercase pointer-events-none flex items-center gap-2"
          style={{ color: 'var(--signal-accent)' }}
        >
          <span>{useFallback ? 'CANVAS2D FALLBACK' : reactorViewMode === 'ascii' ? 'GLSL SOBEL ASCII SHADER' : 'WEBGL2 VOLUMETRIC 3D CORE'}</span>
          <span
            className={`led-live ${liveGenActive ? 'led-pulse' : ''}`}
            style={{ backgroundColor: liveGenActive ? 'var(--signal-ok)' : 'var(--signal-accent)' }}
          />
        </div>

        <div
          className="mt-2 inline-flex border"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--reactor-void) 88%, transparent)',
            borderColor: 'var(--border-default)',
          }}
        >
          <button
            type="button"
            onClick={() => setReactorViewMode('toroidal')}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[10px] font-mono-tech font-semibold cursor-pointer transition-colors"
            style={{
              backgroundColor: reactorViewMode === 'toroidal' ? 'var(--signal-accent)' : 'transparent',
              color: reactorViewMode === 'toroidal' ? 'var(--ink-inverse)' : 'var(--ink-secondary)',
            }}
          >
            <Zap className="w-3 h-3" />
            <span>TOROIDAL FIELD</span>
          </button>
          <button
            type="button"
            onClick={() => setReactorViewMode('tokamak')}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[10px] font-mono-tech font-semibold cursor-pointer transition-colors border-l"
            style={{
              borderColor: 'var(--border-default)',
              backgroundColor: reactorViewMode === 'tokamak' ? 'var(--signal-accent)' : 'transparent',
              color: reactorViewMode === 'tokamak' ? 'var(--ink-inverse)' : 'var(--ink-secondary)',
            }}
          >
            <Cpu className="w-3 h-3" />
            <span>TOKAMAK 3D</span>
          </button>
          <button
            type="button"
            onClick={() => setReactorViewMode('ascii')}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[10px] font-mono-tech font-semibold cursor-pointer transition-colors border-l"
            style={{
              borderColor: 'var(--border-default)',
              backgroundColor: reactorViewMode === 'ascii' ? 'var(--signal-accent)' : 'transparent',
              color: reactorViewMode === 'ascii' ? 'var(--ink-inverse)' : 'var(--ink-secondary)',
            }}
          >
            <Terminal className="w-3 h-3" />
            <span>ASCII SHADER</span>
          </button>
        </div>
      </div>

      {/* Top-Right Interactive Choreography Controls */}
      <div className="absolute top-3.5 right-3.5 z-20 flex flex-wrap justify-end items-center gap-1">
        <button
          type="button"
          onClick={() => triggerReactorFx('ignite')}
          className="cockpit-btn py-1 px-2 text-[10px] font-mono-tech font-semibold uppercase"
          style={{ borderColor: 'var(--border-default)', color: 'var(--ink-primary)', backgroundColor: 'color-mix(in srgb, var(--reactor-void) 88%, transparent)' }}
        >
          <Flame className="w-3 h-3" style={{ color: 'var(--signal-accent)' }} />
          <span>Ignite FX</span>
        </button>
        <button
          type="button"
          onClick={() => triggerReactorFx('stream')}
          className="cockpit-btn py-1 px-2 text-[10px] font-mono-tech font-semibold uppercase"
          style={{ borderColor: 'var(--border-default)', color: 'var(--ink-primary)', backgroundColor: 'color-mix(in srgb, var(--reactor-void) 88%, transparent)' }}
        >
          <Zap className="w-3 h-3" style={{ color: 'var(--signal-ok)' }} />
          <span>Stream FX</span>
        </button>
        <button
          type="button"
          onClick={() => triggerReactorFx('cooldown')}
          className="cockpit-btn py-1 px-2 text-[10px] font-mono-tech font-semibold uppercase"
          style={{ borderColor: 'var(--border-default)', color: 'var(--ink-secondary)', backgroundColor: 'color-mix(in srgb, var(--reactor-void) 88%, transparent)' }}
        >
          <Wind className="w-3 h-3" />
          <span>Vent FX</span>
        </button>
      </div>

      {/* Razor-Sharp Center Core Live Readout Overlay (recessed dark aperture backing!) */}
      <div
        className="absolute z-10 pointer-events-none select-none flex flex-col items-center justify-center rounded-full px-4 py-3"
        style={{
          left: '62%',
          top: '50%',
          transform: 'translate(-50%, -50%)',
          backgroundColor: 'color-mix(in srgb, var(--reactor-void) 74%, transparent)',
          border: `1px solid ${liveGenActive ? 'color-mix(in srgb, var(--signal-accent) 45%, transparent)' : 'var(--border-subtle)'}`,
        }}
      >
        <div
          className="font-mono-tech tnum font-bold text-[26px] sm:text-[31px] leading-none tracking-tight"
          style={{
            color: liveGenActive ? 'var(--signal-accent)' : 'var(--ink-primary)',
          }}
        >
          {coreHudMain}
        </div>
        <div
          className="font-mono-tech font-semibold text-[9.5px] tracking-[0.16em] mt-1"
          style={{
            color: liveGenActive ? 'var(--signal-ok)' : 'var(--ink-secondary)',
          }}
        >
          {coreHudSub}
        </div>
      </div>

      {/* Active Choreography Banner */}
      {fxBanner && (
        <div
          className="dock-reveal absolute bottom-3.5 left-1/2 -translate-x-1/2 z-20 px-3 py-1 border font-mono-tech text-[10px] font-semibold tracking-wider whitespace-nowrap pointer-events-none"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--reactor-void) 92%, transparent)',
            borderColor: fxBanner.includes('VENT') ? 'var(--signal-warn)' : 'var(--signal-accent)',
            color: fxBanner.includes('VENT') ? 'var(--signal-warn)' : 'var(--signal-accent)',
          }}
        >
          {fxBanner}
        </div>
      )}

      {/* Bottom-Left Live Hardware Telemetry Stack */}
      <div
        className="absolute bottom-3.5 left-4 z-10 pointer-events-none select-none px-3 py-2 border font-mono-tech text-[10.5px] space-y-0.5 min-w-[248px]"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--reactor-void) 88%, transparent)',
          borderColor: liveGenActive ? 'var(--signal-accent)' : 'var(--border-default)',
        }}
      >
        <div className="flex items-center justify-between gap-4">
          <span style={{ color: 'var(--ink-muted)' }}>DECODE</span>
          <span className="tnum" style={{ color: liveGenActive ? 'var(--signal-accent)' : 'var(--ink-primary)' }}>
            {eng?.live_tg_tps != null
              ? `${fmtNum(eng.live_tg_tps, 1)} t/s LIVE`
              : liveGenActive
                ? 'GENERATING…'
                : eng?.last_tg_tps != null
                  ? `LAST ${fmtNum(eng.last_tg_tps, 1)} t/s`
                  : eng?.tg_tps != null
                    ? `LAST ${fmtNum(eng.tg_tps, 1)} t/s`
                    : 'STANDBY'}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span style={{ color: 'var(--ink-muted)' }}>MEMORY</span>
          <span className="tnum" style={{ color: 'var(--ink-primary)' }}>
            {gpu?.vram_phys_used_mib != null && host
              ? `${(gpu.vram_phys_used_mib / 1024).toFixed(2)}G VRM · ${fmtNum(host.ram_used_gb, 1)}G RAM`
              : '—'}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span style={{ color: 'var(--ink-muted)' }}>GPU/BUS</span>
          <span className="tnum" style={{ color: 'var(--ink-primary)' }}>
            {gpu
              ? `${pcieTotal != null ? `${fmtNum(pcieTotal, 0)}M/s` : '—'} · ${gpu.temp_c != null ? `${gpu.temp_c}°C` : '—'} · ${gpu.power_w != null ? `${fmtNum(gpu.power_w, 1)}W` : '—'}`
              : '—'}
          </span>
        </div>
      </div>

      {/* Bottom-Right Subtle Interactive Hint, VIS Badge & DXGI Cliff Pill */}
      <div
        className="absolute bottom-3.5 right-4 z-10 pointer-events-none select-none font-mono-tech text-[9.5px] flex items-center gap-1.5"
        style={{ color: 'var(--ink-muted)' }}
      >
        {eng?.vision_enabled && (
          <span
            className="px-1.5 py-0.5 border font-semibold"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--reactor-void) 90%, transparent)',
              borderColor: 'color-mix(in srgb, var(--signal-accent) 55%, transparent)',
              color: 'var(--signal-accent)',
            }}
          >
            VIS
          </span>
        )}
        {gpu?.dxgi_budget_mib != null && (
          <span
            className="px-1.5 py-0.5 border"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--reactor-void) 90%, transparent)',
              borderColor: 'color-mix(in srgb, var(--signal-err) 50%, transparent)',
              color: 'var(--signal-err)',
            }}
          >
            CLIFF {fmtNum(gpu.dxgi_budget_mib)} MiB
          </span>
        )}
        <span
          className="hidden sm:inline px-1.5 py-0.5 border"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--reactor-void) 90%, transparent)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          MOVE CURSOR FOR 3D PARALLAX
        </span>
      </div>
    </section>
  );
}
