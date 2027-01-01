export type EngineState =
  | 'stopped'
  | 'loading'
  | 'ready'
  | 'streaming'
  | 'external'
  | 'error';

export type EngineKind =
  | 'polystrata-18'
  | 'polystrata-hotswap'
  | 'rustingstrata-cuda13'
  | 'llamacpp';

export type TopView = 'one-eye' | 'voice' | 'launch' | 'systems' | 'legacy' | 'nerv';
export type OneEyeVisualMode = 'three' | 'blackhole-classic' | 'blackhole' | 'tokamak' | 'ascii';
export type OneEyePersona = 'opus-hybrid' | 'opus-raw' | 'one-eye' | 'custom' | 'neutral';
export type VoiceSynthEngine = 'auto' | 'instant' | 'phonon' | 'piper' | 'piper_fa' | 'kokoro' | 'pocket' | 'supertonic' | 'clone';
export type SttModelName = 'tinyasr' | 'tinyasr-fa' | 'moonshine' | 'sensevoice' | 'tiny.en' | 'base.en' | 'small.en';

export interface DiskStatus {
  drive: string;
  total_gb: number;
  free_gb: number;
  pct_used: number;
  warn: boolean;
  critical: boolean;
}

export interface GpuTelemetry {
  name: string;
  available: boolean;
  vram_phys_total_mib: number | null;
  vram_phys_used_mib: number | null;
  vram_phys_free_mib: number | null;
  dxgi_budget_mib: number | null;
  dxgi_avail_res_mib: number | null;
  engine_vram_mib: number | null;
  engine_vram_source: string | null;
  gpu_process_pids: number[];
  util_gpu_pct: number | null;
  util_mem_pct: number | null;
  sm_clock_mhz: number | null;
  mem_clock_mhz: number | null;
  temp_c: number | null;
  power_w: number | null;
  pcie_gen: number | null;
  pcie_width: number | null;
  pcie_rx_mbs: number | null;
  pcie_tx_mbs: number | null;
  throttle_flags: string[];
}

export interface HostTelemetry {
  cpu_name: string;
  p_core_count: number;
  e_core_count: number;
  p_core_avg_pct: number;
  e_core_avg_pct: number;
  p_cores: number[];
  e_cores: number[];
  ram_total_gb: number;
  ram_used_gb: number;
  ram_avail_gb: number;
  commit_used_gb: number;
  commit_limit_gb: number;
  pagefile_total_gb: number;
  pagefile_used_gb: number;
  disks: DiskStatus[];
}

export interface EngineTelemetry {
  state: EngineState;
  engine_kind: string | null;
  profile_id: string | null;
  model_id: string | null;
  port: number;
  pid: number | null;
  hot_swap_enabled: boolean;
  pp_tps: number | null;
  tg_tps: number | null;
  reused_tokens: number | null;
  read_tokens: number | null;
  vram_experts_cached: number | null;
  vram_experts_total: number | null;
  vram_expert_hit_pct: number | null;
  cpu_ms_per_tok: number | null;
  router_wait_ms: number | null;
  experts_swapped: number | null;
  mtp_accept_pct: number | null;
  mtp_accepted: number | null;
  mtp_total: number | null;
  kv_mode: string | null;
  kv_fill_pct: number | null;
  pressure_events: number;
  ram_warnings: number;
  backend_label: string | null;
  uptime_s: number | null;
  last_error: string | null;
  expert_heat_configured: boolean;
  is_generating?: boolean;
  gen_intensity?: number;
  live_tg_tps?: number | null;
  last_tg_tps?: number | null;
  tg_source?: 'live' | 'last' | null;
  vision_enabled?: boolean;
}

export interface TelemetrySnapshot {
  ts_ms: number;
  gpu: GpuTelemetry;
  host: HostTelemetry;
  engine: EngineTelemetry;
}

export interface LogEntry {
  ts_ms: number;
  stream: 'stdout' | 'stderr' | 'sys';
  raw: string;
  clean: string;
}

export interface IncompatibleMmproj {
  path: string;
  reason: string;
}

