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
  ChevronRight,
  Copy,
  Check,
  Trash2,
  Radio,
  ExternalLink,
  Terminal,
  Wrench,
  Menu,
  Plus,
  Brain,
  MessageSquare,
  Search,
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
import type { ChatSessionSummary, ChatTurn, OneEyePersona, ThinkingEffort, WebSearchResult } from '../../types/cockpit';

const THINKING_OPTIONS: Array<{ id: ThinkingEffort; label: string; short: string; maxTokens: number }> = [
  { id: 'off', label: 'Off (Direct)', short: 'Off', maxTokens: 2048 },
  { id: 'low', label: 'Low', short: 'Low', maxTokens: 3072 },
  { id: 'medium', label: 'Medium', short: 'Med', maxTokens: 4096 },
  { id: 'high', label: 'High (Deep)', short: 'High', maxTokens: 12288 },
  { id: 'xhigh', label: 'XHigh (Max)', short: 'XHigh', maxTokens: 24576 },
];

function maxTokensForEffort(effort: ThinkingEffort): number {
  return THINKING_OPTIONS.find((o) => o.id === effort)?.maxTokens ?? 4096;
}

function makeChatId(): string {
  return `chat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function fmtRelativeTime(tsMs: number): string {
  if (!tsMs) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return 'now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86400)}d`;
}

