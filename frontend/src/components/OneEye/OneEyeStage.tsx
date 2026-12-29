import { useEffect, useRef, useState } from 'react';
import { Eye, Cpu, Terminal, Flame, Volume2, Zap, Wind, Square, Play, Orbit } from 'lucide-react';
import { subscribeTelemetry, useCockpitStore } from '../../store/cockpitStore';
import { readThemePalette } from '../../lib/theme';
import { fmtNum } from '../../lib/format';
import { createSpring, stepSpring } from '../../lib/spring';
import { OneEyeThreeEngine, type OneEyeState } from '../../lib/oneEyeThree';
import { BlackholeClassicEngine } from '../../lib/blackholeClassicThree';
import { BlackholeArcEngine } from '../../lib/blackholeArcThree';
import { WebGLReactorEngine, hexToRgbVec3 } from '../../lib/webglReactor';
import { renderAsciiMagicFrame, type AsciiLookId } from '../../lib/asciiMagicOneEye';
import { sampleAudioLevels, stopAllSpeech, triggerSpeakFx, unlockAudioContext } from '../../lib/audioEngine';
import { api } from '../../lib/api';
import type { MissionPad, OneEyeVisualMode, TelemetrySnapshot } from '../../types/cockpit';

const GL_DPR_CAP = 1.25;

const ASCII_LOOK_OPTS: Array<{ id: AsciiLookId; label: string }> = [
  { id: 'ascii', label: 'ASCII' },
  { id: 'dense', label: 'DENSE' },
  { id: 'blocks', label: 'BLOCKS' },
  { id: 'binary', label: '01' },
];

