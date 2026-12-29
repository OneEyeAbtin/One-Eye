"""Pydantic v2 schemas matching the REST + WebSocket contract."""
from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field


class GpuSnapshot(BaseModel):
    name: str = "Unknown GPU"
    available: bool = False
    vram_phys_total_mib: int | None = None
    vram_phys_used_mib: int | None = None
    vram_phys_free_mib: int | None = None
    dxgi_budget_mib: int | None = None
    dxgi_avail_res_mib: int | None = None
    engine_vram_mib: int | None = None
    engine_vram_source: str | None = None
    gpu_process_pids: list[int] = Field(default_factory=list)
    util_gpu_pct: float | None = None
    util_mem_pct: float | None = None
    sm_clock_mhz: int | None = None
    mem_clock_mhz: int | None = None
    temp_c: int | None = None
    power_w: float | None = None
    pcie_gen: int | None = None
    pcie_width: int | None = None
    pcie_rx_mbs: float | None = None
    pcie_tx_mbs: float | None = None
    throttle_flags: list[str] = Field(default_factory=list)


class DiskInfo(BaseModel):
    drive: str
    total_gb: float
    free_gb: float
    pct_used: float
    warn: bool = False
    critical: bool = False


class HostSnapshot(BaseModel):
    cpu_name: str = "Intel Core i9-14900HX"
    p_core_count: int = 8
    e_core_count: int = 16
    p_core_avg_pct: float = 0.0
    e_core_avg_pct: float = 0.0
    p_cores: list[float] = Field(default_factory=list)
    e_cores: list[float] = Field(default_factory=list)
    ram_total_gb: float = 0.0
    ram_used_gb: float = 0.0
    ram_avail_gb: float = 0.0
    commit_used_gb: float = 0.0
    commit_limit_gb: float = 0.0
    pagefile_total_gb: float = 0.0
    pagefile_used_gb: float = 0.0
    disks: list[DiskInfo] = Field(default_factory=list)


EngineState = Literal["stopped", "loading", "ready", "streaming", "external", "error"]


class EngineTelemetry(BaseModel):
    state: EngineState = "stopped"
    engine_kind: str | None = None
    profile_id: str | None = None
    model_id: str | None = None
    port: int = 8080
    pid: int | None = None
    hot_swap_enabled: bool = False
    pp_tps: float | None = None
    tg_tps: float | None = None
    live_tg_tps: float | None = None
    last_tg_tps: float | None = None
    tg_source: Literal["live", "last"] | None = None
    reused_tokens: int | None = None
    read_tokens: int | None = None
    vram_experts_cached: int | None = None
    vram_experts_total: int | None = None
    vram_expert_hit_pct: float | None = None
    cpu_ms_per_tok: float | None = None
    router_wait_ms: float | None = None
    experts_swapped: int | None = None
    mtp_accept_pct: float | None = None
    mtp_accepted: int | None = None
    mtp_total: int | None = None
    kv_mode: str | None = None
    kv_fill_pct: float | None = None
    pressure_events: int = 0
    ram_warnings: int = 0
    backend_label: str | None = None
    uptime_s: float | None = None
    last_error: str | None = None
    expert_heat_configured: bool = False
    vision_enabled: bool = False
    is_generating: bool = False
    gen_intensity: float = 0.0


class TelemetrySnapshot(BaseModel):
    ts_ms: int
    gpu: GpuSnapshot
    host: HostSnapshot
    engine: EngineTelemetry


class LogEntry(BaseModel):
    ts_ms: int
    stream: Literal["stdout", "stderr", "sys"] = "stdout"
    raw: str
    clean: str


class IncompatibleMmproj(BaseModel):
    path: str
    reason: str


class ModelCard(BaseModel):
    id: str
    name: str
    arch: str = "unknown"
    quant: str = "unknown"
    file_type: int | None = None
    primary_path: str
    shard_paths: list[str] = Field(default_factory=list)
    shard_count: int = 1
    total_bytes: int = 0
    total_gib: float = 0.0
    embedding_length: int | None = None
    context_length: int | None = None
    block_count: int | None = None
    expert_count: int | None = None
    expert_used_count: int | None = None
    has_mtp_tensors: bool = False
    has_ple_table: bool = False
    nextn_predict_layers: int | None = None
    compatible_mmprojs: list[str] = Field(default_factory=list)
    incompatible_mmprojs: list[IncompatibleMmproj] = Field(default_factory=list)
    drive: str = ""
    is_drive_critical: bool = False


class MmprojCard(BaseModel):
    id: str
    name: str
    path: str
    size_mib: float
    projection_dim: int | None = None
    projector_type: str | None = None
    format: str = "gguf"
    arch_hint: str | None = None
    compatible_models: list[str] = Field(default_factory=list)


class ModelsResponse(BaseModel):
    models: list[ModelCard]
    mmprojs: list[MmprojCard]
    scan_ms: float
    scanned_dirs: list[str]


class LintIssue(BaseModel):
    code: str
    severity: Literal["error", "warn", "info"]
    title: str
    message: str
    field: str | None = None
    fix_label: str | None = None
    fix_patch: dict[str, Any] | None = None


class LintRequest(BaseModel):
    engine_kind: str = "polystrata-18"
    profile_id: str | None = None
    profile_config: dict[str, Any] | None = None
    model_path: str | None = None
    mmproj_path: str | None = None
    args: list[str] | None = None
    env: dict[str, str] | None = None


class LintResponse(BaseModel):
    ok: bool
    error_count: int
    warn_count: int
    issues: list[LintIssue]


