import { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Upload,
  Play,
  Square,
  Trash2,
  Check,
  Volume2,
  Sparkles,
  Blend,
  AudioLines,
  Info,
} from 'lucide-react';
import { useCockpitStore } from '../../store/cockpitStore';
import { api } from '../../lib/api';
import {
  audioLevel,
  playWavBlob,
  sampleAudioLevels,
  startLiveMicCapture,
  stopAllSpeech,
  unlockAudioContext,
  type LiveMicCapture,
} from '../../lib/audioEngine';
import { readThemePalette } from '../../lib/theme';
import type { CustomVoice, SttModelName } from '../../types/cockpit';

const PHONON_VOICES = [
  { id: 'phonon_default', label: 'Phonon Default', sub: 'Offline 24kHz' },
  { id: 'phonon_miles', label: 'Miles', sub: 'Male · Catalog' },
  { id: 'phonon_harper', label: 'Harper', sub: 'Female · Catalog' },
  { id: 'phonon_preston', label: 'Preston', sub: 'Male · Catalog' },
  { id: 'phonon_zoey', label: 'Zoey', sub: 'Female · Catalog' },
  { id: 'phonon_juniper', label: 'Juniper', sub: 'Female · Catalog' },
  { id: 'phonon_trevor', label: 'Trevor', sub: 'Male · Catalog' },
  { id: 'phonon_delia', label: 'Delia', sub: 'Female · Catalog' },
];

const PHONON_QUANTS: Array<{ id: 'q8_0' | 'q4_0' | 'q4k' | 'f32'; label: string }> = [
  { id: 'q8_0', label: 'Q8_0 Balanced (13ms)' },
  { id: 'q4_0', label: 'Q4_0 Turbo (14.1× RT)' },
  { id: 'q4k', label: 'Q4K Compact (15ms)' },
  { id: 'f32', label: 'FP32 Ref (14ms)' },
];

const POCKET_VOICES = ['alba', 'marius', 'javert', 'jean', 'fantine', 'cosette', 'eponine', 'azelma'];

const PERSIAN_VOICES = [
  { id: 'fa_amir', label: 'Amir', sub: 'Persian Male · 0-VRAM' },
  { id: 'fa_gyro', label: 'Gyro', sub: 'Persian Male · Crisp' },
  { id: 'fa_ganji', label: 'Ganji', sub: 'Persian Natural' },
];

const FALLBACK_KOKORO_VOICES = [
  'af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'af_sky', 'af_alloy', 'af_aoede', 'af_jessica', 'af_kore', 'af_nova', 'af_river',
  'am_adam', 'am_echo', 'am_eric', 'am_fenrir', 'am_liam', 'am_michael', 'am_onyx', 'am_puck', 'am_santa',
  'bf_alice', 'bf_emma', 'bf_isabella', 'bf_lily',
  'bm_daniel', 'bm_fable', 'bm_george', 'bm_lewis',
];

function groupLabel(id: string): string {
  if (id.startsWith('af_')) return 'US Female';
  if (id.startsWith('am_')) return 'US Male';
  if (id.startsWith('bf_')) return 'UK Female';
  if (id.startsWith('bm_')) return 'UK Male';
  return 'Other';
}