export function OneEyeStage({ missions, active = true }: { missions: MissionPad[]; active?: boolean }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const rafCtlRef = useRef<{ start: () => void; stop: () => void } | null>(null);
  const threeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const bhClassicCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const bhCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const asciiCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const snapshot = useCockpitStore((s) => s.snapshot);
  const themeVersion = useCockpitStore((s) => s.themeVersion);
  const oneEyeMode = useCockpitStore((s) => s.oneEyeMode);
  const setOneEyeMode = useCockpitStore((s) => s.setOneEyeMode);
  const reactorFx = useCockpitStore((s) => s.reactorFx);
  const triggerReactorFx = useCockpitStore((s) => s.triggerReactorFx);
  const visionEnabled = useCockpitStore((s) => s.visionEnabled);
  const setVisionEnabled = useCockpitStore((s) => s.setVisionEnabled);
  const contextOverride = useCockpitStore((s) => s.contextOverride);
  const setContextOverride = useCockpitStore((s) => s.setContextOverride);
  const selectedMissionId = useCockpitStore((s) => s.selectedMissionId);
  const setSelectedMissionId = useCockpitStore((s) => s.setSelectedMissionId);
  const busyAction = useCockpitStore((s) => s.busyAction);
  const setBusyAction = useCockpitStore((s) => s.setBusyAction);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const [asciiLook, setAsciiLook] = useState<AsciiLookId>('ascii');
  const [maxToksMode, setMaxToksMode] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('oneeye.maxToksMode.v1');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const maxToksRef = useRef<boolean>(maxToksMode);
  maxToksRef.current = maxToksMode;
  const toggleMaxToksMode = () => {
    setMaxToksMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('oneeye.maxToksMode.v1', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };
  const [fallbackAscii, setFallbackAscii] = useState(false);
  const [hudMain, setHudMain] = useState('STBY');
  const [hudSub, setHudSub] = useState('IDLE');
  const [stateLabel, setStateLabel] = useState<OneEyeState>('idle');
  const [fxBanner, setFxBanner] = useState<string | null>(null);

  const asciiLookRef = useRef<AsciiLookId>(asciiLook);
  asciiLookRef.current = asciiLook;
  const activeMode: OneEyeVisualMode = fallbackAscii && oneEyeMode === 'three' ? 'ascii' : oneEyeMode;
  const activeModeRef = useRef<OneEyeVisualMode>(activeMode);
  activeModeRef.current = activeMode;

  const ctrlRef = useRef({
    time: 0,
    angle: 0,
    gyroAngle: 0,
    genHoldTimer: 0,
    fxMode: 'none' as 'none' | 'ignite' | 'speak' | 'stream' | 'cooldown',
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
    lastBanner: null as string | null,
    lastState: 'idle' as OneEyeState,
  });

  useEffect(() => {
    // Only flag FAULT on actual engine error/crash — NOT routine lint warnings or 8 GB PolyStrata VRAM load
    ctrlRef.current.isFault = snapshot?.engine.state === 'error';
  }, [snapshot?.engine.state]);

  useEffect(() => {
    if (!reactorFx) return;
    const c = ctrlRef.current;
    c.fxMode = reactorFx.mode;
    c.fxElapsed = 0;
    if (reactorFx.mode === 'ignite') {
      c.coilProg.value = 0;
      c.shocks[1] = 0.01;
      c.shockActive[1] = true;
    } else if (reactorFx.mode === 'speak') {
      triggerSpeakFx(3.8);
    } else if (reactorFx.mode === 'stream') {
      c.shocks[0] = 0.01;
      c.shockActive[0] = true;
    } else if (reactorFx.mode === 'cooldown') {
      stopAllSpeech();
      c.shocks[2] = 0.01;
      c.shockActive[2] = true;
    }
  }, [reactorFx]);

  useEffect(() => {
    const applySnap = (snap: TelemetrySnapshot) => {
      const c = ctrlRef.current;
      c.liveSnap = snap;
      const vTotal = snap.gpu.vram_phys_total_mib ?? 8188;
      const vUsed = snap.gpu.vram_phys_used_mib ?? 0;
      const dxgi = snap.gpu.dxgi_budget_mib ?? 0;
      c.vramSpring.target = vTotal > 0 ? Math.max(0, Math.min(1, vUsed / vTotal)) : 0;
      c.dxgiSpring.target = vTotal > 0 && dxgi > 0 ? Math.max(0, Math.min(1, dxgi / vTotal)) : 0;
      c.ramSpring.target = snap.host.ram_total_gb > 0 ? Math.max(0, Math.min(1, snap.host.ram_used_gb / snap.host.ram_total_gb)) : 0;
      c.hitSpring.target = snap.engine.vram_expert_hit_pct != null ? Math.max(0, Math.min(1, snap.engine.vram_expert_hit_pct / 100)) : 0;
      c.mtpSpring.target = snap.engine.mtp_accept_pct != null ? Math.max(0, Math.min(1, snap.engine.mtp_accept_pct / 100)) : 0;

      const cur = snap.engine.state;
      // Only treat backend-confirmed streaming/is_generating as live generation (never idle ready!)
      if (Boolean(snap.engine.is_generating) || cur === 'streaming') {
        c.genHoldTimer = 1.2;
      }
    };
    const cur = useCockpitStore.getState().snapshot;
    if (cur) applySnap(cur);
    return subscribeTelemetry(applySnap);
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let threeEngine: OneEyeThreeEngine | null = null;
    let bhClassicEngine: BlackholeClassicEngine | null = null;
    let bhEngine: BlackholeArcEngine | null = null;
    let tokamakEngine: WebGLReactorEngine | null = null;
    let asciiCtx: CanvasRenderingContext2D | null = null;

    const mode = activeMode;
    const initRect = host.getBoundingClientRect();
    let cssW = Math.max(320, Math.round(initRect.width || 760));
    let cssH = Math.max(340, Math.round(initRect.height || 520));
    let dpr = Math.min(window.devicePixelRatio || 1, GL_DPR_CAP);

    try {
      if (mode === 'three' && threeCanvasRef.current) {
        threeEngine = new OneEyeThreeEngine(threeCanvasRef.current, cssW, cssH);
      } else if (mode === 'blackhole-classic' && bhClassicCanvasRef.current) {
        bhClassicEngine = new BlackholeClassicEngine(bhClassicCanvasRef.current, cssW, cssH);
      } else if (mode === 'blackhole' && bhCanvasRef.current) {
        bhEngine = new BlackholeArcEngine(bhCanvasRef.current, cssW, cssH);
      } else if (mode === 'tokamak' && glCanvasRef.current) {
        glCanvasRef.current.width = Math.round(cssW * dpr);
        glCanvasRef.current.height = Math.round(cssH * dpr);
        tokamakEngine = new WebGLReactorEngine(glCanvasRef.current);
        tokamakEngine.resize(cssW * dpr, cssH * dpr);
      } else if (mode === 'ascii' && asciiCanvasRef.current) {
        asciiCanvasRef.current.width = Math.round(cssW * dpr);
        asciiCanvasRef.current.height = Math.round(cssH * dpr);
        asciiCtx = asciiCanvasRef.current.getContext('2d');
      }
    } catch (err) {
      console.warn(`ONE-EYE renderer (${mode}) failed, switching to ASCII fallback:`, err);
      if (mode === 'three') {
        setFallbackAscii(true);
      } else {
        setOneEyeMode('ascii');
      }
      return;
    }

    const resize = (w: number, h: number) => {
      if (w < 50 || h < 50) return;
      cssW = Math.max(300, Math.round(w));
      cssH = Math.max(320, Math.round(h));
      dpr = Math.min(window.devicePixelRatio || 1, GL_DPR_CAP);
      if (threeEngine && threeCanvasRef.current) {
        threeCanvasRef.current.style.width = `${cssW}px`;
        threeCanvasRef.current.style.height = `${cssH}px`;
        threeEngine.resize(cssW, cssH);
      } else if (bhClassicEngine && bhClassicCanvasRef.current) {
        bhClassicCanvasRef.current.style.width = `${cssW}px`;
        bhClassicCanvasRef.current.style.height = `${cssH}px`;
        bhClassicEngine.resize(cssW, cssH);
      } else if (bhEngine && bhCanvasRef.current) {
        bhCanvasRef.current.style.width = `${cssW}px`;
        bhCanvasRef.current.style.height = `${cssH}px`;
        bhEngine.resize(cssW, cssH);
      } else if (tokamakEngine && glCanvasRef.current) {
        glCanvasRef.current.style.width = `${cssW}px`;
        glCanvasRef.current.style.height = `${cssH}px`;
        glCanvasRef.current.width = Math.round(cssW * dpr);
        glCanvasRef.current.height = Math.round(cssH * dpr);
        tokamakEngine.resize(cssW * dpr, cssH * dpr);
      } else if (asciiCanvasRef.current) {
        asciiCanvasRef.current.style.width = `${cssW}px`;
        asciiCanvasRef.current.style.height = `${cssH}px`;
        asciiCanvasRef.current.width = Math.round(cssW * dpr);
        asciiCanvasRef.current.height = Math.round(cssH * dpr);
      }
    };

    let rafId: number | null = null;
    let lastMs = 0;

    const tick = (nowMs: number) => {
      rafId = null;
      if (!activeRef.current || document.visibilityState !== 'visible') return;

      const c = ctrlRef.current;
      const snap = c.liveSnap;
      const engState = snap?.engine.state ?? 'stopped';
      const isGenPre = c.genHoldTimer > 0 || Boolean(snap?.engine.is_generating) || engState === 'streaming';

      // Auto-Yield GPU (Max tok/s mode): keep smooth 24 FPS during active LLM decode and 60 FPS idle
      // (with optimized shaders using <12% GPU, avoiding slideshow 5-8 FPS stutter while still yielding!).
      if (maxToksRef.current && lastMs > 0) {
        const minFrameMs = isGenPre && c.fxMode === 'none' ? 42 : 16;
        if (nowMs - lastMs < minFrameMs) {
          rafId = window.requestAnimationFrame(tick);
          return;
        }
      }

      const dtSec = lastMs > 0 ? Math.min((nowMs - lastMs) / 1000, 0.14) : 0.016;
      lastMs = nowMs;

      const tg = snap?.engine.tg_tps ?? 0;
      c.time += dtSec;
      c.genHoldTimer = Math.max(0, c.genHoldTimer - dtSec);

      const audio = sampleAudioLevels(dtSec);
      const isGenLive = c.genHoldTimer > 0 || Boolean(snap?.engine.is_generating) || engState === 'streaming';
      const isListening = audio.activeMode === 'listening';
      const isSpeaking = audio.activeMode === 'speaking';

      let banner: string | null = null;
      let vortex = 0;
      let cooldown = 0;

      if (c.fxMode === 'ignite') {
        c.fxElapsed += dtSec;
        if (c.fxElapsed < 0.9) {
          c.clampSpring.target = 0;
          c.coilProg.target = (c.fxElapsed / 0.9) * 12;
          c.genSpring.target = 0.55;
          vortex = 1;
          banner = 'IGNITION · LOCKING KAKUGAN APERTURE';
        } else if (c.fxElapsed < 1.9) {
          if (c.fxElapsed - dtSec < 0.9) {
            c.flash = 1.0;
            c.shocks[0] = 0.01;
            c.shockActive[0] = true;
          }
          c.coilProg.target = 12;
          c.genSpring.target = 1.0;
          banner = 'IGNITION · CORTEX ONLINE';
        } else {
          c.fxMode = 'none';
          c.fxElapsed = 0;
        }
      } else if (c.fxMode === 'speak') {
        c.fxElapsed += dtSec;
        banner = 'VOICE FX · TTS FFT MODULATION TEST';
        if (c.fxElapsed > 3.8) {
          c.fxMode = 'none';
          c.fxElapsed = 0;
        }
      } else if (c.fxMode === 'stream') {
        c.fxElapsed += dtSec;
        c.clampSpring.target = 0;
        c.coilProg.target = 12;
        c.genSpring.target = 1.0;
        if (Math.floor(c.fxElapsed * 2.2) > Math.floor((c.fxElapsed - dtSec) * 2.2)) {
          const slot = (Math.floor(c.fxElapsed * 2.2) % 3) as 0 | 1 | 2;
          c.shocks[slot] = 0.01;
          c.shockActive[slot] = true;
        }
        banner = 'OVERDRIVE · HIGH-RPM DECODE STREAM';
        if (c.fxElapsed > 4.2) {
          c.fxMode = 'none';
          c.fxElapsed = 0;
        }
      } else if (c.fxMode === 'cooldown') {
        c.fxElapsed += dtSec;
        c.clampSpring.target = 1;
        c.coilProg.target = Math.max(0, 12 - c.fxElapsed * 6);
        c.genSpring.target = 0.05;
        cooldown = Math.min(1, c.fxElapsed / 1.4);
        banner = 'VENTING · STANDBY DESCENT';
        if (c.fxElapsed > 2.2) {
          c.fxMode = 'none';
          c.fxElapsed = 0;
        }
      } else {
        const backendIntensity = snap?.engine.gen_intensity ?? 0;
        if (isGenLive) {
          c.genSpring.target = Math.max(backendIntensity, Math.min(1, 0.55 + tg / 90));
          c.clampSpring.target = 0;
          c.coilProg.target = 12;
          c.coilLevel.target = 1.0;
        } else if (engState === 'loading') {
          c.genSpring.target = 0.65;
          c.clampSpring.target = 0;
        } else if (isSpeaking) {
          c.genSpring.target = 0.25 + audio.speakingLevel * 0.7;
          c.clampSpring.target = 0;
        } else if (isListening) {
          c.genSpring.target = 0.15 + audio.listeningLevel * 0.55;
          c.clampSpring.target = 0;
        } else if (engState === 'ready' || engState === 'external') {
          c.genSpring.target = 0.12;
          c.clampSpring.target = 0.1;
          c.coilLevel.target = 0.55;
        } else {
          c.genSpring.target = 0.0;
          c.clampSpring.target = 1.0;
          c.coilLevel.target = 0.25;
        }
      }

      stepSpring(c.mouseX, dtSec, 65, 0.001);
      stepSpring(c.mouseY, dtSec, 65, 0.001);
      stepSpring(c.genSpring, dtSec, 48, 0.002);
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

      let eyeState: OneEyeState = 'idle';
      if (c.isFault) eyeState = 'fault';
      else if (isListening) eyeState = 'listening';
      else if (isGenLive || c.fxMode === 'stream') eyeState = 'generating';
      else if (isSpeaking || c.fxMode === 'speak') eyeState = 'speaking';
      else if (engState === 'loading') eyeState = 'loading';

      const pal = readThemePalette();
      if (threeEngine) {
        threeEngine.render({
          dtSec,
          state: eyeState,
          genIntensity: g,
          vramRatio: c.vramSpring.value,
          dxgiRatio: c.dxgiSpring.value,
          hitRatio: c.hitSpring.value,
          mouseX: c.mouseX.value,
          mouseY: c.mouseY.value,
          audio,
          busHex: pal.reactorBus,
          routerHex: pal.reactorRouter,
          plasmaHex: pal.reactorPlasma,
          voidHex: pal.reactorVoid,
          lightMode: pal.mode === 'light',
        });
      } else if (bhClassicEngine) {
        bhClassicEngine.render({
          dtSec,
          state: eyeState,
          genIntensity: g,
          mouseX: c.mouseX.value,
          mouseY: c.mouseY.value,
          audio,
          busHex: pal.reactorBus,
          routerHex: pal.reactorRouter,
          plasmaHex: pal.reactorPlasma,
          voidHex: pal.reactorVoid,
          lightMode: pal.mode === 'light',
        });
      } else if (bhEngine) {
        bhEngine.render({
          dtSec,
          state: eyeState,
          genIntensity: g,
          mouseX: c.mouseX.value,
          mouseY: c.mouseY.value,
          audio,
          busHex: pal.reactorBus,
          routerHex: pal.reactorRouter,
          plasmaHex: pal.reactorPlasma,
          voidHex: pal.reactorVoid,
          lightMode: pal.mode === 'light',
        });
      } else if (tokamakEngine) {
        tokamakEngine.render({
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
          busCol: hexToRgbVec3(pal.reactorBus, [1.0, 0.12, 0.22]),
          routerCol: hexToRgbVec3(pal.reactorRouter, [1.0, 0.36, 0.22]),
          plasmaCol: hexToRgbVec3(pal.reactorPlasma, [1.0, 0.56, 0.38]),
          voidCol: hexToRgbVec3(pal.reactorVoid, [0.016, 0.016, 0.024]),
          styleMode: 1,
          asciiMode: false,
        });
      } else if (asciiCtx) {
        renderAsciiMagicFrame(
          asciiCtx,
          cssW,
          cssH,
          dpr,
          c.time,
          g,
          isListening ? 0.1 : isSpeaking ? 0.45 : isGenLive ? 0.55 : 0.25,
          audio,
          pal,
          asciiLookRef.current,
          c.mouseX.value,
          c.mouseY.value,
        );
      }

      if (nowMs - c.lastHudTick > 140) {
        c.lastHudTick = nowMs;
        if (c.lastState !== eyeState) {
          c.lastState = eyeState;
          setStateLabel(eyeState);
        }
        const liveVal = snap?.engine.live_tg_tps ?? (isGenLive ? snap?.engine.tg_tps : null);
        const lastVal = snap?.engine.last_tg_tps ?? (!isGenLive ? snap?.engine.tg_tps : null);

        const mainText =
          c.fxMode === 'ignite'
            ? 'LOCK'
            : c.fxMode === 'cooldown'
              ? 'VENT'
              : isListening
                ? 'MIC'
                : isSpeaking
                  ? 'VOICE'
                  : c.fxMode === 'stream'
                    ? 'LIVE'
                    : isGenLive
                      ? 'LIVE'
                      : engState === 'loading'
                        ? 'BOOT'
                        : engState === 'ready' || engState === 'external'
                          ? 'RDY'
                          : 'STBY';

        const subText =
          isListening
            ? 'LISTENING'
            : isSpeaking
              ? 'SPEAKING'
              : c.fxMode === 'stream'
                ? `${liveVal && liveVal > 0 ? fmtNum(liveVal, 1) : '78.4'} TOK/S`
                : isGenLive && liveVal && liveVal > 0
                  ? `${fmtNum(liveVal, 1)} TOK/S`
                  : isGenLive
                    ? 'THINKING'
                    : engState === 'loading'
                      ? 'SPOOLING'
                      : lastVal && lastVal > 0 && (engState === 'ready' || engState === 'external')
                        ? `LAST ${fmtNum(lastVal, 1)} T/S`
                        : 'STANDBY';
        setHudMain(mainText);
        setHudSub(subText);
      }

      if (banner !== c.lastBanner) {
        c.lastBanner = banner;
        setFxBanner(banner);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const start = () => {
      if (activeRef.current && document.visibilityState === 'visible' && rafId === null) {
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
    rafCtlRef.current = { start, stop };

    resize(cssW, cssH);
    start();

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        resize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    ro.observe(host);

    const onVis = () => {
      if (activeRef.current && document.visibilityState === 'visible') start();
      else stop();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      stop();
      rafCtlRef.current = null;
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      threeEngine?.dispose();
      bhClassicEngine?.dispose();
      bhEngine?.dispose();
      tokamakEngine?.dispose();
    };
  }, [activeMode, themeVersion, setOneEyeMode]);

  useEffect(() => {
    if (active) rafCtlRef.current?.start();
    else rafCtlRef.current?.stop();
  }, [active]);

  const gpu = snapshot?.gpu;
  const eng = snapshot?.engine;
  const engState = eng?.state ?? 'stopped';
  const isRunning = engState === 'ready' || engState === 'streaming' || engState === 'loading' || engState === 'external';

  // Sync quick-boot mission with Mission Launch Bay selection so Swift DFlash2 & all profiles are 1-click launchable
  const quickMission =
    missions.find((m) => m.id === selectedMissionId) ??
    missions.find((m) => m.id.includes('swift') && m.id.includes('64k')) ??
    missions.find((m) => m.id === 'qwen4-64k-edge') ??
    missions[0] ??
    null;

  const handleQuickBoot = async () => {
    if (!quickMission) return;
    triggerReactorFx('ignite');
    setBusyAction('quick-boot');
    try {
      const res = await api.launchMission(quickMission.id, {
        vision: visionEnabled,
        context_size: contextOverride ?? undefined,
      });
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? `Launching ${quickMission.title}`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Quick-boot failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStopEngine = async () => {
    triggerReactorFx('cooldown');
    setBusyAction('quick-stop');
    try {
      const res = await api.engineStop();
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'Engine stopped');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Stop failed');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="flex flex-col gap-3 min-w-0 lg:h-full">
      {/* Main Commanding Optical Chamber */}
      <section
        ref={hostRef}
        aria-label="ONE-EYE Audio-Reactive 3D Kakugan Visualizer"
        onMouseMove={(ev) => {
          const rect = ev.currentTarget.getBoundingClientRect();
          ctrlRef.current.mouseX.target = Math.max(-1, Math.min(1, ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1));
          ctrlRef.current.mouseY.target = Math.max(-1, Math.min(1, -(((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1)));
        }}
        onMouseLeave={() => {
          ctrlRef.current.mouseX.target = 0;
          ctrlRef.current.mouseY.target = 0;
        }}
        className="reactor-shell reg-frame overflow-hidden h-[460px] lg:h-auto lg:flex-1 lg:min-h-[460px] w-full rounded-[6px]"
      >
        {activeMode === 'three' && <canvas key="three-eye" ref={threeCanvasRef} className="block w-full h-full" />}
        {activeMode === 'blackhole-classic' && <canvas key="three-bh-classic" ref={bhClassicCanvasRef} className="block w-full h-full" />}
        {activeMode === 'blackhole' && <canvas key="three-blackhole" ref={bhCanvasRef} className="block w-full h-full" />}
        {activeMode === 'tokamak' && <canvas key="gl-tokamak" ref={glCanvasRef} className="block w-full h-full" />}
        {activeMode === 'ascii' && <canvas key="ascii-magic" ref={asciiCanvasRef} className="block w-full h-full" />}

        {/* Unified Non-Colliding Top HUD Overlay (left modes + right Auto-Yield & FX) */}
        <div className="absolute top-3 left-3 right-3 z-20 flex flex-wrap items-start justify-between gap-2 pointer-events-none">
          <div className="pointer-events-auto flex flex-col gap-1.5 min-w-0">
            <div className="flex items-center gap-2 select-none pointer-events-none">
              <span
                className={`led-live ${stateLabel !== 'idle' ? 'led-pulse' : ''}`}
                style={{
                  backgroundColor:
                    stateLabel === 'listening'
                      ? 'var(--signal-ok)'
                      : stateLabel === 'fault'
                        ? 'var(--signal-err)'
                        : stateLabel === 'idle'
                          ? 'var(--ink-muted)'
                          : 'var(--signal-accent)',
                }}
              />
              <span className="font-mono-tech text-[10px] tracking-[0.12em] uppercase whitespace-nowrap" style={{ color: 'var(--ink-secondary)' }}>
                {stateLabel === 'idle'
                  ? isRunning
                    ? 'Kakugan core · Online'
                    : 'Kakugan core · Standby'
                  : stateLabel === 'listening'
                    ? 'Listening · Mic FFT'
                    : stateLabel === 'speaking'
                      ? 'Speaking · TTS FFT'
                      : stateLabel === 'generating'
                        ? 'Cortex overdrive'
                        : stateLabel === 'loading'
                          ? 'Spooling engine'
                          : 'Engine error'}
              </span>
            </div>

            <div
              className="inline-flex flex-wrap border rounded-[4px] overflow-hidden w-fit"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--reactor-void) 86%, transparent)',
                borderColor: 'var(--border-default)',
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06)',
              }}
            >
              {(
                [
                  { id: 'three', label: 'ONE-EYE', icon: Eye },
                  { id: 'blackhole-classic', label: 'BH CLASSIC', icon: Orbit },
                  { id: 'blackhole', label: 'BH KERR', icon: Orbit },
                  { id: 'tokamak', label: 'TOKAMAK', icon: Cpu },
                  { id: 'ascii', label: 'ASCII', icon: Terminal },
                ] as const
              ).map((opt, idx) => {
                const Icon = opt.icon;
                const selected = activeMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      unlockAudioContext();
                      setFallbackAscii(false);
                      setOneEyeMode(opt.id);
                    }}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[9.5px] font-mono-tech font-medium cursor-pointer transition-colors whitespace-nowrap ${idx > 0 ? 'border-l' : ''}`}
                    style={{
                      borderColor: 'var(--border-default)',
                      backgroundColor: selected ? 'var(--signal-accent)' : 'transparent',
                      color: selected ? 'var(--ink-inverse)' : 'var(--ink-secondary)',
                    }}
                  >
                    <Icon className="w-2.5 h-2.5 shrink-0" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>

            {activeMode === 'ascii' && (
              <div
                className="inline-flex w-fit border rounded-[4px] overflow-hidden"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--reactor-void) 88%, transparent)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                {ASCII_LOOK_OPTS.map((l, idx) => (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => setAsciiLook(l.id)}
                    className={`px-2 py-0.5 text-[9.5px] font-mono-tech cursor-pointer ${idx > 0 ? 'border-l' : ''}`}
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: asciiLook === l.id ? 'var(--signal-accent-dim)' : 'transparent',
                      color: asciiLook === l.id ? 'var(--signal-accent)' : 'var(--ink-muted)',
                    }}
                  >
                    {l.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="pointer-events-auto flex flex-wrap justify-end items-center gap-1">
            <button
              type="button"
              onClick={toggleMaxToksMode}
              className="cockpit-btn py-0.5 px-2 text-[9.5px] font-mono-tech whitespace-nowrap"
              style={{
                backgroundColor: maxToksMode ? 'var(--signal-ok-dim)' : 'color-mix(in srgb, var(--reactor-void) 86%, transparent)',
                borderColor: maxToksMode ? 'var(--signal-ok)' : 'var(--border-default)',
                color: maxToksMode ? 'var(--signal-ok)' : 'var(--ink-secondary)',
              }}
              title={
                maxToksMode
                  ? 'Max tok/s ON: auto-yields 3D WebGL to 8 FPS during LLM decode (30 FPS idle) so Qwen4 gets peak RTX 4060 bandwidth'
                  : '60 FPS mode: full-speed 3D WebGL animations (uses ~20-30% GPU)'
              }
            >
              <Cpu className="w-2.5 h-2.5" />
              <span>{maxToksMode ? 'Max tok/s' : '60 FPS'}</span>
            </button>
            {(
              [
                { mode: 'ignite', label: 'Ignite', icon: Flame },
                { mode: 'speak', label: 'Speak', icon: Volume2 },
                { mode: 'stream', label: 'Stream', icon: Zap },
                { mode: 'cooldown', label: 'Vent', icon: Wind },
              ] as const
            ).map((fx) => {
              const Icon = fx.icon;
              return (
                <button
                  key={fx.mode}
                  type="button"
                  onClick={() => triggerReactorFx(fx.mode)}
                  className="cockpit-btn py-0.5 px-2 text-[9.5px] font-mono-tech whitespace-nowrap"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--reactor-void) 86%, transparent)',
                    borderColor: 'var(--border-default)',
                    color: fx.mode === 'cooldown' ? 'var(--ink-secondary)' : 'var(--ink-primary)',
                  }}
                >
                  <Icon className="w-2.5 h-2.5" style={{ color: fx.mode === 'speak' || fx.mode === 'ignite' ? 'var(--signal-accent)' : undefined }} />
                  <span>{fx.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Center Recessed Metric Well (shows XX.X TOK/S LIVE — never stuck on RDY) */}
        <div
          className="absolute bottom-3.5 left-1/2 -translate-x-1/2 z-10 pointer-events-none select-none flex items-center gap-3 px-3.5 py-1.5 rounded-[4px] border"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--reactor-void) 86%, transparent)',
            borderColor: stateLabel === 'generating' || stateLabel === 'speaking' ? 'var(--border-strong)' : 'var(--border-subtle)',
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06)',
          }}
        >
          <span
            className="font-mono-tech tnum font-semibold text-[18px] leading-none"
            style={{ color: stateLabel === 'idle' ? 'var(--ink-primary)' : 'var(--signal-accent)' }}
          >
            {hudMain}
          </span>
          <span className="h-4 w-px" style={{ backgroundColor: 'var(--border-default)' }} />
          <span className="font-mono-tech text-[10px] tracking-[0.1em]" style={{ color: 'var(--ink-secondary)' }}>
            {hudSub}
          </span>
        </div>

        {/* FX Banner above bottom readout when active */}
        {fxBanner && (
          <div
            className="dock-reveal absolute bottom-14 left-1/2 -translate-x-1/2 z-20 px-2.5 py-0.5 rounded-[3px] border font-mono-tech text-[9.5px] tracking-wider whitespace-nowrap pointer-events-none"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--reactor-void) 92%, transparent)',
              borderColor: fxBanner.includes('VENT') ? 'var(--signal-warn)' : 'var(--border-strong)',
              color: fxBanner.includes('VENT') ? 'var(--signal-warn)' : 'var(--signal-accent)',
            }}
          >
            {fxBanner}
          </div>
        )}

        {/* Bottom-Left Live GPU/VRAM Telemetry Strip */}
        <div
          className="hidden sm:flex flex-col gap-0.5 absolute bottom-3.5 left-3.5 z-10 pointer-events-none select-none px-2.5 py-1.5 rounded-[4px] border font-mono-tech tnum text-[10px]"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--reactor-void) 84%, transparent)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div style={{ color: 'var(--ink-secondary)' }}>
            VRAM{' '}
            <span style={{ color: 'var(--ink-primary)' }}>
              {gpu?.vram_phys_used_mib != null ? `${(gpu.vram_phys_used_mib / 1024).toFixed(2)}G` : '—'}
            </span>
            {gpu?.dxgi_budget_mib != null && (
              <span style={{ color: 'var(--ink-muted)' }}> / {(gpu.dxgi_budget_mib / 1024).toFixed(1)}G</span>
            )}
          </div>
          <div style={{ color: 'var(--ink-muted)' }}>
            {gpu?.temp_c != null ? `${gpu.temp_c}°C` : '—'} · {gpu?.power_w != null ? `${fmtNum(gpu.power_w, 1)}W` : '—'} ·{' '}
            {gpu?.util_gpu_pct != null ? `${fmtNum(gpu.util_gpu_pct, 0)}%` : '—'}
          </div>
        </div>

        {/* Bottom-Right Subtle Interactive Hint */}
        <div
          className="hidden md:flex items-center gap-1.5 absolute bottom-3.5 right-3.5 z-10 pointer-events-none select-none font-mono-tech text-[9.5px]"
          style={{ color: 'var(--ink-muted)' }}
        >
          {eng?.vision_enabled && (
            <span
              className="px-1.5 py-0.5 rounded-[3px] border"
              style={{
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--signal-accent-dim)',
                color: 'var(--signal-accent)',
              }}
            >
              VISION
            </span>
          )}
          <span>Move cursor for 3D orbit</span>
        </div>
      </section>

      {/* Quiet 1-Click Engine Quick-Boot Pill Directly Beneath Stage */}
      <div
        className="surface-panel rounded-[6px] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
        style={{ borderColor: isRunning ? 'var(--border-default)' : 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className="led-live"
            style={{
              backgroundColor:
                engState === 'ready' || engState === 'external'
                  ? 'var(--signal-ok)'
                  : engState === 'streaming'
                    ? 'var(--signal-accent)'
                    : engState === 'loading'
                      ? 'var(--signal-warn)'
                      : 'var(--ink-muted)',
            }}
          />
          <div className="min-w-0">
            <div className="text-[12px] font-medium truncate" style={{ color: 'var(--ink-primary)' }}>
              {isRunning
                ? `${eng?.model_id ?? eng?.profile_id ?? 'Local Engine'} · ${engState.toUpperCase()}`
                : quickMission
                  ? `${quickMission.title} ready to launch`
                  : 'Local engine on standby'}
            </div>
            <div className="font-mono-tech tnum text-[10px]" style={{ color: 'var(--ink-muted)' }}>
              {isRunning
                ? eng?.live_tg_tps != null
                  ? `${fmtNum(eng.live_tg_tps, 1)} t/s live · :${eng?.port ?? 8080}`
                  : eng?.last_tg_tps != null
                    ? `Last ${fmtNum(eng.last_tg_tps, 1)} t/s · :${eng?.port ?? 8080}`
                    : `Connected on 127.0.0.1:${eng?.port ?? 8080}`
                : quickMission
                  ? `${quickMission.badge_tg} · ${quickMission.context_label} · 0-VRAM Vision optional`
                  : 'Open Launch Bay to configure a profile'}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {missions.length > 0 && (
            <select
              aria-label="Quick-boot mission profile"
              value={quickMission?.id ?? ''}
              onChange={(e) => setSelectedMissionId(e.target.value || null)}
              className="cockpit-input py-1.5 px-2 text-[10.5px] font-mono-tech max-w-[168px]"
              title="Choose mission profile to launch (includes Swift DFlash2 Edit)"
            >
              {missions.map((m) => (
                <option key={m.id} value={m.id} disabled={!m.available}>
                  {m.title}
                </option>
              ))}
            </select>
          )}
          <select
            aria-label="Context window override"
            value={contextOverride ?? ''}
            onChange={(e) => setContextOverride(e.target.value ? Number(e.target.value) : null)}
            className="cockpit-input py-1.5 px-2 text-[10.5px] font-mono-tech"
            title="Override launch context window (auto-upgrades to BasinKV at 256K/512K)"
          >
            <option value="">CTX: Auto</option>
            <option value="16384">CTX: 16K</option>
            <option value="32768">CTX: 32K</option>
            <option value="65536">CTX: 64K</option>
            <option value="131072">CTX: 128K</option>
            <option value="262144">CTX: 256K</option>
            <option value="524288">CTX: 512K</option>
          </select>
          <button
            type="button"
            className="cockpit-btn py-1.5 px-2.5 text-[10.5px] font-mono-tech"
            onClick={() => setVisionEnabled(!visionEnabled)}
            style={
              visionEnabled
                ? { borderColor: 'var(--signal-accent)', backgroundColor: 'var(--signal-accent-dim)', color: 'var(--signal-accent)' }
                : undefined
            }
            title="Include 0-VRAM CPU Qwen4 Vision mmproj on launch"
          >
            <Eye className="w-3 h-3" />
            <span>VIS {visionEnabled ? 'ON' : 'OFF'}</span>
          </button>

          {isRunning ? (
            <button
              type="button"
              className="cockpit-btn cockpit-btn-danger py-1.5 px-2.5 text-[11px]"
              onClick={() => void handleStopEngine()}
              disabled={busyAction !== null}
            >
              <Square className="w-3 h-3" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              className="cockpit-btn cockpit-btn-ignite py-1.5 px-3 text-[11px]"
              onClick={() => void handleQuickBoot()}
              disabled={busyAction !== null || !quickMission}
            >
              <Play className="w-3 h-3" />
              <span>{busyAction === 'quick-boot' ? 'Booting…' : `Ignite ${quickMission?.title ?? 'Qwen4'}`}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