class ProfileRecord(BaseModel):
    id: str
    filename: str
    path: str
    config: dict[str, Any]
    mtime_ms: int
    has_backup: bool = False
    preset_tag: str = "CUSTOM"
    is_default: bool = False


class ProfileUpdateRequest(BaseModel):
    config: dict[str, Any]


class EngineInfo(BaseModel):
    id: str
    label: str
    exe_path: str
    exists: bool
    notes: str
    default_args: list[str] = Field(default_factory=list)


class EngineStartRequest(BaseModel):
    engine_kind: Literal["polystrata-18", "polystrata-hotswap", "rustingstrata-cuda13", "llamacpp"] = "polystrata-18"
    profile_id: str | None = None
    model_path: str | None = None
    mmproj_path: str | None = None
    args: list[str] | None = None
    env: dict[str, str] | None = None
    port: int = 8080
    force_takeover: bool = False
    ignore_lint_errors: bool = False
    high_priority: bool = True
    context_size: int | None = Field(default=None, ge=4096, le=524288)


class EngineSwitchRequest(BaseModel):
    model_id: str | None = None
    profile_id: str | None = None


class ExpertHeatResponse(BaseModel):
    enabled: bool = False
    configured: bool = False
    status: Literal["ok", "not_configured", "awaiting_first_save", "engine_stopped", "error"] = "engine_stopped"
    profile_id: str | None = None
    save_path: str | None = None
    every_min: float | None = None
    saved_at: float | None = None
    layers: int | None = None
    experts: int | None = None
    ranked: int | None = None
    rank: list[int] | None = None
    error: str | None = None


class ExpertHeatEnableRequest(BaseModel):
    profile_id: str | None = None


class SkillItem(BaseModel):
    id: str
    name: str
    category: str
    description: str
    source: Literal["template", "vault"]
    path: str | None = None
    content: str | None = None
    token_est: int = 0


class SkillsResponse(BaseModel):
    vault_dir: str
    stacked_path: str
    stacked_exists: bool
    stacked_content: str
    stacked_tokens_est: int
    templates: list[SkillItem]
    vault_files: list[SkillItem]


class SkillStackRequest(BaseModel):
    selected_ids: list[str] = Field(default_factory=list)
    custom_markdown: str | None = None
    save: bool = True
    arm_profile_id: str | None = None


class SyncRequest(BaseModel):
    dry_run: bool = True
    profile_id: str | None = None
    model_id: str | None = None
    context_window: int | None = None
    port: int = 8080


class SyncResponse(BaseModel):
    target: str
    path: str
    exists: bool
    dry_run: bool
    current_json: str
    proposed_json: str
    diff_text: str
    backup_path: str | None = None
    wrote: bool = False


class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str


class ChatStreamRequest(BaseModel):
    messages: list[ChatMessage]
    temperature: float | None = None
    top_p: float | None = None
    top_k: int | None = None
    max_tokens: int = 512
    reasoning_effort: str | None = None
    model: str | None = None
    port: int = 8080
    web_search: bool = False
    web_max_results: int = 5
    agent_tools: bool = True
    image_data_urls: list[str] = Field(default_factory=list)
    persona: Literal["opus-hybrid", "opus-raw", "one-eye", "custom", "neutral"] = "opus-hybrid"
    prompt_id: str | None = None


class WebSearchRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=500)
    max_results: int = Field(default=6, ge=1, le=12)


class WebSearchResult(BaseModel):
    title: str
    url: str
    snippet: str = ""
    domain: str = ""


class WebSearchResponse(BaseModel):
    ok: bool
    query: str
    provider: str = "none"
    elapsed_ms: float = 0.0
    results: list[WebSearchResult] = Field(default_factory=list)
    error: str | None = None


class WebFetchRequest(BaseModel):
    url: str = Field(..., min_length=8, max_length=2048)
    max_chars: int = Field(default=6000, ge=500, le=24000)


class WebFetchResponse(BaseModel):
    ok: bool
    url: str
    title: str = ""
    domain: str = ""
    text: str = ""
    char_count: int = 0
    truncated: bool = False
    elapsed_ms: float = 0.0
    error: str | None = None


class BenchShotRequest(BaseModel):
    prompt: str | None = None
    max_tokens: int = 128
    model: str | None = None
    port: int = 8080


class MissionPad(BaseModel):
    id: str
    title: str
    subtitle: str
    badge_tg: str
    badge_pp: str
    context_label: str
    engine_kind: str
    profile_id: str | None = None
    model_path: str | None = None
    args: list[str] | None = None
    env: dict[str, str] | None = None
    lossless: bool = True
    available: bool = True
    active: bool = False
    accent: Literal["cyan", "violet", "amber", "emerald", "crimson"] = "cyan"
    tags: list[str] = Field(default_factory=list)
    notes: str = ""
    unavailable_reason: str | None = None


class MissionsResponse(BaseModel):
    missions: list[MissionPad]
    active_mission_id: str | None = None


class MissionLaunchRequest(BaseModel):
    force_takeover: bool = True
    ignore_lint_errors: bool = False
    vision: bool = False
    context_size: int | None = Field(default=None, ge=4096, le=524288)


class HarnessLaunchRequest(BaseModel):
    harness: Literal["pi", "opencode", "powershell"] = "pi"
    cwd: str | None = None
    dry_run: bool = False


class HarnessLaunchResponse(BaseModel):
    ok: bool
    harness: str
    cwd: str
    command: str
    launched: bool
    message: str