const PROMPT_OPTIONS: Array<{ id: OneEyePersona; label: string; fallbackTok: string }> = [
  { id: 'opus-hybrid', label: 'Opus Hybrid', fallbackTok: '~950 tok' },
  { id: 'opus-raw', label: 'Opus Raw', fallbackTok: '~11K tok' },
  { id: 'one-eye', label: 'ONE-EYE', fallbackTok: '~200 tok' },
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
  const thinkingEffort = useCockpitStore((s) => s.thinkingEffort);
  const setThinkingEffort = useCockpitStore((s) => s.setThinkingEffort);
  const activeChatId = useCockpitStore((s) => s.activeChatId);
  const setActiveChatId = useCockpitStore((s) => s.setActiveChatId);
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
  const [savedChats, setSavedChats] = useState<ChatSessionSummary[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [chatSearch, setChatSearch] = useState('');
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
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const handsFreeRef = useRef(handsFreeVoice);
  handsFreeRef.current = handsFreeVoice;
  const pttHeldRef = useRef(false);
  const vadTimerRef = useRef<number | null>(null);
  const vadSpeechSeenRef = useRef(false);
  const vadLastLoudRef = useRef(0);
  const ackIdxRef = useRef(0);
  const sendTurnRef = useRef<(overrideText?: string, forceSpeak?: boolean) => Promise<void>>(async () => {});
  const chatIdRef = useRef<string>(activeChatId || makeChatId());
  const turnsRef = useRef<ChatTurn[]>(turns);
  turnsRef.current = turns;
  const hydratedRef = useRef(false);

  const refreshChatList = async () => {
    try {
      const res = await api.chatsList();
      setSavedChats(res.chats || []);
      return res.chats || [];
    } catch {
      return [];
    }
  };

  const persistChatNow = async (cid: string, listTurns: ChatTurn[]) => {
    if (!cid || listTurns.length === 0) return;
    try {
      const st = useCockpitStore.getState();
      const res = await api.chatSave(cid, {
        persona: st.persona,
        thinking_effort: st.thinkingEffort,
        pi_mode: st.piMode,
        turns: listTurns,
      });
      if (res.ok && res.chat) {
        setSavedChats((prev) => [res.chat, ...prev.filter((c) => c.id !== res.chat.id)]);
      }
    } catch {
      // keep chat smooth even if backend momentarily recycles
    }
  };

  // Hydrate saved chats + restore active conversation on mount
  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    void (async () => {
      const list = await refreshChatList();
      const wantedId = useCockpitStore.getState().activeChatId;
      if (wantedId && list.some((c) => c.id === wantedId)) {
        try {
          const doc = await api.chatGet(wantedId);
          if (turnsRef.current.length === 0 && Array.isArray(doc.turns)) {
            chatIdRef.current = doc.id;
            setTurns(doc.turns);
            const lastWithMetrics = [...doc.turns].reverse().find((t) => t.metrics);
            setLastMetrics(lastWithMetrics?.metrics ?? null);
          }
        } catch {
          // ignore
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced auto-save while chatting
  useEffect(() => {
    if (turns.length === 0) return;
    const cid = chatIdRef.current;
    if (activeChatId !== cid) setActiveChatId(cid);
    const delay = streaming ? 1800 : 250;
    const timer = window.setTimeout(() => {
      void persistChatNow(cid, turns);
    }, delay);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turns, streaming]);

  const handleNewChat = () => {
    if (streaming) {
      abortRef.current?.abort();
      if (piMode) void api.piStop().catch(() => {});
    }
    stopAllSpeech();
    const freshId = makeChatId();
    chatIdRef.current = freshId;
    setActiveChatId(freshId);
    setTurns([]);
    setLastMetrics(null);
    setSearchStatus(null);
    setDrawerOpen(false);
  };

  const handleSelectChat = async (summary: ChatSessionSummary) => {
    if (streaming) {
      abortRef.current?.abort();
      if (piMode) void api.piStop().catch(() => {});
    }
    stopAllSpeech();
    try {
      const doc = await api.chatGet(summary.id);
      chatIdRef.current = doc.id;
      setActiveChatId(doc.id);
      setTurns(Array.isArray(doc.turns) ? doc.turns : []);
      const lastWithMetrics = [...(doc.turns || [])].reverse().find((t) => t.metrics);
      setLastMetrics(lastWithMetrics?.metrics ?? null);
      if (doc.thinking_effort) setThinkingEffort(doc.thinking_effort);
      setDrawerOpen(false);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Failed to load chat');
    }
  };

  const handleDeleteChat = async (id: string) => {
    try {
      await api.chatDelete(id);
      setSavedChats((prev) => prev.filter((c) => c.id !== id));
      if (chatIdRef.current === id) {
        const freshId = makeChatId();
        chatIdRef.current = freshId;
        setActiveChatId(null);
        setTurns([]);
        setLastMetrics(null);
      }
      pushToast('ok', 'Chat deleted');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Failed to delete chat');
    }
  };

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

  // Auto-resize composer textarea cleanly (exact 38px single line, zero spurious scrollbar)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '38px';
    const next = Math.min(112, Math.max(38, el.scrollHeight));
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > 112 ? 'auto' : 'hidden';
  }, [input]);

  // Close chat drawer smoothly on Escape
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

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
            thinking: thinkingEffort,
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
          max_tokens: maxTokensForEffort(thinkingEffort),
          temperature: 0.65,
          reasoning_effort: thinkingEffort,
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
        thinking: thinkingEffort,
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

  const filteredChats = chatSearch.trim()
    ? savedChats.filter(
        (c) =>
          c.title.toLowerCase().includes(chatSearch.trim().toLowerCase()) ||
          c.preview.toLowerCase().includes(chatSearch.trim().toLowerCase()),
      )
    : savedChats;

  return (
    <section
      aria-label="ONE-EYE Multi-Turn Chat and Voice Console"
      className="relative surface-panel reg-frame rounded-[6px] flex flex-col h-[560px] lg:h-full min-h-0 min-w-0 overflow-hidden"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files?.length) attachFiles(e.dataTransfer.files);
      }}
    >
      {/* Smooth GPU-Composited Slide-Over Previous Chats Drawer */}
      <div
        className="drawer-root absolute inset-0 z-30 flex"
        data-open={drawerOpen ? 'true' : 'false'}
        aria-hidden={!drawerOpen}
      >
        <aside
          aria-label="Previous chats"
          className="drawer-panel relative z-10 w-[264px] max-w-[85%] h-full border-r flex flex-col shadow-2xl"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
        >
          <div
            className="px-2.5 py-2 border-b flex items-center justify-between gap-2 shrink-0"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-well)' }}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <MessageSquare className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--signal-accent)' }} />
              <span className="font-display font-bold text-[10.5px] tracking-[0.1em] uppercase" style={{ color: 'var(--ink-primary)' }}>
                Chats
              </span>
              <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--ink-muted)' }}>
                ({savedChats.length})
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                tabIndex={drawerOpen ? 0 : -1}
                onClick={handleNewChat}
                className="cockpit-btn py-0.5 px-1.5 text-[9.5px] font-mono-tech"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--signal-accent)' }}
                title="Start a new chat"
              >
                <Plus className="w-2.5 h-2.5" />
                <span>New</span>
              </button>
              <button
                type="button"
                tabIndex={drawerOpen ? 0 : -1}
                onClick={() => setDrawerOpen(false)}
                className="cockpit-btn py-0.5 px-1"
                aria-label="Close chat history"
              >
                <X className="w-3 h-3" style={{ color: 'var(--ink-muted)' }} />
              </button>
            </div>
          </div>

          <div className="p-2 border-b shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="relative flex items-center">
              <Search className="w-3 h-3 absolute left-2.5 pointer-events-none" style={{ color: 'var(--ink-muted)' }} />
              <input
                type="text"
                tabIndex={drawerOpen ? 0 : -1}
                value={chatSearch}
                onChange={(e) => setChatSearch(e.target.value)}
                placeholder="Filter chats…"
                className="cockpit-input w-full py-1 pr-2 text-[10.5px] font-mono-tech"
                style={{ paddingLeft: '26px' }}
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
            {filteredChats.length === 0 ? (
              <div className="px-2.5 py-6 text-center text-[11px] font-mono-tech" style={{ color: 'var(--ink-muted)' }}>
                {savedChats.length === 0 ? 'No saved chats yet. Send a message to begin.' : 'No matching chats.'}
              </div>
            ) : (
              filteredChats.map((c, idx) => {
                const isActive = c.id === chatIdRef.current && turns.length > 0;
                return (
                  <div
                    key={c.id}
                    className="drawer-item group rounded-[4px] border px-2 py-1.5 flex items-start justify-between gap-1.5"
                    style={{
                      borderColor: isActive ? 'var(--signal-accent)' : 'var(--border-subtle)',
                      backgroundColor: isActive ? 'var(--signal-accent-dim)' : 'var(--bg-well)',
                      transitionDelay: drawerOpen ? `${Math.min(idx * 24, 160)}ms` : '0ms',
                    }}
                  >
                    <button
                      type="button"
                      tabIndex={drawerOpen ? 0 : -1}
                      onClick={() => void handleSelectChat(c)}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="text-[11px] font-medium truncate" style={{ color: 'var(--ink-primary)' }}>
                        {c.title}
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5 text-[9.5px] font-mono-tech" style={{ color: 'var(--ink-muted)' }}>
                        <span>{c.turn_count} msg</span>
                        <span>·</span>
                        <span>{fmtRelativeTime(c.updated_at)}</span>
                        {(c.thinking_effort === 'high' || c.thinking_effort === 'xhigh') && (
                          <span style={{ color: 'var(--signal-accent)' }}>· {c.thinking_effort.toUpperCase()}</span>
                        )}
                      </div>
                    </button>
                    <button
                      type="button"
                      tabIndex={drawerOpen ? 0 : -1}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteChat(c.id);
                      }}
                      className="opacity-60 group-hover:opacity-100 p-1 rounded hover:bg-black/20 transition-opacity duration-150 cursor-pointer shrink-0"
                      title="Delete chat"
                      aria-label={`Delete chat ${c.title}`}
                    >
                      <Trash2 className="w-3 h-3" style={{ color: 'var(--ink-muted)' }} />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>
        <button
          type="button"
          tabIndex={-1}
          aria-label="Dismiss chat history backdrop"
          onClick={() => setDrawerOpen(false)}
          className="drawer-backdrop flex-1 bg-black/55 cursor-default"
        />
      </div>

      {/* Top Quiet Header Bar + Guaranteed Single-Line Controls Row */}
      <div
        className="px-2.5 py-2 border-b flex flex-col gap-1.5 shrink-0"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-well)' }}
      >
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => {
                setDrawerOpen((v) => !v);
                void refreshChatList();
              }}
              className="cockpit-btn py-0.5 px-1.5 shrink-0"
              style={
                drawerOpen
                  ? { borderColor: 'var(--signal-accent)', color: 'var(--signal-accent)', backgroundColor: 'var(--signal-accent-dim)' }
                  : undefined
              }
              title={`Previous chats (${savedChats.length})`}
              aria-label="Toggle chat history"
            >
              <Menu
                className="w-3 h-3 transition-transform duration-200 ease-out"
                style={{ transform: drawerOpen ? 'rotate(90deg) scale(0.95)' : 'rotate(0deg)' }}
              />
              {savedChats.length > 0 && (
                <span className="font-mono-tech text-[9px] tnum">{savedChats.length}</span>
              )}
            </button>

            <button
              type="button"
              onClick={handleNewChat}
              className="cockpit-btn py-0.5 px-1 shrink-0"
              title="New chat"
              aria-label="New chat"
            >
              <Plus className="w-3 h-3" style={{ color: 'var(--ink-secondary)' }} />
            </button>

            <span className="font-display font-bold text-[11px] tracking-[0.1em] uppercase truncate" style={{ color: 'var(--ink-primary)' }}>
              Console
            </span>
            <span className="font-mono-tech text-[9.5px] shrink-0" style={{ color: engineReady ? 'var(--signal-ok)' : 'var(--ink-muted)' }}>
              {engineReady ? `:${snapshot?.engine.port ?? 8080}` : 'standby'}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <div
              className="inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-0.5"
              style={{
                borderColor:
                  thinkingEffort === 'high' || thinkingEffort === 'xhigh'
                    ? 'var(--signal-accent)'
                    : 'var(--border-default)',
                backgroundColor:
                  thinkingEffort === 'high' || thinkingEffort === 'xhigh'
                    ? 'var(--signal-accent-dim)'
                    : 'var(--bg-elevated)',
              }}
              title="Thinking effort level (applies to ONE-EYE Chat & Pi Agent)"
            >
              <Brain
                className="w-2.5 h-2.5 shrink-0"
                style={{
                  color:
                    thinkingEffort === 'off'
                      ? 'var(--ink-muted)'
                      : thinkingEffort === 'high' || thinkingEffort === 'xhigh'
                        ? 'var(--signal-accent)'
                        : 'var(--ink-secondary)',
                }}
              />
              <select
                aria-label="Thinking level"
                value={thinkingEffort}
                onChange={(e) => setThinkingEffort(e.target.value as ThinkingEffort)}
                className="bg-transparent border-none outline-none font-mono-tech text-[9.5px] cursor-pointer pr-0.5"
                style={{
                  color:
                    thinkingEffort === 'off'
                      ? 'var(--ink-muted)'
                      : thinkingEffort === 'high' || thinkingEffort === 'xhigh'
                        ? 'var(--signal-accent)'
                        : 'var(--ink-primary)',
                }}
              >
                {THINKING_OPTIONS.map((opt) => (
                  <option
                    key={opt.id}
                    value={opt.id}
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--ink-primary)' }}
                  >
                    Think: {opt.short}
                  </option>
                ))}
              </select>
            </div>

            {turns.length > 0 && (
              <button
                type="button"
                onClick={handleNewChat}
                className="cockpit-btn py-0.5 px-1.5 shrink-0"
                title="Start fresh chat (current chat is saved in history)"
              >
                <Trash2 className="w-2.5 h-2.5" style={{ color: 'var(--ink-muted)' }} />
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 flex-nowrap overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => void handleOpenPiTerminal()}
            className="cockpit-btn py-1 px-1.5 text-[10px] font-mono-tech whitespace-nowrap shrink-0"
            title="Launch Windows Terminal running Pi agent in selected workspace"
          >
            <Terminal className="w-2.5 h-2.5" style={{ color: 'var(--signal-accent)' }} />
            <span>Pi</span>
          </button>

          <button
            type="button"
            onClick={() => setPiMode(!piMode)}
            className="cockpit-btn py-1 px-1.5 text-[10px] font-mono-tech whitespace-nowrap shrink-0"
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
            className="cockpit-input py-0.5 pl-1.5 pr-4 text-[10px] font-mono-tech w-auto max-w-[104px] shrink-0"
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
            className="cockpit-btn py-1 px-1.5 text-[10px] font-mono-tech whitespace-nowrap shrink-0"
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
            className="cockpit-btn py-1 px-1.5 text-[10px] font-mono-tech whitespace-nowrap shrink-0"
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
            className="cockpit-btn py-1 px-1.5 text-[10px] font-mono-tech whitespace-nowrap shrink-0"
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
            className="cockpit-btn py-1 px-1.5 text-[10px] font-mono-tech whitespace-nowrap shrink-0"
            style={
              sttModel === 'tinyasr-fa'
                ? { borderColor: 'var(--border-strong)', color: 'var(--signal-accent)', backgroundColor: 'var(--signal-accent-dim)' }
                : undefined
            }
            title="Toggle Mic STT Language: EN (Telegram TinyASR EN) ↔ FA (Telegram TinyASR Persian)"
          >
            <span>{sttModel === 'tinyasr-fa' ? 'FA' : 'EN'}</span>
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
            className="cockpit-btn py-1 px-1.5 text-[10px] font-mono-tech whitespace-nowrap shrink-0"
            style={
              handsFreeVoice
                ? { borderColor: 'var(--signal-ok)', color: 'var(--signal-ok)', backgroundColor: 'var(--signal-ok-dim)' }
                : undefined
            }
            title={handsFreeVoice ? 'Hands-free Live Loop ON (click to stop)' : 'Hands-free voice loop: Speak → STT → Qwen4 → TTS'}
          >
            <Radio className="w-2.5 h-2.5" />
            <span>Live</span>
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
              <div key={turn.id} className={`msg-enter flex flex-col gap-1 ${isUser ? 'items-end' : 'items-start'}`}>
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
                            className="tool-pill-enter rounded-[4px] border px-2 py-1 font-mono-tech text-[10px] flex items-center justify-between gap-2 transition-colors duration-150"
                            style={{
                              borderColor: tl.status === 'error' ? 'var(--signal-err)' : 'var(--border-subtle)',
                              backgroundColor: 'var(--bg-surface)',
                              color: tl.status === 'error' ? 'var(--signal-err)' : tl.status === 'end' ? 'var(--signal-ok)' : 'var(--signal-accent)',
                            }}
                          >
                            <span className="truncate inline-flex items-center gap-1.5 min-w-0">
                              <Wrench className={`w-2.5 h-2.5 shrink-0 ${tl.status === 'start' ? 'animate-pulse' : ''}`} />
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
                        <ChevronRight
                          className="w-3 h-3 transition-transform duration-200 ease-out"
                          style={{ transform: thinkOpen ? 'rotate(90deg)' : 'rotate(0deg)' }}
                        />
                        <span>Reasoning {turn.thinking ? `(${turn.thinking.length} chars)` : '(thinking…)'}</span>
                      </button>
                      {streaming && turn.id === turns[turns.length - 1]?.id && !turn.content && (
                        <div className="think-scan-bar mt-1" />
                      )}
                      {turn.thinking && (
                        <div className="accordion-grid" data-open={thinkOpen ? 'true' : 'false'}>
                          <div className="accordion-inner">
                            <div className="mt-1.5 text-[11px] font-mono-tech whitespace-pre-wrap leading-snug" style={{ color: 'var(--ink-secondary)' }}>
                              {turn.thinking}
                            </div>
                          </div>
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
        className="px-3 py-1.5 border-t border-b flex items-center justify-between gap-2 text-[10px] font-mono-tech tnum shrink-0"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-well)' }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="whitespace-nowrap">
            <span style={{ color: 'var(--ink-muted)' }}>TTFT </span>
            <span style={{ color: 'var(--ink-primary)' }}>{lastMetrics?.ttft_s != null ? `${fmtNum(lastMetrics.ttft_s, 2)}s` : '—'}</span>
          </div>
          <div className="whitespace-nowrap">
            <span style={{ color: 'var(--ink-muted)' }}>PP </span>
            <span style={{ color: 'var(--ink-primary)' }}>{lastMetrics?.pp_tps != null ? `${fmtNum(lastMetrics.pp_tps, 0)}` : '—'}</span>
          </div>
          <div className="whitespace-nowrap">
            <span style={{ color: 'var(--ink-muted)' }}>TG </span>
            <span style={{ color: 'var(--signal-accent)' }}>{lastMetrics?.tg_tps != null ? `${fmtNum(lastMetrics.tg_tps, 1)} t/s` : '—'}</span>
          </div>
          <div className="whitespace-nowrap">
            <span style={{ color: 'var(--ink-muted)' }}>TOK </span>
            <span style={{ color: 'var(--ink-primary)' }}>{lastMetrics?.completion_tokens != null ? fmtNum(lastMetrics.completion_tokens) : '—'}</span>
          </div>
        </div>
        <div className="text-right truncate shrink-0 max-w-[130px]" style={{ color: speaking ? 'var(--signal-accent)' : recording ? 'var(--signal-ok)' : 'var(--ink-muted)' }}>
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
            ref={textareaRef}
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
            className="cockpit-input flex-1 h-[38px] min-h-[38px] max-h-[112px] py-[8px] px-2.5 leading-[20px] resize-none overflow-hidden text-[12.5px] transition-[height,border-color] duration-150 ease-out"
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
