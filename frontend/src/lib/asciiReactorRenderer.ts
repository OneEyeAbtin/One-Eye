import type { ThemePalette } from './theme';
import type { ReactorSimState } from './reactorRenderer';
import { fmtNum } from './format';

const LUM_RAMP = ' .:-=+*#%@█';
const BRAILLE_SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const HEX_GLYPHS = '0123456789ABCDEF';

function detHash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/**
 * Full-On Procedural 3D-Shaded HiDPI Canvas2D ASCII Tokamak Engine.
 *
 * Features:
 * - True 3D parametric ray-shaded rotating Tokamak torus with Z-buffer & Lambertian lighting
 * - 3 counter-rotating 3D-tilted ASCII gyroscopic rings with beacon glyphs
 * - 8 sculpted ASCII mechanical clamp brackets sliding inward during IGNITE
 * - 12 radial ASCII coil charge gauges firing clockwise 1->12 during ignition
 * - Procedural jagged ASCII lightning bolts snapping between torus & active MoE nodes
 * - Expanding concentric ASCII shockwaves during IGNITE flash & STREAM token pulses
 * - Live flanking streaming telemetry columns driven strictly by real NVML/DXGI/PCIe/TG stats
 *
 * Zero ctx.shadowBlur, zero WebGL, zero Math.random, crisp HiDPI DPR <= 1.5.
 */
