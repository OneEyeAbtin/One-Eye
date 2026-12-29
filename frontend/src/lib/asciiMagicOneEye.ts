/**
 * ASCII MAGIC — Real-time colorized Kakugan Eye & Audio FFT Crown renderer
 * powered directly by `ascii-magic-art/runtime/glyphs.js` (`LOOKS`, `ramp`).
 *
 * Pre-renders crisp font cells on Canvas2D (DPR <= 1.25, zero ctx.shadowBlur,
 * zero getImageData inside RAF). Fully synced to live audioLevel FFT + tok/s + theme.
 */
import { LOOKS, ramp } from 'ascii-magic-art/runtime/glyphs.js';
import type { AudioLevelRef } from './audioEngine';
import type { ThemePalette } from './theme';

export type AsciiLookId = 'ascii' | 'dense' | 'blocks' | 'binary';

const RAMP_CACHE: Record<AsciiLookId, string[]> = {
  ascii: ramp(LOOKS.ascii.chars || ' .,-~:;=!*#$@'),
  dense: ramp(' .:-=+*#%@█'),
  blocks: ramp(LOOKS.blocks.chars || ' ░▒▓█'),
  binary: ramp(LOOKS.binary.chars || ' 01'),
};

function parseHexRgb(hex: string, fb: [number, number, number]): [number, number, number] {
  const m = hex.replace('#', '').trim();
  if (m.length === 3) {
    return [parseInt(m[0] + m[0], 16), parseInt(m[1] + m[1], 16), parseInt(m[2] + m[2], 16)];
  }
  if (m.length === 6) {
    return [parseInt(m.slice(0, 2), 16), parseInt(m.slice(2, 4), 16), parseInt(m.slice(4, 6), 16)];
  }
  return fb;
}

function mixRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): string {
  const u = Math.max(0, Math.min(1, t));
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * u)},${Math.round(a[1] + (b[1] - a[1]) * u)},${Math.round(a[2] + (b[2] - a[2]) * u)})`;
}

export function renderAsciiMagicFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  dpr: number,
  timeSec: number,
  energy: number,
  dilation: number,
  audio: AudioLevelRef,
  pal: ThemePalette,
  lookId: AsciiLookId,
  mouseX: number,
  mouseY: number,
) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = pal.reactorVoid;
  ctx.fillRect(0, 0, w, h);

  const cellW = w >= 680 ? 9 : 8;
  const cellH = w >= 680 ? 13 : 12;
  const cols = Math.floor(w / cellW);
  const rows = Math.floor(h / cellH);
  const cx = w * 0.5 + mouseX * 14;
  const cy = h * 0.52 - mouseY * 10;
  const scale = Math.min(w, h) * 0.32;

  const chars = RAMP_CACHE[lookId] ?? RAMP_CACHE.ascii;
  const maxIdx = chars.length - 1;

  const isListening = audio.activeMode === 'listening';
  const fftArr = isListening ? audio.micFft : audio.ttsFft;
  const audioAmp = isListening ? audio.listeningLevel : audio.speakingLevel;

  const voidRgb = parseHexRgb(pal.reactorVoid, [4, 4, 6]);
  const busRgb = parseHexRgb(pal.reactorBus, [255, 30, 56]);
  const hotRgb = parseHexRgb(pal.reactorPlasma, [255, 142, 98]);
  const whiteRgb: [number, number, number] = pal.mode === 'light' ? [18, 16, 18] : [248, 240, 236];

  ctx.font = `700 ${cellH - 1}px "JetBrains Mono", "Consolas", monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const pupilR = 0.16 + dilation * 0.18 + audioAmp * 0.1;
  const irisR = 0.56;
  const spin = timeSec * (0.4 + energy * 1.9);

  for (let row = 0; row < rows; row++) {
    const py = row * cellH + cellH * 0.5;
    const ny = (py - cy) / scale;
    for (let col = 0; col < cols; col++) {
      const px = col * cellW + cellW * 0.5;
      const nx = (px - cx) / scale;
      const r = Math.sqrt(nx * nx + ny * ny);
      if (r > 1.78) continue;

      const ang = Math.atan2(ny, nx);
      let lum = 0;
      let hotMix = 0;

      if (r < pupilR) {
        // Subtle ONE-EYE core singularity inside black pupil
        const pGlow = Math.exp(-r * r * 60) * (0.38 + energy * 0.7 + audioAmp * 0.85);
        lum = pGlow;
        hotMix = 0.9;
      } else if (r < irisR) {
        // Radial Kakugan iris fibres + concentric collar
        const t = (r - pupilR) / Math.max(0.01, irisR - pupilR);
        const fibres = 0.5 + 0.5 * Math.sin(ang * 28 + spin * 1.1 + Math.sin(t * 9 + ang * 7) * 0.9);
        const lace = Math.exp(-Math.pow((t - 0.34) * 5.2, 2)) * 0.7;
        const inner = Math.exp(-Math.pow(t * 6.5, 2)) * (0.65 + audioAmp * 0.8);
        lum = (0.28 + 0.55 * fibres + lace + inner) * (1.0 - 0.55 * Math.pow(t, 2.2));
        hotMix = Math.min(1, inner * 0.9 + lace * 0.55 + energy * 0.3);
      } else {
        // Outer sclera ring + 64-bin Audio FFT crown + 2 orbital gyroscope rings
        const limbus = Math.exp(-Math.pow((r - irisR) * 18, 2)) * (0.8 + energy * 0.45);
        const binIdx = Math.floor(((ang + Math.PI) / (Math.PI * 2)) * 64) & 63;
        const symBin = binIdx < 32 ? binIdx : 63 - binIdx;
        const fftVal = fftArr[symBin] ?? 0;
        const barLen = 0.1 + fftVal * 0.42 + energy * 0.16 * (0.5 + 0.5 * Math.sin(timeSec * 6 + symBin));
        const inBar = r > 0.63 && r < 0.63 + barLen && Math.abs(Math.sin(ang * 32)) > 0.42 ? 1.0 : 0.0;

        // Tilted orbital ellipse rings
        const e1 = Math.abs(Math.sqrt(nx * nx * 0.68 + ny * ny * 1.48) - (0.94 + 0.06 * Math.sin(spin * 0.5)));
        const rOrb1 = Math.exp(-e1 * e1 * 480) * (0.55 + energy * 0.4);
        const rx = nx * Math.cos(0.6) - ny * Math.sin(0.6);
        const ry = nx * Math.sin(0.6) + ny * Math.cos(0.6);
        const e2 = Math.abs(Math.sqrt(rx * rx * 1.55 + ry * ry * 0.62) - 1.04);
        const rOrb2 = Math.exp(-e2 * e2 * 520) * (0.4 + energy * 0.35);

        // Sparse swirling digital vortex sparks
        const swirlWave = Math.sin(r * 14 - timeSec * (1.8 + energy * 3.5) + ang * 3);
        const spark = r > 0.72 && swirlWave > 0.94 ? 0.45 * (1.0 - r / 1.78) : 0;

        lum = Math.max(limbus, inBar * (0.68 + fftVal * 0.5), rOrb1, rOrb2, spark);
        hotMix = Math.min(1, inBar * fftVal + rOrb2 * 0.55 + energy * 0.25);
      }

      if (lum < 0.09) continue;
      const clamped = Math.min(1, lum);
      const glyph = chars[Math.max(1, Math.min(maxIdx, Math.round(clamped * maxIdx)))];
      if (glyph === ' ') continue;

      if (clamped > 0.88) {
        ctx.fillStyle = mixRgb(hotRgb, whiteRgb, (clamped - 0.88) / 0.12);
      } else if (hotMix > 0.45) {
        ctx.fillStyle = mixRgb(busRgb, hotRgb, hotMix);
      } else {
        ctx.fillStyle = mixRgb(voidRgb, busRgb, 0.35 + clamped * 0.65);
      }
      ctx.fillText(glyph, px, py);
    }
  }
}
