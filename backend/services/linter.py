"""Real Pre-Flight Conflict Linter using binary GGUF headers, live VRAM/RAM headroom, and benchmark trap flags."""
from __future__ import annotations

import os
from typing import Any

from backend.config import COMFY_NVRTC_DLL, PAGEFILE_WARN_GB
from backend.schemas import LintIssue, LintRequest, LintResponse
from backend.services.gguf_scanner import GgufScanner


def _arg_value(args: list[str], flag: str) -> str | None:
    for i, a in enumerate(args):
        if a == flag and i + 1 < len(args):
            return args[i + 1]
        if a.startswith(flag + "="):
            return a.split("=", 1)[1]
    return None


def _has_flag(args: list[str], flag: str) -> bool:
    return any(a == flag or a.startswith(flag + "=") for a in args)


def run_preflight_lint(
    req: LintRequest,
    scanner: GgufScanner,
    gpu_snap: dict[str, Any],
    host_snap: dict[str, Any],
) -> LintResponse:
    """Validate engine launch config against GGUF headers, live hardware, and trap-flag rules."""
    issues: list[LintIssue] = []

    cfg = req.profile_config or {}
    args = list(req.args if req.args is not None else cfg.get("args", []) or [])
    env = dict(req.env if req.env is not None else cfg.get("env", {}) or {})
    engine_kind = req.engine_kind

    model_path = req.model_path or _arg_value(args, "--model") or _arg_value(args, "-m")
    mmproj_path = req.mmproj_path or _arg_value(args, "--mmproj")

    model = scanner.find_model_by_path(model_path)
    mmproj = scanner.find_mmproj_by_path(mmproj_path)

    # 1. Vision mmproj binary-header dim mismatch
    if model and mmproj and isinstance(model.embedding_length, int) and isinstance(mmproj.projection_dim, int):
        if mmproj.projection_dim != model.embedding_length:
            alt = model.compatible_mmprojs[0] if model.compatible_mmprojs else None
            issues.append(
                LintIssue(
                    code="MMPROJ_DIM_MISMATCH",
                    severity="error",
                    title="Vision mmproj dimension mismatch",
                    message=(
                        f"{mmproj.name} has projection_dim={mmproj.projection_dim}, "
                        f"but {model.name} expects embedding_length={model.embedding_length}."
                    ),
                    field="mmproj_path",
                    fix_label=f"Use {os.path.basename(alt)}" if alt else "Disable mmproj",
                    fix_patch={"mmproj_path": alt} if alt else {"mmproj_path": None, "remove_flags": ["--mmproj"]},
                )
            )

    # 1b. Vision GPU trap on 8 GB VRAM (verified -34.7% TG regression!)
    vis_cfg = cfg.get("vision")
    if isinstance(vis_cfg, dict) and vis_cfg.get("gpu") is True:
        issues.append(
            LintIssue(
                code="VISION_GPU_TRAP_8GB",
                severity="warn",
                title="Vision GPU offload evicts ~910 experts (-34.7% TG)",
                message="Measured V4 vs V2 on RTX 4060 8 GB: strata-vision gpu:true uses 964 MiB VRAM and drops decode 63.7 -> 41.6 TG. Use cpu elastic (gpu:false, threads:8, elastic:true).",
                field="vision",
                fix_label="Switch vision to CPU elastic",
                fix_patch={"set_vision": {"gpu": False, "threads": 8, "elastic": True, "elastic_idle_s": 120}},
            )
        )

    # 2. Drive E: full check
    for key in ("log", "tokenizer", "expert_profile_save"):
        val = cfg.get(key)
        if isinstance(val, str) and val.upper().startswith("E:\\"):
            issues.append(
                LintIssue(
                    code="DRIVE_E_FULL",
                    severity="warn",
                    title="Output path targets E:\\ (critically low space)",
                    message=f"Field '{key}' points to {val}. Drive E: is critically full — move logs/caches to D:\\one-eye\\best-run-profiles\\.",
                    field=key,
                    fix_label="Relocate to D:\\",
                    fix_patch={key: val.replace("E:\\", "D:\\one-eye\\best-run-profiles\\")},
                )
            )

    # 3. Context & WDDM DXGI / Pagefile headroom
    max_ctx_str = _arg_value(args, "--max-context") or _arg_value(args, "--ctx") or _arg_value(args, "-c")
    max_ctx = int(max_ctx_str) if max_ctx_str and max_ctx_str.isdigit() else 65536
    dxgi_budget = gpu_snap.get("dxgi_budget_mib")
    if isinstance(dxgi_budget, int) and dxgi_budget > 0:
        if max_ctx >= 131072 and engine_kind.startswith("polystrata"):
            has_compressed_kv = _has_flag(args, "--basinkv") or _arg_value(args, "--kv") in ("nvfp4", "q4_0", "int4")
            if not has_compressed_kv:
                issues.append(
                    LintIssue(
                        code="DXGI_VRAM_CLIFF",
                        severity="error",
                        title="Uncompressed KV risks WDDM DXGI VRAM cliff",
                        message=f"Context {max_ctx} without BasinKV or nvfp4 KV will breach the live {dxgi_budget} MiB DXGI budget.",
                        field="args",
                        fix_label="Enable BasinKV sphere+wht_int4",
                        fix_patch={"add_flags": ["--basinkv", "--basinkv-index", "sphere", "--basinkv-kv-quant", "wht_int4", "--basinkv-hot-quant", "q8_0"]},
                    )
                )

    pagefile_total = float(host_snap.get("pagefile_total_gb") or 0.0)
    commit_used = float(host_snap.get("commit_used_gb") or 0.0)
    commit_limit = float(host_snap.get("commit_limit_gb") or 1.0)
    if max_ctx >= 262144 and pagefile_total < PAGEFILE_WARN_GB:
        issues.append(
            LintIssue(
                code="PAGEFILE_LOW",
                severity="warn",
                title="Small Windows pagefile for 256K/512K context",
                message=f"Pagefile is {pagefile_total:.2f} GB (< {PAGEFILE_WARN_GB:.0f} GB). Prefer --basinkv-paged (saves 2.34 GiB RAM at 512K).",
                field="args",
                fix_label="Add --basinkv-paged",
                fix_patch={"add_flags": ["--basinkv-paged"]} if not _has_flag(args, "--basinkv-paged") else None,
            )
        )
    if commit_limit > 0 and (commit_used / commit_limit) > 0.90:
        issues.append(
            LintIssue(
                code="RAM_COMMIT_EXCEEDED",
                severity="error",
                title="System commit charge above 90%",
                message=f"Commit charge is {commit_used:.1f}/{commit_limit:.1f} GB ({100*commit_used/commit_limit:.0f}%). Close apps or lower context before launching.",
                field="host",
                fix_label=None,
                fix_patch=None,
            )
        )

    # 4. PolyStrata benchmark-disproven trap flags
    if engine_kind.startswith("polystrata"):
        if _has_flag(args, "--cold-lut"):
            issues.append(
                LintIssue(
                    code="TRAP_COLD_LUT",
                    severity="warn",
                    title="Trap flag: --cold-lut (-28 tok/s regression)",
                    message="Measured 85.5s load and -28 tok/s decode regression on Qwen4 XXS.",
                    field="args",
                    fix_label="Remove --cold-lut",
                    fix_patch={"remove_flags": ["--cold-lut"]},
                )
            )
        if _has_flag(args, "--vram-physical"):
            issues.append(
                LintIssue(
                    code="TRAP_VRAM_PHYSICAL",
                    severity="warn",
                    title="Trap flag: --vram-physical on display-attached GPU",
                    message="On this display-attached RTX 4060, NVML free < DXGI budget, evicting 106-369 experts (-8.9% to -10.3% TG).",
                    field="args",
                    fix_label="Remove --vram-physical",
                    fix_patch={"remove_flags": ["--vram-physical"]},
                )
            )
        if _has_flag(args, "--disable-wddm-cliff-cap"):
            issues.append(
                LintIssue(
                    code="TRAP_DISABLE_WDDM_CLIFF",
                    severity="warn",
                    title="Trap flag: --disable-wddm-cliff-cap (-5.9% TG)",
                    message="DXGI still caps live budget on Windows; measured -5.9% decode regression (M1_08).",
                    field="args",
                    fix_label="Remove --disable-wddm-cliff-cap",
                    fix_patch={"remove_flags": ["--disable-wddm-cliff-cap"]},
                )
            )
        if _has_flag(args, "--draft-screen"):
            issues.append(
                LintIssue(
                    code="TRAP_DRAFT_SCREEN",
                    severity="warn",
                    title="Trap flag: --draft-screen (-5.7% TG)",
                    message="Costs 151.6 MiB vs 44.5 MiB for --draft-head-q4 + draft_vocab_en.bin (-95 experts).",
                    field="args",
                    fix_label="Replace with --draft-head-q4",
                    fix_patch={"remove_flags": ["--draft-screen"], "add_flags": ["--draft-head-q4"]},
                )
            )
        if _has_flag(args, "--prefill-prefetch"):
            issues.append(
                LintIssue(
                    code="TRAP_PREFILL_PREFETCH",
                    severity="warn",
                    title="Trap flag: --prefill-prefetch (-5.4% TG)",
                    message="POSIX/macOS advisory with no Windows benefit; measured -5.4% TG (M1_04).",
                    field="args",
                    fix_label="Remove --prefill-prefetch",
                    fix_patch={"remove_flags": ["--prefill-prefetch"]},
                )
            )
        if _arg_value(args, "--ram-experts-mib") == "-1":
            issues.append(
                LintIssue(
                    code="TRAP_RAM_EXPERTS_NEG1",
                    severity="warn",
                    title="Trap flag: --ram-experts-mib -1 (-16 tok/s)",
                    message="Forces paging contention on 32 GB RAM with Qwen4. Remove to use poly.18 smart budget.",
                    field="args",
                    fix_label="Remove --ram-experts-mib -1",
                    fix_patch={"remove_kv": ["--ram-experts-mib"]},
                )
            )
        threads_val = _arg_value(args, "--threads") or _arg_value(args, "-t")
        if threads_val and threads_val.isdigit() and int(threads_val) > 8:
            issues.append(
                LintIssue(
                    code="TRAP_ECORE_THREADS",
                    severity="warn",
                    title=f"Suboptimal thread count: --threads {threads_val}",
                    message="Spills into E-cores on i9-14900HX (measured -6.5 tok/s at -t 12). Pin to 8 P-core threads.",
                    field="args",
                    fix_label="Set --threads 8",
                    fix_patch={"set_kv": {"--threads": "8"}},
                )
            )
        if _has_flag(args, "--stage-ring"):
            issues.append(
                LintIssue(
                    code="TRAP_STAGE_RING_8GB",
                    severity="warn",
                    title="Trap flag: --stage-ring on 8 GB VRAM (-20 tok/s)",
                    message="Measured -20 tok/s regression on 8 GB RTX 4060.",
                    field="args",
                    fix_label="Remove --stage-ring/--stage-next",
                    fix_patch={"remove_kv": ["--stage-ring", "--stage-next"]},
                )
            )
        if model and model.has_mtp_tensors and _has_flag(args, "--no-draft"):
            issues.append(
                LintIssue(
                    code="TRAP_QWEN4_NO_DRAFT",
                    severity="warn",
                    title="Baked MTP disabled via --no-draft",
                    message=f"{model.name} has baked MTP tensors (~+47% decode speedup with --draft-head-q4).",
                    field="args",
                    fix_label="Remove --no-draft",
                    fix_patch={"remove_flags": ["--no-draft"]},
                )
            )
        if env.get("STRATA_POLY_TRIM_STACK") != "0" and model and model.arch == "qwen4exp":
            issues.append(
                LintIssue(
                    code="HINT_TRIM_STACK_ASPM",
                    severity="info",
                    title="PCIe ASPM throttle risk (STRATA_POLY_TRIM_STACK)",
                    message="Laptop PCIe ASPM can clamp --expert-swaps down to 8 during load probe. Verified winner: STRATA_POLY_TRIM_STACK=0 + --expert-swaps 32 + --mtp-window 6 (+20.0% TG).",
                    field="env",
                    fix_label="Apply winning swaps=32 + win=6 + TRIM_STACK=0",
                    fix_patch={
                        "set_env": {"STRATA_POLY_TRIM_STACK": "0", "STRATA_IO_THREADS": "64"},
                        "set_kv": {"--expert-swaps": "32", "--mtp-window": "6"},
                    },
                )
            )
        aff = env.get("CPU_AFFINITY") or _arg_value(args, "--affinity")
        if isinstance(aff, str) and aff.lower() in ("0xffff", "65535"):
            issues.append(
                LintIssue(
                    code="TRAP_AFFINITY_0XFFFF",
                    severity="warn",
                    title="Trap affinity: 0xFFFF P-core mask (-9.1% TG)",
                    message="Jams the 32-thread PLE gather pool onto 16 logical CPUs. Use High Priority WITHOUT affinity mask.",
                    field="env",
                    fix_label="Remove 0xFFFF mask",
                    fix_patch={"remove_env": ["CPU_AFFINITY"], "remove_kv": ["--affinity"]},
                )
            )

    # 5. RustingStrata checks
    if engine_kind == "rustingstrata-cuda13":
        nvrtc = env.get("STRATA_NVRTC") or str(COMFY_NVRTC_DLL)
        if not os.path.exists(nvrtc):
            issues.append(
                LintIssue(
                    code="RUSTINGSTRATA_NO_NVRTC",
                    severity="error",
                    title="Missing NVRTC 13.0 DLL for RustingStrata CUDA 13",
                    message=f"STRATA_NVRTC target not found: {nvrtc}. Without it RustingStrata falls back to Vulkan (28.6 vs 46-68 tok/s).",
                    field="env",
                    fix_label="Bind ComfyUI nvrtc64_130_0.dll",
                    fix_patch={"set_env": {"STRATA_NVRTC": str(COMFY_NVRTC_DLL)}},
                )
            )
        if model and "hermes" in model.name.lower():
            issues.append(
                LintIssue(
                    code="RUSTINGSTRATA_HERMES_BUG",
                    severity="warn",
                    title="Known RustingStrata 1.8.9 bug with Hermes 3.6",
                    message="Measured 0.0 tok/s decode on Hermes3.6 in RustingStrata 1.8.9. Switch to PolyStrata poly.18 (51.58 tok/s).",
                    field="engine_kind",
                    fix_label="Switch to polystrata-18",
                    fix_patch={"engine_kind": "polystrata-18"},
                )
            )

    # 6. llama.cpp checks
    if engine_kind == "llamacpp":
        if _has_flag(args, "-ot") and (_arg_value(args, "-fit") == "on" or _has_flag(args, "--fit")):
            issues.append(
                LintIssue(
                    code="LLAMACPP_OT_FIT_CONFLICT",
                    severity="error",
                    title="Conflicting llama.cpp flags: -ot with -fit on",
                    message="Manual tensor override (-ot) conflicts with automatic layer fitting (-fit on).",
                    field="args",
                    fix_label="Disable -fit",
                    fix_patch={"remove_kv": ["-fit"]},
                )
            )

    error_count = sum(1 for i in issues if i.severity == "error")
    warn_count = sum(1 for i in issues if i.severity == "warn")
    return LintResponse(ok=error_count == 0, error_count=error_count, warn_count=warn_count, issues=issues)