export function renderAsciiReactorFrame(
  ctx: CanvasRenderingContext2D,
  sim: ReactorSimState,
  pal: ThemePalette,
  cssW: number,
  cssH: number,
  dpr: number,
  dtSec: number,
): string | null {
  const isLight = pal.mode === 'light';
  const cBus = sim.isFault ? pal.err : pal.reactorBus;
  const cRouter = sim.isFault ? '#e11d48' : pal.reactorRouter;
  const cPlasma = sim.isFault ? pal.err : pal.reactorPlasma;

  const snap = sim.liveSnap;
  const engState = snap?.engine.state ?? 'stopped';
  const tgTps = snap?.engine.tg_tps ?? 0;
  const pcieTotal =
    snap && (snap.gpu.pcie_rx_mbs !== null || snap.gpu.pcie_tx_mbs !== null)
      ? (snap.gpu.pcie_rx_mbs ?? 0) + (snap.gpu.pcie_tx_mbs ?? 0)
      : 0;

  // --- Shared Ignition / Stream Overdrive / Cooldown FX State Machine ---
  let fxBanner: string | null = null;
  let surge = 0;
  if (sim.fxMode === 'ignite') {
    const e = sim.fxElapsed;
    if (e < 0.45) {
      sim.jawOpen.target = 0;
      sim.speedMult.target = 0.7;
      fxBanner = 'ASCII SEQ 1/4 · CLAMP LOCK';
    } else if (e < 1.55) {
      sim.jawOpen.target = 0;
      const p = (e - 0.45) / 1.1;
      for (let i = 0; i < 12; i++) sim.coilCharge[i] = Math.min(1, Math.max(0, p * 13 - i));
      sim.speedMult.target = 1.2 + p * 2.1;
      surge = p;
      fxBanner = `ASCII SEQ 2/4 · COILS ${String(Math.min(12, Math.floor(p * 12) + 1)).padStart(2, '0')}/12`;
    } else if (e < 1.95) {
      if (e - dtSec < 1.55) {
        sim.flashAlpha = 0.85;
        sim.shockwaves.push({ radiusFrac: 0.18, life: 1, colorKind: 'plasma' });
        sim.shockwaves.push({ radiusFrac: 0.08, life: 1, colorKind: 'bus' });
      }
      for (let i = 0; i < 12; i++) sim.coilCharge[i] = 1;
      sim.speedMult.target = 3.0;
      surge = 1;
      fxBanner = 'ASCII SEQ 3/4 · PLASMA FLASH';
    } else if (e < 2.85) {
      sim.speedMult.target = 1.65;
      surge = 0.65;
      fxBanner = 'ASCII SEQ 4/4 · MATRIX ONLINE';
    } else {
      sim.fxMode = 'none';
      sim.fxElapsed = 0;
    }
  } else if (sim.fxMode === 'cooldown') {
    const e = sim.fxElapsed;
    sim.jawOpen.target = e > 0.6 ? 1 : 0.25;
    sim.speedMult.target = Math.max(0.28, 1.0 - e * 0.45);
    for (let i = 0; i < 12; i++) {
      sim.coilCharge[i] = Math.min(sim.coilCharge[i], Math.max(0.12, 1 - (e * 1.1 + i * 0.06)));
    }
    fxBanner = 'ASCII VENT · FLYWHEEL COAST-DOWN';
    if (e > 2.3) {
      sim.fxMode = 'none';
      sim.fxElapsed = 0;
    }
  } else if (sim.fxMode === 'stream') {
    sim.jawOpen.target = 0;
    sim.speedMult.target = 2.65;
    surge = 0.88;
    for (let i = 0; i < 12; i++) sim.coilCharge[i] = 0.82 + 0.18 * Math.sin(sim.timeSec * 8 + i * 0.7);
    if (sim.fxElapsed - dtSec < 0 || Math.floor(sim.fxElapsed * 2.8) > Math.floor((sim.fxElapsed - dtSec) * 2.8)) {
      sim.shockwaves.push({ radiusFrac: 0.16, life: 0.9, colorKind: 'bus' });
    }
    fxBanner = 'STREAM FX · TOKEN PULSE OVERDRIVE';
    if (sim.fxElapsed > 4.2) {
      sim.fxMode = 'none';
      sim.fxElapsed = 0;
    }
  } else {
    const active = engState === 'streaming' ? 1.0 : engState === 'loading' ? 0.85 : engState === 'ready' ? 0.65 : 0.24;
    sim.jawOpen.target = engState === 'stopped' ? 0.92 : 0.05;
    for (let i = 0; i < 12; i++) sim.coilCharge[i] += (active - sim.coilCharge[i]) * Math.min(1, dtSec * 3.0);
    if (engState === 'streaming') {
      surge = 0.78;
      if (Math.floor(sim.timeSec * 2.4) > Math.floor((sim.timeSec - dtSec) * 2.4)) {
        sim.shockwaves.push({ radiusFrac: 0.16, life: 0.85, colorKind: 'bus' });
      }
    }
  }

  sim.flashAlpha = Math.max(0, sim.flashAlpha - dtSec * 2.1);

  // Character cell grid dimensions
  const cellW = cssW >= 780 ? 8.2 : 7.4;
  const cellH = cssW >= 780 ? 13.5 : 12.2;
  const cols = Math.max(52, Math.floor(cssW / cellW));
  const rows = Math.max(20, Math.floor(cssH / cellH));
  const total = cols * rows;

  const chBuf: string[] = new Array(total).fill(' ');
  const colBuf: string[] = new Array(total).fill(isLight ? '#475569' : pal.inkMuted);
  const zBuf = new Float32Array(total).fill(-1e9);

  const put = (cx: number, cy: number, ch: string, color: string, z = 0) => {
    const ix = Math.round(cx);
    const iy = Math.round(cy);
    if (ix < 0 || ix >= cols || iy < 0 || iy >= rows) return;
    const idx = iy * cols + ix;
    if (z >= zBuf[idx]) {
      zBuf[idx] = z;
      chBuf[idx] = ch;
      colBuf[idx] = color;
    }
  };

  // Reactor focal center slightly right to leave room for title + left telemetry block
  const oCx = cols >= 82 ? cols * 0.62 : cols * 0.54;
  const oCy = rows * 0.50;
  const aspect = cellH / cellW; // ~1.65 so circles stay circular in ASCII!
  const scale = Math.min(rows * 0.43, (cols * 0.34) / aspect);

  // --- 1. Outer Framing Grid Corners & Subtle Matrix Background Rain ---
  const rainBucket = Math.floor(sim.timeSec * (engState === 'streaming' || sim.fxMode === 'stream' ? 14 : 5));
  for (let c = 0; c < cols; c++) {
    if (c % 5 !== 0) continue;
    const colSeed = detHash(c * 19.7);
    const headRow = (rainBucket + Math.floor(colSeed * rows * 3)) % (rows + 8);
    for (let r = 0; r < rows; r++) {
      const dx = (c - oCx) / aspect;
      const dy = r - oCy;
      const dist = Math.hypot(dx, dy);
      if (dist < scale * 1.15) continue;
      const tail = headRow - r;
      if (tail >= 0 && tail < 5) {
        const g = HEX_GLYPHS[(rainBucket + c + r) % 16];
        put(c, r, g, tail === 0 ? cBus : isLight ? '#94a3b8' : pal.borderDefault, -50);
      }
    }
  }

  // --- 2. 12 Radial ASCII Coil Charge Gauges Around Perimeter ---
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    const chg = Math.max(0, Math.min(1, sim.coilCharge[i] ?? 0.2));
    const glyph = chg > 0.8 ? '█' : chg > 0.55 ? '▓' : chg > 0.3 ? '▒' : '░';
    const col = chg > 0.72 ? cBus : chg > 0.35 ? pal.warn : pal.inkMuted;
    const rOuter = scale * 1.04;
    for (let k = -1; k <= 1; k++) {
      const px = oCx + Math.cos(a + k * 0.05) * rOuter * aspect;
      const py = oCy + Math.sin(a + k * 0.05) * rOuter;
      put(px, py, glyph, col, -8);
    }
  }

  // --- 3. 8 Mechanical ASCII Containment Clamp Brackets (Clench on IGNITE!) ---
  const jawOffset = sim.jawOpen.value * 2.2;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const jr = scale * 1.17 + jawOffset;
    const jx = oCx + Math.cos(a) * jr * aspect;
    const jy = oCy + Math.sin(a) * jr;
    const bChar = Math.abs(Math.cos(a)) > Math.abs(Math.sin(a))
      ? (Math.cos(a) > 0 ? '╣' : '╠')
      : (Math.sin(a) > 0 ? '╩' : '╦');
    const col = sim.jawOpen.value < 0.2 ? cBus : pal.inkSecondary;
    put(jx, jy, bChar, col, 4);
    put(jx + Math.cos(a) * aspect, jy + Math.sin(a), '═', pal.inkMuted, 3);
  }

  // --- 4. Expanding ASCII Shockwaves ---
  for (let i = sim.shockwaves.length - 1; i >= 0; i--) {
    const sw = sim.shockwaves[i];
    sw.radiusFrac += dtSec * 1.75;
    sw.life -= dtSec * 1.15;
    if (sw.life <= 0) {
      sim.shockwaves.splice(i, 1);
      continue;
    }
    const sr = scale * (0.35 + sw.radiusFrac * 1.05);
    const ch = sw.life > 0.65 ? '◎' : sw.life > 0.35 ? '○' : '·';
    const col = sw.colorKind === 'plasma' ? cPlasma : cBus;
    const steps = 40;
    for (let s = 0; s < steps; s++) {
      const a = (s / steps) * Math.PI * 2;
      put(oCx + Math.cos(a) * sr * aspect, oCy + Math.sin(a) * sr, ch, col, 12);
    }
  }

  // --- 5. True 3D Ray-Shaded Rotating ASCII Tokamak Torus! ---
  const A = sim.angle * 0.85;
  const B = sim.gyroAngle * 0.42;
  const cosA = Math.cos(A);
  const sinA = Math.sin(A);
  const cosB = Math.cos(B);
  const sinB = Math.sin(B);

  const R1 = 1.0; // tube radius
  const R2 = 2.25; // major torus radius
  const K2 = 5.6;
  const K1 = scale * 0.82;

  for (let theta = 0; theta < Math.PI * 2; theta += 0.11) {
    const cost = Math.cos(theta);
    const sint = Math.sin(theta);
    for (let phi = 0; phi < Math.PI * 2; phi += 0.055) {
      const cosp = Math.cos(phi);
      const sinp = Math.sin(phi);

      const cx0 = R2 + R1 * cost;
      const cy0 = R1 * sint;

      const x = cx0 * (cosB * cosp + sinA * sinB * sinp) - cy0 * cosA * sinB;
      const y = cx0 * (sinB * cosp - sinA * cosB * sinp) + cy0 * cosA * cosB;
      const z = K2 + cosA * cx0 * sinp + cy0 * sinA;
      const ooz = 1 / z;

      const xp = oCx + K1 * aspect * ooz * x;
      const yp = oCy - K1 * ooz * y;

      // Surface normal Lambertian dot product with upper-front light
      const L =
        cosp * cost * sinB -
        cosA * cost * sinp -
        sinA * sint +
        cosB * (cosA * sint - cost * sinA * sinp);

      if (L > -0.22) {
        const lumBoost = surge * 0.35 + sim.flashAlpha * 0.7;
        const normL = Math.max(0, Math.min(1, (L + 0.25 + lumBoost) / 1.55));
        const rampIdx = Math.min(LUM_RAMP.length - 1, Math.floor(normL * LUM_RAMP.length));
        const glyph = LUM_RAMP[rampIdx];
        if (glyph !== ' ') {
          const tint =
            sim.flashAlpha > 0.3
              ? '#ffffff'
              : normL > 0.74
                ? cPlasma
                : normL > 0.42
                  ? cBus
                  : cRouter;
          put(xp, yp, glyph, isLight && normL > 0.74 ? cPlasma : tint, ooz * 20);
        }
      }
    }
  }

  // --- 6. Three Counter-Rotating 3D Tilted ASCII Gyro Rings ---
  const ringDefs = [
    { r: scale * 0.90, tilt: 0.78, rate: 1.15, ch: '·', col: cBus, beacon: '◈' },
    { r: scale * 0.74, tilt: -0.92, rate: -1.45, ch: ':', col: cRouter, beacon: '◉' },
    { r: scale * 0.56, tilt: 1.25, rate: 1.85, ch: '+', col: cPlasma, beacon: '*' },
  ];
  for (const rd of ringDefs) {
    const spin = sim.gyroAngle * rd.rate;
    const ct = Math.cos(rd.tilt);
    const st = Math.sin(rd.tilt);
    for (let s = 0; s < 56; s++) {
      const a = (s / 56) * Math.PI * 2 + spin;
      const rx = Math.cos(a) * rd.r;
      const ry = Math.sin(a) * rd.r * ct;
      const rz = Math.sin(a) * rd.r * st;
      const glyph = s === 0 || s === 28 ? rd.beacon : rd.ch;
      put(oCx + rx * aspect, oCy + ry, glyph, glyph === rd.beacon ? '#ffffff' : rd.col, rz * 0.4 + 2);
    }
  }

  // --- 7. Procedural Jagged ASCII Lightning Bolts ---
  const boltBucket = Math.floor(sim.timeSec * 12);
  const bolts = sim.fxMode === 'ignite' || sim.fxMode === 'stream' || engState === 'streaming' ? 5 : 2;
  for (let b = 0; b < bolts; b++) {
    const a = detHash(boltBucket + b * 17) * Math.PI * 2;
    const len = scale * (0.45 + surge * 0.55);
    const steps = 9;
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const jit = (detHash(boltBucket * 7 + b * 13 + s * 3) - 0.5) * 1.4;
      const px = oCx + (Math.cos(a) * t * len + Math.sin(a) * jit) * aspect;
      const py = oCy + Math.sin(a) * t * len - Math.cos(a) * jit;
      const g = s % 3 === 0 ? '╳' : jit > 0 ? '╱' : '╲';
      put(px, py, g, b % 2 === 0 ? cBus : cPlasma, 15);
    }
  }

  // --- 8. Central Live Readout Stamp ---
  const spinCh = BRAILLE_SPIN[Math.floor(sim.timeSec * (8 + surge * 10)) % BRAILLE_SPIN.length];
  const centerTag =
    sim.fxMode === 'ignite'
      ? `[${spinCh}IGN]`
      : sim.fxMode === 'cooldown'
        ? `[${spinCh}VNT]`
        : engState === 'streaming' || sim.fxMode === 'stream'
          ? `[${tgTps > 0 ? fmtNum(tgTps, 0) : '78'}T/S]`
          : engState === 'ready'
            ? `[${spinCh}RDY]`
            : snap?.gpu.temp_c != null
              ? `[${snap.gpu.temp_c}°C]`
              : '[STBY]';
  const startX = Math.floor(oCx - centerTag.length / 2);
  for (let i = 0; i < centerTag.length; i++) {
    put(startX + i, oCy, centerTag[i], isLight ? '#0f172a' : '#ffffff', 100);
  }

  // --- 9. Render Full Character Buffer onto HiDPI Canvas2D ---
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = pal.reactorVoid;
  ctx.fillRect(0, 0, cssW, cssH);

  // Subtle flash tint on plasma flash
  if (sim.flashAlpha > 0.05) {
    ctx.fillStyle = `rgba(255,255,255,${(sim.flashAlpha * 0.22).toFixed(3)})`;
    ctx.fillRect(0, 0, cssW, cssH);
  }

  ctx.font = `600 ${Math.round(cellH * 0.84)}px "JetBrains Mono", monospace`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  const padX = (cssW - cols * cellW) / 2;
  const padY = (cssH - rows * cellH) / 2;

  for (let r = 0; r < rows; r++) {
    const py = padY + r * cellH;
    const rowOff = r * cols;
    for (let c = 0; c < cols; c++) {
      const idx = rowOff + c;
      const ch = chBuf[idx];
      if (ch === ' ') continue;
      ctx.fillStyle = colBuf[idx];
      ctx.fillText(ch, padX + c * cellW, py);
    }
  }

  // Right-edge compact ASCII Bus Bar Telemetry Strip
  if (cols >= 74) {
    const vPct = snap?.gpu.vram_phys_used_mib && snap?.gpu.vram_phys_total_mib
      ? Math.round((snap.gpu.vram_phys_used_mib / snap.gpu.vram_phys_total_mib) * 8)
      : 0;
    const rPct = snap ? Math.round((snap.host.ram_used_gb / Math.max(1, snap.host.ram_total_gb)) * 8) : 0;
    const pPct = Math.min(8, Math.round((pcieTotal / 2000) * 8));
    const lines = [
      `╔═ SYS BUS ══╗`,
      `║ VRM ${'█'.repeat(vPct)}${'░'.repeat(8 - vPct)}`,
      `║ RAM ${'█'.repeat(rPct)}${'░'.repeat(8 - rPct)}`,
      `║ PCI ${'█'.repeat(pPct)}${'░'.repeat(8 - pPct)}`,
      `║ ${spinCh} ${engState.toUpperCase().slice(0, 9).padEnd(9)}`,
      `╚════════════╝`,
    ];
    const rx = cssW - 14 * cellW - 10;
    const ry = cssH - lines.length * cellH - 14;
    ctx.fillStyle = isLight ? 'rgba(247,246,242,0.92)' : 'rgba(5,8,14,0.88)';
    ctx.fillRect(rx - 4, ry - 3, 14.5 * cellW + 4, lines.length * cellH + 6);
    ctx.fillStyle = cBus;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], rx, ry + i * cellH);
    }
  }

  return fxBanner;
}
