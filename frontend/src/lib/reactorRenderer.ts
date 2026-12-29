import { polarPoint, type SpringState } from './spring';
import type { ThemePalette } from './theme';
import type { TelemetrySnapshot } from '../types/cockpit';
import { fmtNum } from './format';

export type ReactorFxMode = 'none' | 'ignite' | 'cooldown' | 'stream';

export interface ReactorParticle {
  progress: number;
  angle: number;
  speed: number;
  len: number;
  tier: 0 | 1 | 2;
  idx: number;
}

export interface ReactorRay {
  angle: number;
  lenFrac: number;
  speed: number;
  hueType: 0 | 1 | 2;
}

export interface Shockwave {
  radiusFrac: number;
  life: number; // 0..1
  colorKind: 'bus' | 'plasma' | 'router';
}

export interface ReactorSimState {
  angle: number;
  gyroAngle: number;
  breathPhase: number;
  timeSec: number;
  jawOpen: SpringState; // 1 = retracted (standby), 0 = clenched (ignited/running)
  vramRatio: SpringState;
  ramRatio: SpringState;
  dxgiRatio: SpringState;
  hitRatio: SpringState;
  mtpRatio: SpringState;
  speedMult: SpringState;
  flashAlpha: number;
  recoilAmt: number;
  coilCharge: number[]; // 12 toroidal coils 0..1
  shockwaves: Shockwave[];
  particles: ReactorParticle[];
  rays: ReactorRay[];
  fxMode: ReactorFxMode;
  fxElapsed: number;
  liveSnap: TelemetrySnapshot | null;
  isFault: boolean;
  faultLabel: string;
}

export interface ReactorSprites {
  themeKey: string;
  w: number;
  h: number;
  dpr: number;
  blueprint: HTMLCanvasElement;
  glowBus: HTMLCanvasElement;
  glowCore: HTMLCanvasElement;
  glowBeaconBus: HTMLCanvasElement;
  glowBeaconRouter: HTMLCanvasElement;
  glowBeaconPlasma: HTMLCanvasElement;
}

