/**
 * Shared singleton Web Audio FFT engine for ONE-EYE (0 MiB GPU VRAM).
 *
 * Sprint 9 Fixes:
 *  1. Synchronous `unlockAudioContext()` called inside user gesture handlers
 *     (Send click, Enter, Mic, TTS toggle, Audition) so Chromium NEVER blocks
 *     playback after `await fetch('/api/voice/speak')`.
 *  2. Clause-by-clause parallel prefetch pipeline: fetches clause N+1 while
 *     clause N is playing -> zero silence gap & instant TTFA (<300ms target).
 *  3. Explicit TTS error & TTFA latency callbacks (never silently swallowed!).
 */
import { api } from './api';
import type { VoiceSynthEngine } from '../types/cockpit';

export interface AudioLevelRef {
  micFft: Float32Array;
  ttsFft: Float32Array;
  listeningLevel: number;
  speakingLevel: number;
  activeMode: 'idle' | 'listening' | 'speaking';
  testSpeakTimer: number;
}

export const audioLevel: AudioLevelRef = {
  micFft: new Float32Array(64),
  ttsFft: new Float32Array(64),
  listeningLevel: 0,
  speakingLevel: 0,
  activeMode: 'idle',
  testSpeakTimer: 0,
};

let sharedCtx: AudioContext | null = null;
let ttsAnalyser: AnalyserNode | null = null;
let ttsData: Uint8Array<ArrayBuffer> | null = null;
let currentSource: AudioBufferSourceNode | null = null;

// Live mic monitor state
let micStream: MediaStream | null = null;
let micAnalyser: AnalyserNode | null = null;
let micData: Uint8Array<ArrayBuffer> | null = null;
let micChunks: Float32Array[] = [];
let micSampleRate = 48000;
let micActive = false;

interface TtsQueueItem {
  text: string;
  voice: string;
  speed: number;
  engine: VoiceSynthEngine;
  blend?: string | null;
  phonon_quant?: string | null;
  temperature?: number | null;
  enqueuedAt: number;
  fetchPromise?: Promise<{ blob: Blob; elapsedMs: number | null; engine: string | null }>;
}

const ttsQueue: TtsQueueItem[] = [];
let ttsDraining = false;
let ttsGeneration = 0;
let firstClauseOfTurn = true;
const speakingListeners = new Set<(speaking: boolean) => void>();
const ttsErrorListeners = new Set<(errMsg: string) => void>();
const ttsTtfaListeners = new Set<(ttfaMs: number) => void>();

export function subscribeSpeaking(fn: (speaking: boolean) => void): () => void {
  speakingListeners.add(fn);
  return () => {
    speakingListeners.delete(fn);
  };
}

export function subscribeTtsError(fn: (errMsg: string) => void): () => void {
  ttsErrorListeners.add(fn);
  return () => {
    ttsErrorListeners.delete(fn);
  };
}

export function subscribeTtsTtfa(fn: (ttfaMs: number) => void): () => void {
  ttsTtfaListeners.add(fn);
  return () => {
    ttsTtfaListeners.delete(fn);
  };
}

function notifySpeaking(speaking: boolean) {
  speakingListeners.forEach((fn) => fn(speaking));
}

function notifyTtsError(msg: string) {
  ttsErrorListeners.forEach((fn) => fn(msg));
}

function notifyTtsTtfa(ms: number) {
  ttsTtfaListeners.forEach((fn) => fn(ms));
}

function ensureCtx(): AudioContext {
  if (!sharedCtx || sharedCtx.state === 'closed') {
    sharedCtx = new AudioContext();
    ttsAnalyser = sharedCtx.createAnalyser();
    ttsAnalyser.fftSize = 256;
    ttsAnalyser.smoothingTimeConstant = 0.72;
    ttsAnalyser.connect(sharedCtx.destination);
    ttsData = new Uint8Array(new ArrayBuffer(ttsAnalyser.frequencyBinCount));
  }
  return sharedCtx;
}

/**
 * MUST be invoked synchronously inside user gesture handlers (click / keydown)
 * so Chromium unlocks AudioContext BEFORE any async fetch resolves.
 */
export function unlockAudioContext() {
  try {
    const ctx = ensureCtx();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    // 1-sample silent tick forces autoplay unlock reliably on Windows Chrome/Edge
    const buf = ctx.createBuffer(1, 1, 22050);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    // ignore if browser blocks audio entirely
  }
}

