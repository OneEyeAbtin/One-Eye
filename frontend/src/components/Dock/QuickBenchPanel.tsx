import { useEffect, useRef, useState } from 'react';
import {
  Play,
  Square,
  Zap,
  Globe,
  ChevronDown,
  ChevronRight,
  HardDrive,
  ExternalLink,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useCockpitStore } from '../../store/cockpitStore';
import { api, streamChat } from '../../lib/api';
import { fmtNum } from '../../lib/format';
import { startWavMicRecorder, type MicRecorderHandle } from '../../lib/wavRecorder';
import { StreamWaveform } from '../TelemetryDeck/StreamWaveform';
import type { TwoShotBenchResponse, VoiceStatus, WebSearchResult } from '../../types/cockpit';

export function QuickBenchPanel() {
  const snapshot = useCockpitStore((s) => s.snapshot);
  const triggerReactorFx = useCockpitStore((s) => s.triggerReactorFx);
  const pendingChatQuery = useCockpitStore((s) => s.pendingChatQuery);
  const setPendingChatQuery = useCockpitStore((s) => s.setPendingChatQuery);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const [prompt, setPrompt] = useState('Write a concise 4-line Python LRU cache note covering thread safety and eviction.');
  const [maxTokens, setMaxTokens] = useState(384);
  const [temperature, setTemperature] = useState(0.6);
  const [webSearchEnabled, setWebSearchEnabled] = useState(false);

  const [streaming, setStreaming] = useState(false);
  const [searchStatus, setSearchStatus] = useState<string | null>(null);
  const [sources, setSources] = useState<WebSearchResult[]>([]);
  const [showSources, setShowSources] = useState(true);
  const [thinkingText, setThinkingText] = useState('');
  const [showThink, setShowThink] = useState(false);
  const [answerText, setAnswerText] = useState('');
  const [streamMetrics, setStreamMetrics] = useState<{
    ttft_s?: number;
    pp_tps?: number;
    tg_tps?: number;
    completion_tokens?: number;
    elapsed_s?: number;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [benchRunning, setBenchRunning] = useState(false);
  const [benchResult, setBenchResult] = useState<TwoShotBenchResponse | null>(null);

  // 0-VRAM CPU Voice Sidecar (llama-voice.cpp v0.7.3 on :18208)
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus | null>(null);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState('af_heart');
  const micRef = useRef<MicRecorderHandle | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    api.voiceStatus().then((st) => {
      setVoiceStatus(st);
      if (st.voices.length > 0 && !st.voices.includes(selectedVoice)) {
        setSelectedVoice(st.voices[0]);
      }
    }).catch(() => {});
  }, []);

  const handleToggleVoiceSidecar = async () => {
    setVoiceBusy(true);
    try {
      const res = voiceStatus?.running ? await api.voiceStop() : await api.voiceStart('kokoro', 4);
      setVoiceStatus(res.status);
      if (res.status.voices.length > 0 && !res.status.voices.includes(selectedVoice)) {
        setSelectedVoice(res.status.voices[0]);
      }
      pushToast(res.ok ? 'ok' : 'warn', res.message);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Voice sidecar toggle failed');
    } finally {
      setVoiceBusy(false);
    }
  };

  const handleMicToggle = async () => {
    if (recording && micRef.current) {
      setRecording(false);
      setVoiceBusy(true);
      try {
        const wav = await micRef.current.stop();
        micRef.current = null;
        const res = await api.voiceTranscribe(wav);
        if (res.ok && res.text) {
          setPrompt((prev) => (prev.trim() ? `${prev.trim()} ${res.text}` : res.text));
          pushToast('ok', `STT transcribed in ${res.elapsed_ms ?? '?'} ms (0 VRAM)`);
        } else {
          pushToast('warn', res.error || 'No speech detected');
        }
      } catch (err) {
        pushToast('err', err instanceof Error ? err.message : 'STT transcription failed');
      } finally {
        setVoiceBusy(false);
      }
      return;
    }
    try {
      micRef.current = await startWavMicRecorder();
      setRecording(true);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Microphone access denied');
    }
  };

  const speakText = async (txt: string) => {
    const clean = txt.replace(/```[\s\S]*?```/g, ' code block. ').replace(/[*_`#>-]/g, ' ').trim();
    if (!clean) return;
    setSpeaking(true);
    try {
      const wavBlob = await api.voiceSpeak({ text: clean.slice(0, 1600), voice: selectedVoice, speed: 1.05 });
      const url = URL.createObjectURL(wavBlob);
      if (audioRef.current) {
        audioRef.current.pause();
      }
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => {
        URL.revokeObjectURL(url);
        setSpeaking(false);
      };
      audio.onerror = () => {
        URL.revokeObjectURL(url);
        setSpeaking(false);
      };
      await audio.play();
    } catch (err) {
      setSpeaking(false);
      pushToast('err', err instanceof Error ? err.message : 'TTS playback failed');
    }
  };

  // Accept handoff query from Web Search tab
  useEffect(() => {
    if (pendingChatQuery) {
      setPrompt(pendingChatQuery);
      setWebSearchEnabled(true);
      setPendingChatQuery(null);
    }
  }, [pendingChatQuery, setPendingChatQuery]);

  const engineReady =
    snapshot?.engine.state === 'ready' ||
    snapshot?.engine.state === 'streaming' ||
    snapshot?.engine.state === 'external';

  const handleStream = async () => {
    if (!prompt.trim()) return;
    setStreaming(true);
    setSearchStatus(null);
    setSources([]);
    setThinkingText('');
    setAnswerText('');
    setStreamMetrics(null);
    triggerReactorFx('stream');

    const ac = new AbortController();
    abortRef.current = ac;

    let finalAnswer = '';
    try {
      await streamChat(
        {
          messages: [{ role: 'user', content: prompt }],
          max_tokens: maxTokens,
          temperature,
          model: snapshot?.engine.model_id ?? undefined,
          port: snapshot?.engine.port ?? 8080,
          web_search: webSearchEnabled,
          web_max_results: 5,
        },
        (evt) => {
          if (evt.type === 'search_status') {
            if (evt.state === 'searching') {
              setSearchStatus(`Searching live web for “${evt.query ?? prompt}”…`);
            } else if (evt.state === 'done') {
              setSearchStatus(null);
            } else if (evt.state === 'empty') {
              setSearchStatus('No web hits found — answering from model weights.');
            } else if (evt.state === 'error') {
              setSearchStatus(`Search error: ${evt.error ?? 'unavailable'}`);
            }
          } else if (evt.type === 'sources' && Array.isArray(evt.results)) {
            setSources(evt.results);
            setShowSources(true);
          } else if (evt.type === 'thinking') {
            setThinkingText((prev) => prev + (evt.text ?? evt.content ?? ''));
          } else if (evt.type === 'delta') {
            const chunk = evt.text ?? evt.content ?? '';
            finalAnswer += chunk;
            setAnswerText((prev) => prev + chunk);
          } else if (evt.type === 'live_tps') {
            setStreamMetrics((prev) => ({
              ...prev,
              tg_tps: evt.tg_tps,
              completion_tokens: evt.tokens ?? prev?.completion_tokens,
            }));
          } else if (evt.type === 'metrics') {
            setStreamMetrics({
              ttft_s: evt.ttft_s,
              pp_tps: evt.pp_tps,
              tg_tps: evt.tg_tps,
              completion_tokens: evt.completion_tokens,
              elapsed_s: evt.elapsed_s,
            });
          } else if (evt.type === 'error') {
            pushToast('err', evt.message ?? evt.error ?? 'Stream error');
          }
        },
        ac.signal,
      );
      if (autoSpeak && finalAnswer.trim()) {
        void speakText(finalAnswer);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        pushToast('err', err instanceof Error ? err.message : 'Streaming request failed');
      }
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  };

  const handleTwoShot = async () => {
    setBenchRunning(true);
    triggerReactorFx('stream');
    try {
      const res = await api.twoShotBench({
        max_tokens: 128,
        model: snapshot?.engine.model_id ?? undefined,
        port: snapshot?.engine.port ?? 8080,
      });
      setBenchResult(res);
      pushToast(res.ok ? 'ok' : 'warn', res.ok ? '2-shot warm cache benchmark completed' : (res.error ?? 'Benchmark returned errors'));
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '2-shot benchmark failed');
    } finally {
      setBenchRunning(false);
    }
  };

  const host = snapshot?.host;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[1.3fr_1fr] gap-4">
      {/* Left: Real Live Streaming Chat Probe + Grounded Web Search */}
      <div className="space-y-3 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Zap className="w-3.5 h-3.5" style={{ color: 'var(--signal-accent)' }} />
            <span className="font-display font-bold text-[12px] tracking-wide uppercase" style={{ color: 'var(--ink-primary)' }}>
              Live SSE Stream &amp; Grounded Chat (:8080)
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleToggleVoiceSidecar()}
              disabled={voiceBusy || !voiceStatus?.installed}
              className="cockpit-btn py-1 px-2 text-[10.5px] font-mono-tech"
              style={
                voiceStatus?.ready
                  ? {
                      borderColor: 'var(--signal-ok)',
                      backgroundColor: 'var(--signal-ok-dim)',
                      color: 'var(--signal-ok)',
                    }
                  : undefined
              }
              title="Start/Stop 0-VRAM CPU llama-voice.cpp v0.7.3 (:18208 — Cohere STT + Kokoro-82M TTS)"
            >
              <Volume2 className="w-3 h-3" />
              <span>Voice {voiceStatus?.ready ? '0-VRAM ON' : 'OFF'}</span>
            </button>
            <button
              type="button"
              onClick={() => setAutoSpeak((v) => !v)}
              className="cockpit-btn py-1 px-2 text-[10.5px] font-mono-tech"
              style={
                autoSpeak
                  ? {
                      borderColor: 'var(--signal-accent)',
                      backgroundColor: 'var(--signal-accent-dim)',
                      color: 'var(--signal-accent)',
                    }
                  : undefined
              }
              title="Auto-speak LLM replies aloud via 0-VRAM Kokoro-82M TTS"
            >
              {autoSpeak ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
              <span>Auto-TTS</span>
            </button>
            <button
              type="button"
              onClick={() => setWebSearchEnabled((v) => !v)}
              className="cockpit-btn py-1 px-2 text-[10.5px] font-mono-tech"
              style={
                webSearchEnabled
                  ? {
                      borderColor: 'var(--signal-accent)',
                      backgroundColor: 'var(--signal-accent-dim)',
                      color: 'var(--signal-accent)',
                    }
                  : undefined
              }
              title="Toggle live web search grounding via /api/chat/stream"
            >
              <Globe className="w-3 h-3" />
              <span>Web {webSearchEnabled ? 'ON' : 'OFF'}</span>
            </button>
            <span
              className="text-[10px] font-mono-tech px-1.5 py-0.5 border"
              style={{
                backgroundColor: engineReady ? 'var(--signal-ok-dim)' : 'var(--bg-well)',
                borderColor: engineReady ? 'color-mix(in srgb, var(--signal-ok) 40%, transparent)' : 'var(--border-subtle)',
                color: engineReady ? 'var(--signal-ok)' : 'var(--ink-muted)',
              }}
            >
              {engineReady ? 'LIVE' : 'STANDBY'}
            </span>
          </div>
        </div>

        <textarea
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          className="cockpit-input w-full text-[12px] resize-y"
          placeholder={webSearchEnabled ? 'Ask anything — live web snippets will be injected…' : 'Enter a prompt to test TTFT, PP, and TG…'}
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3 text-[11px] font-mono-tech">
            <label className="inline-flex items-center gap-1.5">
              <span style={{ color: 'var(--ink-muted)' }}>MAX</span>
              <input
                type="number"
                min={16}
                max={2048}
                value={maxTokens}
                onChange={(e) => setMaxTokens(Number(e.target.value) || 384)}
                className="cockpit-input w-18 py-1 text-[11px] font-mono-tech"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span style={{ color: 'var(--ink-muted)' }}>TEMP</span>
              <input
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={temperature}
                onChange={(e) => setTemperature(Number(e.target.value))}
                className="cockpit-input w-16 py-1 text-[11px] font-mono-tech"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedVoice}
              onChange={(e) => setSelectedVoice(e.target.value)}
              className="cockpit-input py-1 px-1.5 text-[10.5px] font-mono-tech"
              title="0-VRAM Kokoro / Kale TTS Voice"
            >
              {(voiceStatus?.voices ?? ['af_heart', 'am_adam', 'bf_emma', 'bm_george']).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void handleMicToggle()}
              disabled={voiceBusy || !voiceStatus?.installed}
              className={recording ? 'cockpit-btn cockpit-btn-danger py-1 px-2 text-[10.5px]' : 'cockpit-btn py-1 px-2 text-[10.5px]'}
              title="Record microphone and transcribe locally via 0-VRAM Cohere STT"
            >
              {recording ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
              <span>{recording ? 'Stop Rec' : 'Mic STT'}</span>
            </button>
            {answerText.trim() && (
              <button
                type="button"
                onClick={() => void speakText(answerText)}
                disabled={speaking || !voiceStatus?.installed}
                className="cockpit-btn py-1 px-2 text-[10.5px]"
                title="Read reply aloud via 0-VRAM CPU TTS"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>{speaking ? 'Speaking…' : 'Speak'}</span>
              </button>
            )}
            {streaming ? (
              <button type="button" className="cockpit-btn cockpit-btn-danger" onClick={() => abortRef.current?.abort()}>
                <Square className="w-3.5 h-3.5" /> Abort
              </button>
            ) : (
              <button type="button" className="cockpit-btn cockpit-btn-primary" onClick={() => void handleStream()} disabled={!prompt.trim()}>
                <Play className="w-3.5 h-3.5" /> Send Stream
              </button>
            )}
          </div>
        </div>

        {/* Live Velocity Waveform + Measured Timings */}
        <div className="space-y-1.5">
          <div className="grid grid-cols-4 gap-px border font-mono-tech tnum text-center" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--border-subtle)' }}>
            <MetricMini label="TTFT" value={streamMetrics?.ttft_s !== undefined ? `${fmtNum(streamMetrics.ttft_s, 2)}s` : '—'} />
            <MetricMini label="PP" value={streamMetrics?.pp_tps !== undefined ? `${fmtNum(streamMetrics.pp_tps, 0)} t/s` : '—'} />
            <MetricMini label="TG" value={streamMetrics?.tg_tps !== undefined ? `${fmtNum(streamMetrics.tg_tps, 1)} t/s` : '—'} accent />
            <MetricMini label="TOKENS" value={streamMetrics?.completion_tokens !== undefined ? fmtNum(streamMetrics.completion_tokens) : '—'} />
          </div>
          <StreamWaveform activeFx={streaming} />
        </div>

        {/* Output Well with animated Search Radar + Sources + <think> scan + kinetic caret */}
        <div className="surface-well p-3 min-h-[156px] max-h-[260px] overflow-y-auto space-y-2 text-[12px]">
          {searchStatus && (
            <div className="flex items-center gap-2 font-mono-tech text-[11px]" style={{ color: 'var(--signal-accent)' }}>
              {searchStatus.startsWith('Searching') && <span className="search-radar" />}
              <span>{searchStatus}</span>
            </div>
          )}

          {sources.length > 0 && (
            <div className="border p-2 space-y-1.5 dock-reveal" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}>
              <button
                type="button"
                className="w-full flex items-center justify-between text-[10.5px] font-mono-tech cursor-pointer"
                style={{ color: 'var(--signal-accent)' }}
                onClick={() => setShowSources((v) => !v)}
              >
                <span className="inline-flex items-center gap-1">
                  {showSources ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  Grounded Sources ({sources.length})
                </span>
              </button>
              {showSources && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {sources.map((s, idx) => (
                    <a
                      key={`${s.url}-${idx}`}
                      href={s.url}
                      target="_blank"
                      rel="noreferrer"
                      style={{ animationDelay: `${idx * 35}ms` }}
                      className="stagger-card flex items-center justify-between gap-2 px-2 py-1 border text-[10px] font-mono-tech hover:underline"
                    >
                      <span className="truncate" style={{ color: 'var(--ink-primary)' }}>
                        [{idx + 1}] {s.domain || s.title}
                      </span>
                      <ExternalLink className="w-2.5 h-2.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}

          {(thinkingText || (streaming && !answerText)) && (
            <div className="border px-2.5 py-1.5 space-y-1" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}>
              <button
                type="button"
                className="w-full flex items-center gap-1 text-[10.5px] font-mono-tech cursor-pointer"
                style={{ color: 'var(--ink-secondary)' }}
                onClick={() => setShowThink((v) => !v)}
              >
                {showThink ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                Reasoning &lt;think&gt; {thinkingText ? `(${thinkingText.length} chars)` : '(scanning…)'}
              </button>
              {streaming && !answerText && <div className="think-scan-bar" />}
              {showThink && thinkingText && (
                <div className="mt-1 text-[11px] whitespace-pre-wrap font-mono-tech" style={{ color: 'var(--ink-secondary)' }}>
                  {thinkingText}
                </div>
              )}
            </div>
          )}

          {answerText || streaming ? (
            <div className="whitespace-pre-wrap leading-relaxed" style={{ color: 'var(--ink-primary)' }}>
              {answerText}
              {streaming && <span className="stream-caret" aria-hidden="true" />}
            </div>
          ) : (
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              Send a prompt to stream live tokens from :8080 (toggle Web Search above for grounded web answers).
            </div>
          )}
        </div>
      </div>

      {/* Right: 2-Shot Warm Cache Bench + Health Guardrails Table */}
      <div className="space-y-3.5 min-w-0">
        <div className="surface-well p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="font-display font-bold text-[12px] tracking-wide uppercase" style={{ color: 'var(--ink-primary)' }}>
                2-Shot Warm Cache Bench
              </div>
              <div className="text-[10px] font-mono-tech" style={{ color: 'var(--ink-muted)' }}>
                Shot 1 (cold) → Shot 2 (warm) on :8080
              </div>
            </div>
            <button type="button" className="cockpit-btn cockpit-btn-primary" onClick={() => void handleTwoShot()} disabled={benchRunning}>
              {benchRunning ? 'Running…' : 'Run 2-Shot'}
            </button>
          </div>

          {benchRunning && <div className="think-scan-bar" />}

          {benchResult ? (
            <div className="grid grid-cols-2 gap-2 pt-1 font-mono-tech tnum text-[11px]">
              <ShotCard title="Shot 1 (Cold)" shot={benchResult.shot1} />
              <ShotCard title="Shot 2 (Warm)" shot={benchResult.shot2} />
              <div className="col-span-2 flex items-center justify-between px-2 py-1.5" style={{ backgroundColor: 'var(--bg-elevated)' }}>
                <span style={{ color: 'var(--ink-muted)' }}>Warm Delta</span>
                <span style={{ color: (benchResult.delta_tg_tps ?? 0) >= 0 ? 'var(--signal-ok)' : 'var(--signal-warn)' }}>
                  TG {benchResult.delta_tg_tps !== null ? `${benchResult.delta_tg_tps >= 0 ? '+' : ''}${fmtNum(benchResult.delta_tg_tps, 1)} t/s` : '—'}
                  {' · '}
                  Hit {benchResult.delta_hit_pct !== null ? `${benchResult.delta_hit_pct >= 0 ? '+' : ''}${fmtNum(benchResult.delta_hit_pct, 1)}%` : '—'}
                </span>
              </div>
            </div>
          ) : (
            <div className="text-[11px] py-3 text-center font-mono-tech" style={{ color: 'var(--ink-muted)' }}>
              No benchmark executed in this session.
            </div>
          )}
        </div>

        <div className="surface-well p-3 space-y-2">
          <div className="flex items-center gap-1.5 font-display font-bold text-[11.5px] tracking-wide uppercase" style={{ color: 'var(--ink-primary)' }}>
            <HardDrive className="w-3.5 h-3.5" style={{ color: 'var(--signal-accent)' }} />
            Storage &amp; Memory Guardrails
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] font-mono-tech tnum">
              <thead>
                <tr className="border-b text-left" style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}>
                  <th className="py-1 font-normal">Resource</th>
                  <th className="py-1 font-normal text-right">Free</th>
                  <th className="py-1 font-normal text-right">Total</th>
                  <th className="py-1 font-normal text-right">State</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {(host?.disks ?? []).map((d) => (
                  <tr key={d.drive}>
                    <td className="py-1.5" style={{ color: 'var(--ink-primary)' }}>Drive {d.drive}</td>
                    <td className="py-1.5 text-right" style={{ color: 'var(--ink-secondary)' }}>{fmtNum(d.free_gb, 2)} GB</td>
                    <td className="py-1.5 text-right" style={{ color: 'var(--ink-muted)' }}>{fmtNum(d.total_gb, 1)} GB</td>
                    <td className="py-1.5 text-right" style={{ color: d.critical ? 'var(--signal-err)' : d.warn ? 'var(--signal-warn)' : 'var(--signal-ok)' }}>
                      {d.critical ? 'CRIT' : d.warn ? 'LOW' : 'OK'}
                    </td>
                  </tr>
                ))}
                {host && (
                  <>
                    <tr>
                      <td className="py-1.5" style={{ color: 'var(--ink-primary)' }}>Pagefile</td>
                      <td className="py-1.5 text-right" style={{ color: 'var(--ink-secondary)' }}>{fmtNum(Math.max(0, host.pagefile_total_gb - host.pagefile_used_gb), 2)} GB</td>
                      <td className="py-1.5 text-right" style={{ color: 'var(--ink-muted)' }}>{fmtNum(host.pagefile_total_gb, 2)} GB</td>
                      <td className="py-1.5 text-right" style={{ color: host.pagefile_total_gb < 16 ? 'var(--signal-warn)' : 'var(--signal-ok)' }}>
                        {host.pagefile_total_gb < 16 ? '<16G' : 'OK'}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-1.5" style={{ color: 'var(--ink-primary)' }}>Commit</td>
                      <td className="py-1.5 text-right" style={{ color: 'var(--ink-secondary)' }}>{fmtNum(Math.max(0, host.commit_limit_gb - host.commit_used_gb), 2)} GB</td>
                      <td className="py-1.5 text-right" style={{ color: 'var(--ink-muted)' }}>{fmtNum(host.commit_limit_gb, 2)} GB</td>
                      <td className="py-1.5 text-right" style={{ color: host.commit_limit_gb > 0 && host.commit_used_gb / host.commit_limit_gb > 0.9 ? 'var(--signal-err)' : 'var(--signal-ok)' }}>
                        {host.commit_limit_gb > 0 && host.commit_used_gb / host.commit_limit_gb > 0.9 ? 'HIGH' : 'OK'}
                      </td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

function MetricMini({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="py-1.5 px-1" style={{ backgroundColor: 'var(--bg-well)' }}>
      <div className="text-[9.5px]" style={{ color: 'var(--ink-muted)' }}>{label}</div>
      <div className="text-[12.5px] font-semibold" style={{ color: accent ? 'var(--signal-accent)' : 'var(--ink-primary)' }}>
        {value}
      </div>
    </div>
  );
}

function ShotCard({ title, shot }: { title: string; shot: TwoShotBenchResponse['shot1'] }) {
  return (
    <div className="p-2 space-y-1" style={{ backgroundColor: 'var(--bg-elevated)' }}>
      <div className="text-[9.5px]" style={{ color: 'var(--ink-muted)' }}>{title}</div>
      <div style={{ color: 'var(--signal-accent)' }}>
        TG: {shot.tg_tps !== undefined && shot.tg_tps !== null ? `${fmtNum(shot.tg_tps, 1)} t/s` : '—'}
      </div>
      <div style={{ color: 'var(--ink-secondary)' }}>
        TTFT: {shot.ttft_s !== undefined && shot.ttft_s !== null ? `${fmtNum(shot.ttft_s, 2)}s` : '—'}
      </div>
      <div style={{ color: 'var(--ink-muted)' }}>
        Hit: {shot.vram_hit_pct !== undefined && shot.vram_hit_pct !== null ? `${fmtNum(shot.vram_hit_pct, 1)}%` : '—'}
      </div>
    </div>
  );
}