export interface ModelCard {
  id: string;
  name: string;
  arch: string;
  quant: string;
  file_type: number | null;
  primary_path: string;
  shard_paths: string[];
  shard_count: number;
  total_bytes: number;
  total_gib: number;
  embedding_length: number | null;
  context_length: number | null;
  block_count: number | null;
  expert_count: number | null;
  expert_used_count: number | null;
  has_mtp_tensors: boolean;
  has_ple_table: boolean;
  nextn_predict_layers: number | null;
  compatible_mmprojs: string[];
  incompatible_mmprojs: IncompatibleMmproj[];
  drive: string;
  is_drive_critical: boolean;
}

export interface MmprojCard {
  id: string;
  name: string;
  path: string;
  size_mib: number;
  projection_dim: number | null;
  projector_type: string | null;
  compatible_models: string[];
  format?: 'gguf' | 'strata' | string;
  arch_hint?: string | null;
}

export interface ModelsResponse {
  models: ModelCard[];
  mmprojs: MmprojCard[];
  scan_ms: number;
  scanned_dirs: string[];
}

export interface LintIssue {
  code: string;
  severity: 'error' | 'warn' | 'info';
  title: string;
  message: string;
  field: string | null;
  fix_label: string | null;
  fix_patch: Record<string, unknown> | null;
}

export interface LintResponse {
  ok: boolean;
  error_count: number;
  warn_count: number;
  issues: LintIssue[];
}

export interface ProfileRecord {
  id: string;
  filename: string;
  path: string;
  config: Record<string, unknown>;
  mtime_ms: number;
  has_backup: boolean;
  preset_tag: string | null;
  is_default: boolean;
}

export interface EngineInfo {
  id: string;
  label: string;
  exe_path: string;
  exists: boolean;
  notes: string;
  default_args: string[];
}

export interface ExpertHeatResponse {
  enabled: boolean;
  configured: boolean;
  status: 'ok' | 'not_configured' | 'awaiting_first_save' | 'engine_stopped' | 'error';
  profile_id: string | null;
  save_path: string | null;
  every_min: number | null;
  saved_at: number | null;
  layers: number | null;
  experts: number | null;
  ranked: number | null;
  rank: number[] | null;
  error: string | null;
}

export interface SkillItem {
  id: string;
  name: string;
  source: 'template' | 'vault' | string;
  category?: string;
  description?: string;
  path?: string;
  content?: string;
  token_est?: number;
  size_bytes?: number;
}

export interface SkillsResponse {
  vault_dir: string;
  stacked_path: string;
  stacked_exists: boolean;
  stacked_content: string;
  stacked_tokens_est: number;
  templates: SkillItem[];
  vault_files: SkillItem[];
}

export interface SyncResponse {
  target: 'pi' | 'opencode' | 'atomic';
  path: string;
  exists: boolean;
  dry_run: boolean;
  current_json: string;
  proposed_json: string;
  diff_text: string;
  backup_path?: string | null;
  wrote: boolean;
}

export interface BenchShotResult {
  label?: string;
  ttft_s?: number | null;
  pp_tps?: number | null;
  tg_tps?: number | null;
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  elapsed_s?: number | null;
  vram_hit_pct?: number | null;
  output_preview?: string;
  error?: string | null;
}

export interface TwoShotBenchResponse {
  ok: boolean;
  shot1: BenchShotResult;
  shot2: BenchShotResult;
  delta_tg_tps: number | null;
  delta_hit_pct: number | null;
  error?: string | null;
}

export type DockTab = 'engine' | 'models' | 'linter' | 'prompts' | 'skills' | 'bench' | 'web';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  domain: string;
}

export interface WebSearchResponse {
  ok: boolean;
  query: string;
  provider: string;
  elapsed_ms: number;
  results: WebSearchResult[];
  error?: string | null;
}

export interface WebFetchResponse {
  ok: boolean;
  url: string;
  title?: string | null;
  domain?: string | null;
  text: string;
  char_count?: number;
  truncated?: boolean;
  elapsed_ms?: number;
  error?: string | null;
}