export function sampleAudioLevels(dtSec: number): AudioLevelRef {
  let ttsPlaying = false;
  if (ttsAnalyser && ttsData && currentSource) {
    ttsPlaying = true;
    ttsAnalyser.getByteFrequencyData(ttsData);
    let sum = 0;
    for (let i = 0; i < 64; i++) {
      const b0 = ttsData[i] ?? 0;
      const b1 = ttsData[Math.min(ttsData.length - 1, i + 1)] ?? 0;
      const v = Math.min(1, ((b0 * 0.7 + b1 * 0.3) / 255) * 1.18);
      audioLevel.ttsFft[i] = audioLevel.ttsFft[i] * 0.55 + v * 0.45;
      sum += v;
    }
    const rms = Math.min(1, (sum / 64) * 2.1);
    audioLevel.speakingLevel = audioLevel.speakingLevel * 0.5 + rms * 0.5;
  } else if (audioLevel.testSpeakTimer > 0) {
    audioLevel.testSpeakTimer = Math.max(0, audioLevel.testSpeakTimer - dtSec);
    const t = audioLevel.testSpeakTimer * 7.5;
    const syl = Math.max(0, Math.sin(t) * 0.65 + Math.sin(t * 2.3 + 0.8) * 0.35);
    const env = Math.min(1, audioLevel.testSpeakTimer * 2.2) * (0.28 + 0.72 * syl);
    for (let i = 0; i < 64; i++) {
      const f = i / 64;
      const formant1 = Math.exp(-Math.pow((f - 0.14) / 0.11, 2));
      const formant2 = Math.exp(-Math.pow((f - 0.36 - 0.08 * Math.sin(t * 1.4)) / 0.14, 2));
      const shimmer = 0.72 + 0.28 * Math.sin(t * 3.1 + i * 0.55);
      const val = Math.min(1, env * (formant1 * 0.95 + formant2 * 0.65 + 0.08) * shimmer);
      audioLevel.ttsFft[i] = audioLevel.ttsFft[i] * 0.5 + val * 0.5;
    }
    audioLevel.speakingLevel = audioLevel.speakingLevel * 0.55 + env * 0.45;
    ttsPlaying = true;
  } else {
    const decay = Math.exp(-dtSec * 8.5);
    for (let i = 0; i < 64; i++) audioLevel.ttsFft[i] *= decay;
    audioLevel.speakingLevel *= decay;
  }

  if (micActive && micAnalyser && micData) {
    micAnalyser.getByteFrequencyData(micData);
    let sum = 0;
    for (let i = 0; i < 64; i++) {
      const b0 = micData[i] ?? 0;
      const b1 = micData[Math.min(micData.length - 1, i + 1)] ?? 0;
      const v = Math.min(1, ((b0 * 0.7 + b1 * 0.3) / 255) * 1.35);
      audioLevel.micFft[i] = audioLevel.micFft[i] * 0.5 + v * 0.5;
      sum += v;
    }
    const rms = Math.min(1, (sum / 64) * 2.4);
    audioLevel.listeningLevel = audioLevel.listeningLevel * 0.45 + rms * 0.55;
  } else {
    const decay = Math.exp(-dtSec * 9.0);
    for (let i = 0; i < 64; i++) audioLevel.micFft[i] *= decay;
    audioLevel.listeningLevel *= decay;
  }

  if (micActive) audioLevel.activeMode = 'listening';
  else if (ttsPlaying) audioLevel.activeMode = 'speaking';
  else audioLevel.activeMode = 'idle';

  return audioLevel;
}

export function triggerSpeakFx(durationSec = 3.8) {
  audioLevel.testSpeakTimer = durationSec;
}

export function beginSpeechTurn() {
  firstClauseOfTurn = true;
}

/** Resolves once the TTS prefetch queue & active AudioBufferSourceNode are completely idle. */
export async function waitForTtsIdle(timeoutMs = 30000): Promise<void> {
  const start = performance.now();
  while ((ttsDraining || ttsQueue.length > 0 || currentSource !== null) && performance.now() - start < timeoutMs) {
    await new Promise<void>((r) => window.setTimeout(r, 120));
  }
}

export function stopAllSpeech() {
  ttsGeneration++;
  ttsQueue.length = 0;
  // Reset immediately: bumping ttsGeneration causes the prior drainTtsQueue's finally to bail out,
  // which previously wedged ttsDraining=true forever and killed TTS after Turn 1 / interrupt.
  ttsDraining = false;
  firstClauseOfTurn = true;
  audioLevel.testSpeakTimer = 0;
  if (currentSource) {
    try {
      currentSource.stop();
    } catch {
      // ignore
    }
    currentSource.disconnect();
    currentSource = null;
  }
  notifySpeaking(false);
}

