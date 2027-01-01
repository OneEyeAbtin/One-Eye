import { create } from 'zustand';
import type {
  CustomVoice,
  DockTab,
  EngineInfo,
  EngineKind,
  ExpertHeatResponse,
  LintResponse,
  LogEntry,
  MissionPad,
  MmprojCard,
  ModelCard,
  OneEyePersona,
  OneEyeVisualMode,
  ProfileRecord,
  PromptRecord,
  SkillsResponse,
  SttModelName,
  TelemetrySnapshot,
  ThinkingEffort,
  TopView,
  VoiceStatus,
  VoiceSynthEngine,
} from '../types/cockpit';
import { createTelemetryRingBuffer, pushTelemetrySample } from '../lib/ringBuffer';
import type { ThemeId } from '../lib/theme';

const MAX_LOG_LINES = 2000;
const THEME_STORAGE_KEY = 'oneeye.theme.v1';
const VISUAL_MODE_KEY = 'oneeye.visualMode.v1';
const VISION_KEY = 'cockpit.visionEnabled.v1';
const CTX_OVERRIDE_KEY = 'oneeye.ctxOverride.v1';
const PROMPT_MODE_KEY = 'oneeye.promptMode.v1';
const VOICE_KEY = 'oneeye.voice.v3';
const VOICE_SPEED_KEY = 'oneeye.voiceSpeed.v1';
const VOICE_TEMP_KEY = 'oneeye.voiceTemp.v1';
const STT_MODEL_KEY = 'oneeye.sttModel.v3';
const THINKING_EFFORT_KEY = 'oneeye.thinkingEffort.v1';
const ACTIVE_CHAT_ID_KEY = 'oneeye.activeChatId.v1';

