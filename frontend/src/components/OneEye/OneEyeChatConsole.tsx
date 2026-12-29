import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Send,
  Square,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Globe,
  ImagePlus,
  X,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  Trash2,
  Radio,
  ExternalLink,
  Terminal,
  Wrench,
} from 'lucide-react';
import { useCockpitStore } from '../../store/cockpitStore';
import { api, streamChat, streamPiRun } from '../../lib/api';
import { fmtNum } from '../../lib/format';
import {
  beginSpeechTurn,
  enqueueSpeechSentence,
  extractFastClauses,
  startLiveMicCapture,
  stopAllSpeech,
  subscribeSpeaking,
  subscribeTtsError,
  subscribeTtsTtfa,
  unlockAudioContext,
  waitForTtsIdle,
  type LiveMicCapture,
} from '../../lib/audioEngine';
import type { ChatTurn, OneEyePersona, WebSearchResult } from '../../types/cockpit';

const PROMPT_OPTIONS: Array<{ id: OneEyePersona; label: string; fallbackTok: string }> = [
  { id: 'opus-hybrid', label: 'Opus 5.6 Hybrid', fallbackTok: '~950 tok' },
  { id: 'opus-raw', label: 'Opus 5.6 Raw', fallbackTok: '~11K tok' },
  { id: 'one-eye', label: 'ONE-EYE Core', fallbackTok: '~200 tok' },
  { id: 'custom', label: 'Custom', fallbackTok: 'editable' },
  { id: 'neutral', label: 'Neutral', fallbackTok: '~40 tok' },
];

const ACK_PHRASES = [
  'On it.',
  'Right away.',
  'Checking that now.',
  'Pulling that up now.',
  'Searching now.',
];

function formatToolPreview(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  const rec = args as Record<string, unknown>;
  const raw =
    typeof rec.command === 'string'
      ? rec.command
      : typeof rec.query === 'string'
        ? rec.query
        : typeof rec.url === 'string'
          ? rec.url
          : typeof rec.search === 'string'
            ? rec.search
            : typeof rec.sort === 'string'
              ? rec.sort
              : typeof rec.path === 'string'
                ? rec.path
                : '';
  const clean = raw.replace(/\s+/g, ' ').trim();
  return clean ? (clean.length > 52 ? `${clean.slice(0, 51)}…` : clean) : '';
}

function upsertToolList(
  prev: NonNullable<ChatTurn['tools']>,
  incoming: { id?: string; name: string; status: 'start' | 'end' | 'error'; args?: unknown; result?: string },
): NonNullable<ChatTurn['tools']> {
  const copy = [...prev];
  let idx = -1;
  if (incoming.id) {
    idx = copy.findIndex((t) => t.id === incoming.id);
  }
  if (idx === -1) {
    for (let i = copy.length - 1; i >= 0; i--) {
      if (copy[i].name === incoming.name && copy[i].status === 'start') {
        idx = i;
        break;
      }
    }
  }
  if (idx >= 0) {
    copy[idx] = {
      ...copy[idx],
      status: incoming.status,
      args: incoming.args ?? copy[idx].args,
      result: incoming.result ?? copy[idx].result,
    };
    return copy;
  }
  return [...copy, incoming];
}

function uid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** XSS-safe lightweight Markdown renderer (fenced code blocks, inline code, bold, links, lists). */
function MarkdownBody({ text }: { text: string }) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const parts = text.split(/(```[\s\S]*?```)/g);

  const renderInline = (line: string, keyPrefix: string): ReactNode[] => {
    const nodes: ReactNode[] = [];
    const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)]+\))/g;
    let last = 0;
    let m: RegExpExecArray | null;
    let i = 0;
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) nodes.push(line.slice(last, m.index));
      const tok = m[0];
      if (tok.startsWith('**') && tok.endsWith('**')) {
        nodes.push(
          <strong key={`${keyPrefix}-b-${i++}`} className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {tok.slice(2, -2)}
          </strong>,
        );
      } else if (tok.startsWith('`') && tok.endsWith('`')) {
        nodes.push(
          <code
            key={`${keyPrefix}-c-${i++}`}
            className="font-mono-tech text-[11px] px-1 py-0.5 rounded-[3px]"
            style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--signal-accent-hot)' }}
          >
            {tok.slice(1, -1)}
          </code>,
        );
      } else {
        const lm = /^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/.exec(tok);
        if (lm) {
          nodes.push(
            <a
              key={`${keyPrefix}-l-${i++}`}
              href={lm[2]}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
              style={{ color: 'var(--signal-accent)' }}
            >
              {lm[1]}
            </a>,
          );
        }
      }
      last = m.index + tok.length;
    }
    if (last < line.length) nodes.push(line.slice(last));
    return nodes;
  };

  return (
    <div className="space-y-1.5 text-[12.5px] leading-relaxed">
      {parts.map((part, pIdx) => {
        if (part.startsWith('```') && part.endsWith('```')) {
          const inner = part.slice(3, -3);
          const nl = inner.indexOf('\n');
          const lang = nl > -1 ? inner.slice(0, nl).trim() : '';
          const code = nl > -1 ? inner.slice(nl + 1) : inner;
          const k = `code-${pIdx}`;
          return (
            <div
              key={k}
              className="rounded-[4px] border overflow-hidden my-1.5"
              style={{ backgroundColor: 'var(--bg-well)', borderColor: 'var(--border-default)' }}
            >
              <div
                className="flex items-center justify-between px-2.5 py-1 border-b font-mono-tech text-[10px]"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}
              >
                <span>{lang || 'code'}</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(code).catch(() => {});
                    setCopiedKey(k);
                    window.setTimeout(() => setCopiedKey(null), 1500);
                  }}
                  className="inline-flex items-center gap-1 cursor-pointer hover:underline"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {copiedKey === k ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedKey === k ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre className="p-2.5 overflow-x-auto font-mono-tech text-[11px] leading-snug" style={{ color: 'var(--ink-primary)' }}>
                <code>{code}</code>
              </pre>
            </div>
          );
        }

        const lines = part.split('\n');
        return (
          <div key={`txt-${pIdx}`} className="space-y-1">
            {lines.map((ln, lIdx) => {
              if (!ln.trim()) return <div key={lIdx} className="h-1" />;
              if (ln.startsWith('### ')) {
                return (
                  <div key={lIdx} className="font-semibold text-[12.5px] pt-1" style={{ color: 'var(--ink-primary)' }}>
                    {renderInline(ln.slice(4), `${pIdx}-${lIdx}`)}
                  </div>
                );
              }
              if (/^[-*]\s+/.test(ln)) {
                return (
                  <div key={lIdx} className="flex gap-2 pl-1">
                    <span style={{ color: 'var(--signal-accent)' }}>•</span>
                    <span className="min-w-0 flex-1">{renderInline(ln.replace(/^[-*]\s+/, ''), `${pIdx}-${lIdx}`)}</span>
                  </div>
                );
              }
              return <div key={lIdx}>{renderInline(ln, `${pIdx}-${lIdx}`)}</div>;
            })}
          </div>
        );
      })}
    </div>
  );
}