export function VoiceStudioPanel() {
  const voiceStatus = useCockpitStore((s) => s.voiceStatus);
  const setVoiceStatus = useCockpitStore((s) => s.setVoiceStatus);
  const kokoroVoices = useCockpitStore((s) => s.kokoroVoices);
  const customVoices = useCockpitStore((s) => s.customVoices);
  const setVoiceLists = useCockpitStore((s) => s.setVoiceLists);
  const selectedVoice = useCockpitStore((s) => s.selectedVoice);
  const setSelectedVoice = useCockpitStore((s) => s.setSelectedVoice);
  const voiceSpeed = useCockpitStore((s) => s.voiceSpeed);
  const setVoiceSpeed = useCockpitStore((s) => s.setVoiceSpeed);
  const voiceTemp = useCockpitStore((s) => s.voiceTemp);
  const setVoiceTemp = useCockpitStore((s) => s.setVoiceTemp);
  const voiceEngine = useCockpitStore((s) => s.voiceEngine);
  const setVoiceEngine = useCockpitStore((s) => s.setVoiceEngine);
  const voiceBlend = useCockpitStore((s) => s.voiceBlend);
  const setVoiceBlend = useCockpitStore((s) => s.setVoiceBlend);
  const phononQuant = useCockpitStore((s) => s.phononQuant);
  const setPhononQuant = useCockpitStore((s) => s.setPhononQuant);
  const sttModel = useCockpitStore((s) => s.sttModel);
  const setSttModel = useCockpitStore((s) => s.setSttModel);
  const lastSttMs = useCockpitStore((s) => s.lastSttMs);
  const lastTtsTtfaMs = useCockpitStore((s) => s.lastTtsTtfaMs);
  const setVoiceLatency = useCockpitStore((s) => s.setVoiceLatency);
  const pushToast = useCockpitStore((s) => s.pushToast);

  // Voice Cloner state
  const [cloneName, setCloneName] = useState('');
  const [cloneFile, setCloneFile] = useState<File | Blob | null>(null);
  const [cloneLabel, setCloneLabel] = useState<string | null>(null);
  const [cloning, setCloning] = useState(false);
  const [cloneRecActive, setCloneRecActive] = useState(false);
  const [cloneRecSecs, setCloneRecSecs] = useState(0);
  const cloneMicRef = useRef<LiveMicCapture | null>(null);
  const cloneTimerRef = useRef<number | null>(null);

  // TTS Audition Lab state
  const [voiceFilter, setVoiceFilter] = useState('');
  const [testText, setTestText] = useState(
    'Systems nominal. All neural routing channels are clear and running at zero megabytes of graphics memory.',
  );
  const [auditioning, setAuditioning] = useState(false);
  const [blendEnabled, setBlendEnabled] = useState(Boolean(voiceBlend));
  const [blendA, setBlendA] = useState('bm_george');
  const [blendB, setBlendB] = useState('am_onyx');
  const [blendRatio, setBlendRatio] = useState(0.65);

  // Mic & STT Lab state
  const [sttRecording, setSttRecording] = useState(false);
  const [sttBusy, setSttBusy] = useState(false);
  const [sttTranscript, setSttTranscript] = useState('');
  const [sttLatencyMs, setSttLatencyMs] = useState<number | null>(null);
  const sttMicRef = useRef<LiveMicCapture | null>(null);
  const vuCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const refreshVoiceRegistry = async () => {
    try {
      const [st, list] = await Promise.all([api.voiceStatus(), api.voiceVoices().catch(() => null)]);
      setVoiceStatus(st);
      if (list) {
        setVoiceLists(list.kokoro_voices ?? [], list.custom_voices ?? []);
      } else {
        setVoiceLists(st.voices ?? [], st.custom_voices ?? []);
      }
    } catch {
      // backend optional if starting
    }
  };

  useEffect(() => {
    void refreshVoiceRegistry();
    return () => {
      if (cloneTimerRef.current !== null) window.clearInterval(cloneTimerRef.current);
      cloneMicRef.current?.cancel();
      sttMicRef.current?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live 32-bar FFT VU canvas wired directly to shared audioEngine (0 FPS when hidden)
  useEffect(() => {
    const cv = vuCanvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;

    let rafId: number | null = null;
    let last = 0;

    const draw = (now: number) => {
      rafId = null;
      if (document.visibilityState !== 'visible') return;
      const dt = last > 0 ? Math.min(0.05, (now - last) / 1000) : 0.016;
      last = now;
      const lvl = sampleAudioLevels(dt);
      const pal = readThemePalette();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = cv.clientWidth || 320;
      const h = cv.clientHeight || 64;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = pal.bgWell;
      ctx.fillRect(0, 0, w, h);

      const bars = 32;
      const gap = 3;
      const bw = Math.max(2, (w - gap * (bars - 1) - 12) / bars);
      const useMic = lvl.activeMode === 'listening';
      const arr = useMic ? audioLevel.micFft : audioLevel.ttsFft;
      for (let i = 0; i < bars; i++) {
        const v = Math.max(0.04, arr[i] ?? 0);
        const bh = v * (h - 14);
        const x = 6 + i * (bw + gap);
        const y = h - 7 - bh;
        ctx.fillStyle = useMic ? pal.ok : v > 0.55 ? pal.accentHot : pal.accent;
        ctx.fillRect(x, y, bw, bh);
      }
      rafId = window.requestAnimationFrame(draw);
    };
    rafId = window.requestAnimationFrame(draw);

    const onVis = () => {
      if (document.visibilityState === 'visible' && rafId === null) rafId = window.requestAnimationFrame(draw);
      else if (document.visibilityState !== 'visible' && rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  const allKokoro = kokoroVoices.length > 0 ? kokoroVoices : voiceStatus?.voices?.length ? voiceStatus.voices : FALLBACK_KOKORO_VOICES;
  const filteredKokoro = allKokoro.filter((v) => !voiceFilter.trim() || v.toLowerCase().includes(voiceFilter.toLowerCase()));

  const buildBlendString = () => {
    if (!blendEnabled) return null;
    const r = Math.max(0.1, Math.min(0.9, blendRatio));
    return `${blendA}:${r.toFixed(2)}+${blendB}:${(1 - r).toFixed(2)}`;
  };

  const handleAudition = async (overrideVoice?: string, overrideEngine?: 'auto' | 'instant' | 'phonon' | 'piper' | 'kokoro' | 'pocket' | 'clone') => {
    if (!testText.trim()) return;
    unlockAudioContext();
    stopAllSpeech();
    setAuditioning(true);
    const t0 = performance.now();
    try {
      const blend = overrideVoice ? null : buildBlendString();
      const useVoice = overrideVoice ?? selectedVoice;
      const useEngine =
        overrideEngine ??
        (blend
          ? 'kokoro'
          : useVoice === 'fa_amir' || useVoice === 'fa_gyro' || useVoice === 'fa_ganji'
            ? 'piper_fa'
            : useVoice.startsWith('phonon_')
              ? 'phonon'
              : POCKET_VOICES.includes(useVoice)
                ? 'pocket'
                : customVoices.some((c) => c.id === useVoice)
                  ? 'clone'
                  : useVoice.startsWith('instant_')
                    ? 'instant'
                    : /^[a-z]{2}_/.test(useVoice)
                      ? 'kokoro'
                      : voiceEngine);
      if (!overrideVoice && !blend && useEngine !== voiceEngine) {
        setVoiceEngine(useEngine);
      }
      const res = await api.voiceSpeakWithMeta({
        text: testText.trim().slice(0, 1200),
        voice: useVoice,
        speed: voiceSpeed,
        engine: useEngine,
        blend,
        phonon_quant: phononQuant,
        temperature: voiceTemp,
      });
      setVoiceLatency({ ttsTtfaMs: res.elapsedMs ?? Math.round(performance.now() - t0) });
      await playWavBlob(res.blob);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Audition synthesis failed');
    } finally {
      setAuditioning(false);
    }
  };

  const handleCloneRecToggle = async () => {
    if (cloneRecActive && cloneMicRef.current) {
      if (cloneTimerRef.current !== null) {
        window.clearInterval(cloneTimerRef.current);
        cloneTimerRef.current = null;
      }
      setCloneRecActive(false);
      const blob = await cloneMicRef.current.stop();
      cloneMicRef.current = null;
      setCloneFile(blob);
      setCloneLabel(`Mic sample (${cloneRecSecs}s WAV)`);
      return;
    }
    try {
      cloneMicRef.current = await startLiveMicCapture();
      setCloneRecSecs(0);
      setCloneRecActive(true);
      cloneTimerRef.current = window.setInterval(() => {
        setCloneRecSecs((s) => {
          if (s + 1 >= 15) {
            void handleCloneRecToggle();
          }
          return s + 1;
        });
      }, 1000);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Microphone access denied');
    }
  };

  const handleCloneSubmit = async () => {
    if (!cloneFile || !cloneName.trim()) return;
    setCloning(true);
    try {
      const res = await api.voiceClone(cloneFile, cloneName.trim(), `${cloneName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')}.wav`);
      if (res.ok) {
        pushToast('ok', res.message ?? `Cloned voice “${cloneName.trim()}”`);
        setCloneName('');
        setCloneFile(null);
        setCloneLabel(null);
        await refreshVoiceRegistry();
      } else {
        pushToast('warn', res.error ?? res.message ?? 'Clone failed');
      }
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Clone request failed');
    } finally {
      setCloning(false);
    }
  };

  const handleDeleteVoice = async (v: CustomVoice) => {
    try {
      const res = await api.voiceDelete(v.id);
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? `Removed ${v.name}`);
      if (selectedVoice === v.id) {
        setSelectedVoice('af_heart');
        setVoiceEngine('kokoro');
      }
      await refreshVoiceRegistry();
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleSttToggle = async () => {
    if (sttRecording && sttMicRef.current) {
      setSttRecording(false);
      setSttBusy(true);
      try {
        const wav = await sttMicRef.current.stop();
        sttMicRef.current = null;
        const res = await api.voiceTranscribe(wav, sttModel);
        if (res.ok) {
          setSttTranscript(res.text || '(silence detected)');
          setSttLatencyMs(res.elapsed_ms ?? null);
          if (typeof res.elapsed_ms === 'number') setVoiceLatency({ sttMs: Math.round(res.elapsed_ms) });
          pushToast('ok', `Transcribed in ${res.elapsed_ms ?? '?'} ms`);
        } else {
          pushToast('warn', res.error ?? 'STT returned no text');
        }
      } catch (err) {
        pushToast('err', err instanceof Error ? err.message : 'STT failed');
      } finally {
        setSttBusy(false);
      }
      return;
    }
    try {
      sttMicRef.current = await startLiveMicCapture();
      setSttRecording(true);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Microphone access denied');
    }
  };

  return (
    <div className="space-y-4">
      {/* Compact Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center gap-2.5">
          <AudioLines className="w-4 h-4" style={{ color: 'var(--signal-accent)' }} />
          <div>
            <h1 className="font-display font-bold text-[15px] tracking-[0.08em] uppercase" style={{ color: 'var(--ink-primary)' }}>
              Voice Studio
            </h1>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              Silero VAD + Telegram TinyASR (142ms) · Kokoro-82M FP32 (MOS 4.7, 5.1× RT) · Pocket-TTS · OpenVoice V2 (0-VRAM)
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="px-2 py-1 rounded-[4px] border font-mono-tech tnum text-[10.5px]"
            style={{
              borderColor: 'color-mix(in srgb, var(--signal-ok) 45%, transparent)',
              backgroundColor: 'var(--signal-ok-dim)',
              color: 'var(--signal-ok)',
            }}
          >
            0 MiB VRAM{voiceStatus?.warmed ? ' · WARMED' : ' · CPU'}
          </span>
          <span className="px-2 py-1 rounded-[4px] border font-mono-tech tnum text-[10.5px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-secondary)' }}>
            STT: {lastSttMs != null ? `${lastSttMs}ms` : '—'} · TTS TTFA: {lastTtsTtfaMs != null ? `${lastTtsTtfaMs}ms` : '—'}
          </span>
          <span className="px-2 py-1 rounded-[4px] border font-mono-tech text-[10.5px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-secondary)' }}>
            {blendEnabled ? `${blendA}+${blendB}` : selectedVoice}
          </span>
        </div>
      </div>

      {/* Main 3-Panel Studio Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* 1. VOICE CLONER (4 cols) */}
        <section className="xl:col-span-4 surface-panel rounded-[6px] p-4 space-y-3.5 flex flex-col">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4" style={{ color: 'var(--signal-accent)' }} />
              <h2 className="font-display font-bold text-[12.5px] tracking-wide uppercase" style={{ color: 'var(--ink-primary)' }}>
                Voice Cloner
              </h2>
            </div>
            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--ink-muted)' }}>
              {voiceStatus?.clone_engine ?? 'pocket-tts'}
            </span>
          </div>

          {voiceStatus?.clone_requires_hf_token && (
            <div
              className="rounded-[4px] border px-2.5 py-2 flex items-start gap-2 text-[11px] leading-snug"
              style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-well)', color: 'var(--ink-secondary)' }}
            >
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--signal-warn)' }} />
              <span>
                Saving reference WAVs works now with acoustic-matched Kokoro blend previews. Set <code className="font-mono-tech">HF_TOKEN</code> after accepting <code className="font-mono-tech">kyutai/pocket-tts</code> terms to unlock neural zero-shot synthesis.
              </span>
            </div>
          )}

          <div className="space-y-2.5">
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Voice Name
              </label>
              <input
                type="text"
                value={cloneName}
                onChange={(e) => setCloneName(e.target.value)}
                placeholder="e.g. Owl Prime"
                className="cockpit-input w-full"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="cockpit-btn py-2 cursor-pointer">
                <Upload className="w-3.5 h-3.5" style={{ color: 'var(--ink-secondary)' }} />
                <span>Upload Audio</span>
                <input
                  type="file"
                  accept="audio/*"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      setCloneFile(f);
                      setCloneLabel(f.name);
                    }
                    e.target.value = '';
                  }}
                />
              </label>

              <button
                type="button"
                onClick={() => void handleCloneRecToggle()}
                className={cloneRecActive ? 'cockpit-btn cockpit-btn-danger py-2' : 'cockpit-btn py-2'}
              >
                {cloneRecActive ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                <span>{cloneRecActive ? `Stop (${cloneRecSecs}s/15s)` : 'Record 5–15s'}</span>
              </button>
            </div>

            {cloneLabel && (
              <div className="font-mono-tech text-[10.5px] px-2.5 py-1.5 rounded-[4px] border truncate" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-well)', color: 'var(--ink-secondary)' }}>
                Sample: {cloneLabel}
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleCloneSubmit()}
              disabled={!cloneFile || !cloneName.trim() || cloning}
              className="cockpit-btn cockpit-btn-primary w-full py-2"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{cloning ? 'Cloning…' : 'Clone Voice (0-VRAM)'}</span>
            </button>
          </div>

          <div className="pt-2 border-t flex-1 space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="text-[10.5px] font-mono-tech uppercase" style={{ color: 'var(--ink-muted)' }}>
              Saved Custom Voices ({customVoices.length})
            </div>
            {customVoices.length === 0 ? (
              <div className="text-[11.5px] py-4 text-center" style={{ color: 'var(--ink-muted)' }}>
                No custom voices yet. Record or upload a clean 5–15s clip.
              </div>
            ) : (
              <div className="space-y-1.5 max-h-[210px] overflow-y-auto">
                {customVoices.map((cv) => {
                  const isActive = selectedVoice === cv.id && !blendEnabled;
                  return (
                    <div
                      key={cv.id}
                      className="rounded-[4px] border px-2.5 py-2 flex items-center justify-between gap-2"
                      style={{
                        borderColor: isActive ? 'var(--border-strong)' : 'var(--border-subtle)',
                        backgroundColor: isActive ? 'var(--bg-active)' : 'var(--bg-well)',
                      }}
                    >
                      <div className="min-w-0">
                        <div className="text-[12px] font-medium truncate" style={{ color: 'var(--ink-primary)' }}>
                          {cv.name}
                        </div>
                        <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {cv.engine} {cv.duration_s ? `· ${cv.duration_s.toFixed(1)}s` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          className="cockpit-btn py-1 px-1.5"
                          onClick={() => void handleAudition(cv.id, 'clone')}
                          title="Preview voice"
                        >
                          <Play className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          className="cockpit-btn py-1 px-2 text-[10px]"
                          onClick={() => {
                            setBlendEnabled(false);
                            setVoiceBlend(null);
                            setSelectedVoice(cv.id);
                            setVoiceEngine('clone');
                            pushToast('ok', `Set ${cv.name} as ONE-EYE voice`);
                          }}
                          style={isActive ? { color: 'var(--signal-accent)', borderColor: 'var(--border-strong)' } : undefined}
                        >
                          {isActive ? <Check className="w-3 h-3" /> : 'Use'}
                        </button>
                        <button
                          type="button"
                          className="cockpit-btn py-1 px-1.5"
                          onClick={() => void handleDeleteVoice(cv)}
                          title="Delete custom voice"
                        >
                          <Trash2 className="w-3 h-3" style={{ color: 'var(--signal-err)' }} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* 2. TTS AUDITION LAB & 2-VOICE BLENDER (5 cols) */}
        <section className="xl:col-span-5 surface-panel rounded-[6px] p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Volume2 className="w-4 h-4" style={{ color: 'var(--signal-accent)' }} />
              <h2 className="font-display font-bold text-[12.5px] tracking-wide uppercase" style={{ color: 'var(--ink-primary)' }}>
                TTS Audition Lab
              </h2>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setBlendEnabled(false);
                  setVoiceBlend(null);
                  setSelectedVoice('af_heart');
                  setVoiceEngine('kokoro');
                }}
                className="cockpit-btn py-1 px-2 text-[10.5px] font-mono-tech"
                style={voiceEngine === 'kokoro' && !blendEnabled ? { borderColor: 'var(--signal-ok)', color: 'var(--signal-ok)', backgroundColor: 'var(--signal-ok-dim)' } : undefined}
              >
                <span>Kokoro FP32</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = !blendEnabled;
                  setBlendEnabled(next);
                  setVoiceBlend(next ? `${blendA}:${blendRatio.toFixed(2)}+${blendB}:${(1 - blendRatio).toFixed(2)}` : null);
                  setVoiceEngine('kokoro');
                }}
                className="cockpit-btn py-1 px-2 text-[10.5px] font-mono-tech"
                style={blendEnabled ? { borderColor: 'var(--border-strong)', color: 'var(--signal-accent)', backgroundColor: 'var(--signal-accent-dim)' } : undefined}
              >
                <Blend className="w-3 h-3" />
                <span>Blend {blendEnabled ? 'ON' : 'OFF'}</span>
              </button>
            </div>
          </div>

          {/* Tier 1: Kokoro-82M FP32 Expressive Default (MOS 4.7, 5.1x RT, 0-VRAM, native speed) */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="text-[10px] font-mono-tech uppercase" style={{ color: 'var(--signal-ok)' }}>
                Default · Kokoro-82M FP32 (Expressive Human · 5.1× RT · 54 voices)
              </div>
            </div>
            <div className="flex flex-wrap gap-1">
              {['af_heart', 'af_bella', 'af_sky', 'bf_emma', 'am_michael', 'bm_george', 'am_fenrir', 'am_adam'].map((kv) => {
                const active = selectedVoice === kv && !blendEnabled;
                return (
                  <button
                    key={kv}
                    type="button"
                    onClick={() => {
                      setBlendEnabled(false);
                      setVoiceBlend(null);
                      setSelectedVoice(kv);
                      setVoiceEngine('kokoro');
                    }}
                    className="cockpit-btn py-0.5 px-2 text-[10px] font-mono-tech"
                    style={active ? { borderColor: 'var(--signal-ok)', color: 'var(--signal-ok)', backgroundColor: 'var(--signal-ok-dim)' } : undefined}
                  >
                    {kv === 'af_heart' ? 'af_heart ★' : kv}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tier 2: Pocket-TTS 8 Offline Streaming Voices (~64ms TTFA, end-to-end neural ? prosody) */}
          <div className="space-y-1">
            <div className="text-[10px] font-mono-tech uppercase" style={{ color: 'var(--ink-muted)' }}>
              Natural Prosody &amp; Questions · Pocket-TTS 4.0.1 (End-to-End Neural · Trimmed Pauses)
            </div>
            <div className="flex flex-wrap gap-1">
              {POCKET_VOICES.map((pk) => {
                const active = selectedVoice === pk && !blendEnabled;
                return (
                  <button
                    key={pk}
                    type="button"
                    onClick={() => {
                      setBlendEnabled(false);
                      setVoiceBlend(null);
                      setSelectedVoice(pk);
                      setVoiceEngine('pocket');
                    }}
                    className="cockpit-btn py-0.5 px-2 text-[10px] font-mono-tech"
                    style={active ? { borderColor: 'var(--border-strong)', color: 'var(--signal-accent)', backgroundColor: 'var(--signal-accent-dim)' } : undefined}
                  >
                    {pk === 'marius' || pk === 'alba' ? `${pk} ★` : pk}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tier 2B: Persian 0-VRAM Piper ONNX Voices (auto-routed on Persian chat replies too!) */}
          <div className="space-y-1">
            <div className="text-[10px] font-mono-tech uppercase" style={{ color: 'var(--signal-accent)' }}>
              Persian TTS (0-VRAM Piper ONNX · Auto-detects Persian replies)
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {PERSIAN_VOICES.map((fv) => {
                const active = selectedVoice === fv.id && !blendEnabled;
                return (
                  <button
                    key={fv.id}
                    type="button"
                    onClick={() => {
                      setBlendEnabled(false);
                      setVoiceBlend(null);
                      setSelectedVoice(fv.id);
                      setVoiceEngine('piper_fa');
                      if (!/[\u0600-\u06FF]/.test(testText)) {
                        setTestText('سلام! سیستم وان آی آماده است. چطور می‌توانم امروز کمکتان کنم؟');
                      }
                    }}
                    className="rounded-[4px] border px-2 py-1 text-left transition-colors cursor-pointer"
                    style={{
                      borderColor: active ? 'var(--border-strong)' : 'var(--border-subtle)',
                      backgroundColor: active ? 'var(--signal-accent-dim)' : 'var(--bg-well)',
                    }}
                  >
                    <div className="font-mono-tech text-[10.5px] truncate font-medium" style={{ color: active ? 'var(--signal-accent)' : 'var(--ink-primary)' }}>
                      {fv.label}
                    </div>
                    <div className="text-[9px] font-mono-tech truncate" style={{ color: 'var(--ink-muted)' }}>{fv.sub}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tier 3: Optional Turbo Low-Latency Phonon-31M (demoted from default) */}
          <details className="surface-well rounded-[4px] border px-2.5 py-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <summary className="cursor-pointer text-[10px] font-mono-tech uppercase flex items-center justify-between" style={{ color: 'var(--ink-muted)' }}>
              <span>Optional Turbo · Phonon-31M (13ms TTFA · flatter tone)</span>
              <select
                value={phononQuant}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setPhononQuant(e.target.value as 'q8_0' | 'q4_0' | 'q4k' | 'f32')}
                className="cockpit-input py-0 px-1 text-[9.5px] font-mono-tech"
                title="Select Phonon-31M quantization model"
              >
                {PHONON_QUANTS.map((q) => (
                  <option key={q.id} value={q.id}>{q.label}</option>
                ))}
              </select>
            </summary>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-2">
              {PHONON_VOICES.map((pv) => {
                const active = selectedVoice === pv.id && !blendEnabled;
                return (
                  <button
                    key={pv.id}
                    type="button"
                    onClick={() => {
                      setBlendEnabled(false);
                      setVoiceBlend(null);
                      setSelectedVoice(pv.id);
                      setVoiceEngine('phonon');
                    }}
                    className="rounded-[4px] border px-2 py-1 text-left transition-colors cursor-pointer"
                    style={{
                      borderColor: active ? 'var(--border-strong)' : 'var(--border-subtle)',
                      backgroundColor: active ? 'var(--signal-accent-dim)' : 'var(--bg-surface)',
                    }}
                  >
                    <div className="font-mono-tech text-[10px] truncate font-medium" style={{ color: active ? 'var(--signal-accent)' : 'var(--ink-primary)' }}>
                      {pv.label}
                    </div>
                    <div className="text-[9px] font-mono-tech truncate" style={{ color: 'var(--ink-muted)' }}>{pv.sub}</div>
                  </button>
                );
              })}
            </div>
          </details>

          {blendEnabled ? (
            <div className="surface-well rounded-[4px] p-3 space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-mono-tech mb-1" style={{ color: 'var(--ink-muted)' }}>
                    Voice A ({Math.round(blendRatio * 100)}%)
                  </label>
                  <select
                    value={blendA}
                    onChange={(e) => {
                      setBlendA(e.target.value);
                      setVoiceBlend(`${e.target.value}:${blendRatio.toFixed(2)}+${blendB}:${(1 - blendRatio).toFixed(2)}`);
                    }}
                    className="cockpit-input w-full text-[11.5px] font-mono-tech"
                  >
                    {allKokoro.map((v) => <option key={v} value={v}>{v}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-mono-tech mb-1" style={{ color: 'var(--ink-muted)' }}>
                    Voice B ({Math.round((1 - blendRatio) * 100)}%)
                  </label>
                  <select
                    value={blendB}
                    onChange={(e) => {
                      setBlendB(e.target.value);
                      setVoiceBlend(`${blendA}:${blendRatio.toFixed(2)}+${e.target.value}:${(1 - blendRatio).toFixed(2)}`);
                    }}
                    className="cockpit-input w-full text-[11.5px] font-mono-tech"
                  >
                    {allKokoro.map((v) => <option key={v} value={v}>{v}</option>)}
                  </select>
                </div>
              </div>
              <input
                type="range"
                min={0.1}
                max={0.9}
                step={0.05}
                value={blendRatio}
                onChange={(e) => {
                  const r = parseFloat(e.target.value);
                  setBlendRatio(r);
                  setVoiceBlend(`${blendA}:${r.toFixed(2)}+${blendB}:${(1 - r).toFixed(2)}`);
                }}
                className="oneeye-slider w-full"
              />
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={voiceFilter}
                  onChange={(e) => setVoiceFilter(e.target.value)}
                  placeholder={`Filter ${allKokoro.length} Kokoro voices…`}
                  className="cockpit-input flex-1 text-[11.5px]"
                />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-[154px] overflow-y-auto pr-0.5">
                {filteredKokoro.map((v) => {
                  const active = selectedVoice === v && !blendEnabled;
                  return (
                    <button
                      key={v}
                      type="button"
                      onClick={() => {
                        setSelectedVoice(v);
                        setVoiceBlend(null);
                        setVoiceEngine('kokoro');
                      }}
                      className="rounded-[4px] border px-2 py-1.5 text-left transition-colors cursor-pointer"
                      style={{
                        borderColor: active ? 'var(--border-strong)' : 'var(--border-subtle)',
                        backgroundColor: active ? 'var(--signal-accent-dim)' : 'var(--bg-well)',
                      }}
                    >
                      <div className="font-mono-tech text-[11px] truncate" style={{ color: active ? 'var(--signal-accent)' : 'var(--ink-primary)' }}>
                        {v}
                      </div>
                      <div className="text-[9.5px]" style={{ color: 'var(--ink-muted)' }}>{groupLabel(v)}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span style={{ color: 'var(--ink-secondary)' }}>Speed</span>
                <span className="font-mono-tech tnum" style={{ color: 'var(--ink-primary)' }}>{voiceSpeed.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                min={0.7}
                max={1.5}
                step={0.05}
                value={voiceSpeed}
                onChange={(e) => setVoiceSpeed(parseFloat(e.target.value))}
                className="oneeye-slider w-full"
              />
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span style={{ color: 'var(--ink-secondary)' }}>Tone / Expressiveness</span>
                <span className="font-mono-tech tnum" style={{ color: 'var(--ink-primary)' }}>{voiceTemp.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.3}
                max={0.95}
                step={0.05}
                value={voiceTemp}
                onChange={(e) => setVoiceTemp(parseFloat(e.target.value))}
                className="oneeye-slider w-full"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="cockpit-btn py-1 px-2 text-[10px] font-mono-tech"
              onClick={() => setTestText('Wait, are you sure about that? Should I launch Swift Qwen 4 right now, or hold off?')}
              title="Load question-intonation test script"
            >
              Test ? Prosody
            </button>
            <button
              type="button"
              className="cockpit-btn py-1 px-2 text-[10px] font-mono-tech"
              onClick={() => {
                setBlendEnabled(false);
                setVoiceBlend(null);
                setSelectedVoice('fa_amir');
                setVoiceEngine('piper_fa');
                setTestText('سلام! سیستم وان آی آماده است. چطور می‌توانم امروز کمکتان کنم؟');
              }}
              title="Load Persian TTS script"
            >
              Test Persian
            </button>
          </div>

          <textarea
            rows={3}
            value={testText}
            onChange={(e) => setTestText(e.target.value)}
            dir={/[\u0600-\u06FF]/.test(testText) ? 'rtl' : 'ltr'}
            className="cockpit-input w-full resize-none text-[12px]"
            placeholder="Enter script to audition…"
          />

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleAudition()}
              disabled={auditioning || !testText.trim()}
              className="cockpit-btn cockpit-btn-primary flex-1 py-2"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{auditioning ? 'Speaking…' : blendEnabled ? 'Audition Blend' : `Audition ${selectedVoice}`}</span>
            </button>
            <button type="button" className="cockpit-btn py-2 px-3" onClick={stopAllSpeech} title="Stop playback">
              <Square className="w-3.5 h-3.5" />
            </button>
          </div>
        </section>

        {/* 3. MIC & STT LAB (3 cols) */}
        <section className="xl:col-span-3 surface-panel rounded-[6px] p-4 space-y-3.5 flex flex-col">
          <div className="flex items-center gap-2">
            <Mic className="w-4 h-4" style={{ color: 'var(--signal-accent)' }} />
            <h2 className="font-display font-bold text-[12.5px] tracking-wide uppercase" style={{ color: 'var(--ink-primary)' }}>
              Mic &amp; STT Lab
            </h2>
          </div>

          <div>
            <label className="block text-[11px] mb-1.5" style={{ color: 'var(--ink-secondary)' }}>
              0-VRAM CPU STT Model (Telegram TinyASR Default)
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { id: 'tinyasr', label: 'TinyASR EN · TG (~145ms)' },
                  { id: 'tinyasr-fa', label: 'TinyASR Persian · TG (~95ms)' },
                  { id: 'moonshine', label: 'moonshine EN (~140ms)' },
                  { id: 'tiny.en', label: 'tiny.en (~467ms)' },
                  { id: 'base.en', label: 'base.en (~940ms)' },
                  { id: 'small.en', label: 'small.en (HQ)' },
                ] as Array<{ id: SttModelName; label: string }>
              ).map((m, idx) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setSttModel(m.id)}
                  className={`cockpit-btn py-1.5 font-mono-tech text-[10px] ${idx <= 1 ? 'col-span-2' : ''}`}
                  style={
                    sttModel === m.id
                      ? m.id === 'tinyasr' || m.id === 'tinyasr-fa'
                        ? { borderColor: 'var(--signal-ok)', color: 'var(--signal-ok)', backgroundColor: 'var(--signal-ok-dim)' }
                        : { borderColor: 'var(--border-strong)', color: 'var(--signal-accent)', backgroundColor: 'var(--signal-accent-dim)' }
                      : undefined
                  }
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div className="mt-1.5 text-[10px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
              Telegram&apos;s open-source release (<code className="font-mono-tech">TelegramMessenger/TinyASR</code>) is STT (21–23× RT); Phonon-31M remains the fastest 0-VRAM studio TTS.
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10px] font-mono-tech" style={{ color: 'var(--ink-muted)' }}>
              <span>Live FFT Spectrum</span>
              <span>{sttRecording ? 'MIC' : 'OUTPUT'}</span>
            </div>
            <canvas
              ref={vuCanvasRef}
              className="w-full h-[68px] rounded-[4px] border block"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          </div>

          <button
            type="button"
            onClick={() => void handleSttToggle()}
            disabled={sttBusy}
            className={sttRecording ? 'cockpit-btn cockpit-btn-danger w-full py-2' : 'cockpit-btn cockpit-btn-primary w-full py-2'}
          >
            {sttRecording ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
            <span>{sttRecording ? 'Stop & Transcribe' : sttBusy ? 'Transcribing…' : 'Record STT Test'}</span>
          </button>

          <div className="surface-well rounded-[4px] p-3 flex-1 flex flex-col justify-between gap-2 min-h-[120px]">
            <div className="text-[12px] leading-relaxed whitespace-pre-wrap" style={{ color: sttTranscript ? 'var(--ink-primary)' : 'var(--ink-muted)' }}>
              {sttTranscript || 'Record a short phrase to measure local CPU STT latency.'}
            </div>
            <div className="flex items-center justify-between text-[10px] font-mono-tech tnum border-t pt-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <span style={{ color: 'var(--ink-muted)' }}>{sttModel}</span>
              <span style={{ color: sttLatencyMs != null ? 'var(--signal-ok)' : 'var(--ink-muted)' }}>
                {sttLatencyMs != null ? `${sttLatencyMs} ms` : '— ms'}
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