function loadSavedThinkingEffort(): ThinkingEffort {
  try {
    const raw = localStorage.getItem(THINKING_EFFORT_KEY);
    if (raw === 'off' || raw === 'low' || raw === 'medium' || raw === 'high' || raw === 'xhigh') {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'medium';
}

function loadSavedActiveChatId(): string | null {
  try {
    const raw = localStorage.getItem(ACTIVE_CHAT_ID_KEY);
    if (raw && /^[a-zA-Z0-9_-]{3,64}$/.test(raw)) return raw;
  } catch {
    // ignore
  }
  return null;
}

function loadSavedVision(): boolean {
  try {
    return localStorage.getItem(VISION_KEY) === '1';
  } catch {
    return false;
  }
}

const VALID_CTX_OVERRIDES = [16384, 32768, 65536, 131072, 262144, 524288];

function loadSavedContextOverride(): number | null {
  try {
    const raw = localStorage.getItem(CTX_OVERRIDE_KEY);
    if (!raw) return null;
    const n = Number(raw);
    if (VALID_CTX_OVERRIDES.includes(n)) return n;
  } catch {
    // ignore
  }
  return null;
}

function loadSavedVisualMode(): OneEyeVisualMode {
  try {
    const raw = localStorage.getItem(VISUAL_MODE_KEY);
    if (raw === 'three' || raw === 'blackhole-classic' || raw === 'blackhole' || raw === 'tokamak' || raw === 'ascii') return raw;
  } catch {
    // ignore
  }
  return 'three';
}

function loadSavedTheme(): ThemeId {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (
      raw === 'one-eye-kakugan' ||
      raw === 'nerv-amber' ||
      raw === 'eva-unit01' ||
      raw === 'sovereign-gold' ||
      raw === 'stark-cyan' ||
      raw === 'emerald-matrix' ||
      raw === 'cobalt-avionics' ||
      raw === 'sakura-ronin' ||
      raw === 'solar-flare' ||
      raw === 'ultraviolet-synth' ||
      raw === 'arctic-ghost' ||
      raw === 'paper-daylight'
    ) {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'one-eye-kakugan';
}

function loadSavedPersona(): OneEyePersona {
  try {
    const raw = localStorage.getItem(PROMPT_MODE_KEY);
    if (
      raw === 'opus-hybrid' ||
      raw === 'opus-raw' ||
      raw === 'one-eye' ||
      raw === 'custom' ||
      raw === 'neutral'
    ) {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'opus-hybrid';
}

function loadSavedVoice(): string {
  try {
    return localStorage.getItem(VOICE_KEY) || 'af_heart';
  } catch {
    return 'af_heart';
  }
}

function inferEngineFromVoice(voice: string): VoiceSynthEngine {
  if (voice === 'fa_amir' || voice === 'fa_gyro' || voice === 'fa_ganji') return 'piper_fa';
  if (voice.startsWith('phonon_')) return 'phonon';
  if (['alba', 'marius', 'javert', 'jean', 'fantine', 'cosette', 'eponine', 'azelma'].includes(voice)) return 'pocket';
  if (voice.startsWith('instant_')) return 'instant';
  if (/^[a-z]{2}_/.test(voice)) return 'kokoro';
  return 'kokoro';
}

function loadSavedVoiceSpeed(): number {
  try {
    const n = parseFloat(localStorage.getItem(VOICE_SPEED_KEY) || '1.05');
    if (Number.isFinite(n) && n >= 0.6 && n <= 1.8) return n;
  } catch {
    // ignore
  }
  return 1.05;
}

function loadSavedVoiceTemp(): number {
  try {
    const n = parseFloat(localStorage.getItem(VOICE_TEMP_KEY) || '0.72');
    if (Number.isFinite(n) && n >= 0.2 && n <= 1.0) return n;
  } catch {
    // ignore
  }
  return 0.72;
}

function loadInitialView(): TopView {
  try {
    const p = window.location.pathname.toLowerCase();
    if (p === '/nerv' || p.startsWith('/nerv/')) return 'nerv';
    if (p === '/legacy' || p.startsWith('/legacy/')) return 'legacy';
  } catch {
    // ignore
  }
  return 'one-eye';
}

function loadSavedSttModel(): SttModelName {
  try {
    const raw = localStorage.getItem(STT_MODEL_KEY);
    if (
      raw === 'tinyasr' ||
      raw === 'tinyasr-fa' ||
      raw === 'moonshine' ||
      raw === 'sensevoice' ||
      raw === 'tiny.en' ||
      raw === 'small.en' ||
      raw === 'base.en'
    ) {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'tinyasr';
}

// Mutable external ring buffer read directly by uPlot without causing React re-renders.
export const telemetryRingBuffer = createTelemetryRingBuffer();

type TelemetryListener = (snap: TelemetrySnapshot) => void;
const telemetryListeners = new Set<TelemetryListener>();
export function subscribeTelemetry(listener: TelemetryListener): () => void {
  telemetryListeners.add(listener);
  return () => {
    telemetryListeners.delete(listener);
  };
}

export interface ToastMessage {
  id: number;
  kind: 'info' | 'ok' | 'warn' | 'err';
  text: string;
}

interface CockpitStore {
  // Connection & live telemetry
  wsConnected: boolean;
  snapshot: TelemetrySnapshot | null;
  lastTelemetryAt: number | null;
  theme: ThemeId;
  themeVersion: number;

  // Sprint 8-10 Top-level navigation, Pi Agent & ONE-EYE settings
  activeView: TopView;
  oneEyeMode: OneEyeVisualMode;
  persona: OneEyePersona;
  thinkingEffort: ThinkingEffort;
  activeChatId: string | null;
  piMode: boolean;
  piCwd: string;
  handsFreeVoice: boolean;
  autoSpeak: boolean;
  selectedVoice: string;
  voiceSpeed: number;
  voiceTemp: number;
  voiceEngine: VoiceSynthEngine;
  voiceBlend: string | null;
  phononQuant: 'q8_0' | 'q4_0' | 'q4k' | 'f32';
  sttModel: SttModelName;
  lastSttMs: number | null;
  lastTtsTtfaMs: number | null;
  voiceStatus: VoiceStatus | null;
  kokoroVoices: string[];
  customVoices: CustomVoice[];

  // Sub-tab inside SYSTEMS view (and legacy compat for Dock)
  dockOpen: boolean;
  activeTab: DockTab;
  activePresetId: string;

  // Control plane selections
  selectedEngineKind: EngineKind;
  selectedProfileId: string | null;
  selectedModelPath: string | null;
  selectedMmprojPath: string | null;

  // Loaded backend registries
  missions: MissionPad[];
  selectedMissionId: string | null;
  engines: EngineInfo[];
  profiles: ProfileRecord[];
  prompts: PromptRecord[];
  models: ModelCard[];
  mmprojs: MmprojCard[];
  modelsScanMs: number | null;
  modelsScannedDirs: string[];
  expertHeat: ExpertHeatResponse | null;
  lint: LintResponse | null;
  skills: SkillsResponse | null;
  logs: LogEntry[];
  busyAction: string | null;
  toasts: ToastMessage[];
  reactorFx: { mode: 'ignite' | 'cooldown' | 'stream' | 'speak'; nonce: number } | null;
  visionEnabled: boolean;
  contextOverride: number | null;
  pendingChatQuery: string | null;

  // Actions
  setWsConnected: (connected: boolean) => void;
  ingestSnapshot: (snap: TelemetrySnapshot) => void;
  appendLog: (entry: LogEntry) => void;
  clearLogs: () => void;
  setTheme: (theme: ThemeId) => void;
  setActiveView: (view: TopView) => void;
  setOneEyeMode: (mode: OneEyeVisualMode) => void;
  setPersona: (persona: OneEyePersona) => void;
  setThinkingEffort: (effort: ThinkingEffort) => void;
  setActiveChatId: (chatId: string | null) => void;
  setPiMode: (enabled: boolean) => void;
  setPiCwd: (cwd: string) => void;
  setHandsFreeVoice: (enabled: boolean) => void;
  setAutoSpeak: (enabled: boolean) => void;
  setSelectedVoice: (voice: string) => void;
  setVoiceSpeed: (speed: number) => void;
  setVoiceTemp: (temp: number) => void;
  setVoiceEngine: (engine: VoiceSynthEngine) => void;
  setVoiceBlend: (blend: string | null) => void;
  setPhononQuant: (quant: 'q8_0' | 'q4_0' | 'q4k' | 'f32') => void;
  setSttModel: (model: SttModelName) => void;
  setVoiceLatency: (opts: { sttMs?: number | null; ttsTtfaMs?: number | null }) => void;
  setVoiceStatus: (status: VoiceStatus | null) => void;
  setVoiceLists: (kokoro: string[], custom: CustomVoice[]) => void;

  toggleDock: (tab?: DockTab) => void;
  setDockOpen: (open: boolean) => void;
  setActiveTab: (tab: DockTab) => void;
  setActivePresetId: (id: string) => void;
  setMissions: (missions: MissionPad[]) => void;
  setSelectedMissionId: (id: string | null) => void;
  setSelectedEngineKind: (kind: EngineKind) => void;
  setSelectedProfileId: (id: string | null) => void;
  setSelectedModelPath: (path: string | null) => void;
  setSelectedMmprojPath: (path: string | null) => void;
  setEngines: (engines: EngineInfo[]) => void;
  setProfiles: (profiles: ProfileRecord[]) => void;
  upsertProfile: (profile: ProfileRecord) => void;
  setPrompts: (prompts: PromptRecord[]) => void;
  upsertPrompt: (prompt: PromptRecord) => void;
  setModelsPayload: (models: ModelCard[], mmprojs: MmprojCard[], scanMs: number, dirs: string[]) => void;
  setExpertHeat: (heat: ExpertHeatResponse) => void;
  setLint: (lint: LintResponse | null) => void;
  setSkills: (skills: SkillsResponse | null) => void;
  setBusyAction: (action: string | null) => void;
  triggerReactorFx: (mode: 'ignite' | 'cooldown' | 'stream' | 'speak') => void;
  setVisionEnabled: (enabled: boolean) => void;
  setContextOverride: (ctx: number | null) => void;
  setPendingChatQuery: (query: string | null) => void;
  pushToast: (kind: ToastMessage['kind'], text: string) => void;
  dismissToast: (id: number) => void;
}

let toastSeq = 1;

export const useCockpitStore = create<CockpitStore>((set, get) => ({
  wsConnected: false,
  snapshot: null,
  lastTelemetryAt: null,
  theme: loadSavedTheme(),
  themeVersion: 0,

  activeView: loadInitialView(),
  oneEyeMode: loadSavedVisualMode(),
  persona: loadSavedPersona(),
  thinkingEffort: loadSavedThinkingEffort(),
  activeChatId: loadSavedActiveChatId(),
  piMode: false,
  piCwd: 'D:\\one-eye',
  handsFreeVoice: false,
  autoSpeak: false,
  selectedVoice: loadSavedVoice(),
  voiceSpeed: loadSavedVoiceSpeed(),
  voiceTemp: loadSavedVoiceTemp(),
  voiceEngine: inferEngineFromVoice(loadSavedVoice()),
  voiceBlend: null,
  phononQuant: 'q8_0',
  sttModel: loadSavedSttModel(),
  lastSttMs: null,
  lastTtsTtfaMs: null,
  voiceStatus: null,
  kokoroVoices: [],
  customVoices: [],

  dockOpen: true,
  activeTab: 'models',
  activePresetId: 'qwen4-64k-edge',

  selectedEngineKind: 'polystrata-18',
  selectedProfileId: null,
  selectedModelPath: null,
  selectedMmprojPath: null,

  missions: [],
  selectedMissionId: 'qwen4-64k-edge',
  engines: [],
  profiles: [],
  prompts: [],
  models: [],
  mmprojs: [],
  modelsScanMs: null,
  modelsScannedDirs: [],
  expertHeat: null,
  lint: null,
  skills: null,
  logs: [],
  busyAction: null,
  toasts: [],
  reactorFx: null,
  visionEnabled: loadSavedVision(),
  contextOverride: loadSavedContextOverride(),
  pendingChatQuery: null,

  setWsConnected: (connected) => set({ wsConnected: connected }),

  ingestSnapshot: (snap) => {
    pushTelemetrySample(telemetryRingBuffer, snap);
    telemetryListeners.forEach((fn) => fn(snap));
    set({ snapshot: snap, lastTelemetryAt: Date.now() });
  },

  appendLog: (entry) =>
    set((state) => {
      const next =
        state.logs.length >= MAX_LOG_LINES
          ? [...state.logs.slice(state.logs.length - MAX_LOG_LINES + 1), entry]
          : [...state.logs, entry];
      return { logs: next };
    }),

  clearLogs: () => set({ logs: [] }),

  setTheme: (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
    set((state) => ({ theme, themeVersion: state.themeVersion + 1 }));
  },

  setActiveView: (view) => {
    try {
      const target = view === 'legacy' ? '/legacy' : view === 'nerv' ? '/nerv' : '/';
      if (window.location.pathname !== target) {
        window.history.pushState(null, '', target);
      }
    } catch {
      // ignore
    }
    set({ activeView: view });
  },

  setOneEyeMode: (mode) => {
    try {
      localStorage.setItem(VISUAL_MODE_KEY, mode);
    } catch {
      // ignore
    }
    set({ oneEyeMode: mode });
  },

  setPersona: (persona) => {
    try {
      localStorage.setItem(PROMPT_MODE_KEY, persona);
    } catch {
      // ignore
    }
    set({ persona });
  },
  setThinkingEffort: (effort) => {
    try {
      localStorage.setItem(THINKING_EFFORT_KEY, effort);
    } catch {
      // ignore
    }
    set({ thinkingEffort: effort });
  },
  setActiveChatId: (chatId) => {
    try {
      if (chatId) localStorage.setItem(ACTIVE_CHAT_ID_KEY, chatId);
      else localStorage.removeItem(ACTIVE_CHAT_ID_KEY);
    } catch {
      // ignore
    }
    set({ activeChatId: chatId });
  },
  setPiMode: (enabled) => set({ piMode: enabled }),
  setPiCwd: (cwd) => set({ piCwd: cwd }),
  setHandsFreeVoice: (enabled) => set({ handsFreeVoice: enabled }),
  setAutoSpeak: (enabled) => set({ autoSpeak: enabled }),

  setSelectedVoice: (voice) => {
    try {
      localStorage.setItem(VOICE_KEY, voice);
    } catch {
      // ignore
    }
    set({ selectedVoice: voice });
  },

  setVoiceSpeed: (speed) => {
    try {
      localStorage.setItem(VOICE_SPEED_KEY, String(speed));
    } catch {
      // ignore
    }
    set({ voiceSpeed: speed });
  },

  setVoiceTemp: (temp) => {
    try {
      localStorage.setItem(VOICE_TEMP_KEY, String(temp));
    } catch {
      // ignore
    }
    set({ voiceTemp: temp });
  },

  setVoiceEngine: (engine) => set({ voiceEngine: engine }),
  setVoiceBlend: (blend) => set({ voiceBlend: blend }),
  setPhononQuant: (quant) => set({ phononQuant: quant }),

  setSttModel: (model) => {
    try {
      localStorage.setItem(STT_MODEL_KEY, model);
    } catch {
      // ignore
    }
    set({ sttModel: model });
  },

  setVoiceLatency: ({ sttMs, ttsTtfaMs }) =>
    set((state) => ({
      lastSttMs: sttMs !== undefined ? sttMs : state.lastSttMs,
      lastTtsTtfaMs: ttsTtfaMs !== undefined ? ttsTtfaMs : state.lastTtsTtfaMs,
    })),

  setVoiceStatus: (status) => set({ voiceStatus: status }),
  setVoiceLists: (kokoro, custom) => set({ kokoroVoices: kokoro, customVoices: custom }),

  toggleDock: (tab) => {
    const { dockOpen, activeTab } = get();
    if (!tab) {
      set({ dockOpen: !dockOpen });
      return;
    }
    if (dockOpen && activeTab === tab) {
      set({ dockOpen: false });
    } else {
      set({ dockOpen: true, activeTab: tab });
    }
  },

  setDockOpen: (open) => set({ dockOpen: open }),
  setActiveTab: (tab) => {
    if (tab === 'engine') {
      set({ activeView: 'launch', activeTab: tab, dockOpen: true });
    } else if (tab === 'bench') {
      set({ activeView: 'one-eye', activeTab: tab });
    } else {
      set({ activeView: 'systems', activeTab: tab, dockOpen: true });
    }
  },
  setActivePresetId: (id) => set({ activePresetId: id }),
  setMissions: (missions) => set({ missions }),
  setSelectedMissionId: (id) => set({ selectedMissionId: id }),
  setSelectedEngineKind: (kind) => set({ selectedEngineKind: kind }),
  setSelectedProfileId: (id) => set({ selectedProfileId: id }),
  setSelectedModelPath: (path) => set({ selectedModelPath: path }),
  setSelectedMmprojPath: (path) => set({ selectedMmprojPath: path }),
  setEngines: (engines) => set({ engines }),
  setProfiles: (profiles) => set({ profiles }),
  upsertProfile: (profile) =>
    set((state) => {
      const exists = state.profiles.some((p) => p.id === profile.id);
      return {
        profiles: exists
          ? state.profiles.map((p) => (p.id === profile.id ? profile : p))
          : [...state.profiles, profile],
      };
    }),
  setPrompts: (prompts) => set({ prompts }),
  upsertPrompt: (prompt) =>
    set((state) => {
      const exists = state.prompts.some((p) => p.id === prompt.id);
      return {
        prompts: exists
          ? state.prompts.map((p) => (p.id === prompt.id ? prompt : p))
          : [...state.prompts, prompt],
      };
    }),
  setModelsPayload: (models, mmprojs, scanMs, dirs) =>
    set({ models, mmprojs, modelsScanMs: scanMs, modelsScannedDirs: dirs }),
  setExpertHeat: (heat) => set({ expertHeat: heat }),
  setLint: (lint) => set({ lint }),
  setSkills: (skills) => set({ skills }),
  setBusyAction: (action) => set({ busyAction: action }),
  triggerReactorFx: (mode) =>
    set((state) => ({ reactorFx: { mode, nonce: (state.reactorFx?.nonce ?? 0) + 1 } })),
  setVisionEnabled: (enabled) => {
    try {
      localStorage.setItem(VISION_KEY, enabled ? '1' : '0');
    } catch {
      // ignore
    }
    set({ visionEnabled: enabled });
  },
  setContextOverride: (ctx) => {
    try {
      if (ctx == null) localStorage.removeItem(CTX_OVERRIDE_KEY);
      else localStorage.setItem(CTX_OVERRIDE_KEY, String(ctx));
    } catch {
      // ignore
    }
    set({ contextOverride: ctx });
  },
  setPendingChatQuery: (query) => set({ pendingChatQuery: query }),

  pushToast: (kind, text) => {
    const id = toastSeq++;
    set((state) => ({
      toasts: [...state.toasts.slice(-3), { id, kind, text }],
    }));
    window.setTimeout(() => {
      get().dismissToast(id);
    }, kind === 'err' ? 6000 : 3500);
  },

  dismissToast: (id) =>
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),
}));
