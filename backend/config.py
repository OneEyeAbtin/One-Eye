"""Workspace roots, verified local binaries, allowlisted writes, and hardware constants."""
from __future__ import annotations

import os
from pathlib import Path

APP_HOST = "127.0.0.1"
APP_PORT = 8787
DEFAULT_ENGINE_PORT = 8080
APP_VERSION = "1.0.0"

# Core workspace directories (auto-resolved relative to package root for portable releases)
COCKPIT_ROOT = Path(os.environ.get("ONE_EYE_ROOT") or Path(__file__).resolve().parent.parent)
BACKEND_ROOT = COCKPIT_ROOT / "backend"
RUNTIME_SCRIPTS_DIR = BACKEND_ROOT / "_runtime"
FRONTEND_DIST = COCKPIT_ROOT / "frontend" / "dist"
BACKUPS_DIR = COCKPIT_ROOT / "backups"

PROFILES_ROOT = COCKPIT_ROOT.parent if (COCKPIT_ROOT.parent / "profiles").exists() else COCKPIT_ROOT
LEGACY_COCKPIT_DIR = PROFILES_ROOT / "legacy-cockpit"
LEGACY_COCKPIT_INDEX = LEGACY_COCKPIT_DIR / "index.html"
LOGS_DIR = PROFILES_ROOT / "logs"
EXPERT_PROFILES_DIR = PROFILES_ROOT / "profiles"
VOICES_DIR = PROFILES_ROOT / "voices"

# Model & Skills roots
MODEL_SCAN_DIRS = [
    Path(r"D:\models"),
    Path(r"E:\\"),
]
VISION_EXTRA_DIRS = [
    Path(r"D:\models\vision"),
    Path(r"E:\ComfyUI_windows_portable\ComfyUI\models\text_encoders"),
]
SKILLS_VAULT_DIR = Path(r"D:\models\Skills-Vault")
STACKED_AGENTS_PATH = SKILLS_VAULT_DIR / "STACKED-AGENTS.md"

# Verified local engine binaries (read-only references — never mutated)
POLYSTRATA_TERMINAL_DIR = Path(r"D:\one-eye\PolyStrata\terminal")
POLYSTRATA_VENV_PYTHON = POLYSTRATA_TERMINAL_DIR / ".venv" / "Scripts" / "python.exe"
POLYSTRATA_CU13_DIR = POLYSTRATA_TERMINAL_DIR / ".venv" / "Lib" / "site-packages" / "nvidia" / "cu13" / "bin" / "x86_64"
POLYSTRATA_18_EXE = PROFILES_ROOT / "engines" / "polystrata-18" / "strata-poly.exe"
POLYSTRATA_DRAFT_VOCAB = POLYSTRATA_TERMINAL_DIR / "data" / "draft_vocab_en.bin"

RUSTINGSTRATA_EXE = PROFILES_ROOT / "engines" / "rustingstrata-1.8.9" / "rustingstrata.exe"
COMFY_NVRTC_DIR = Path(r"E:\ComfyUI_windows_portable\python_embeded\Lib\site-packages\torch\lib")
COMFY_NVRTC_DLL = COMFY_NVRTC_DIR / "nvrtc64_130_0.dll"
RUSTINGSTRATA_USAGE_LOG = LOGS_DIR / "rustingstrata-usage.jsonl"

LLAMACPP_EXE = Path(r"D:\one-eye\llamacpp\llama-server.exe")
QWEN4_FAST_DIR = PROFILES_ROOT / "engines" / "qwen4_fast-0.4.1"
QWEN4_FAST_IQ_EXE = QWEN4_FAST_DIR / "qwen4_fast_iq.exe"
STRATA_Q4_LITE_093_DIR = PROFILES_ROOT / "engines" / "strata-q4-lite-0.1.93"

# 0-VRAM CPU Voice Sidecar (llama-voice.cpp v0.7.3 — runs alongside Qwen4 / Cascade 3)
LLAMA_VOICE_ROOT = PROFILES_ROOT / "engines" / "llama-voice-0.7.3"
LLAMA_VOICE_BIN_DIR = LLAMA_VOICE_ROOT / "llama-voice-v0.7.3-windows-x64-vulkan"
LLAMA_VOICE_SERVER_EXE = LLAMA_VOICE_BIN_DIR / "llama-voice-server.exe"
LLAMA_VOICE_CLI_EXE = LLAMA_VOICE_BIN_DIR / "llama-voice-cli.exe"
LLAMA_VOICE_MODELS_DIR = LLAMA_VOICE_ROOT / "models"
VOICE_DEFAULT_PORT = 18208

# Harness config targets & CLIs
USER_HOME = Path(os.path.expanduser("~"))
PI_MODELS_JSON = USER_HOME / ".pi" / "agent" / "models.json"
PI_CLI_PS1 = USER_HOME / ".pi" / "agent" / "bin" / "pi.ps1"
OPENCODE_CONFIG_JSON = USER_HOME / ".config" / "opencode" / "opencode.json"
OPENCODE_CLI_PS1 = USER_HOME / "AppData" / "Roaming" / "npm" / "opencode.ps1"
ATOMIC_CONFIG_JSON = COCKPIT_ROOT / "backups" / "atomic-chat-config.json"

# Strictly protected paths — writes MUST be refused (403 Forbidden)
PROTECTED_PATHS = [
    Path(r"D:\one-eye\legacy\cockpit_reference.html"),
    Path(r"D:\one-eye\PolyStrata"),
    Path(r"D:\one-eye\strata"),
    Path(r"D:\one-eye\llamacpp"),
]

# Allowed write roots for atomic UTF-8 (no-BOM) writes
ALLOWED_WRITE_ROOTS = [
    PROFILES_ROOT,
    SKILLS_VAULT_DIR,
    PI_MODELS_JSON.parent,
    OPENCODE_CONFIG_JSON.parent,
]

# Drive guardrails (GB)
DRIVE_WARN_FREE_GB = 25.0
DRIVE_CRITICAL_FREE_GB = 2.0
PAGEFILE_WARN_GB = 16.0
COMMIT_WARN_RATIO = 0.85
COMMIT_CRIT_RATIO = 0.92


def _norm(p: Path) -> str:
    return os.path.normcase(os.path.abspath(str(p)))


def is_protected_path(path: Path | str) -> bool:
    """Return True if path lies inside any strictly protected file or directory."""
    target = _norm(Path(path))
    for prot in PROTECTED_PATHS:
        pn = _norm(prot)
        if target == pn or target.startswith(pn + os.sep):
            return True
    return False


def is_allowed_write_path(path: Path | str) -> bool:
    """Return True only when path is NOT protected and IS inside an allowlisted root."""
    if is_protected_path(path):
        return False
    target = _norm(Path(path))
    for root in ALLOWED_WRITE_ROOTS:
        rn = _norm(root)
        if target == rn or target.startswith(rn + os.sep):
            return True
    return False


def ensure_runtime_dirs() -> None:
    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    EXPERT_PROFILES_DIR.mkdir(parents=True, exist_ok=True)
    RUNTIME_SCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
    VOICES_DIR.mkdir(parents=True, exist_ok=True)