export interface MissionPad {
  id: string;
  title: string;
  subtitle: string;
  badge_tg: string;
  badge_pp: string;
  context_label: string;
  engine_kind: EngineKind;
  profile_id: string | null;
  model_path?: string | null;
  lossless: boolean;
  available: boolean;
  active: boolean;
  accent?: 'cyan' | 'violet' | 'amber' | 'emerald' | 'crimson';
  tags?: string[];
  notes?: string;
  unavailable_reason?: string | null;
}

export interface MissionsResponse {
  missions: MissionPad[];
}

export interface CustomVoice {
  id: string;
  name: string;
  slug: string;
  wav_path: string;
  engine: string;
  created_at: string | number;
  duration_s?: number | null;
}

export interface VoiceStatus {
  installed: boolean;
  running: boolean;
  ready: boolean;
  port?: number;
  pid?: number | null;
  tts_engine: string;
  stt_model: string | null;
  kokoro_available: boolean;
  kale_available?: boolean;
  tinyasr_available?: boolean;
  moonshine_available?: boolean;
  phonon_available?: boolean;
  piper_available?: boolean;
  warmed?: boolean;
  default_stt?: string;
  default_tts?: string;
  clone_available?: boolean;
  clone_requires_hf_token?: boolean;
  clone_engine?: string | null;
  voices: string[];
  custom_voices?: CustomVoice[];
  zero_vram: boolean;
  uptime_s: number | null;
  last_error: string | null;
  models_dir?: string;
  voices_dir?: string;
}

export interface InstantVoiceItem {
  id: string;
  label: string;
  gender?: string;
  engine?: string;
  ttfa_ms?: number;
}

export interface PromptRecord {
  id: string;
  label: string;
  description: string;
  path: string;
  chars: number;
  tokens_est: number;
  editable: boolean;
  recommended?: boolean;
  content: string;
}

export interface PromptsResponse {
  prompts: PromptRecord[];
  default_id: string;
}

export interface SttModelItem {
  id: string;
  label: string;
  est_ms?: number;
}

export interface VoiceListResponse {
  kokoro_voices: string[];
  pocket_voices?: string[];
  legacy_piper_voices?: string[];
  instant_voices?: InstantVoiceItem[];
  stt_models?: SttModelItem[];
  default_stt?: string;
  default_tts?: string;
  phonon_available?: boolean;
  warmed?: boolean;
  custom_voices: CustomVoice[];
  clone_available: boolean;
  clone_requires_hf_token?: boolean;
  clone_engine: string | null;
}

export interface VoiceCloneResponse {
  ok: boolean;
  voice?: CustomVoice;
  clone_requires_hf_token?: boolean;
  message?: string;
  error?: string;
}

export interface VoiceDeleteResponse {
  ok: boolean;
  deleted_id?: string;
  message?: string;
}

export interface VoiceTranscribeResponse {
  ok: boolean;
  text: string;
  elapsed_ms?: number;
  model?: string;
  error?: string;
}

export type ThinkingEffort = 'off' | 'low' | 'medium' | 'high' | 'xhigh';

export interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  thinking?: string;
  images?: string[];
  sources?: WebSearchResult[];
  tools?: Array<{ id?: string; name: string; status: 'start' | 'end' | 'error'; args?: unknown; result?: string }>;
  isPi?: boolean;
  metrics?: {
    ttft_s?: number;
    pp_tps?: number;
    tg_tps?: number;
    completion_tokens?: number;
    elapsed_s?: number;
  };
  error?: string;
  ts: number;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  preview: string;
  turn_count: number;
  persona: OneEyePersona;
  thinking_effort: ThinkingEffort;
  pi_mode: boolean;
  created_at: number;
  updated_at: number;
}

export interface ChatSessionRecord {
  id: string;
  title: string;
  persona: OneEyePersona;
  thinking_effort: ThinkingEffort;
  pi_mode: boolean;
  created_at: number;
  updated_at: number;
  turns: ChatTurn[];
}