export async function playWavBlob(wavBlob: Blob, genId?: number): Promise<void> {
  const ctx = ensureCtx();
  if (ctx.state === 'suspended') {
    await Promise.race([
      ctx.resume().catch(() => {}),
      new Promise<void>((r) => window.setTimeout(r, 1500)),
    ]);
  }
  if (genId !== undefined && genId !== ttsGeneration) return;
  const arr = await wavBlob.arrayBuffer();
  if (genId !== undefined && genId !== ttsGeneration) return;
  const decoded = await ctx.decodeAudioData(arr.slice(0));
  if (genId !== undefined && genId !== ttsGeneration) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    let safetyTimer: number | null = null;
    const finish = (src?: AudioBufferSourceNode) => {
      if (safetyTimer !== null) {
        window.clearTimeout(safetyTimer);
        safetyTimer = null;
      }
      if (src && currentSource === src) {
        try {
          currentSource.disconnect();
        } catch {
          // ignore
        }
        currentSource = null;
      }
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    if (currentSource) {
      try {
        currentSource.stop();
      } catch {
        // ignore
      }
      try {
        currentSource.disconnect();
      } catch {
        // ignore
      }
      currentSource = null;
    }

    const src = ctx.createBufferSource();
    src.buffer = decoded;
    src.connect(ttsAnalyser!);
    currentSource = src;
    notifySpeaking(true);
    src.onended = () => finish(src);
    const maxMs = Math.max(1500, Math.round(decoded.duration * 1000) + 2500);
    safetyTimer = window.setTimeout(() => finish(src), maxMs);
    try {
      src.start(0);
    } catch {
      finish(src);
    }
  });
}

