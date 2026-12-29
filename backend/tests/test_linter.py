"""Tests for Pre-Flight Conflict Linter rules."""
from backend.schemas import LintRequest
from backend.services.gguf_scanner import GgufScanner
from backend.services.linter import run_preflight_lint


def test_trap_flags_detected():
    scanner = GgufScanner()
    req = LintRequest(
        engine_kind="polystrata-18",
        args=[
            "--model", r"D:\models\qwen4\Qwen4-35B-A3B-Unbound-RCO-IQ3_XXS-00001-of-00002.gguf",
            "--cold-lut",
            "--vram-physical",
            "--disable-wddm-cliff-cap",
            "--draft-screen",
            "--prefill-prefetch",
            "--ram-experts-mib", "-1",
            "--threads", "12",
            "--no-draft",
        ],
        env={"CPU_AFFINITY": "0xFFFF"},
    )
    res = run_preflight_lint(
        req,
        scanner,
        {"dxgi_budget_mib": 7000},
        {"pagefile_total_gb": 2.15, "commit_used_gb": 16.0, "commit_limit_gb": 34.0},
    )
    codes = {i.code for i in res.issues}
    for expected in (
        "TRAP_COLD_LUT",
        "TRAP_VRAM_PHYSICAL",
        "TRAP_DISABLE_WDDM_CLIFF",
        "TRAP_DRAFT_SCREEN",
        "TRAP_PREFILL_PREFETCH",
        "TRAP_RAM_EXPERTS_NEG1",
        "TRAP_ECORE_THREADS",
        "TRAP_QWEN4_NO_DRAFT",
        "TRAP_AFFINITY_0XFFFF",
    ):
        assert expected in codes, f"Missing {expected} in {codes}"


def test_mmproj_mismatch_and_llamacpp_ot_fit():
    scanner = GgufScanner()
    req = LintRequest(
        engine_kind="llamacpp",
        model_path=r"D:\models\qwen35\Cyber-Tiel-Coder-35B-A3B-MTP-UD-IQ4_XS.gguf",
        mmproj_path=r"E:\ComfyUI_windows_portable\ComfyUI\models\text_encoders\mmproj-qwen3vl_8b_heretic-f16.gguf",
        args=["-ot", "exps=CPU", "-fit", "on"],
    )
    res = run_preflight_lint(
        req,
        scanner,
        {"dxgi_budget_mib": 7000},
        {"pagefile_total_gb": 2.15, "commit_used_gb": 10.0, "commit_limit_gb": 34.0},
    )
    codes = {i.code for i in res.issues}
    assert "MMPROJ_DIM_MISMATCH" in codes
    assert "LLAMACPP_OT_FIT_CONFLICT" in codes
    assert res.ok is False