export function OneEyeChatConsole() {
  const snapshot = useCockpitStore((s) => s.snapshot);
  const persona = useCockpitStore((s) => s.persona);
  const setPersona = useCockpitStore((s) => s.setPersona);
  const prompts = useCockpitStore((s) => s.prompts);
  const piMode = useCockpitStore((s) => s.piMode);
  const setPiMode = useCockpitStore((s) => s.setPiMode);
  const piCwd = useCockpitStore((s) => s.piCwd);
  const setPiCwd = useCockpitStore((s) => s.setPiCwd);
  const autoSpeak = useCockpitStore((s) => s.autoSpeak);
  const setAutoSpeak = useCockpitStore((s) => s.setAutoSpeak);
  const handsFreeVoice = useCockpitStore((s) => s.handsFreeVoice);
  const setHandsFreeVoice = useCockpitStore((s) => s.setHandsFreeVoice);
  const selectedVoice = useCockpitStore((s) => s.selectedVoice);
  const setSelectedVoice = useCockpitStore((s) => s.setSelectedVoice);
  const voiceEngine = useCockpitStore((s) => s.voiceEngine);
  const setVoiceEngine = useCockpitStore((s) => s.setVoiceEngine);
  const sttModel = useCockpitStore((s) => s.sttModel);
  const setSttModel = useCockpitStore((s) => s.setSttModel);
  const lastSttMs = useCockpitStore((s) => s.lastSttMs);
  const lastTtsTtfaMs = useCockpitStore((s) => s.lastTtsTtfaMs);
  const setVoiceLatency = useCockpitStore((s) => s.setVoiceLatency);
  const pendingChatQuery = useCockpitStore((s) => s.pendingChatQuery);
  const setPendingChatQuery = useCockpitStore((s) => s.setPendingChatQuery);
  const triggerReactorFx = useCockpitStore((s) => s.triggerReactorFx);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [webSearch, setWebSearch] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [searchStatus, setSearchStatus] = useState<string | null>(null);
  const [expandedThink, setExpandedThink] = useState<Record<string, boolean>>({});
  const [recording, setRecording] = useState(false);
  const [pttHeld, setPttHeld] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [lastMetrics, setLastMetrics] = useState<ChatTurn['metrics'] | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const micRef = useRef<LiveMicCapture | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const handsFreeRef = useRef(handsFreeVoice);
  handsFreeRef.current = handsFreeVoice;
  const pttHeldRef = useRef(false);
  const vadTimerRef = useRef<number | null>(null);
  const vadSpeechSeenRef = useRef(false);
  const vadLastLoudRef = useRef(0);
  const ackIdxRef = useRef(0);
  const sendTurnRef = useRef<(overrideText?: string, forceSpeak?: boolean) => Promise<void>>(async () => {});

  useEffect(() => {
    const offSpk = subscribeSpeaking(setSpeaking);
    const offErr = subscribeTtsError((msg) => pushToast('err', `TTS: ${msg}`));
    const offTtfa = subscribeTtsTtfa((ms) => setVoiceLatency({ ttsTtfaMs: ms }));
    return () => {
      offSpk();
      offErr();
      offTtfa();
    };
  }, [pushToast, setVoiceLatency]);

  // Auto-scroll chat feed cleanly inside container (never hijacks window scroll!)
  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [turns, searchStatus]);

  // Accept handoff query from Systems -> Web Search tab
  useEffect(() => {
    if (pendingChatQuery) {
      setInput(pendingChatQuery);
      setWebSearch(true);
      setPendingChatQuery(null);
    }
  }, [pendingChatQuery, setPendingChatQuery]);

  // Native Rust desktop global hotkey (Ctrl+Shift+Space) -> toggle voice dictation & auto-send
  useEffect(() => {
    const onGlobalPtt = () => {
      unlockAudioContext();
      stopAllSpeech();
      if (micRef.current) {
        void stopRecordingAndTranscribe(true);
      } else {
        void startRecording(false);
      }
    };
    window.addEventListener('oneeye:global-ptt', onGlobalPtt);
    return () => window.removeEventListener('oneeye:global-ptt', onGlobalPtt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const attachFiles = (files: FileList | File[]) => {
    Array.from(files).forEach((file) => {
      if (!file.type.startsWith('image/')) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setImages((prev) => [...prev.slice(-3), reader.result as string]);
        }
      };
      reader.readAsDataURL(file);
    });
  };

  const stopRecordingAndTranscribe = async (autoSend = false) => {
    if (vadTimerRef.current !== null) {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    if (!micRef.current) return;
    setRecording(false);
    setPttHeld(false);
    pttHeldRef.current = false;
    setMicLevel(0);
    setTranscribing(true);
    try {
      const wav = await micRef.current.stop();
      micRef.current = null;
      const res = await api.voiceTranscribe(wav, sttModel);
      if (typeof res.elapsed_ms === 'number') setVoiceLatency({ sttMs: Math.round(res.elapsed_ms) });
      if (res.ok && res.text.trim()) {
        if (autoSend) {
          await sendTurnRef.current(res.text.trim(), autoSpeak || handsFreeRef.current);
        } else {
          setInput((prev) => (prev.trim() ? `${prev.trim()} ${res.text.trim()}` : res.text.trim()));
          pushToast('ok', `STT ${res.elapsed_ms ?? '?'} ms`);
        }
      } else if (!autoSend) {
        pushToast('warn', res.error || 'No speech detected');
      } else if (handsFreeRef.current) {
        void startRecording(true);
      }
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'STT transcription failed');
      if (autoSend && handsFreeRef.current) setHandsFreeVoice(false);
    } finally {
      setTranscribing(false);
    }
  };

  const startRecording = async (handsFreeMode = false) => {
    if (recording || micRef.current) return;
    stopAllSpeech();
    vadSpeechSeenRef.current = false;
    vadLastLoudRef.current = performance.now();
    try {
      micRef.current = await startLiveMicCapture((rms) => {
        setMicLevel(rms);
        if (rms > 0.14) {
          vadSpeechSeenRef.current = true;
          vadLastLoudRef.current = performance.now();
        }
      });
      setRecording(true);
      if (handsFreeMode) {
        vadTimerRef.current = window.setInterval(() => {
          if (!handsFreeRef.current) {
            if (vadTimerRef.current !== null) window.clearInterval(vadTimerRef.current);
            vadTimerRef.current = null;
            return;
          }
          if (vadSpeechSeenRef.current && performance.now() - vadLastLoudRef.current > 1250) {
            void stopRecordingAndTranscribe(true);
          }
        }, 180);
      }
    } catch (err) {
      setHandsFreeVoice(false);
      pushToast('err', err instanceof Error ? err.message : 'Microphone access denied');
    }
  };

  // Start/stop hands-free loop when toggled
  useEffect(() => {
    if (handsFreeVoice && !recording && !streaming && !speaking && !transcribing) {
      void startRecording(true);
    } else if (!handsFreeVoice && vadTimerRef.current !== null) {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handsFreeVoice]);

  // Cleanup mic on unmount
  useEffect(() => {
    return () => {
      if (vadTimerRef.current !== null) window.clearInterval(vadTimerRef.current);
      micRef.current?.cancel();
      abortRef.current?.abort();
    };
  }, []);

  const sendTurn = async (overrideText?: string, forceSpeak = false) => {
    const prompt = (overrideText ?? input).trim();
    if (!prompt && images.length === 0) return;
    if (streaming) return;

    const userImages = overrideText ? [] : [...images];
    const userTurn: ChatTurn = {
      id: uid(),
      role: 'user',
      content: prompt || '[Image attachment]',
      images: userImages.length > 0 ? userImages : undefined,
      ts: Date.now(),
    };
    const asstId = uid();
    const asstTurn: ChatTurn = {
      id: asstId,
      role: 'assistant',
      content: '',
      thinking: '',
      tools: [],
      isPi: piMode,
      ts: Date.now(),
    };

    const historyMessages = [
      ...turns.slice(-10).map((t) => ({ role: t.role, content: t.content })),
      { role: 'user' as const, content: prompt || 'Describe this image concisely.' },
    ];

    setTurns((prev) => [...prev, userTurn, asstTurn]);
    if (!overrideText) {
      setInput('');
      setImages([]);
    }
    setStreaming(true);
    setSearchStatus(null);
    triggerReactorFx('stream');

    const ac = new AbortController();
    abortRef.current = ac;
    const speakThisTurn = forceSpeak || autoSpeak || handsFreeRef.current;
    let sentenceBuf = '';
    let firstClausePending = true;
    let ackedThisTurn = false;
    if (speakThisTurn) {
      unlockAudioContext();
      beginSpeechTurn();
    }

    const resolveVoiceEngine = (v: string, fallback: typeof voiceEngine, blend: string | null) => {
      if (blend) return 'kokoro' as const;
      if (v.startsWith('phonon_')) return 'phonon' as const;
      if (['alba', 'marius', 'javert', 'jean', 'fantine', 'cosette', 'eponine', 'azelma'].includes(v)) return 'pocket' as const;
      if (useCockpitStore.getState().customVoices.some((c) => c.id === v)) return 'clone' as const;
      if (v.startsWith('instant_')) return 'instant' as const;
      if (/^[a-z]{2}_/.test(v)) return 'kokoro' as const;
      return fallback;
    };

    const enqueueLiveTts = (text: string) => {
      const st = useCockpitStore.getState();
      enqueueSpeechSentence({
        text,
        voice: st.selectedVoice,
        speed: st.voiceSpeed,
        engine: resolveVoiceEngine(st.selectedVoice, st.voiceEngine, st.voiceBlend),
        blend: st.voiceBlend,
        phonon_quant: st.phononQuant,
        temperature: st.voiceTemp,
      });
    };

    const speakAckOnce = () => {
      if (!speakThisTurn || ackedThisTurn) return;
      ackedThisTurn = true;
      const phrase = ACK_PHRASES[ackIdxRef.current % ACK_PHRASES.length];
      ackIdxRef.current++;
      enqueueLiveTts(phrase);
    };

    const feedTtsText = (chunk: string) => {
      if (!speakThisTurn || !chunk) return;
      sentenceBuf += chunk;
      const { ready, rest } = extractFastClauses(sentenceBuf, false, firstClausePending);
      sentenceBuf = rest;
      for (const s of ready) {
        firstClausePending = false;
        enqueueLiveTts(s);
      }
    };

    const patchAssistant = (fn: (cur: ChatTurn) => ChatTurn) => {
      setTurns((prev) => prev.map((t) => (t.id === asstId ? fn(t) : t)));
    };

    try {
      if (piMode) {
        speakAckOnce();
        await streamPiRun(
          {
            prompt: prompt || 'Inspect the current repository.',
            cwd: piCwd.trim() || 'D:\\one-eye',
            model_id: snapshot?.engine.model_id ?? undefined,
            history: turns.slice(-6).map((t) => ({ role: t.role, content: t.content.slice(0, 1000) })),
          },
          (evt) => {
            if (evt.type === 'stdout') {
              const chunk = evt.text ?? '';
              patchAssistant((cur) => ({ ...cur, content: cur.content + chunk }));
              const speechChunk = chunk.replace(/\[PI\]\s*Starting[^\n]*\n*/g, '');
              if (speechChunk) feedTtsText(speechChunk);
            } else if (evt.type === 'stderr') {
              const chunk = evt.text ?? '';
              patchAssistant((cur) => ({ ...cur, thinking: (cur.thinking ?? '') + chunk }));
            } else if (evt.type === 'tool' && evt.name) {
              if ((evt.status ?? 'start') === 'start') speakAckOnce();
              patchAssistant((cur) => ({
                ...cur,
                tools: upsertToolList(cur.tools ?? [], {
                  id: evt.id,
                  name: evt.name!,
                  status: evt.status ?? 'start',
                  args: evt.args,
                  result: evt.result,
                }),
              }));
            } else if (evt.type === 'live_tps') {
              const m = { tg_tps: evt.tg_tps, completion_tokens: evt.tokens };
              setLastMetrics((prev) => ({ ...prev, ...m }));
              patchAssistant((cur) => ({ ...cur, metrics: { ...cur.metrics, ...m } }));
            } else if (evt.type === 'metrics') {
              const m = {
                ttft_s: evt.ttft_s,
                pp_tps: evt.pp_tps,
                tg_tps: evt.tg_tps,
                completion_tokens: evt.completion_tokens ?? evt.tokens,
                elapsed_s: evt.elapsed_s,
              };
              setLastMetrics((prev) => ({ ...prev, ...m }));
              patchAssistant((cur) => ({ ...cur, metrics: { ...cur.metrics, ...m } }));
            } else if (evt.type === 'error') {
              const msg = evt.message ?? 'Pi run failed';
              patchAssistant((cur) => ({ ...cur, error: msg }));
              pushToast('err', msg);
            } else if (evt.type === 'done') {
              if (evt.elapsed_ms != null) {
                const elapsed_s = evt.elapsed_ms / 1000;
                setLastMetrics((prev) => ({ ...prev, elapsed_s }));
                patchAssistant((cur) => ({
                  ...cur,
                  metrics: { ...cur.metrics, elapsed_s },
                }));
              }
            }
          },
          ac.signal,
        );
      } else {
        await streamChat(
        {
          messages: historyMessages,
          max_tokens: 768,
          temperature: 0.65,
          model: snapshot?.engine.model_id ?? undefined,
          port: snapshot?.engine.port ?? 8080,
          web_search: webSearch,
          agent_tools: true,
          web_max_results: 5,
          persona,
          image_data_urls: userImages.length > 0 ? userImages : undefined,
        },
        (evt) => {
          if (evt.type === 'search_status') {
            if (evt.state === 'searching') {
              speakAckOnce();
              setSearchStatus(`Searching web for “${evt.query ?? prompt}”…`);
            } else if (evt.state === 'empty') setSearchStatus('No web matches found.');
            else if (evt.state === 'error') setSearchStatus(`Search error: ${evt.error ?? 'unavailable'}`);
            else setSearchStatus(null);
          } else if (evt.type === 'sources') {
            const list = (Array.isArray(evt.results) ? evt.results : evt.sources) as WebSearchResult[] | undefined;
            if (Array.isArray(list)) patchAssistant((cur) => ({ ...cur, sources: list }));
          } else if (evt.type === 'tool' && evt.name) {
            if ((evt.status ?? 'start') === 'start') speakAckOnce();
            patchAssistant((cur) => ({
              ...cur,
              tools: upsertToolList(cur.tools ?? [], {
                id: evt.id,
                name: evt.name!,
                status: evt.status ?? 'start',
                args: evt.args,
                result: evt.result,
              }),
            }));
          } else if (evt.type === 'thinking') {
            const chunk = evt.text ?? evt.content ?? '';
            patchAssistant((cur) => ({ ...cur, thinking: (cur.thinking ?? '') + chunk }));
          } else if (evt.type === 'delta') {
            const chunk = evt.text ?? evt.content ?? '';
            patchAssistant((cur) => ({ ...cur, content: cur.content + chunk }));
            feedTtsText(chunk);
          } else if (evt.type === 'live_tps') {
            const m = { tg_tps: evt.tg_tps, completion_tokens: evt.tokens };
            setLastMetrics((prev) => ({ ...prev, ...m }));
            patchAssistant((cur) => ({ ...cur, metrics: { ...cur.metrics, ...m } }));
          } else if (evt.type === 'metrics') {
            const m = {
              ttft_s: evt.ttft_s,
              pp_tps: evt.pp_tps,
              tg_tps: evt.tg_tps,
              completion_tokens: evt.completion_tokens,
              elapsed_s: evt.elapsed_s,
            };
            setLastMetrics(m);
            patchAssistant((cur) => ({ ...cur, metrics: m }));
          } else if (evt.type === 'error') {
            const msg = evt.message ?? evt.error ?? 'Stream failed';
            patchAssistant((cur) => ({ ...cur, error: msg }));
            pushToast('err', msg);
          }
        },
        ac.signal,
      );
      }

      if (speakThisTurn && sentenceBuf.trim()) {
        const { ready } = extractFastClauses(sentenceBuf, true, false);
        for (const s of ready) {
          enqueueLiveTts(s);
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : 'Stream failed';
        patchAssistant((cur) => ({ ...cur, error: msg }));
        pushToast('err', msg);
      }
    } finally {
      abortRef.current = null;
      setStreaming(false);
      setSearchStatus(null);
      // Hands-Free: wait for queued TTS audio to finish cleanly (never cut off speech!) then resume mic
      if (handsFreeRef.current) {
        void (async () => {
          await waitForTtsIdle(30000);
          if (handsFreeRef.current && !abortRef.current && !micRef.current) {
            void startRecording(true);
          }
        })();
      }
    }
  };
  sendTurnRef.current = sendTurn;

  const handleOpenPiTerminal = async () => {
    try {
      const res = await api.piOpenTerminal({
        cwd: piCwd.trim() || 'D:\\one-eye',
        initial_prompt: input.trim() || undefined,
        model_id: snapshot?.engine.model_id ?? undefined,
      });
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'Opened Pi terminal');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Failed to open Pi terminal');
    }
  };

  const handleStopStream = () => {
    abortRef.current?.abort();
    if (piMode) {
      void api.piStop().catch(() => {});
    }
  };

  const engineState = snapshot?.engine.state ?? 'stopped';
  const engineReady = engineState === 'ready' || engineState === 'streaming' || engineState === 'external';

  return (
    <section
      aria-label="ONE-EYE Multi-Turn Chat and Voice Console"
      className="surface-panel reg-frame rounded-[6px] flex flex-col h-[560px] lg:h-full min-h-0 min-w-0 overflow-hidden"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files?.length) attachFiles(e.dataTransfer.files);
      }}
    >
      {/* Top Quiet Header Bar + Guaranteed Single-Line Controls Row */}
      <div
        className="px-2.5 py-2 border-b flex flex-col gap-1.5 shrink-0"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-well)' }}
      >
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-display font-bold text-[11px] tracking-[0.1em] uppercase" style={{ color: 'var(--ink-primary)' }}>
              Console
            </span>
            <span className="font-mono-tech text-[9.5px]" style={{ color: engineReady ? 'var(--signal-ok)' : 'var(--ink-muted)' }}>
              {engineReady ? `:${snapshot?.engine.port ?? 8080}` : 'standby'}
            </span>
          </div>
          {turns.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setTurns([]);
                stopAllSpeech();
              }}
              className="cockpit-btn py-0.5 px-1.5 shrink-0"
              title="Clear conversation"
            >
              <Trash2 className="w-2.5 h-2.5" style={{ color: 'var(--ink-muted)' }} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 flex-nowrap overflow-x-auto pb-0.5">
          <button
            type="button"
            onClick={() => void handleOpenPiTerminal()}
            className="cockpit-btn py-0.5 px-1.5 text-[9.5px] font-mono-tech whitespace-nowrap shrink-0"
            title="Launch Windows Terminal running Pi agent in selected workspace"
          >
            <Terminal className="w-2.5 h-2.5" style={{ color: 'var(--signal-accent)' }} />
            <span>Pi</span>
          </button>

          <button
            type="button"
            onClick={() => setPiMode(!piMode)}
            className="cockpit-btn py-0.5 px-1.5 text-[9.5px] font-mono-tech whitespace-nowrap shrink-0"
            style={
              piMode
                ? { borderColor: 'var(--signal-ok)', color: 'var(--signal-ok)', backgroundColor: 'var(--signal-ok-dim)' }
                : undefined
            }
            title={piMode ? 'Pi Agent mode ON (click to disable)' : 'Run messages directly through Pi Agent CLI on your PC'}
          >
            <Wrench className="w-2.5 h-2.5" />
            <span>Agent</span>
          </button>

          <select
            aria-label="System prompt mode"
            value={persona}
            onChange={(e) => setPersona(e.target.value as OneEyePersona)}
            className="cockpit-input py-0.5 pl-2 pr-6 text-[9.5px] font-mono-tech w-auto shrink-0"
            style={{
              borderColor: persona === 'opus-hybrid' || persona === 'opus-raw' ? 'var(--border-strong)' : 'var(--border-default)',
              color: persona === 'neutral' ? 'var(--ink-secondary)' : 'var(--signal-accent)',
              backgroundColor: persona === 'neutral' ? 'var(--bg-elevated)' : 'var(--signal-accent-dim)',
            }}
            title={(() => {
              const pRec = prompts.find((p) => p.id === persona);
              const opt = PROMPT_OPTIONS.find((o) => o.id === persona);
              const tok = pRec
                ? pRec.tokens_est >= 1000
                  ? `~${(pRec.tokens_est / 1000).toFixed(pRec.tokens_est >= 10000 ? 1 : 2)}K tok`
                  : `~${pRec.tokens_est} tok`
                : opt?.fallbackTok ?? '';
              return `${opt?.label ?? persona} (${tok}) — switch live system prompt (edit in Systems → System Prompts)`;
            })()}
          >
            {PROMPT_OPTIONS.map((opt) => {
              const pRec = prompts.find((p) => p.id === opt.id);
              const tok = pRec
                ? pRec.tokens_est >= 1000
                  ? `~${(pRec.tokens_est / 1000).toFixed(pRec.tokens_est >= 10000 ? 1 : 2)}K tok`
                  : `~${pRec.tokens_est} tok`
                : opt.fallbackTok;
              return (
                <option key={opt.id} value={opt.id} title={`${opt.label} (${tok})`}>
                  {opt.label}
                </option>
              );
            })}
          </select>

          <button
            type="button"
            onClick={() => setWebSearch((v) => !v)}
            className="cockpit-btn py-0.5 px-1.5 text-[9.5px] font-mono-tech whitespace-nowrap shrink-0"
            style={
              webSearch
                ? { borderColor: 'var(--border-strong)', color: 'var(--signal-accent)', backgroundColor: 'var(--signal-accent-dim)' }
                : undefined
            }
          >
            <Globe className="w-2.5 h-2.5" />
            <span>Web</span>
          </button>

          <button
            type="button"
            onClick={() => {
              unlockAudioContext();
              setAutoSpeak(!autoSpeak);
            }}
            className="cockpit-btn py-0.5 px-1.5 text-[9.5px] font-mono-tech whitespace-nowrap shrink-0"
            style={
              autoSpeak
                ? { borderColor: 'var(--signal-accent)', color: 'var(--ink-inverse)', backgroundColor: 'var(--signal-accent)' }
                : undefined
            }
            title={autoSpeak ? 'Auto-speak TTS ON (click to mute)' : 'Auto-speak replies via 0-VRAM Kokoro-82M FP32'}
          >
            {autoSpeak ? <Volume2 className="w-2.5 h-2.5" /> : <VolumeX className="w-2.5 h-2.5" />}
            <span>TTS</span>
          </button>

          <button
            type="button"
            onClick={() => {
              unlockAudioContext();
              if (voiceEngine === 'kokoro') {
                setVoiceEngine('pocket');
                setSelectedVoice('marius');
              } else if (voiceEngine === 'pocket') {
                setVoiceEngine('piper_fa');
                setSelectedVoice('fa_amir');
              } else if (voiceEngine === 'piper_fa') {
                setVoiceEngine('phonon');
                setSelectedVoice('phonon_default');
              } else {
                setVoiceEngine('kokoro');
                setSelectedVoice('af_heart');
              }
            }}
            className="cockpit-btn py-0.5 px-1.5 text-[9.5px] font-mono-tech whitespace-nowrap shrink-0"
            style={
              voiceEngine === 'kokoro' || voiceEngine === 'pocket' || voiceEngine === 'piper_fa'
                ? { borderColor: 'var(--signal-ok)', color: 'var(--signal-ok)', backgroundColor: 'var(--signal-ok-dim)' }
                : undefined
            }
            title="Cycle TTS Engine: Kokoro (Misaki) → Pocket-TTS (Natural ?) → Persian → Phonon"
          >
            <span>
              {voiceEngine === 'kokoro'
                ? 'Kokoro'
                : voiceEngine === 'pocket'
                  ? 'Pocket'
                  : voiceEngine === 'piper_fa'
                    ? 'Persian'
                    : voiceEngine === 'clone'
                      ? 'Clone'
                      : 'Phonon'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSttModel(sttModel === 'tinyasr-fa' ? 'tinyasr' : 'tinyasr-fa')}
            className="cockpit-btn py-0.5 px-1.5 text-[9.5px] font-mono-tech whitespace-nowrap shrink-0"
            style={
              sttModel === 'tinyasr-fa'
                ? { borderColor: 'var(--border-strong)', color: 'var(--signal-accent)', backgroundColor: 'var(--signal-accent-dim)' }
                : undefined
            }
            title="Toggle Mic STT Language: EN (Telegram TinyASR EN) ↔ FA (Telegram TinyASR Persian)"
          >
            <span>{sttModel === 'tinyasr-fa' ? 'STT:FA' : 'STT:EN'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              unlockAudioContext();
              const next = !handsFreeVoice;
              setHandsFreeVoice(next);
              if (next) setAutoSpeak(true);
              if (!next) {
                stopAllSpeech();
                if (recording) void stopRecordingAndTranscribe(false);
              }
            }}
            className="cockpit-btn py-0.5 px-1.5 text-[9.5px] font-mono-tech whitespace-nowrap shrink-0"
            style={
              handsFreeVoice
                ? { borderColor: 'var(--signal-ok)', color: 'var(--signal-ok)', backgroundColor: 'var(--signal-ok-dim)' }
                : undefined
            }
            title={handsFreeVoice ? 'Hands-free Live Loop ON (click to stop)' : 'Hands-free voice loop: Speak → STT → Qwen4 → TTS'}
          >
            <Radio className="w-2.5 h-2.5" />
            <span>Hands-Free</span>
          </button>
        </div>
      </div>

      {/* Live Multi-Turn Feed */}
      <div ref={feedRef} className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3">
        {turns.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center gap-3 px-6">
            <div className="font-display text-[15px] font-semibold tracking-wide" style={{ color: 'var(--ink-primary)' }}>
              ONE-EYE online
            </div>
            <div className="text-[12px] max-w-[320px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
              Ask anything by text, attach an image for 0-VRAM Qwen4 Vision, toggle live web search, or hold voice dialogue.
            </div>
            <div className="flex flex-wrap justify-center gap-1.5 pt-1">
              {[
                'Summarize current GPU & memory headroom',
                'Give me a sharp 2-line briefing on MoE caching',
                'Check latest news on local LLM quantization',
              ].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setInput(s);
                    if (s.includes('latest news')) setWebSearch(true);
                  }}
                  className="cockpit-btn text-[11px] py-1.5 px-2.5"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          turns.map((turn) => {
            const isUser = turn.role === 'user';
            const thinkOpen = Boolean(expandedThink[turn.id]);
            return (
              <div key={turn.id} className={`flex flex-col gap-1 ${isUser ? 'items-end' : 'items-start'}`}>
        <div className="flex items-center gap-2 px-1">
          <span
            className="text-[10px] font-mono-tech uppercase tracking-wider"
            style={{ color: isUser ? 'var(--ink-muted)' : turn.isPi ? 'var(--signal-ok)' : 'var(--signal-accent)' }}
          >
            {isUser
              ? 'You'
              : turn.isPi
                ? 'Pi Agent'
                : persona === 'neutral'
                  ? 'Assistant'
                  : persona === 'opus-hybrid'
                    ? 'ONE-EYE · Opus'
                    : persona === 'opus-raw'
                      ? 'Opus 5.6'
                      : persona === 'custom'
                        ? 'ONE-EYE · Custom'
                        : 'ONE-EYE'}
          </span>
                  {!isUser && turn.content.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        unlockAudioContext();
                        beginSpeechTurn();
                        stopAllSpeech();
                        const { ready } = extractFastClauses(turn.content, true, false);
                        for (const s of ready) {
                          const st = useCockpitStore.getState();
                          enqueueSpeechSentence({
                            text: s,
                            voice: st.selectedVoice,
                            speed: st.voiceSpeed,
                            engine: st.voiceBlend
                              ? 'kokoro'
                              : st.selectedVoice.startsWith('phonon_')
                                ? 'phonon'
                                : ['alba', 'marius', 'javert', 'jean', 'fantine', 'cosette', 'eponine', 'azelma'].includes(st.selectedVoice)
                                  ? 'pocket'
                                  : st.customVoices.some((c) => c.id === st.selectedVoice)
                                    ? 'clone'
                                    : /^[a-z]{2}_/.test(st.selectedVoice)
                                      ? 'kokoro'
                                      : st.voiceEngine,
                            blend: st.voiceBlend,
                            phonon_quant: st.phononQuant,
                            temperature: st.voiceTemp,
                          });
                        }
                      }}
                      className="inline-flex items-center gap-1 text-[10px] font-mono-tech cursor-pointer hover:underline"
                      style={{ color: 'var(--ink-muted)' }}
                      title="Speak this reply aloud"
                    >
                      <Volume2 className="w-3 h-3" />
                      <span>Speak</span>
                    </button>
                  )}
                </div>

                <div
                  className="max-w-[92%] rounded-[6px] px-3 py-2 border space-y-2"
                  style={{
                    backgroundColor: isUser ? 'var(--bg-elevated)' : 'var(--bg-well)',
                    borderColor: isUser ? 'var(--border-default)' : 'var(--border-subtle)',
                  }}
                >
                  {turn.images && turn.images.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {turn.images.map((src, i) => (
                        <img
                          key={i}
                          src={src}
                          alt="Attached"
                          className="h-16 w-16 object-cover rounded-[4px] border"
                          style={{ borderColor: 'var(--border-default)' }}
                        />
                      ))}
                    </div>
                  )}

                  {!isUser && turn.sources && turn.sources.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {turn.sources.map((s, idx) => (
                        <a
                          key={`${s.url}-${idx}`}
                          href={s.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[3px] border text-[10px] font-mono-tech hover:underline"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-secondary)' }}
                        >
                          <span>[{idx + 1}] {s.domain || s.title}</span>
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      ))}
                    </div>
                  )}

                  {!isUser && turn.tools && turn.tools.length > 0 && (
                    <div className="space-y-1">
                      {turn.tools.map((tl, idx) => {
                        const preview = formatToolPreview(tl.args);
                        return (
                          <div
                            key={tl.id ?? `${tl.name}-${idx}`}
                            className="rounded-[4px] border px-2 py-1 font-mono-tech text-[10px] flex items-center justify-between gap-2"
                            style={{
                              borderColor: tl.status === 'error' ? 'var(--signal-err)' : 'var(--border-subtle)',
                              backgroundColor: 'var(--bg-surface)',
                              color: tl.status === 'error' ? 'var(--signal-err)' : tl.status === 'end' ? 'var(--signal-ok)' : 'var(--signal-accent)',
                            }}
                          >
                            <span className="truncate inline-flex items-center gap-1.5 min-w-0">
                              <Wrench className="w-2.5 h-2.5 shrink-0" />
                              <span className="font-medium shrink-0">{tl.name}</span>
                              {preview && (
                                <span className="truncate" style={{ color: 'var(--ink-muted)' }}>
                                  · {preview}
                                </span>
                              )}
                            </span>
                            <span className="uppercase shrink-0">{tl.status}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {!isUser && (turn.thinking || (streaming && turn.id === turns[turns.length - 1]?.id && !turn.content)) && (
                    <div className="rounded-[4px] border px-2 py-1" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}>
                      <button
                        type="button"
                        onClick={() => setExpandedThink((p) => ({ ...p, [turn.id]: !thinkOpen }))}
                        className="w-full flex items-center gap-1 text-[10px] font-mono-tech cursor-pointer"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {thinkOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                        <span>Reasoning {turn.thinking ? `(${turn.thinking.length} chars)` : '(thinking…)'}</span>
                      </button>
                      {streaming && turn.id === turns[turns.length - 1]?.id && !turn.content && (
                        <div className="think-scan-bar mt-1" />
                      )}
                      {thinkOpen && turn.thinking && (
                        <div className="mt-1.5 text-[11px] font-mono-tech whitespace-pre-wrap leading-snug" style={{ color: 'var(--ink-secondary)' }}>
                          {turn.thinking}
                        </div>
                      )}
                    </div>
                  )}

                  {turn.error ? (
                    <div className="text-[11.5px] font-mono-tech" style={{ color: 'var(--signal-err)' }}>
                      {turn.error}
                    </div>
                  ) : isUser ? (
                    <div className="text-[12.5px] whitespace-pre-wrap" style={{ color: 'var(--ink-primary)' }}>
                      {turn.content}
                    </div>
                  ) : (
                    <div style={{ color: 'var(--ink-primary)' }}>
                      {turn.content && <MarkdownBody text={turn.content} />}
                      {streaming && turn.id === turns[turns.length - 1]?.id && <span className="stream-caret" />}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        {searchStatus && (
          <div className="flex items-center gap-2 text-[11px] font-mono-tech px-1" style={{ color: 'var(--signal-accent)' }}>
            {searchStatus.startsWith('Searching') && <span className="search-radar" />}
            <span>{searchStatus}</span>
          </div>
        )}
      </div>

      {/* Metrics Strip */}
      <div
        className="px-3.5 py-1.5 border-t border-b grid grid-cols-5 gap-2 text-[10px] font-mono-tech tnum shrink-0"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-well)' }}
      >
        <div>
          <span style={{ color: 'var(--ink-muted)' }}>TTFT </span>
          <span style={{ color: 'var(--ink-primary)' }}>{lastMetrics?.ttft_s != null ? `${fmtNum(lastMetrics.ttft_s, 2)}s` : '—'}</span>
        </div>
        <div>
          <span style={{ color: 'var(--ink-muted)' }}>PP </span>
          <span style={{ color: 'var(--ink-primary)' }}>{lastMetrics?.pp_tps != null ? `${fmtNum(lastMetrics.pp_tps, 0)}` : '—'}</span>
        </div>
        <div>
          <span style={{ color: 'var(--ink-muted)' }}>TG </span>
          <span style={{ color: 'var(--signal-accent)' }}>{lastMetrics?.tg_tps != null ? `${fmtNum(lastMetrics.tg_tps, 1)} t/s` : '—'}</span>
        </div>
        <div>
          <span style={{ color: 'var(--ink-muted)' }}>TOK </span>
          <span style={{ color: 'var(--ink-primary)' }}>{lastMetrics?.completion_tokens != null ? fmtNum(lastMetrics.completion_tokens) : '—'}</span>
        </div>
        <div className="text-right truncate" style={{ color: speaking ? 'var(--signal-accent)' : recording ? 'var(--signal-ok)' : 'var(--ink-muted)' }}>
          {recording
            ? 'MIC LIVE'
            : speaking
              ? lastTtsTtfaMs != null
                ? `TTS ${lastTtsTtfaMs}ms`
                : 'SPEAKING'
              : transcribing
                ? 'STT…'
                : lastSttMs != null || lastTtsTtfaMs != null
                  ? `${lastSttMs != null ? `S:${lastSttMs}` : ''}${lastSttMs != null && lastTtsTtfaMs != null ? ' ' : ''}${lastTtsTtfaMs != null ? `T:${lastTtsTtfaMs}ms` : ''}`
                  : selectedVoice}
        </div>
      </div>

      {/* Pi Workspace Path Bar (shown when Pi Agent mode is active) */}
      {piMode && (
        <div
          className="px-3 py-1.5 border-t flex items-center gap-2 text-[10.5px] font-mono-tech shrink-0"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-well)' }}
        >
          <Terminal className="w-3 h-3 shrink-0" style={{ color: 'var(--signal-ok)' }} />
          <span style={{ color: 'var(--ink-muted)' }}>cwd</span>
          <input
            type="text"
            value={piCwd}
            onChange={(e) => setPiCwd(e.target.value)}
            className="cockpit-input flex-1 py-0.5 px-2 text-[10.5px] font-mono-tech"
            placeholder="D:\\one-eye"
          />
        </div>
      )}

      {/* Composer */}
      <div className="p-3 space-y-2 shrink-0" style={{ backgroundColor: 'var(--bg-surface)' }}>
        {images.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {images.map((src, idx) => (
              <div key={idx} className="relative">
                <img
                  src={src}
                  alt="Preview"
                  className="h-12 w-12 object-cover rounded-[4px] border"
                  style={{ borderColor: 'var(--border-default)' }}
                />
                <button
                  type="button"
                  onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                  className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full flex items-center justify-center cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-default)', color: 'var(--ink-primary)' }}
                  aria-label="Remove image"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {recording && (
          <div className="space-y-1">
            {pttHeld && (
              <div className="font-mono-tech text-[10px] font-semibold tracking-wider uppercase" style={{ color: 'var(--signal-accent)' }}>
                HOLDING · RELEASE TO SEND
              </div>
            )}
            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--track-bg)' }}>
              <div
                className="h-full transition-[width] duration-75"
                style={{ width: `${Math.min(100, micLevel * 100)}%`, backgroundColor: pttHeld ? 'var(--signal-accent)' : 'var(--signal-ok)' }}
              />
            </div>
          </div>
        )}

        <div className="flex items-end gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) attachFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="cockpit-btn h-[38px] px-2.5"
            onClick={() => fileInputRef.current?.click()}
            title="Attach image for 0-VRAM Qwen4 Vision"
          >
            <ImagePlus className="w-4 h-4" style={{ color: 'var(--ink-secondary)' }} />
          </button>

          <button
            type="button"
            className={recording && !pttHeld ? 'cockpit-btn cockpit-btn-danger h-[38px] px-2.5' : 'cockpit-btn h-[38px] px-2.5'}
            onClick={() => {
              unlockAudioContext();
              if (recording) void stopRecordingAndTranscribe(false);
              else void startRecording(false);
            }}
            disabled={transcribing || pttHeld}
            title={`Toggle Mic dictation (${sttModel} + Silero VAD)`}
          >
            {recording && !pttHeld ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" style={{ color: 'var(--ink-secondary)' }} />}
          </button>

          <button
            type="button"
            className={pttHeld ? 'cockpit-btn cockpit-btn-ignite h-[38px] px-2.5 select-none touch-none' : 'cockpit-btn h-[38px] px-2.5 select-none touch-none font-mono-tech text-[10px]'}
            disabled={transcribing || streaming}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture?.(e.pointerId);
              unlockAudioContext();
              stopAllSpeech();
              if (recording) return;
              pttHeldRef.current = true;
              setPttHeld(true);
              void startRecording(false);
            }}
            onPointerUp={() => {
              if (!pttHeldRef.current) return;
              void stopRecordingAndTranscribe(true);
            }}
            onPointerCancel={() => {
              if (!pttHeldRef.current) return;
              void stopRecordingAndTranscribe(false);
            }}
            title="Push-to-Talk: Hold to speak, release to transcribe & auto-send"
          >
            <span>{pttHeld ? 'REC' : 'PTT'}</span>
          </button>

          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              const items = Array.from(e.clipboardData.items);
              const imgFiles = items.filter((it) => it.type.startsWith('image/')).map((it) => it.getAsFile()).filter(Boolean) as File[];
              if (imgFiles.length > 0) attachFiles(imgFiles);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                unlockAudioContext();
                void sendTurn();
              }
            }}
            placeholder={piMode ? 'Send agentic task to Pi on your PC…' : webSearch ? 'Ask with live web search…' : 'Message ONE-EYE…'}
            className="cockpit-input flex-1 min-h-[38px] max-h-[112px] py-2 resize-none text-[12.5px]"
          />

          {speaking && (
            <button type="button" className="cockpit-btn cockpit-btn-danger h-[38px] px-2.5 font-mono-tech text-[10px]" onClick={stopAllSpeech} title="Interrupt speech">
              <VolumeX className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Stop</span>
            </button>
          )}

          {streaming ? (
            <button type="button" className="cockpit-btn cockpit-btn-danger h-[38px] px-3" onClick={handleStopStream} title="Stop stream">
              <Square className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              className="cockpit-btn cockpit-btn-primary h-[38px] px-3"
              onClick={() => {
                unlockAudioContext();
                void sendTurn();
              }}
              disabled={!input.trim() && images.length === 0}
              aria-label="Send message"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