// Pure deterministic hash (ZERO Math.random anywhere!)
function detHash(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

export function createInitialParticles(count = 240): ReactorParticle[] {
  const out: ReactorParticle[] = [];
  for (let i = 0; i < count; i++) {
    const a = ((i * 0.61803398875) % 1) * Math.PI * 2;
    out.push({
      progress: i / count,
      angle: a,
      speed: 0.14 + ((i * 0.37) % 1) * 0.34,
      len: 42 + ((i * 0.59) % 1) * 165,
      tier: (i % 3) as 0 | 1 | 2,
      idx: i,
    });
  }
  return out;
}

export function createInitialRays(count = 34): ReactorRay[] {
  const out: ReactorRay[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      angle: ((i * 0.61803398875) % 1) * Math.PI * 2,
      lenFrac: 0.28 + ((i * 0.43) % 1) * 0.88,
      speed: 0.55 + ((i * 0.29) % 1) * 0.95,
      hueType: (i % 3) as 0 | 1 | 2,
    });
  }
  return out;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.trim().replace('#', '');
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
  }
  return `rgba(0,240,255,${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

function makeRadialSprite(size: number, stops: Array<[number, string]>): HTMLCanvasElement {
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const octx = off.getContext('2d');
  if (octx) {
    const half = size / 2;
    const g = octx.createRadialGradient(half, half, 1, half, half, half);
    for (const [stop, col] of stops) g.addColorStop(stop, col);
    octx.fillStyle = g;
    octx.fillRect(0, 0, size, size);
  }
  return off;
}

export function bakeReactorSprites(
  w: number,
  h: number,
  dpr: number,
  cx: number,
  cy: number,
  maxR: number,
  pal: ThemePalette,
  isFault: boolean,
  themeKey: string,
): ReactorSprites {
  const isLight = pal.mode === 'light';
  const cBus = isFault ? pal.err : pal.reactorBus;
  const cRouter = isFault ? '#e11d48' : pal.reactorRouter;
  const cPlasma = isFault ? pal.err : pal.reactorPlasma;

  // Pre-bake drafting grid + hex containment mesh + degree ticks (static background layer!)
  const bp = document.createElement('canvas');
  bp.width = Math.round(w * dpr);
  bp.height = Math.round(h * dpr);
  const bctx = bp.getContext('2d');
  if (bctx) {
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Fine coordinate grid
    bctx.strokeStyle = isLight ? 'rgba(15,23,42,0.045)' : 'rgba(140,195,255,0.036)';
    bctx.lineWidth = 1;
    bctx.beginPath();
    for (let x = 32; x < w; x += 32) {
      bctx.moveTo(x + 0.5, 0);
      bctx.lineTo(x + 0.5, h);
    }
    for (let y = 32; y < h; y += 32) {
      bctx.moveTo(0, y + 0.5);
      bctx.lineTo(w, y + 0.5);
    }
    bctx.stroke();

    // Subtle hexagonal containment lattice around chamber
    const hexR = 26;
    const dx = hexR * 1.5;
    const dy = hexR * Math.sqrt(3);
    bctx.strokeStyle = isLight ? 'rgba(2,132,199,0.055)' : hexToRgba(cBus, 0.045);
    bctx.lineWidth = 0.8;
    bctx.beginPath();
    for (let col = -1; col * dx < w + hexR; col++) {
      for (let row = -1; row * dy < h + hexR; row++) {
        const hx = col * dx;
        const hy = row * dy + (col % 2 === 0 ? 0 : dy / 2);
        const dist = Math.hypot(hx - cx, hy - cy);
        if (dist > maxR * 0.72 && dist < maxR * 2.1) {
          for (let s = 0; s < 6; s++) {
            const ang = (s / 6) * Math.PI * 2;
            const px = hx + Math.cos(ang) * (hexR * 0.92);
            const py = hy + Math.sin(ang) * (hexR * 0.92);
            if (s === 0) bctx.moveTo(px, py);
            else bctx.lineTo(px, py);
          }
          bctx.closePath();
        }
      }
    }
    bctx.stroke();

    // Static polar crosshairs & outer drafting ring
    bctx.strokeStyle = isLight ? 'rgba(15,23,42,0.12)' : hexToRgba(cBus, 0.14);
    bctx.lineWidth = 0.9;
    bctx.beginPath();
    bctx.arc(cx, cy, maxR * 1.38, 0, Math.PI * 2);
    bctx.stroke();

    // Degree markings every 30°
    bctx.font = '500 8px "JetBrains Mono", monospace';
    bctx.fillStyle = isLight ? 'rgba(51,65,85,0.45)' : hexToRgba(cBus, 0.36);
    bctx.textAlign = 'center';
    bctx.textBaseline = 'middle';
    for (let deg = 0; deg < 360; deg += 15) {
      const a = (deg * Math.PI) / 180;
      const major = deg % 30 === 0;
      const p1 = polarPoint(cx, cy, maxR * (major ? 1.33 : 1.36), a);
      const p2 = polarPoint(cx, cy, maxR * 1.41, a);
      bctx.beginPath();
      bctx.moveTo(p1.x, p1.y);
      bctx.lineTo(p2.x, p2.y);
      bctx.stroke();
      if (major && deg % 60 === 0) {
        const pt = polarPoint(cx, cy, maxR * 1.49, a);
        bctx.fillText(`${String(deg).padStart(3, '0')}°`, pt.x, pt.y);
      }
    }

    // Subtle concentric chamber rings
    bctx.setLineDash([4, 6]);
    bctx.strokeStyle = isLight ? 'rgba(15,23,42,0.08)' : hexToRgba(cRouter, 0.10);
    bctx.beginPath();
    bctx.arc(cx, cy, maxR * 1.56, 0, Math.PI * 2);
    bctx.stroke();
    bctx.setLineDash([]);
  }

  return {
    themeKey,
    w,
    h,
    dpr,
    blueprint: bp,
    glowBus: makeRadialSprite(256, [
      [0, hexToRgba(cRouter, isLight ? 0.14 : 0.32)],
      [0.36, hexToRgba(cBus, isLight ? 0.10 : 0.22)],
      [0.72, hexToRgba(cBus, isLight ? 0.03 : 0.06)],
      [1, 'rgba(0,0,0,0)'],
    ]),
    glowCore: makeRadialSprite(256, [
      [0, isLight ? hexToRgba(cPlasma, 0.42) : 'rgba(255,248,252,0.92)'],
      [0.24, hexToRgba(cPlasma, isLight ? 0.26 : 0.62)],
      [0.58, hexToRgba(cRouter, isLight ? 0.10 : 0.28)],
      [1, 'rgba(0,0,0,0)'],
    ]),
    glowBeaconBus: makeRadialSprite(64, [
      [0, isLight ? hexToRgba(cBus, 0.9) : 'rgba(255,255,255,0.95)'],
      [0.35, hexToRgba(cBus, 0.65)],
      [1, 'rgba(0,0,0,0)'],
    ]),
    glowBeaconRouter: makeRadialSprite(64, [
      [0, isLight ? hexToRgba(cRouter, 0.9) : 'rgba(255,235,255,0.95)'],
      [0.35, hexToRgba(cRouter, 0.65)],
      [1, 'rgba(0,0,0,0)'],
    ]),
    glowBeaconPlasma: makeRadialSprite(64, [
      [0, isLight ? hexToRgba(cPlasma, 0.9) : 'rgba(255,245,245,0.95)'],
      [0.35, hexToRgba(cPlasma, 0.72)],
      [1, 'rgba(0,0,0,0)'],
    ]),
  };
}

interface Pt3D {
  sx: number;
  sy: number;
  z: number;
  scale: number;
}

// Pure 3D Euler projection for tilted holographic gyroscopic gimbal rings
function project3D(
  x: number,
  y: number,
  z: number,
  cx: number,
  cy: number,
  tiltX: number,
  tiltY: number,
  spinZ: number,
): Pt3D {
  // Rotate around Z (spin)
  const cz = Math.cos(spinZ);
  const sz = Math.sin(spinZ);
  const x1 = x * cz - y * sz;
  const y1 = x * sz + y * cz;
  const z1 = z;

  // Rotate around X (tilt)
  const cxA = Math.cos(tiltX);
  const sxA = Math.sin(tiltX);
  const y2 = y1 * cxA - z1 * sxA;
  const z2 = y1 * sxA + z1 * cxA;

  // Rotate around Y (yaw)
  const cyA = Math.cos(tiltY);
  const syA = Math.sin(tiltY);
  const x3 = x1 * cyA + z2 * syA;
  const z3 = -x1 * syA + z2 * cyA;

  const fov = 520;
  const scale = fov / (fov + z3);
  return { sx: cx + x3 * scale, sy: cy + y2 * scale, z: z3, scale };
}

function drawAdditiveRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: string,
  width: number,
  isLight: boolean,
  intensity = 1,
) {
  if (!isLight) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = hexToRgba(color, 0.14 * intensity);
    ctx.lineWidth = width + 10;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = hexToRgba(color, 0.32 * intensity);
    ctx.lineWidth = width + 3.5;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  ctx.strokeStyle = hexToRgba(color, Math.min(1, 0.92 * intensity));
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
}

function drawLightningArc(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  seed: number,
  jitter: number,
  segments: number,
  isLight: boolean,
) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;

  const pts: Array<{ x: number; y: number }> = [{ x: x1, y: y1 }];
  for (let i = 1; i < segments; i++) {
    const t = i / segments;
    const envelope = Math.sin(t * Math.PI);
    const off = (detHash(seed + i * 17.3) - 0.5) * 2 * jitter * envelope;
    pts.push({
      x: x1 + dx * t + nx * off,
      y: y1 + dy * t + ny * off,
    });
  }
  pts.push({ x: x2, y: y2 });

  const strokePath = (col: string, lw: number) => {
    ctx.strokeStyle = col;
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
  };

  if (!isLight) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    strokePath(hexToRgba(color, 0.35), 3.6);
    strokePath('rgba(255,255,255,0.92)', 1.2);
    ctx.restore();
  } else {
    strokePath(hexToRgba(color, 0.85), 1.5);
  }
}

interface GyroSpec {
  radiusFrac: number;
  tiltX: number;
  tiltY: number;
  spinRate: number;
  color: string;
  beacon: HTMLCanvasElement;
  width: number;
  dashed: boolean;
}

function drawGyroHalf(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  maxR: number,
  g: GyroSpec,
  gyroAngle: number,
  front: boolean,
  isLight: boolean,
) {
  const r = maxR * g.radiusFrac;
  const steps = 64;
  const spin = gyroAngle * g.spinRate;
  const tiltY = g.tiltY + Math.sin(gyroAngle * 0.25) * 0.14;

  ctx.save();
  if (!isLight && front) ctx.globalCompositeOperation = 'lighter';
  ctx.lineWidth = front ? g.width : g.width * 0.72;
  ctx.strokeStyle = hexToRgba(g.color, front ? (isLight ? 0.78 : 0.86) : (isLight ? 0.18 : 0.26));

  let open = false;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const p = project3D(Math.cos(a) * r, Math.sin(a) * r, 0, cx, cy, g.tiltX, tiltY, spin);
    const match = front ? p.z >= 0 : p.z < 0;
    const dashSkip = g.dashed && Math.floor(i / 2) % 2 === 1;
    if (match && !dashSkip) {
      if (!open) {
        ctx.moveTo(p.sx, p.sy);
        open = true;
      } else {
        ctx.lineTo(p.sx, p.sy);
      }
    } else {
      open = false;
    }
  }
  ctx.stroke();

  // Orbital glowing beacon nodes (2 opposing beacons per ring)
  for (let b = 0; b < 2; b++) {
    const ba = gyroAngle * g.spinRate * 1.6 + b * Math.PI;
    const bp = project3D(Math.cos(ba) * r, Math.sin(ba) * r, 0, cx, cy, g.tiltX, tiltY, spin);
    const match = front ? bp.z >= 0 : bp.z < 0;
    if (match) {
      const bs = (front ? 16 : 9) * bp.scale;
      ctx.globalAlpha = front ? 0.95 : 0.42;
      ctx.drawImage(g.beacon, bp.sx - bs / 2, bp.sy - bs / 2, bs, bs);
    }
  }
  ctx.restore();
}

function drawCalloutBox(
  ctx: CanvasRenderingContext2D,
  cssW: number,
  cssH: number,
  anchorX: number,
  anchorY: number,
  title: string,
  sub: string,
  borderCol: string,
  targetX: number,
  targetY: number,
  isLight: boolean,
  alignRight = false,
) {
  ctx.save();
  ctx.font = '700 9.5px "JetBrains Mono", monospace';
  const w1 = ctx.measureText(title).width;
  ctx.font = '500 9px "JetBrains Mono", monospace';
  const w2 = ctx.measureText(sub).width;
  const boxW = Math.ceil(Math.max(w1, w2) + 20);
  const boxH = 34;

  const bx = Math.max(10, Math.min(cssW - boxW - 10, alignRight ? anchorX - boxW : anchorX));
  const by = Math.max(10, Math.min(cssH - boxH - 10, anchorY - boxH / 2));
  const lineStartX = alignRight ? bx : bx + boxW;
  const lineStartY = by + boxH / 2;
  const elbowX = alignRight ? lineStartX - 16 : lineStartX + 16;

  ctx.strokeStyle = hexToRgba(borderCol, 0.78);
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(lineStartX, lineStartY);
  ctx.lineTo(elbowX, lineStartY);
  ctx.lineTo(targetX, targetY);
  ctx.stroke();

  ctx.fillStyle = borderCol;
  ctx.beginPath();
  ctx.arc(targetX, targetY, 2.8, 0, Math.PI * 2);
  ctx.fill();

  // Chamfered corner tech box
  const ch = 5;
  ctx.fillStyle = isLight ? 'rgba(255,255,255,0.94)' : 'rgba(5,9,18,0.88)';
  ctx.beginPath();
  ctx.moveTo(bx + ch, by);
  ctx.lineTo(bx + boxW, by);
  ctx.lineTo(bx + boxW, by + boxH - ch);
  ctx.lineTo(bx + boxW - ch, by + boxH);
  ctx.lineTo(bx, by + boxH);
  ctx.lineTo(bx, by + ch);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = hexToRgba(borderCol, 0.65);
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = borderCol;
  ctx.fillRect(bx, by + ch, 3, boxH - ch);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = isLight ? '#0f172a' : '#f2f7ff';
  ctx.font = '700 9.5px "JetBrains Mono", monospace';
  ctx.fillText(title, bx + 9, by + 13);

  ctx.fillStyle = isLight ? '#334155' : '#b8cbe4';
  ctx.font = '500 9px "JetBrains Mono", monospace';
  ctx.fillText(sub, bx + 9, by + 26);
  ctx.restore();
}

export function renderArcReactorFrame(
  ctx: CanvasRenderingContext2D,
  sim: ReactorSimState,
  sprites: ReactorSprites,
  pal: ThemePalette,
  cssW: number,
  cssH: number,
  dpr: number,
  cx: number,
  cy: number,
  maxR: number,
  dtSec: number,
): string | null {
  const isLight = pal.mode === 'light';
  const isFault = sim.isFault;
  const cBus = isFault ? pal.err : pal.reactorBus;
  const cRouter = isFault ? '#e11d48' : pal.reactorRouter;
  const cPlasma = isFault ? pal.err : pal.reactorPlasma;

  const snap = sim.liveSnap;
  const engState = snap?.engine.state ?? 'stopped';
  const tgTps = snap?.engine.tg_tps ?? 0;
  const pcieTotal =
    snap && (snap.gpu.pcie_rx_mbs !== null || snap.gpu.pcie_tx_mbs !== null)
      ? (snap.gpu.pcie_rx_mbs ?? 0) + (snap.gpu.pcie_tx_mbs ?? 0)
      : 0;

  // --- Ignition / Cooldown Choreography State Machine ---
  let fxBanner: string | null = null;
  let coilSurge = 0;
  let particleVortexIn = false;
  let capCascade = 1;

  if (sim.fxMode === 'ignite') {
    const e = sim.fxElapsed;
    if (e < 0.45) {
      // Phase 1: Mechanical Containment Clamps Snap & Lock Inward
      sim.jawOpen.target = 0;
      sim.speedMult.target = 0.65;
      fxBanner = 'PHASE 1/4 · CLAMP LOCK';
      capCascade = 0.08;
    } else if (e < 1.55) {
      // Phase 2: 12 Toroidal Coils Sequentially Charge 1->12 + Vortex Pull
      sim.jawOpen.target = 0;
      const p = (e - 0.45) / 1.1;
      for (let i = 0; i < 12; i++) {
        sim.coilCharge[i] = Math.max(sim.coilCharge[i], Math.min(1, Math.max(0, p * 13 - i)));
      }
      const litCount = Math.min(12, Math.floor(p * 12) + 1);
      sim.speedMult.target = 1.0 + p * 2.1;
      particleVortexIn = true;
      coilSurge = p;
      capCascade = 0.15 + p * 0.4;
      fxBanner = `PHASE 2/4 · COIL CHARGE ${String(litCount).padStart(2, '0')}/12`;
    } else if (e < 1.95) {
      // Phase 3: Plasma Flash + Expanding Shockwaves + Recoil
      const p = (e - 1.55) / 0.4;
      if (e - dtSec < 1.55) {
        sim.flashAlpha = 0.92;
        sim.recoilAmt = 5.5;
        sim.shockwaves.push({ radiusFrac: 0.25, life: 1, colorKind: 'plasma' });
        sim.shockwaves.push({ radiusFrac: 0.12, life: 1, colorKind: 'bus' });
      }
      for (let i = 0; i < 12; i++) sim.coilCharge[i] = 1;
      sim.speedMult.target = 3.2 - p * 0.6;
      coilSurge = 1;
      capCascade = 0.55 + p * 0.45;
      fxBanner = 'PHASE 3/4 · PLASMA IGNITION';
    } else if (e < 2.85) {
      // Phase 4: Gyro Lock & Capacitor Bank Cascade Online
      const p = (e - 1.95) / 0.9;
      sim.speedMult.target = engState === 'streaming' ? 2.1 : 1.35;
      coilSurge = 1 - p * 0.35;
      capCascade = 1;
      fxBanner = 'PHASE 4/4 · REACTOR ONLINE';
    } else {
      sim.fxMode = 'none';
      sim.fxElapsed = 0;
    }
  } else if (sim.fxMode === 'cooldown') {
    const e = sim.fxElapsed;
    sim.jawOpen.target = e > 0.6 ? 1 : 0.25;
    sim.speedMult.target = Math.max(0.28, 1.0 - e * 0.45);
    for (let i = 0; i < 12; i++) {
      const target = Math.max(0.12, 1 - (e * 1.15 + i * 0.06));
      sim.coilCharge[i] = Math.min(sim.coilCharge[i], target);
    }
    fxBanner = 'COOLDOWN · VENTING PLASMA';
    if (e > 2.3) {
      sim.fxMode = 'none';
      sim.fxElapsed = 0;
    }
  } else if (sim.fxMode === 'stream') {
    sim.jawOpen.target = 0;
    sim.speedMult.target = 2.65;
    coilSurge = 0.92;
    for (let i = 0; i < 12; i++) {
      sim.coilCharge[i] = 0.84 + 0.16 * Math.sin(sim.timeSec * 8.5 + i * 0.6);
    }
    // Emit rhythmic token-pulse shockwaves during active generation!
    if (sim.fxElapsed - dtSec < 0 || Math.floor(sim.fxElapsed * 2.8) > Math.floor((sim.fxElapsed - dtSec) * 2.8)) {
      sim.shockwaves.push({ radiusFrac: 0.24, life: 0.95, colorKind: Math.floor(sim.fxElapsed * 3) % 2 === 0 ? 'bus' : 'router' });
    }
    fxBanner = 'STREAM OVERDRIVE · TOKEN PULSE ACTIVE';
    if (sim.fxElapsed > 4.2) {
      sim.fxMode = 'none';
      sim.fxElapsed = 0;
    }
  } else {
    // Normal hardware-driven coil energy
    const activeTarget = engState === 'streaming' ? 1.0 : engState === 'loading' ? 0.85 : engState === 'ready' ? 0.68 : 0.26;
    sim.jawOpen.target = engState === 'stopped' ? 0.92 : 0.06;
    for (let i = 0; i < 12; i++) {
      const diff = activeTarget - sim.coilCharge[i];
      sim.coilCharge[i] += diff * Math.min(1, dtSec * 3.2);
    }
    if (engState === 'streaming') {
      coilSurge = 0.82;
      if (Math.floor(sim.timeSec * 2.2) > Math.floor((sim.timeSec - dtSec) * 2.2)) {
        sim.shockwaves.push({ radiusFrac: 0.24, life: 0.85, colorKind: 'bus' });
      }
    }
  }

  // Decay flash & camera recoil
  sim.flashAlpha = Math.max(0, sim.flashAlpha - dtSec * 1.85);
  sim.recoilAmt = Math.max(0, sim.recoilAmt - dtSec * 18);

  const rx = sim.recoilAmt > 0.1 ? Math.sin(sim.timeSec * 85) * sim.recoilAmt : 0;
  const ry = sim.recoilAmt > 0.1 ? Math.cos(sim.timeSec * 97) * sim.recoilAmt * 0.7 : 0;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  // Subtle shift for micro-recoil during plasma flash
  ctx.save();
  ctx.translate(rx, ry);

  // Radii hierarchy
  const rOuter = maxR * 1.24;
  const rCoils = maxR * 1.05;
  const r3Bus = maxR * 0.84;
  const r2Router = maxR * 0.61;
  const r1Core = maxR * 0.36;

  // --- LAYER 1: Pre-baked Chamber Blueprint & Hex Containment Mesh ---
  ctx.drawImage(sprites.blueprint, 0, 0, cssW, cssH);

  // Rotating micro-vernier caliper arcs
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(sim.angle * 0.09);
  ctx.strokeStyle = hexToRgba(cBus, isLight ? 0.25 : 0.28);
  ctx.lineWidth = 1.2;
  for (let q = 0; q < 4; q++) {
    const start = q * (Math.PI / 2) + 0.18;
    ctx.beginPath();
    ctx.arc(0, 0, maxR * 1.32, start, start + 0.42);
    ctx.stroke();
  }
  ctx.restore();

  // Atmospheric pre-baked radial halo
  const haloR = rOuter * 1.55;
  ctx.drawImage(sprites.glowBus, cx - haloR, cy - haloR, haloR * 2, haloR * 2);

  // --- LAYER 2: Volumetric Radial Light Rays ---
  ctx.save();
  if (!isLight) ctx.globalCompositeOperation = 'lighter';
  const rayBoost = 0.7 + coilSurge * 0.8 + (engState === 'streaming' ? 0.55 : 0);
  for (let i = 0; i < sim.rays.length; i++) {
    const r = sim.rays[i];
    const ang = r.angle + sim.angle * (r.hueType === 0 ? 0.11 : -0.07);
    const wave = 0.64 + 0.36 * Math.abs(Math.sin(sim.breathPhase * r.speed + i));
    const endR = r3Bus + maxR * r.lenFrac * wave * rayBoost * 0.78;
    const p1 = polarPoint(cx, cy, r1Core * 0.55, ang);
    const p2 = polarPoint(cx, cy, endR, ang);
    const col = r.hueType === 0 ? cBus : r.hueType === 1 ? cRouter : cPlasma;
    const rg = ctx.createLinearGradient(p1.x, p1.y, p2.x, p2.y);
    rg.addColorStop(0, 'rgba(0,0,0,0)');
    rg.addColorStop(0.28, hexToRgba(col, (isLight ? 0.14 : 0.28) * Math.min(1.4, rayBoost)));
    rg.addColorStop(0.72, hexToRgba(col, (isLight ? 0.05 : 0.10) * Math.min(1.4, rayBoost)));
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.strokeStyle = rg;
    ctx.lineWidth = r.hueType === 0 ? 2.5 : 1.3;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }
  ctx.restore();

  // --- LAYER 3: 8 Heavy Machined Containment Clamps / Hydraulic Jaws ---
  const jawTravel = sim.jawOpen.value * maxR * 0.12;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(a);

    const baseR = rOuter * 0.96 + jawTravel;
    const plateH = maxR * 0.21;
    const plateW = maxR * 0.16;
    const seamPower = Math.max(0.18, sim.coilCharge[Math.floor((i / 8) * 12)] ?? 0.25);

    // Hydraulic twin piston rods
    ctx.fillStyle = isLight ? '#64748b' : '#334155';
    ctx.fillRect(baseR + plateH - 4, -plateW * 0.55, maxR * 0.24, 5);
    ctx.fillRect(baseR + plateH - 4, plateW * 0.55 - 5, maxR * 0.24, 5);
    ctx.fillStyle = hexToRgba(cBus, seamPower * 0.45);
    ctx.fillRect(baseR + plateH + 2, -plateW * 0.55 + 1.5, maxR * 0.18, 2);
    ctx.fillRect(baseR + plateH + 2, plateW * 0.55 - 3.5, maxR * 0.18, 2);

    // Chamfered titanium housing clamp
    ctx.beginPath();
    ctx.moveTo(baseR, -plateW * 0.72);
    ctx.lineTo(baseR + plateH * 0.22, -plateW);
    ctx.lineTo(baseR + plateH, -plateW * 0.92);
    ctx.lineTo(baseR + plateH, plateW * 0.92);
    ctx.lineTo(baseR + plateH * 0.22, plateW);
    ctx.lineTo(baseR, plateW * 0.72);
    ctx.closePath();

    const jawGrad = ctx.createLinearGradient(baseR, -plateW, baseR + plateH, plateW);
    if (isLight) {
      jawGrad.addColorStop(0, '#cbd5e1');
      jawGrad.addColorStop(0.5, '#94a3b8');
      jawGrad.addColorStop(1, '#64748b');
    } else {
      jawGrad.addColorStop(0, '#1f293b');
      jawGrad.addColorStop(0.5, '#121a2a');
      jawGrad.addColorStop(1, '#090e19');
    }
    ctx.fillStyle = jawGrad;
    ctx.fill();
    ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.35)' : hexToRgba(cBus, 0.28 + seamPower * 0.35);
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Glowing plasma seam on inner clamp jaw
    ctx.fillStyle = hexToRgba(seamPower > 0.7 ? cBus : pal.warn, 0.35 + seamPower * 0.65);
    ctx.fillRect(baseR + 2, -plateW * 0.48, 3.2, plateW * 0.96);

    // Corner machined rivets
    ctx.fillStyle = isLight ? '#475569' : '#64748b';
    for (const [rxp, ryp] of [
      [baseR + plateH * 0.45, -plateW * 0.65],
      [baseR + plateH * 0.45, plateW * 0.65],
      [baseR + plateH * 0.80, -plateW * 0.55],
      [baseR + plateH * 0.80, plateW * 0.55],
    ]) {
      ctx.beginPath();
      ctx.arc(rxp, ryp, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // --- LAYER 4: Outer Slotted Turbine Shroud & Dual Planetary Gear Array ---
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-sim.angle * 0.14);
  const statorCount = 120;
  for (let i = 0; i < statorCount; i++) {
    const a = (i / statorCount) * Math.PI * 2;
    const major = i % 5 === 0;
    const p1 = polarPoint(0, 0, rOuter * (major ? 0.90 : 0.93), a);
    const p2 = polarPoint(0, 0, rOuter, a);
    ctx.strokeStyle = major
      ? (isLight ? 'rgba(30,41,59,0.48)' : 'rgba(155,198,242,0.45)')
      : (isLight ? 'rgba(100,116,139,0.22)' : 'rgba(48,70,104,0.46)');
    ctx.lineWidth = major ? 2.2 : 1.0;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }
  ctx.restore();

  // Counter-rotating notched planetary gear ring
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(sim.angle * 0.18);
  const teeth = 28;
  const gR = rOuter * 0.955;
  ctx.strokeStyle = isLight ? 'rgba(51,65,85,0.32)' : 'rgba(120,165,215,0.32)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  for (let i = 0; i < teeth; i++) {
    const a1 = (i / teeth) * Math.PI * 2;
    const a2 = a1 + (0.45 / teeth) * Math.PI * 2;
    const a3 = a1 + (0.55 / teeth) * Math.PI * 2;
    const p1 = polarPoint(0, 0, gR, a1);
    const p2 = polarPoint(0, 0, gR, a2);
    const p3 = polarPoint(0, 0, gR + 4.5, a2);
    const p4 = polarPoint(0, 0, gR + 4.5, a3);
    if (i === 0) ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.lineTo(p4.x, p4.y);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.restore();

  // Striped WDDM DXGI Cliff Warning Gate (exact live ratio!)
  if (sim.dxgiRatio.value > 0.05) {
    const cliffA = -Math.PI * 0.72 + Math.PI * 1.44 * sim.dxgiRatio.value;
    const cIn = polarPoint(cx, cy, r3Bus - 10, cliffA);
    const cOut = polarPoint(cx, cy, rOuter + 10, cliffA);
    ctx.strokeStyle = pal.err;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(cIn.x, cIn.y);
    ctx.lineTo(cOut.x, cOut.y);
    ctx.stroke();

    // Mini hazard warning arc segment around cliff notch
    ctx.strokeStyle = hexToRgba(pal.warn, 0.85);
    ctx.lineWidth = 3;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.arc(cx, cy, rOuter + 6, cliffA - 0.12, cliffA + 0.12);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // --- LAYER 5: 12-Sector Toroidal Electromagnetic Coil Ring (Tokamak Windings!) ---
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    const charge = Math.max(0, Math.min(1, sim.coilCharge[i] ?? 0.25));
    const nextCharge = Math.max(0, Math.min(1, sim.coilCharge[(i + 1) % 12] ?? 0.25));

    // Curved conduit pipe connecting coil to next coil
    const aNext = ((i + 1) / 12) * Math.PI * 2 - Math.PI / 2;
    ctx.strokeStyle = hexToRgba(charge > 0.6 ? cBus : cRouter, 0.16 + charge * 0.55);
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(cx, cy, rCoils, a + 0.12, aNext - 0.12);
    ctx.stroke();

    // Inter-coil bridging electric arcs during ignite or heavy streaming
    if ((sim.fxMode === 'ignite' && charge > 0.72 && nextCharge > 0.2) || (engState === 'streaming' && i % 3 === Math.floor(sim.timeSec * 6) % 3)) {
      const p1 = polarPoint(cx, cy, rCoils, a + 0.11);
      const p2 = polarPoint(cx, cy, rCoils, aNext - 0.11);
      drawLightningArc(ctx, p1.x, p1.y, p2.x, p2.y, cBus, Math.floor(sim.timeSec * 24) + i * 7, 5.5, 6, isLight);
    }

    // Trapezoidal Coil Housing + 7 Wound Copper/Cyan Flux Windings
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(a);

    const cw = maxR * 0.105;
    const ch = maxR * 0.14;
    const r0 = rCoils - ch * 0.48;
    const r1 = rCoils + ch * 0.52;

    ctx.beginPath();
    ctx.moveTo(r0, -cw * 0.78);
    ctx.lineTo(r1, -cw);
    ctx.lineTo(r1, cw);
    ctx.lineTo(r0, cw * 0.78);
    ctx.closePath();

    ctx.fillStyle = isLight ? '#e2e8f0' : '#0d1526';
    ctx.fill();
    ctx.strokeStyle = hexToRgba(charge > 0.55 ? cBus : '#475569', 0.45 + charge * 0.55);
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // 7 individual flux winding ribs across the trapezoid
    for (let w = 0; w < 7; w++) {
      const frac = (w + 0.5) / 7;
      const wr = r0 + (r1 - r0) * frac;
      const hw = cw * (0.76 + frac * 0.20);
      const windingCol =
        charge > 0.78
          ? (w % 2 === 0 ? cBus : '#e0faff')
          : charge > 0.4
            ? hexToRgba(cBus, 0.45 + charge * 0.45)
            : (isLight ? '#94a3b8' : '#334155');
      ctx.strokeStyle = isLight && charge > 0.78 ? cBus : windingCol;
      ctx.lineWidth = 1.45;
      ctx.beginPath();
      ctx.moveTo(wr, -hw + 2);
      ctx.lineTo(wr, hw - 2);
      ctx.stroke();
    }

    // Active top status LED pip on coil housing
    ctx.fillStyle = charge > 0.72 ? cBus : charge > 0.35 ? pal.warn : '#334155';
    ctx.beginPath();
    ctx.arc(r1 - 2.5, 0, 2.0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // --- LAYER 6: Back-Half of 3D-Projected Tilted Gyroscopic Gimbal Rings (z < 0) ---
  const gyros: GyroSpec[] = [
    { radiusFrac: 0.96, tiltX: 1.08, tiltY: 0.36, spinRate: 0.75, color: cBus, beacon: sprites.glowBeaconBus, width: 2.1, dashed: false },
    { radiusFrac: 0.78, tiltX: -0.92, tiltY: 0.74, spinRate: -1.15, color: cRouter, beacon: sprites.glowBeaconRouter, width: 1.9, dashed: true },
    { radiusFrac: 0.56, tiltX: 0.62, tiltY: -1.18, spinRate: 1.65, color: cPlasma, beacon: sprites.glowBeaconPlasma, width: 1.7, dashed: false },
  ];
  for (const g of gyros) {
    drawGyroHalf(ctx, cx, cy, maxR, g, sim.gyroAngle, false, isLight);
  }

  // --- LAYER 7: Sculpted Dual-Rail R3 VRAM + DDR5 Capacitor Bank ---
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(sim.angle * 0.22);
  const segsR3 = 96;
  const maxLitCap = Math.floor(segsR3 * capCascade);
  const vramLit = Math.round(sim.vramRatio.value * segsR3);
  const ramLit = Math.round(sim.ramRatio.value * segsR3);
  for (let i = 0; i < segsR3; i++) {
    const a = (i / segsR3) * Math.PI * 2;
    const ca = i < maxLitCap;
    const isV = ca && i < vramLit;
    const isR = ca && i < ramLit;

    // Outer rail = NVML VRAM
    const p1 = polarPoint(0, 0, r3Bus - (isV ? 11 : 5), a);
    const p2 = polarPoint(0, 0, r3Bus - 1, a);
    ctx.strokeStyle = isV ? cBus : (isLight ? 'rgba(15,23,42,0.14)' : 'rgba(100,140,185,0.20)');
    ctx.lineWidth = isV ? 2.6 : 1.1;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    // Inner rail = DDR5 commit
    const q1 = polarPoint(0, 0, r3Bus - 19, a);
    const q2 = polarPoint(0, 0, r3Bus - 14, a);
    ctx.strokeStyle = isR ? cRouter : (isLight ? 'rgba(15,23,42,0.10)' : 'rgba(120,100,180,0.18)');
    ctx.lineWidth = isR ? 2.0 : 0.9;
    ctx.beginPath();
    ctx.moveTo(q1.x, q1.y);
    ctx.lineTo(q2.x, q2.y);
    ctx.stroke();
  }
  ctx.restore();
  drawAdditiveRing(ctx, cx, cy, r3Bus, cBus, 2.4, isLight, 0.85 + coilSurge * 0.45);
  drawAdditiveRing(ctx, cx, cy, r3Bus - 21, hexToRgba(cBus, 0.4), 1.0, isLight, 0.5);

  // --- LAYER 8: R2 256-MoE Neural Routing Switchboard + Jagged Lightning Synapses ---
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-sim.angle * 0.38);
  const segsR2 = 64;
  const activeRatio = engState === 'stopped' ? 0.16 : Math.max(0.22, sim.hitRatio.value);
  const stride = Math.max(2, Math.round(1 / Math.max(0.10, activeRatio * 0.52)));
  const hotPoints: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < segsR2; i++) {
    const a = (i / segsR2) * Math.PI * 2;
    const isHot = i % stride === 0;
    const len = isHot ? 14 + 5 * Math.abs(Math.sin(sim.breathPhase * 1.5 + i * 0.55)) : 6;
    const p1 = polarPoint(0, 0, r2Router - len, a);
    const p2 = polarPoint(0, 0, r2Router - 1, a);
    ctx.strokeStyle = isHot
      ? (isLight ? cRouter : '#f5d0fe')
      : hexToRgba(cRouter, isLight ? 0.24 : 0.35);
    ctx.lineWidth = isHot ? 2.4 : 1.05;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    if (isHot) {
      const worldA = a - sim.angle * 0.38;
      hotPoints.push(polarPoint(cx, cy, r2Router, worldA));
    }
  }
  ctx.restore();
  drawAdditiveRing(ctx, cx, cy, r2Router, cRouter, 2.0, isLight, 0.9 + coilSurge * 0.45);

  // Orbiting bus telemetry packet dots
  const packetCount = engState === 'streaming' ? 12 : 6;
  for (let i = 0; i < packetCount; i++) {
    const pa = sim.angle * (i % 2 === 0 ? 1.25 : -0.95) + (i / packetCount) * Math.PI * 2;
    const pr = i % 2 === 0 ? r3Bus : r2Router;
    const pp = polarPoint(cx, cy, pr, pa);
    const spr = i % 2 === 0 ? sprites.glowBeaconBus : sprites.glowBeaconRouter;
    ctx.drawImage(spr, pp.x - 6, pp.y - 6, 12, 12);
  }

  // Live procedural jagged lightning synapses (R2 -> R2 & R2 -> R1!)
  const arcBucket = Math.floor(sim.timeSec * 16);
  const arcCount =
    sim.fxMode === 'ignite'
      ? Math.round(2 + coilSurge * 6)
      : sim.fxMode === 'stream' || engState === 'streaming'
        ? 6
        : engState === 'loading'
          ? 4
          : 2;
  if (hotPoints.length >= 2) {
    for (let i = 0; i < arcCount; i++) {
      const idxA = Math.floor(detHash(arcBucket + i * 31) * hotPoints.length);
      const aPt = hotPoints[idxA];
      if (i % 2 === 0) {
        const bPt = hotPoints[(idxA + 3 + i) % hotPoints.length];
        drawLightningArc(ctx, aPt.x, aPt.y, bPt.x, bPt.y, cRouter, arcBucket * 13 + i, 10, 7, isLight);
      } else {
        const coreEdge = polarPoint(cx, cy, r1Core, Math.atan2(aPt.y - cy, aPt.x - cx));
        drawLightningArc(ctx, aPt.x, aPt.y, coreEdge.x, coreEdge.y, cBus, arcBucket * 19 + i, 8, 6, isLight);
      }
    }
  }

  // --- LAYER 9: R1 MTP Plasma Core + Stark Triangular Prism Lattice + Reticle ---
  const coreHaloR = r1Core * (1.28 + coilSurge * 0.45 + 0.08 * Math.sin(sim.breathPhase));
  ctx.drawImage(sprites.glowCore, cx - coreHaloR, cy - coreHaloR, coreHaloR * 2, coreHaloR * 2);

  // Turbulent multi-harmonic plasma vortex inside chamber
  ctx.save();
  ctx.translate(cx, cy);
  if (!isLight) ctx.globalCompositeOperation = 'lighter';
  for (let wIdx = 0; wIdx < 3; wIdx++) {
    const col = wIdx === 0 ? cPlasma : wIdx === 1 ? cRouter : cBus;
    ctx.strokeStyle = hexToRgba(col, isLight ? 0.35 : 0.48 + coilSurge * 0.25);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    const steps = 48;
    for (let s = 0; s <= steps; s++) {
      const a = (s / steps) * Math.PI * 2;
      const h1 = Math.sin(a * (5 + wIdx) + sim.angle * (2.1 - wIdx * 0.55));
      const h2 = Math.cos(a * (3 + wIdx * 2) - sim.breathPhase * 2.4);
      const r = r1Core * (0.76 + 0.09 * h1 + 0.06 * h2);
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (s === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();

  // Dual counter-rotating Stark triangular prism lattice
  for (let tIdx = 0; tIdx < 2; tIdx++) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(sim.angle * (tIdx === 0 ? 0.62 : -0.48) + tIdx * Math.PI);
    const triR = r1Core * (tIdx === 0 ? 0.90 : 0.74);
    ctx.strokeStyle = hexToRgba(tIdx === 0 ? cBus : cPlasma, isLight ? 0.55 : 0.78);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let v = 0; v < 3; v++) {
      const va = (v / 3) * Math.PI * 2 - Math.PI / 2;
      const p = polarPoint(0, 0, triR, va);
      if (v === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  // 36 plasma spokes
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(sim.angle * (engState === 'streaming' ? 1.2 : 0.55));
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    const pwr = 0.45 + 0.55 * Math.abs(Math.sin(sim.breathPhase * 1.4 + i * 0.7));
    const p1 = polarPoint(0, 0, r1Core * 0.58, a);
    const p2 = polarPoint(0, 0, r1Core * 0.96, a);
    ctx.strokeStyle =
      i % 3 === 0
        ? (isLight ? hexToRgba(cPlasma, 0.58 * pwr) : `rgba(255,255,255,${(0.62 * pwr).toFixed(2)})`)
        : hexToRgba(cRouter, 0.46 * pwr);
    ctx.lineWidth = i % 3 === 0 ? 1.9 : 1.05;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }
  ctx.restore();
  drawAdditiveRing(ctx, cx, cy, r1Core, cPlasma, 3.0, isLight, 1.0 + coilSurge * 0.5);

  // --- LAYER 10: Front-Half of 3D-Projected Tilted Gyroscopic Gimbal Rings (z >= 0) ---
  for (const g of gyros) {
    drawGyroHalf(ctx, cx, cy, maxR, g, sim.gyroAngle, true, isLight);
  }

  // --- LAYER 11: 240 Multi-Tier Plasma Particles, Vortex In-Pull & Shockwaves ---
  const busBoost =
    sim.fxMode === 'ignite'
      ? 2.4
      : sim.fxMode === 'stream'
        ? 2.75
        : sim.fxMode === 'cooldown'
          ? 0.42
          : engState === 'streaming'
            ? 1.5 + Math.min(2.4, tgTps / 35)
            : engState === 'loading'
              ? 1.25
              : 0.34 + Math.min(1.2, pcieTotal / 1800);

  ctx.save();
  ctx.lineCap = 'round';
  const spillFrac = sim.ramRatio.value;
  for (let i = 0; i < sim.particles.length; i++) {
    const sp = sim.particles[i];
    if (particleVortexIn) {
      // violently spiral inward toward core during ignition pre-charge!
      sp.progress = (sp.progress - sp.speed * 1.45 * dtSec + 1) % 1;
      sp.angle += dtSec * 1.8;
    } else {
      sp.progress = (sp.progress + sp.speed * busBoost * dtSec) % 1;
    }
    const r0 = r1Core * 0.92 + sp.progress * (maxR * 1.35 + sp.len * 0.45);
    const streak = (particleVortexIn ? 22 : 10 + 36 * (1 - sp.progress)) * Math.min(1.35, 0.55 + busBoost * 0.32);
    const alpha = (isLight ? 0.42 : 0.78) * Math.pow(1 - Math.abs(sp.progress - 0.5) * 1.65, 1.1);
    if (alpha <= 0.03) continue;
    const isSpill = (sp.idx % 10) < spillFrac * 10;
    const col =
      sim.fxMode === 'cooldown'
        ? pal.warn
        : isFault
          ? pal.err
          : isSpill
            ? pal.warn
            : sp.tier === 1
              ? cRouter
              : cBus;
    const pStart = polarPoint(cx, cy, r0, sp.angle);
    const pEnd = polarPoint(cx, cy, r0 + streak, sp.angle);
    ctx.strokeStyle = hexToRgba(col, alpha);
    ctx.lineWidth = sp.tier === 0 ? 1.55 : 1.05;
    ctx.beginPath();
    ctx.moveTo(pStart.x, pStart.y);
    ctx.lineTo(pEnd.x, pEnd.y);
    ctx.stroke();
  }
  ctx.restore();

  // Expanding shockwaves
  for (let i = sim.shockwaves.length - 1; i >= 0; i--) {
    const sw = sim.shockwaves[i];
    sw.radiusFrac += dtSec * 1.95;
    sw.life -= dtSec * 1.25;
    if (sw.life <= 0) {
      sim.shockwaves.splice(i, 1);
      continue;
    }
    const col = sw.colorKind === 'plasma' ? cPlasma : sw.colorKind === 'router' ? cRouter : cBus;
    ctx.strokeStyle = hexToRgba(col, sw.life * 0.85);
    ctx.lineWidth = 2.5 + sw.life * 5;
    ctx.beginPath();
    ctx.arc(cx, cy, maxR * sw.radiusFrac, 0, Math.PI * 2);
    ctx.stroke();
  }

  // --- LAYER 12: Central Aperture Disk & Crisp Live Numeric Readout ---
  const coreDiskR = r1Core * 0.68;
  ctx.fillStyle = isLight ? 'rgba(255,255,255,0.92)' : 'rgba(3,6,14,0.86)';
  ctx.beginPath();
  ctx.arc(cx, cy, coreDiskR, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = hexToRgba(cBus, 0.55);
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Progress ring hugging core aperture during ignition/cooldown
  if (sim.fxMode !== 'none') {
    const totalDur = sim.fxMode === 'ignite' ? 2.85 : 2.3;
    const p = Math.min(1, sim.fxElapsed / totalDur);
    ctx.strokeStyle = sim.fxMode === 'ignite' ? cBus : pal.warn;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.arc(cx, cy, coreDiskR - 4, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p);
    ctx.stroke();
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const headline =
    sim.fxMode === 'ignite'
      ? sim.fxElapsed < 1.55
        ? 'LOCK'
        : 'IGN'
      : sim.fxMode === 'cooldown'
        ? 'VENT'
        : engState === 'loading'
          ? 'LOAD'
          : tgTps > 0
            ? fmtNum(tgTps, tgTps >= 100 ? 0 : 1)
            : engState === 'ready'
              ? 'RDY'
              : snap?.gpu.temp_c != null
                ? `${snap.gpu.temp_c}°`
                : 'IDLE';
  const sublabel =
    sim.fxMode === 'ignite'
      ? sim.fxElapsed < 0.45
        ? 'CLAMPS'
        : sim.fxElapsed < 1.55
          ? `COIL ${Math.min(12, Math.floor(((sim.fxElapsed - 0.45) / 1.1) * 12) + 1)}`
          : 'FLASH'
      : sim.fxMode === 'cooldown'
        ? 'COAST'
        : engState === 'streaming'
          ? 'TOK/S'
          : engState === 'loading'
            ? 'BOOT'
            : engState === 'ready'
              ? 'ARMED'
              : snap?.gpu.power_w != null
                ? `${fmtNum(snap.gpu.power_w, 1)}W`
                : 'STBY';

  ctx.fillStyle = isLight ? '#0f172a' : '#f8fbff';
  ctx.font = `700 ${Math.round(Math.max(17, r1Core * 0.40))}px "JetBrains Mono", monospace`;
  ctx.fillText(headline, cx, cy - 5);

  ctx.fillStyle = sim.fxMode === 'cooldown' ? pal.warn : cBus;
  ctx.font = '700 9px "JetBrains Mono", monospace';
  ctx.fillText(sublabel, cx, cy + Math.max(12, r1Core * 0.25));

  // White-hot Ignition Flash Overlay
  if (sim.flashAlpha > 0.01) {
    ctx.save();
    if (!isLight) ctx.globalCompositeOperation = 'lighter';
    const fg = ctx.createRadialGradient(cx, cy, 4, cx, cy, maxR * 1.4);
    fg.addColorStop(0, `rgba(255,255,255,${sim.flashAlpha.toFixed(3)})`);
    fg.addColorStop(0.35, hexToRgba(cBus, sim.flashAlpha * 0.55));
    fg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = fg;
    ctx.fillRect(0, 0, cssW, cssH);
    ctx.restore();
  }

  ctx.restore(); // End micro-recoil transform

  // --- LAYER 13: Clamped Non-Overlapping Corner Callouts ---
  if (cssW >= 650) {
    const vUsedG = snap?.gpu.vram_phys_used_mib != null ? (snap.gpu.vram_phys_used_mib / 1024).toFixed(2) : '—';
    const dUsedG = snap ? snap.host.ram_used_gb.toFixed(1) : '—';
    const busT = polarPoint(cx, cy, r3Bus, -Math.PI * 0.78);
    drawCalloutBox(
      ctx,
      cssW,
      cssH,
      Math.max(14, cx - rOuter - 148),
      cy - maxR * 0.52,
      'R3 VRAM + DDR5 BANK',
      `${vUsedG}G GPU · ${dUsedG}G DDR5`,
      cBus,
      busT.x,
      busT.y,
      isLight,
      false,
    );

    const routerSub =
      snap?.engine.vram_expert_hit_pct != null
        ? `${fmtNum(snap.engine.vram_expert_hit_pct, 1)}% HIT · ${fmtNum(snap.engine.experts_swapped ?? 0)} SWP`
        : engState === 'loading'
          ? 'LOADING EXPERTS'
          : 'SYNAPSE STANDBY';
    const routerT = polarPoint(cx, cy, r2Router, Math.PI * 0.96);
    drawCalloutBox(
      ctx,
      cssW,
      cssH,
      Math.max(14, cx - rOuter - 168),
      cy + 4,
      'R2 256-MOE ROUTER',
      routerSub,
      cRouter,
      routerT.x,
      routerT.y,
      isLight,
      false,
    );

    const mtpSub =
      snap?.engine.mtp_accept_pct != null
        ? `${fmtNum(snap.engine.mtp_accept_pct, 1)}% ACC · PP ${fmtNum(snap.engine.pp_tps ?? 0, 0)}`
        : engState === 'ready'
          ? 'AWAITING PROMPT'
          : 'GYRO PRISM ARMED';
    const coreT = polarPoint(cx, cy, r1Core, -Math.PI * 0.28);
    drawCalloutBox(
      ctx,
      cssW,
      cssH,
      cssW - 12,
      Math.max(54, cy - maxR * 0.58),
      'R1 MTP PLASMA CORE',
      mtpSub,
      cPlasma,
      coreT.x,
      coreT.y,
      isLight,
      true,
    );

    const faultT = polarPoint(cx, cy, r2Router, Math.PI * 0.26);
    drawCalloutBox(
      ctx,
      cssW,
      cssH,
      cssW - 12,
      cssH - 28,
      isFault ? 'FAULT BURST' : 'LINTER NOMINAL',
      sim.faultLabel,
      isFault ? pal.err : pal.ok,
      faultT.x,
      faultT.y,
      isLight,
      true,
    );
  }

  return fxBanner;
}
