import type {
  ChatSessionRecord,
  ChatSessionSummary,
  ChatTurn,
  EngineInfo,
  EngineKind,
  EngineTelemetry,
  ExpertHeatResponse,
  LintResponse,
  LogEntry,
  MissionsResponse,
  ModelsResponse,
  OneEyePersona,
  ProfileRecord,
  PromptRecord,
  PromptsResponse,
  SkillsResponse,
  SttModelName,
  SyncResponse,
  TelemetrySnapshot,
  TwoShotBenchResponse,
  VoiceCloneResponse,
  VoiceDeleteResponse,
  VoiceListResponse,
  VoiceStatus,
  VoiceSynthEngine,
  VoiceTranscribeResponse,
  WebFetchResponse,
  WebSearchResponse,
  WebSearchResult,
} from '../types/cockpit';

function formatApiError(body: unknown, fallback: string): string {
  if (!body || typeof body !== 'object') return fallback;
  const rec = body as Record<string, unknown>;
  const detail = rec.detail;
  if (typeof detail === 'string' && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const msgs = detail
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const e = item as Record<string, unknown>;
          const loc = Array.isArray(e.loc) ? e.loc.join('.') : '';
          const msg = typeof e.msg === 'string' ? e.msg : JSON.stringify(e);
          return loc ? `${loc}: ${msg}` : msg;
        }
        return String(item);
      })
      .filter(Boolean);
    if (msgs.length > 0) return msgs.join('; ');
  }
  if (detail && typeof detail === 'object') return JSON.stringify(detail);
  if (typeof rec.message === 'string' && rec.message.trim()) return rec.message;
  if (typeof rec.error === 'string' && rec.error.trim()) return rec.error;
  return fallback;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      detail = formatApiError(await res.json(), detail);
    } catch {
      // ignore non-json error body
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () =>
    requestJson<{ status: string; version: string; host: string; port: number; protected_paths_locked: boolean }>(
      '/api/health',
    ),
  snapshot: () => requestJson<TelemetrySnapshot>('/api/telemetry/snapshot'),
  expertHeat: () => requestJson<ExpertHeatResponse>('/api/expert-heat'),
  enableExpertHeat: (profileId?: string) =>
    requestJson<{ ok: boolean; profile_id?: string; save_path?: string; message?: string }>(
      '/api/expert-heat/enable',
      { method: 'POST', body: JSON.stringify({ profile_id: profileId }) },
    ),
  models: () => requestJson<ModelsResponse>('/api/models'),
  rescanModels: () => requestJson<ModelsResponse>('/api/models/rescan', { method: 'POST' }),
  lint: (payload: {
    engine_kind: string;
    profile_id?: string | null;
    profile_config?: Record<string, unknown> | null;
    model_path?: string | null;
    mmproj_path?: string | null;
    args?: string[] | null;
    env?: Record<string, string> | null;
  }) => requestJson<LintResponse>('/api/lint', { method: 'POST', body: JSON.stringify(payload) }),
  profiles: () => requestJson<{ profiles: ProfileRecord[] }>('/api/profiles'),
  prompts: () => requestJson<PromptsResponse>('/api/prompts'),
  savePrompt: (id: string, content: string) =>
    requestJson<PromptRecord & { ok?: boolean; backup_path?: string; prompt?: PromptRecord }>(
      `/api/prompts/${encodeURIComponent(id)}`,
      { method: 'PUT', body: JSON.stringify({ content }) },
    ),
  getProfile: (id: string) => requestJson<ProfileRecord>(`/api/profiles/${encodeURIComponent(id)}`),
  saveProfile: (id: string, config: Record<string, unknown>) =>
    requestJson<ProfileRecord & { ok?: boolean; backup_path?: string }>(
      `/api/profiles/${encodeURIComponent(id)}`,
      { method: 'PUT', body: JSON.stringify({ config }) },
    ),
  engines: () => requestJson<{ engines: EngineInfo[] }>('/api/engines'),
  engineStatus: () => requestJson<EngineTelemetry>('/api/engine/status'),
  engineStart: (payload: {
    engine_kind: EngineKind;
    profile_id?: string | null;
    model_path?: string | null;
    mmproj_path?: string | null;
    args?: string[];
    env?: Record<string, string>;
    port?: number;
    context_size?: number | null;
    force_takeover?: boolean;
    ignore_lint_errors?: boolean;
  }) =>
    requestJson<{ ok: boolean; status: string; pid?: number; message?: string }>('/api/engine/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  engineStop: () =>
    requestJson<{ ok: boolean; status: string; message?: string; freed_vram_mib?: number }>(
      '/api/engine/stop',
      { method: 'POST' },
    ),
  engineRestart: (payload: {
    engine_kind: EngineKind;
    profile_id?: string | null;
    model_path?: string | null;
    mmproj_path?: string | null;
    args?: string[];
    env?: Record<string, string>;
    port?: number;
    context_size?: number | null;
    force_takeover?: boolean;
    ignore_lint_errors?: boolean;
  }) =>
    requestJson<{ ok: boolean; status: string; pid?: number; message?: string }>('/api/engine/restart', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  engineUnload: () =>
    requestJson<{ ok: boolean; message?: string }>('/api/engine/unload', { method: 'POST' }),
  engineLoad: (payload?: { model_id?: string; profile_id?: string }) =>
    requestJson<{ ok: boolean; message?: string }>('/api/engine/load', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),
  engineSwitch: (payload: { model_id?: string; profile_id?: string }) =>
    requestJson<{ ok: boolean; message?: string }>('/api/engine/switch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  engineLogs: (limit = 200) =>
    requestJson<{ lines: LogEntry[] }>(`/api/engine/logs?limit=${limit}`),
  skills: () => requestJson<SkillsResponse>('/api/skills'),
  skillFile: (path: string) =>
    requestJson<{ path: string; content: string; token_est: number }>(
      `/api/skills/file?path=${encodeURIComponent(path)}`,
    ),
  stackSkills: (payload: {
    selected_ids: string[];
    custom_markdown?: string;
    save?: boolean;
    arm_profile_id?: string;
  }) =>
    requestJson<{
      ok: boolean;
      markdown: string;
      char_count: number;
      token_est: number;
      saved_path?: string;
      backup_path?: string;
    }>('/api/skills/stack', { method: 'POST', body: JSON.stringify(payload) }),
  syncHarness: (
    target: 'pi' | 'opencode' | 'atomic',
    payload: {
      dry_run: boolean;
      profile_id?: string;
      model_id?: string;
      context_window?: number;
      port?: number;
    },
  ) =>
    requestJson<SyncResponse>(`/api/sync/${target}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  twoShotBench: (payload: { prompt?: string; max_tokens?: number; model?: string; port?: number }) =>
    requestJson<TwoShotBenchResponse>('/api/bench/two-shot', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  missions: () => requestJson<MissionsResponse>('/api/missions'),
  launchMission: (missionId: string, opts?: { vision?: boolean; context_size?: number | null }) =>
    requestJson<{ ok: boolean; status?: string; pid?: number; message?: string; mission_id?: string }>(
      `/api/missions/${encodeURIComponent(missionId)}/launch`,
      { method: 'POST', body: JSON.stringify(opts ?? {}) },
    ),
  launchHarness: (payload: { harness: 'pi' | 'opencode' | 'powershell'; cwd?: string }) =>
    requestJson<{ ok: boolean; message?: string; harness?: string }>('/api/harness/launch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  piOpenTerminal: (payload: { cwd?: string; initial_prompt?: string; model_id?: string; thinking?: string; dry_run?: boolean }) =>
    requestJson<{ ok: boolean; launched?: boolean; cwd?: string; model_id?: string; message?: string }>(
      '/api/pi/open-terminal',
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  piStop: () =>
    requestJson<{ ok: boolean; stopped?: boolean; pid?: number; message?: string }>('/api/pi/stop', {
      method: 'POST',
    }),
  chatsList: () => requestJson<{ chats: ChatSessionSummary[] }>('/api/chats'),
  chatGet: (id: string) => requestJson<ChatSessionRecord>(`/api/chats/${encodeURIComponent(id)}`),
  chatSave: (
    id: string,
    payload: {
      title?: string;
      persona: string;
      thinking_effort: string;
      pi_mode: boolean;
      turns: ChatTurn[];
    },
  ) =>
    requestJson<{ ok: boolean; chat: ChatSessionSummary }>(`/api/chats/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  chatDelete: (id: string) =>
    requestJson<{ ok: boolean; deleted_id: string }>(`/api/chats/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  webSearch: (query: string, maxResults = 6) =>
    requestJson<WebSearchResponse>('/api/web/search', {
      method: 'POST',
      body: JSON.stringify({ query, max_results: maxResults }),
    }),
  webFetch: (url: string, maxChars = 6000) =>
    requestJson<WebFetchResponse>('/api/web/fetch', {
      method: 'POST',
      body: JSON.stringify({ url, max_chars: maxChars }),
    }),

  // Sprint 8 Voice Studio & Cloning APIs (0-VRAM CPU)
  voiceStatus: () => requestJson<VoiceStatus>('/api/voice/status'),
  voiceVoices: () => requestJson<VoiceListResponse>('/api/voice/voices'),
  voiceStart: (tts_engine: 'kokoro' | 'kale' = 'kokoro', threads = 4) =>
    requestJson<{ ok: boolean; message: string; status: VoiceStatus }>('/api/voice/start', {
      method: 'POST',
      body: JSON.stringify({ tts_engine, threads }),
    }),
  voiceStop: () =>
    requestJson<{ ok: boolean; message: string; status: VoiceStatus }>('/api/voice/stop', {
      method: 'POST',
    }),
  voiceClone: async (file: File | Blob, name: string, filename = 'sample.wav'): Promise<VoiceCloneResponse> => {
    const fd = new FormData();
    fd.append('file', file, file instanceof File ? file.name : filename);
    fd.append('name', name);
    const res = await fetch('/api/voice/clone', { method: 'POST', body: fd });
    if (!res.ok) {
      let detail = `Clone HTTP ${res.status}`;
      try {
        const body = await res.json();
        detail = body?.detail || body?.message || detail;
      } catch {
        // ignore
      }
      throw new Error(detail);
    }
    return (await res.json()) as VoiceCloneResponse;
  },
  voiceDelete: (voiceId: string) =>
    requestJson<VoiceDeleteResponse>(`/api/voice/voices/${encodeURIComponent(voiceId)}`, {
      method: 'DELETE',
    }),
  voiceTranscribe: async (audioBlob: Blob, model?: SttModelName): Promise<VoiceTranscribeResponse> => {
    const fd = new FormData();
    fd.append('file', audioBlob, 'mic.wav');
    if (model) fd.append('model', model);
    const res = await fetch('/api/voice/transcribe', { method: 'POST', body: fd });
    if (!res.ok) {
      let detail = `STT HTTP ${res.status}`;
      try {
        const body = await res.json();
        detail = body?.detail || body?.message || detail;
      } catch {
        // ignore
      }
      throw new Error(detail);
    }
    return (await res.json()) as VoiceTranscribeResponse;
  },
  voiceSpeak: async (opts: {
    text: string;
    voice?: string;
    speed?: number;
    engine?: VoiceSynthEngine;
    blend?: string | null;
    phonon_quant?: string | null;
    phonon_model?: string | null;
    temperature?: number | null;
  }): Promise<Blob> => {
    const res = await api.voiceSpeakWithMeta(opts);
    return res.blob;
  },
  voiceSpeakWithMeta: async (opts: {
    text: string;
    voice?: string;
    speed?: number;
    engine?: VoiceSynthEngine;
    blend?: string | null;
    phonon_quant?: string | null;
    phonon_model?: string | null;
    temperature?: number | null;
  }): Promise<{ blob: Blob; elapsedMs: number | null; engine: string | null }> => {
    const body: Record<string, unknown> = {
      text: opts.text,
      voice: opts.voice ?? 'af_heart',
      speed: opts.speed ?? 1.0,
    };
    if (opts.engine) body.engine = opts.engine;
    if (opts.blend) body.blend = opts.blend;
    if (opts.phonon_quant) body.phonon_quant = opts.phonon_quant;
    if (opts.phonon_model) body.phonon_model = opts.phonon_model;
    if (typeof opts.temperature === 'number') body.temperature = opts.temperature;
    const res = await fetch('/api/voice/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let detail = `TTS HTTP ${res.status}`;
      try {
        detail = formatApiError(await res.json(), detail);
      } catch {
        // ignore
      }
      throw new Error(detail);
    }
    const hdrMs = res.headers.get('X-Voice-Elapsed-Ms');
    const elapsedMs = hdrMs ? Math.round(parseFloat(hdrMs)) : null;
    const engine = res.headers.get('X-Voice-Engine');
    return {
      blob: await res.blob(),
      elapsedMs: elapsedMs !== null && Number.isFinite(elapsedMs) ? elapsedMs : null,
      engine,
    };
  },
};

export interface StreamChatEvent {
  type: 'search_status' | 'sources' | 'tool' | 'delta' | 'thinking' | 'live_tps' | 'metrics' | 'error' | 'done';
  id?: string;
  state?: 'searching' | 'done' | 'empty' | 'error';
  name?: string;
  status?: 'start' | 'end' | 'error';
  args?: Record<string, unknown>;
  result?: string;
  query?: string;
  provider?: string;
  count?: number;
  results?: WebSearchResult[];
  sources?: WebSearchResult[];
  text?: string;
  content?: string;
  message?: string;
  error?: string;
  tokens?: number;
  ttft_s?: number;
  pp_tps?: number;
  tg_tps?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  elapsed_s?: number;
  elapsed_ms?: number;
}

export async function streamChat(
  payload: {
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    temperature?: number;
    top_p?: number;
    top_k?: number;
    max_tokens?: number;
    reasoning_effort?: string;
    model?: string;
    port?: number;
    web_search?: boolean;
    agent_tools?: boolean;
    web_max_results?: number;
    image_data_urls?: string[];
    persona?: OneEyePersona;
  },
  onEvent: (evt: StreamChatEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Stream error: ${res.status} ${res.statusText}`);
  }
  const reader = res.body?.getReader();
  if (!reader) throw new Error('ReadableStream not supported');
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() ?? '';
    for (const chunk of chunks) {
      const line = chunk.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      try {
        onEvent(JSON.parse(raw) as StreamChatEvent);
      } catch {
        // ignore malformed chunk
      }
    }
  }
}

export interface PiStreamEvent {
  type: 'stdout' | 'stderr' | 'tool' | 'live_tps' | 'metrics' | 'error' | 'done';
  id?: string;
  text?: string;
  delta?: boolean;
  name?: string;
  status?: 'start' | 'end' | 'error';
  args?: Record<string, unknown>;
  result?: string;
  message?: string;
  exit_code?: number;
  elapsed_ms?: number;
  ttft_s?: number;
  pp_tps?: number;
  tg_tps?: number;
  tokens?: number;
  completion_tokens?: number;
  elapsed_s?: number;
}

export async function streamPiRun(
  payload: {
    prompt: string;
    cwd?: string;
    model_id?: string;
    thinking?: string;
    history?: Array<{ role: string; content: string }>;
  },
  onEvent: (evt: PiStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/pi/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Pi run error: ${res.status} ${res.statusText}`);
  }
  const reader = res.body?.getReader();
  if (!reader) throw new Error('ReadableStream not supported');
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() ?? '';
    for (const chunk of chunks) {
      const line = chunk.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      try {
        onEvent(JSON.parse(raw) as PiStreamEvent);
      } catch {
        // ignore malformed chunk
      }
    }
  }
}
