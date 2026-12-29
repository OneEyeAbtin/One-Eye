"""Canonical verified Mission Launch Center catalog & real Windows harness launcher."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

from backend.config import (
    COMFY_NVRTC_DLL,
    OPENCODE_CLI_PS1,
    OPENCODE_CONFIG_JSON,
    PI_CLI_PS1,
    PI_MODELS_JSON,
    POLYSTRATA_18_EXE,
    POLYSTRATA_VENV_PYTHON,
    QWEN4_FAST_IQ_EXE,
    RUSTINGSTRATA_EXE,
    RUNTIME_SCRIPTS_DIR,
)
from backend.schemas import (
    EngineStartRequest,
    HarnessLaunchRequest,
    HarnessLaunchResponse,
    MissionPad,
    MissionsResponse,
)
from backend.services.config_sync import atomic_write_utf8, get_profile, read_json_safe, sync_pi_input_modalities

CYBERTIEL_MODEL = Path(r"D:\models\qwen35\Cyber-Tiel-Coder-35B-A3B-MTP-UD-IQ4_XS.gguf")
HERMES_MODEL = Path(r"E:\Hermes3.6-35B-A3B-Uncensored-Genesis-APEX-Mini.gguf")
QWEN4_MODEL = Path(r"D:\models\qwen4\Qwen4-35B-A3B-Unbound-RCO-IQ3_XXS-00001-of-00002.gguf")
SWIFT_MODEL = Path(r"D:\models\qwen4\Swift-Qwen4-35B-A3B-Uncensored-Heretic-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf")
CASCADE_MODEL = Path(r"D:\models\nemotron\Nemotron-Labs-Cascade-3-30B-A3B-Heretic-IQ4_NL_L.gguf")
QWEN4_VISION_MMPROJ = Path(r"D:\models\vision\mmproj-Qwen4-35B-A3B-Vision-BF16.gguf")
STRATA_VISION_EXE = Path(r"D:\one-eye\best-run-profiles\engines\polystrata-18\strata-vision.exe")
DEFAULT_HARNESS_CWD = Path(r"D:\one-eye")


def get_qwen4_vision_block(model_path: str | None = None) -> dict[str, Any]:
    """Verified 0-MiB-VRAM CPU elastic Qwen4 vision config (qwen4-tuner #67)."""
    return {
        "exe": str(STRATA_VISION_EXE),
        "mmproj": str(QWEN4_VISION_MMPROJ),
        "model": model_path or str(SWIFT_MODEL if SWIFT_MODEL.exists() else QWEN4_MODEL),
        "gpu": False,
        "threads": 8,
        "max_tokens": 512,
        "elastic": True,
        "elastic_idle_s": 120,
    }

# Win32 detached console flag
CREATE_NEW_PROCESS_GROUP = 0x00000200
DETACHED_PROCESS = 0x00000008


def _find_q4iq_pack() -> Path | None:
    models_root = Path(r"D:\models")
    if not models_root.exists():
        return None
    for p in models_root.glob("*.q4iq"):
        if p.is_file():
            return p
    for p in models_root.glob("*/*.q4iq"):
        if p.is_file():
            return p
    return None


def _build_missions(active_engine_kind: str | None, active_profile_id: str | None, active_model_id: str | None, is_running: bool) -> list[MissionPad]:
    poly_ok = POLYSTRATA_18_EXE.exists() and POLYSTRATA_VENV_PYTHON.exists()
    rs_ok = RUSTINGSTRATA_EXE.exists()
    llama_ok = Path(r"D:\one-eye\llamacpp\llama-server.exe").exists()
    swift_ok = SWIFT_MODEL.exists()
    primary_qwen_profile = "strata-swift-qwen4-64k-nvfp4" if (swift_ok and get_profile("strata-swift-qwen4-64k-nvfp4")) else "strata-qwen4-xxs-64k-nvfp4"
    dflash_qwen_profile = "strata-swift-qwen4-64k-dflash2" if (swift_ok and get_profile("strata-swift-qwen4-64k-dflash2")) else "strata-qwen4-xxs-64k-dflash2"
    paged_qwen_profile = "strata-swift-qwen4-512k-paged" if (swift_ok and get_profile("strata-swift-qwen4-512k-paged")) else "strata-qwen4-xxs-512k-paged"

    def _is_active(engine_kind: str, profile_id: str | None = None, model_hint: str | None = None) -> bool:
        if not is_running:
            return False
        if active_engine_kind != engine_kind:
            return False
        if profile_id is not None:
            return active_profile_id == profile_id
        if model_hint is not None:
            return model_hint.lower() in (active_model_id or "").lower()
        return True

    missions: list[MissionPad] = [
        MissionPad(
            id="qwen4-64k-edge",
            title="SWIFT QWEN4 64K" if swift_ok else "QWEN4 64K EDGE",
            subtitle="poly.18 · Swift-Heretic · NVFP4 swaps=32 win=6" if swift_ok else "poly.18 · NVFP4 KV · swaps=32 win=6 · High Prio",
            badge_tg="77.8 TG (1.4–2.2×)",
            badge_pp="965–1025 PP",
            context_label="64K NVFP4",
            engine_kind="polystrata-18",
            profile_id=primary_qwen_profile,
            env={
                "STRATA_POLY_TRIM_STACK": "0",
                "STRATA_IO_THREADS": "64",
                "STRATA_QWEN4_PLE_AHEAD": "1",
                "STRATA_RAM_KEEP_GIB": "1",
            },
            lossless=True,
            available=poly_ok and get_profile(primary_qwen_profile) is not None and (swift_ok or QWEN4_MODEL.exists()),
            active=_is_active("polystrata-18", primary_qwen_profile),
            accent="cyan",
            tags=["SWIFT-HERETIC", "LOSSLESS", "MTP-Q4", "0-VRAM VIS"],
            notes="Uncensored Swift-Heretic Qwen4 (+7 pp coding, -26..54% thinking tokens) on PolyStrata poly.18 swaps=32 win=6.",
            unavailable_reason=None if (poly_ok and (swift_ok or QWEN4_MODEL.exists())) else "PolyStrata poly.18 or Qwen4 model missing.",
        ),
        MissionPad(
            id="qwen4-64k-dflash2",
            title="SWIFT DFLASH2 EDIT" if swift_ok else "QWEN4 64K DFLASH2",
            subtitle="poly.18 · RadixArk DFlash2 Q4_0 · blk.40 off",
            badge_tg="122.0 TG EDIT",
            badge_pp="69.6 NOVEL",
            context_label="64K DFLASH2",
            engine_kind="polystrata-18",
            profile_id=dflash_qwen_profile,
            env={
                "STRATA_POLY_TRIM_STACK": "0",
                "STRATA_IO_THREADS": "64",
                "STRATA_QWEN4_PLE_AHEAD": "1",
                "STRATA_RAM_KEEP_GIB": "1",
            },
            lossless=True,
            available=poly_ok and get_profile(dflash_qwen_profile) is not None and (swift_ok or QWEN4_MODEL.exists()),
            active=_is_active("polystrata-18", dflash_qwen_profile),
            accent="emerald",
            tags=["DFLASH2", "CODE EDIT +10.6%", "BIT-IDENTICAL", "271.9M Q4"],
            notes="Verified lossless DFlash2 Q4_0 parallel block=8 drafter (unloads blk.40). 122.01 TG code edit, bit-identical.",
            unavailable_reason=None if (poly_ok and get_profile(dflash_qwen_profile) is not None) else "DFlash2 profile or Qwen4 model missing.",
        ),
        MissionPad(
            id="qwen4-512k-paged",
            title="SWIFT 512K PAGED" if swift_ok else "QWEN4 512K PAGED",
            subtitle="poly.18 · BasinKV sphere+wht_int4 · hot=q8_0",
            badge_tg="65.13 TG",
            badge_pp="946.8 PP",
            context_label="512K PAGED",
            engine_kind="polystrata-18",
            profile_id=paged_qwen_profile,
            env={
                "STRATA_POLY_TRIM_STACK": "0",
                "STRATA_IO_THREADS": "64",
                "STRATA_QWEN4_PLE_AHEAD": "1",
                "STRATA_RAM_KEEP_GIB": "1",
            },
            lossless=True,
            available=poly_ok and get_profile(paged_qwen_profile) is not None and (swift_ok or QWEN4_MODEL.exists()),
            active=_is_active("polystrata-18", paged_qwen_profile),
            accent="violet",
            tags=["512K CTX", "LOSSLESS", "100% NIAH", "-2.34G RAM"],
            notes="Verified 16K & 32K NIAH passkey recall at --max-context 524288 with paged 512 MiB cold pool.",
            unavailable_reason=None if (poly_ok and get_profile(paged_qwen_profile) is not None) else "512K paged profile or model missing.",
        ),
        MissionPad(
            id="cascade3-heretic",
            title="CASCADE 3 HERETIC",
            subtitle="llama.cpp CUDA · IQ4_NL_L · L0–13 GPU MoE",
            badge_tg="41.33 TG",
            badge_pp="437.6 PP",
            context_label="32K HYBRID",
            engine_kind="llamacpp",
            profile_id=None,
            model_path=str(CASCADE_MODEL),
            args=[
                "-ngl", "99", "-fa", "on", "-c", "32768", "-t", "8",
                "-b", "1024", "-ub", "512",
                "-ot", r"blk\.([2-5][0-9]|1[4-9])\.ffn_.*_exps.=CPU",
                "--jinja", "--metrics", "--slots",
            ],
            env={},
            lossless=True,
            available=llama_ok and CASCADE_MODEL.exists(),
            active=_is_active("llamacpp", None, "cascade-3"),
            accent="amber",
            tags=["NEMOTRON-H", "SWE CODER", "HERETIC", "L0-13 VRAM"],
            notes="Verified 2.9× faster than RustingStrata on Cascade 3 IQ4_NL_L via llama.cpp partial GPU MoE (layers 0–13 in VRAM).",
            unavailable_reason=None if (llama_ok and CASCADE_MODEL.exists()) else "llama-server.exe or Cascade 3 Heretic GGUF missing.",
        ),
        MissionPad(
            id="cybertiel-cuda13",
            title="CYBERTIEL CUDA 13",
            subtitle="RustingStrata 1.8.9 · UD-IQ4_XS · sm_89 NVRTC",
            badge_tg="45.0–48.6 TG",
            badge_pp="870–977 PP",
            context_label="32K Q4-KV",
            engine_kind="rustingstrata-cuda13",
            profile_id=None,
            model_path=str(CYBERTIEL_MODEL),
            args=[
                "--gpu", "--backend", "cuda", "--ctx", "32768", "--kv", "q4",
                "--chunk", "1024", "--vram-margin", "512", "--mtp", "2",
                "--prefill-cpu", "--threads", "8",
            ],
            env={"STRATA_NVRTC": str(COMFY_NVRTC_DLL)},
            lossless=True,
            available=rs_ok and CYBERTIEL_MODEL.exists() and COMFY_NVRTC_DLL.exists(),
            active=_is_active("rustingstrata-cuda13", None, "cyber-tiel"),
            accent="emerald",
            tags=["CUDA 13", "CODER", "MTP-2", "USAGE-LOG"],
            notes="Auto-binds ComfyUI nvrtc64_130_0.dll, --addr 127.0.0.1:8080, and structured JSONL --usage-log.",
            unavailable_reason=(
                None
                if (rs_ok and CYBERTIEL_MODEL.exists() and COMFY_NVRTC_DLL.exists())
                else "RustingStrata, Cyber-Tiel GGUF, or ComfyUI nvrtc64_130_0.dll missing."
            ),
        ),
        MissionPad(
            id="hotswap-all",
            title="HOT-SWAP ALL",
            subtitle="poly.18 · Swift + Unbound + Cyber + Hermes",
            badge_tg="AUTO",
            badge_pp="MULTI",
            context_label="ALL PROFILES",
            engine_kind="polystrata-hotswap",
            profile_id=primary_qwen_profile,
            env={
                "STRATA_POLY_TRIM_STACK": "0",
                "STRATA_IO_THREADS": "64",
                "STRATA_QWEN4_PLE_AHEAD": "1",
                "STRATA_RAM_KEEP_GIB": "1",
            },
            lossless=True,
            available=poly_ok and get_profile(primary_qwen_profile) is not None,
            active=_is_active("polystrata-hotswap"),
            accent="cyan",
            tags=["AUTO-SWITCH", "IDLE-UNLOAD", "MULTI-MODEL"],
            notes="Serves all profiles behind :8080 and swaps automatically on incoming API model requests.",
            unavailable_reason=None if poly_ok else "PolyStrata poly.18 missing.",
        ),
    ]

    # Dynamically expose qwen4_fast v0.4.1 hyper-speed card when a .q4iq pack exists
    q4iq = _find_q4iq_pack()
    if QWEN4_FAST_IQ_EXE.exists() and q4iq is not None:
        missions.insert(
            0,
            MissionPad(
                id="qwen4-fast-hyper",
                title="QWEN4_FAST HYPER",
                subtitle="qwen4_fast v0.4.1 · .q4iq native · 0-DIFF",
                badge_tg="100+ TG",
                badge_pp="FAST",
                context_label="32K INT8",
                engine_kind="qwen4-fast",
                profile_id=None,
                model_path=str(q4iq),
                lossless=True,
                available=True,
                active=_is_active("qwen4-fast"),
                accent="crimson",
                tags=["QWEN4-ONLY", "BIT-EXACT", "HYPER"],
                notes=f"Dedicated Qwen4-only CUDA engine using {q4iq.name}.",
            ),
        )

    return missions


def get_missions_response(supervisor) -> MissionsResponse:
    is_running = supervisor._proc is not None and supervisor._proc.poll() is None
    missions = _build_missions(
        active_engine_kind=supervisor._engine_kind,
        active_profile_id=supervisor._profile_id,
        active_model_id=supervisor._model_id,
        is_running=is_running,
    )
    active_id = next((m.id for m in missions if m.active), None)
    return MissionsResponse(missions=missions, active_mission_id=active_id)


async def launch_mission(
    mission_id: str,
    supervisor,
    force_takeover: bool = True,
    ignore_lint_errors: bool = False,
    vision: bool = False,
    context_size: int | None = None,
) -> dict[str, Any]:
    from backend.services.process_mgr import apply_context_override_to_args, apply_context_override_to_polystrata_config

    missions = _build_missions(None, None, None, False)
    pad = next((m for m in missions if m.id == mission_id), None)
    if not pad:
        return {"ok": False, "status": "not_found", "mission_id": mission_id, "message": f"Unknown mission id: {mission_id}"}
    if not pad.available:
        return {
            "ok": False,
            "status": "unavailable",
            "mission_id": mission_id,
            "message": pad.unavailable_reason or f"Mission {mission_id} is unavailable.",
        }
    if pad.engine_kind not in ("polystrata-18", "polystrata-hotswap", "rustingstrata-cuda13", "llamacpp"):
        return {
            "ok": False,
            "status": "unsupported",
            "mission_id": mission_id,
            "message": f"Engine kind '{pad.engine_kind}' is not yet wired for managed launch.",
        }

    # Always stop any running managed engine before switching missions
    if supervisor._proc is not None and supervisor._proc.poll() is None:
        await supervisor.stop()

    profile_id = pad.profile_id
    vision_enabled = False
    config_override_path: str | None = None
    launch_args = list(pad.args) if pad.args is not None else None
    merged_override: dict[str, Any] | None = None
    base_prof = get_profile(profile_id) if profile_id else None

    if vision and QWEN4_VISION_MMPROJ.exists() and STRATA_VISION_EXE.exists():
        if mission_id in ("qwen4-64k-edge", "qwen4-64k-dflash2", "qwen4-512k-paged") and base_prof is not None:
            merged_override = dict(base_prof.config)
            model_arg = None
            pargs = merged_override.get("args") or []
            for idx, a in enumerate(pargs):
                if a == "--model" and idx + 1 < len(pargs):
                    model_arg = str(pargs[idx + 1])
                    break
            merged_override["vision"] = get_qwen4_vision_block(model_arg)
            vision_enabled = True

    if context_size and pad.engine_kind in ("polystrata-18", "polystrata-hotswap") and base_prof is not None:
        merged_override = apply_context_override_to_polystrata_config(
            merged_override if merged_override is not None else base_prof.config,
            context_size,
        )
    elif context_size and launch_args is not None:
        launch_args = apply_context_override_to_args(launch_args, pad.engine_kind, context_size)

    if merged_override is not None and profile_id:
        suffix = ""
        if vision_enabled:
            suffix += "-vision"
        if context_size:
            suffix += f"-ctx{context_size}"
        vis_out = RUNTIME_SCRIPTS_DIR / f"{profile_id}{suffix}.json"
        RUNTIME_SCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
        atomic_write_utf8(vis_out, json.dumps(merged_override, indent=2, ensure_ascii=False) + "\n", create_backup=False)
        config_override_path = str(vis_out)

    req = EngineStartRequest(
        engine_kind=pad.engine_kind,  # type: ignore[arg-type]
        profile_id=profile_id,
        model_path=pad.model_path,
        args=launch_args,
        env=pad.env,
        port=8080,
        force_takeover=force_takeover,
        ignore_lint_errors=ignore_lint_errors,
        high_priority=True,
        context_size=None if config_override_path else context_size,
    )
    res = await supervisor.start(req, config_override_path=config_override_path)
    res["mission_id"] = mission_id
    res["vision_enabled"] = vision_enabled
    res["context_size"] = context_size
    if context_size and res.get("ok"):
        ctx_k = f"{context_size // 1024}K" if context_size % 1024 == 0 else str(context_size)
        res["message"] = f"{res.get('message', 'Launched')} @ {ctx_k} ctx"
    if mission_id.startswith("qwen4-"):
        sync_pi_input_modalities(vision_enabled)
    # Auto-sync effective contextWindow into ~/.pi/agent/models.json whenever a mission launches
    if res.get("ok"):
        try:
            from backend.services.pi_runner import ensure_pi_model_registered
            eff_model = None
            eff_ctx = int(context_size) if context_size else None
            if merged_override is not None:
                eff_model = merged_override.get("model_name") or profile_id
                pargs = list(merged_override.get("args") or [])
                if eff_ctx is None and "--max-context" in pargs:
                    idx = pargs.index("--max-context")
                    if idx + 1 < len(pargs) and str(pargs[idx + 1]).isdigit():
                        eff_ctx = int(pargs[idx + 1])
            elif base_prof is not None:
                eff_model = base_prof.config.get("model_name") or profile_id
                pargs = list(base_prof.config.get("args") or [])
                if eff_ctx is None and "--max-context" in pargs:
                    idx = pargs.index("--max-context")
                    if idx + 1 < len(pargs) and str(pargs[idx + 1]).isdigit():
                        eff_ctx = int(pargs[idx + 1])
            elif pad.model_path:
                eff_model = Path(pad.model_path).stem
                largs = list(launch_args or [])
                for flag in ("--ctx", "-c", "--ctx-size"):
                    if eff_ctx is None and flag in largs:
                        idx = largs.index(flag)
                        if idx + 1 < len(largs) and str(largs[idx + 1]).isdigit():
                            eff_ctx = int(largs[idx + 1])
            if eff_model and eff_ctx:
                ensure_pi_model_registered(str(eff_model), context_window=eff_ctx)
        except Exception:
            pass
    return res


def _resolve_pi_polystrata_model() -> str | None:
    """Read the active polystrata model ID from ~/.pi/agent/models.json if configured."""
    try:
        data = read_json_safe(PI_MODELS_JSON)
        models = (((data.get("providers") or {}).get("polystrata") or {}).get("models")) or []
        if models and isinstance(models[0], dict) and models[0].get("id"):
            return str(models[0]["id"])
    except Exception:
        pass
    return None


def _ps_single_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _build_launcher_script_text(harness: str, cwd_str: str) -> tuple[str, str, str]:
    """Return (filename, window_title, powershell_script_content)."""
    common_header = "\n".join(
        [
            "$ErrorActionPreference = 'Continue'",
            "$env:OPENAI_BASE_URL = 'http://127.0.0.1:8080/v1'",
            "$env:OPENAI_API_KEY = 'local'",
            "$env:LOCAL_LLM_BASE_URL = 'http://127.0.0.1:8080/v1'",
            f"Set-Location -LiteralPath {_ps_single_quote(cwd_str)}",
            "try {",
            "    $resp = Invoke-RestMethod -Uri 'http://127.0.0.1:8080/v1/models' -TimeoutSec 2 -ErrorAction Stop",
            "    $activeId = if ($resp.data -and $resp.data.Count -gt 0) { $resp.data[0].id } else { 'ready' }",
            "    Write-Host \"[FIELD COCKPIT] Local server ONLINE (:8080) -> $activeId\" -ForegroundColor Green",
            "} catch {",
            "    Write-Host '[FIELD COCKPIT] No model listening on http://127.0.0.1:8080 yet. Launch one from the Cockpit!' -ForegroundColor Yellow",
            "}",
            "",
        ]
    )

    if harness == "pi":
        pi_exe = str(PI_CLI_PS1) if PI_CLI_PS1.exists() else (shutil.which("pi") or "pi")
        model_id = _resolve_pi_polystrata_model()
        # `pi --provider <name>` REQUIRES `--model <id>` on pi 1.4.0!
        if model_id:
            invoke = f"& {_ps_single_quote(pi_exe)} --provider polystrata --model {_ps_single_quote(model_id)}"
            banner = f"Launching Pi Agent -> polystrata/{model_id}"
        else:
            invoke = f"& {_ps_single_quote(pi_exe)}"
            banner = "Launching Pi Agent -> http://127.0.0.1:8080/v1"
        body = "\n".join(
            [
                "Write-Host '========================================================' -ForegroundColor DarkCyan",
                f"Write-Host {_ps_single_quote('  PI AGENT // ' + banner)} -ForegroundColor Cyan",
                "Write-Host '========================================================' -ForegroundColor DarkCyan",
                invoke,
                "",
            ]
        )
        return "launch_pi.ps1", "PI AGENT // PolyStrata", common_header + body

    if harness == "opencode":
        oc_exe = str(OPENCODE_CLI_PS1) if OPENCODE_CLI_PS1.exists() else (shutil.which("opencode") or "opencode")
        warn_cfg = ""
        if not OPENCODE_CONFIG_JSON.exists():
            warn_cfg = (
                "Write-Host '[NOTE] ~/.config/opencode/opencode.json not found. "
                "Use Skills & Harness Sync -> Sync OpenCode in the Cockpit.' -ForegroundColor Yellow\n"
            )
        body = "\n".join(
            [
                "Write-Host '========================================================' -ForegroundColor DarkMagenta",
                "Write-Host '  OPENCODE // Local http://127.0.0.1:8080/v1' -ForegroundColor Magenta",
                "Write-Host '========================================================' -ForegroundColor DarkMagenta",
                warn_cfg.rstrip("\n"),
                f"& {_ps_single_quote(oc_exe)}",
                "",
            ]
        )
        return "launch_opencode.ps1", "OPENCODE // Local", common_header + body

    # powershell fallback shell
    body = "\n".join(
        [
            "Write-Host '========================================================' -ForegroundColor DarkGreen",
            "Write-Host '  FIELD COCKPIT SHELL // OPENAI_BASE_URL=:8080/v1' -ForegroundColor Green",
            "Write-Host '========================================================' -ForegroundColor DarkGreen",
            "Write-Host 'Ready. Try: pi --list-models polystrata' -ForegroundColor DarkGray",
            "",
        ]
    )
    return "launch_powershell.ps1", "FIELD COCKPIT SHELL", common_header + body


def build_harness_command(req: HarnessLaunchRequest) -> tuple[str, Path, list[str]]:
    """Generate the .ps1 launcher script and return (cwd_str, script_path, argv) with ZERO semicolons."""
    cwd_path = Path(req.cwd) if req.cwd else DEFAULT_HARNESS_CWD
    if not cwd_path.exists() or not cwd_path.is_dir():
        cwd_path = DEFAULT_HARNESS_CWD
    cwd_str = str(cwd_path)

    filename, title, script_text = _build_launcher_script_text(req.harness, cwd_str)
    RUNTIME_SCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
    script_path = RUNTIME_SCRIPTS_DIR / filename
    atomic_write_utf8(script_path, script_text, create_backup=False)

    wt = shutil.which("wt") or shutil.which("wt.exe")
    ps_exe = shutil.which("powershell.exe") or "powershell.exe"
    if wt:
        # CRITICAL: wt.exe treats unescaped ';' as tab/command separators!
        # Using `-File <script.ps1>` keeps ZERO semicolons in wt.exe argv.
        cmd_list = [
            wt,
            "new-tab",
            "--title",
            title,
            "-d",
            cwd_str,
            ps_exe,
            "-NoExit",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(script_path),
        ]
    else:
        cmd_list = [
            ps_exe,
            "-NoExit",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(script_path),
        ]

    # Hard invariant: never allow a semicolon into wt.exe argv
    for part in cmd_list:
        if ";" in part:
            raise ValueError(f"Refusing semicolon in terminal launch argument: {part!r}")

    return cwd_str, script_path, cmd_list


def launch_harness(req: HarnessLaunchRequest) -> HarnessLaunchResponse:
    """Open Windows Terminal (or PowerShell fallback) via a clean .ps1 script (ZERO semicolons in wt.exe argv)."""
    cwd_str, script_path, cmd_list = build_harness_command(req)
    cmd_preview = " ".join(f'"{c}"' if (" " in c and not c.startswith('"')) else c for c in cmd_list)

    if req.dry_run:
        return HarnessLaunchResponse(
            ok=True,
            harness=req.harness,
            cwd=cwd_str,
            command=cmd_preview,
            launched=False,
            message=f"Dry run validated {req.harness} launch via {script_path.name} (0 semicolons in argv).",
        )

    try:
        subprocess.Popen(
            cmd_list,
            cwd=cwd_str,
            creationflags=CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS,
        )
        return HarnessLaunchResponse(
            ok=True,
            harness=req.harness,
            cwd=cwd_str,
            command=cmd_preview,
            launched=True,
            message=f"Opened {req.harness} terminal via {script_path.name} in {cwd_str}.",
        )
    except Exception as exc:
        return HarnessLaunchResponse(
            ok=False,
            harness=req.harness,
            cwd=cwd_str,
            command=cmd_preview,
            launched=False,
            message=f"Failed to launch terminal: {exc}",
        )