function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s*[-*+•]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/-{3,}/g, ' ')
    .replace(/[#*_~>|\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Splits streaming LLM output on WHOLE SENTENCES only so Kokoro-82M FP32 preserves
 * natural continuous pitch contour across commas & dashes (zero choppy fragments!).
 * - Decimals like `6.7` or `v1.12.0` do NOT trigger a split because whitespace/newline must follow.
 * - Safety split fires only if an unbroken run hits >=240 chars with no sentence ending.
 */
export function extractFastClauses(
  buffer: string,
  flush = false,
  _aggressiveFirstClause = false,
): { ready: string[]; rest: string } {
  const ready: string[] = [];
  let rest = buffer;

  const sentenceRe = /^(.*?(?:[.!?]+["'”’)\]]*(?:\s+|$)|\n+))/s;
  while (true) {
    const m = sentenceRe.exec(rest);
    if (!m) break;
    // Wait if streaming hasn't produced whitespace after trailing punctuation yet (unless flushing)
    if (!flush && !/[\s\n]$/.test(m[1])) break;
    const candidate = cleanTextForSpeech(m[1]);
    rest = rest.slice(m[0].length);
    if (candidate.length >= 2) {
      ready.push(candidate);
    }
  }

  // Safety split only for very long unpunctuated runs (>=240 chars) at a natural comma/semicolon after 160+ chars
  while (rest.length >= 240) {
    const windowStr = rest.slice(0, 240);
    const commaIdx = Math.max(windowStr.lastIndexOf('; '), windowStr.lastIndexOf(', '));
    const cutIdx = commaIdx >= 160 ? commaIdx + 2 : windowStr.lastIndexOf(' ', 220) + 1;
    if (cutIdx <= 0) break;
    const head = cleanTextForSpeech(rest.slice(0, cutIdx));
    rest = rest.slice(cutIdx);
    if (head.length >= 2) ready.push(head);
  }

  if (flush && rest.trim()) {
    const tail = cleanTextForSpeech(rest);
    if (tail) ready.push(tail);
    rest = '';
  }

  return { ready, rest };
}

function startPrefetch(item: TtsQueueItem) {
  if (!item.fetchPromise) {
    item.fetchPromise = api.voiceSpeakWithMeta({
      text: item.text,
      voice: item.voice,
      speed: item.speed,
      engine: item.engine,
      blend: item.blend ?? null,
      phonon_quant: item.phonon_quant ?? null,
      temperature: item.temperature ?? null,
    });
  }
}

export function enqueueSpeechSentence(item: Omit<TtsQueueItem, 'enqueuedAt' | 'fetchPromise'>) {
  const cleaned = cleanTextForSpeech(item.text);
  if (!cleaned) return;
  const entry: TtsQueueItem = {
    ...item,
    text: cleaned.slice(0, 1200),
    enqueuedAt: performance.now(),
  };
  // Immediately kick off network TTS request in parallel (lookahead prefetch!)
  startPrefetch(entry);
  ttsQueue.push(entry);
  if (!ttsDraining) {
    void drainTtsQueue();
  }
}

async function drainTtsQueue(): Promise<void> {
  ttsDraining = true;
  const myGen = ttsGeneration;
  notifySpeaking(true);
  try {
    while (ttsQueue.length > 0 && myGen === ttsGeneration) {
      const next = ttsQueue.shift()!;
      startPrefetch(next);
      // Prefetch clause N+1 in parallel while N is downloading/playing!
      if (ttsQueue[0]) startPrefetch(ttsQueue[0]);

      let resMeta: { blob: Blob; elapsedMs: number | null; engine: string | null };
      try {
        resMeta = await next.fetchPromise!;
      } catch (err) {
        notifyTtsError(err instanceof Error ? err.message : 'TTS request failed');
        continue;
      }
      if (myGen !== ttsGeneration) break;
      if (firstClauseOfTurn) {
        firstClauseOfTurn = false;
        notifyTtsTtfa(resMeta.elapsedMs ?? Math.round(performance.now() - next.enqueuedAt));
      }
      try {
        await playWavBlob(resMeta.blob, myGen);
      } catch (err) {
        notifyTtsError(err instanceof Error ? err.message : 'Audio playback blocked/failed');
      }
    }
  } finally {
    if (myGen === ttsGeneration) {
      ttsDraining = false;
      notifySpeaking(false);
    }
  }
}

function downsampleTo16k(samples: Float32Array, inputRate: number): Int16Array {
  const targetRate = 16000;
  if (inputRate <= targetRate) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const outLen = Math.max(1, Math.round(samples.length / ratio));
  const out = new Int16Array(outLen);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < outLen) {
    const nextOffsetBuffer = Math.min(samples.length, Math.round((offsetResult + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += samples[i];
      count++;
    }
    const avg = count > 0 ? accum / count : 0;
    const s = Math.max(-1, Math.min(1, avg));
    out[offsetResult] = s < 0 ? s * 0x8000 : s * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out;
}

function encodeWav16k(pcm: Int16Array): Blob {
  // Backend runs singleton Silero VAD (silero_vad.onnx) to trim silence/fan noise accurately.
  // Keep raw 16kHz mono PCM16 capped safely at 20s so quiet words are never clipped client-side.
  const maxSamples = 16000 * 20;
  const cleanPcm = pcm.length > maxSamples ? pcm.subarray(pcm.length - maxSamples) : pcm;
  const sampleRate = 16000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const dataSize = cleanPcm.length * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, (sampleRate * numChannels * bitsPerSample) / 8, true);
  view.setUint16(32, (numChannels * bitsPerSample) / 8, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  let pos = 44;
  for (let i = 0; i < cleanPcm.length; i++, pos += 2) {
    view.setInt16(pos, cleanPcm[i], true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

export interface LiveMicCapture {
  stop: () => Promise<Blob>;
  cancel: () => void;
}

export async function startLiveMicCapture(onLevel?: (rms: number) => void): Promise<LiveMicCapture> {
  if (micActive) throw new Error('Microphone capture already active');
  unlockAudioContext();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const ctx = ensureCtx();
  micStream = stream;
  micSampleRate = ctx.sampleRate;
  micChunks = [];
  micActive = true;

  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.65;
  const processor = ctx.createScriptProcessor(4096, 1, 1);

  micAnalyser = analyser;
  micData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

  processor.onaudioprocess = (ev) => {
    const ch = ev.inputBuffer.getChannelData(0);
    micChunks.push(new Float32Array(ch));
    if (onLevel) {
      let sum = 0;
      for (let i = 0; i < ch.length; i += 4) sum += ch[i] * ch[i];
      const rms = Math.sqrt(sum / Math.max(1, ch.length / 4));
      onLevel(Math.min(1, rms * 3.8));
    }
  };

  src.connect(analyser);
  analyser.connect(processor);
  const zeroGain = ctx.createGain();
  zeroGain.gain.value = 0;
  processor.connect(zeroGain);
  zeroGain.connect(ctx.destination);

  const cleanup = () => {
    micActive = false;
    try {
      processor.disconnect();
      analyser.disconnect();
      src.disconnect();
      zeroGain.disconnect();
    } catch {
      // ignore
    }
    stream.getTracks().forEach((t) => t.stop());
    if (micStream === stream) micStream = null;
    micAnalyser = null;
    micData = null;
  };

  return {
    stop: async () => {
      cleanup();
      let total = 0;
      for (const c of micChunks) total += c.length;
      const merged = new Float32Array(total);
      let off = 0;
      for (const c of micChunks) {
        merged.set(c, off);
        off += c.length;
      }
      micChunks = [];
      return encodeWav16k(downsampleTo16k(merged, micSampleRate));
    },
    cancel: () => {
      cleanup();
      micChunks = [];
    },
  };
}
