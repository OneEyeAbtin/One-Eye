"""Tests for Sprint 2/3 Mission Launch Center and zero-semicolon Harness launcher."""
import subprocess

from backend.schemas import HarnessLaunchRequest
from backend.services.missions import build_harness_command, get_missions_response, launch_harness


class _DummySupervisor:
    _proc = None
    _engine_kind = None
    _profile_id = None
    _model_id = None


def test_missions_catalog():
    resp = get_missions_response(_DummySupervisor())
    ids = [m.id for m in resp.missions]
    for expected in (
        "qwen4-64k-edge",
        "qwen4-64k-dflash2",
        "qwen4-512k-paged",
        "cascade3-heretic",
        "cybertiel-cuda13",
        "hotswap-all",
    ):
        assert expected in ids, f"Missing mission {expected} in {ids}"
    assert ids[1] == "qwen4-64k-dflash2", f"Expected DFlash2 in slot #2, got {ids}"
    df = next(m for m in resp.missions if m.id == "qwen4-64k-dflash2")
    assert "DFLASH2" in df.title
    assert df.badge_tg == "122.0 TG EDIT"
    assert df.badge_pp == "69.6 NOVEL"
    assert df.context_label == "64K DFLASH2"
    assert df.lossless is True
    assert df.available is True
    edge = next(m for m in resp.missions if m.id == "qwen4-64k-edge")
    assert "77." in edge.badge_tg
    assert edge.lossless is True
    assert edge.available is True
    assert "qwen4-lite-093" not in ids
    assert len(resp.missions) == 6
    ct = next(m for m in resp.missions if m.id == "cybertiel-cuda13")
    assert ct.badge_tg == "45.0–48.6 TG"
    assert ct.badge_pp == "870–977 PP"
    cs = next(m for m in resp.missions if m.id == "cascade3-heretic")
    assert cs.badge_tg == "41.33 TG"
    assert cs.badge_pp == "437.6 PP"


def test_harness_launch_dry_run_no_semicolons_and_valid_ps1():
    for h in ("pi", "opencode", "powershell"):
        cwd_str, script_path, argv = build_harness_command(HarnessLaunchRequest(harness=h, dry_run=True))
        # CRITICAL: wt.exe splits tabs on ';' — zero semicolons allowed anywhere in argv!
        assert all(";" not in part for part in argv), f"Semicolon found in argv for {h}: {argv}"
        assert "-File" in argv
        assert str(script_path) in argv
        assert script_path.exists()
        raw = script_path.read_bytes()
        assert not raw.startswith(b"\xef\xbb\xbf"), f"BOM found in {script_path}"
        txt = raw.decode("utf-8")
        assert "127.0.0.1:8080/v1" in txt
        if h == "pi":
            # pi 1.4.0 requires --model whenever --provider is passed
            if "--provider polystrata" in txt:
                assert "--model " in txt

        # Validate PowerShell syntax via AST parser (no execution side effects)
        ps_check = (
            f"$errs = $null; [void][System.Management.Automation.Language.Parser]::ParseFile("
            f"'{str(script_path).replace(chr(39), chr(39)*2)}', [ref]$null, [ref]$errs); "
            f"if ($errs -and $errs.Count -gt 0) {{ Write-Output ($errs | Out-String); exit 1 }}"
        )
        proc = subprocess.run(
            ["powershell.exe", "-NoProfile", "-Command", ps_check],
            capture_output=True,
            text=True,
            timeout=10,
            creationflags=0x08000000,
        )
        assert proc.returncode == 0, f"PS syntax error in {script_path}: {proc.stdout} {proc.stderr}"

        res = launch_harness(HarnessLaunchRequest(harness=h, dry_run=True))
        assert res.ok is True
        assert res.launched is False
        assert ";" not in res.command
        assert script_path.name in res.command


def test_context_override_and_basinkv_autoupgrade():
    from backend.services.process_mgr import apply_context_override_to_args, apply_context_override_to_polystrata_config

    # PolyStrata 128K keeps nvfp4
    poly_cfg = {"args": ["--model", "m.gguf", "--max-context", "65536", "--kv", "nvfp4"]}
    c128 = apply_context_override_to_polystrata_config(poly_cfg, 131072)
    assert c128["args"][c128["args"].index("--max-context") + 1] == "131072"
    assert "--kv" in c128["args"] and "nvfp4" in c128["args"]

    # PolyStrata 256K auto-upgrades --kv nvfp4 -> paged BasinKV
    c256 = apply_context_override_to_polystrata_config(poly_cfg, 262144)
    assert c256["args"][c256["args"].index("--max-context") + 1] == "262144"
    assert "--kv" not in c256["args"] and "nvfp4" not in c256["args"]
    for flag in ("--basinkv", "--basinkv-index", "sphere", "--basinkv-kv-quant", "wht_int4", "--basinkv-hot-quant", "q8_0", "--basinkv-paged"):
        assert flag in c256["args"], f"Missing {flag} in {c256['args']}"

    # RustingStrata --ctx
    rs_args = apply_context_override_to_args(["--gpu", "--ctx", "32768", "--kv", "q4"], "rustingstrata-cuda13", 65536)
    assert rs_args[rs_args.index("--ctx") + 1] == "65536"

    # llama.cpp -c
    lc_args = apply_context_override_to_args(["-ngl", "99", "-c", "32768", "--metrics"], "llamacpp", 131072)
    assert lc_args[lc_args.index("-c") + 1] == "131072"


def test_ensure_pi_model_registered_updates_context_window(tmp_path, monkeypatch):
    import json
    from backend.services import pi_runner

    fake_models = tmp_path / "models.json"
    fake_models.write_text(
        json.dumps(
            {
                "providers": {
                    "polystrata": {
                        "baseUrl": "http://127.0.0.1:8080/v1",
                        "api": "openai-completions",
                        "apiKey": "local",
                        "models": [
                            {
                                "id": "swift-qwen4-35b-a3b-heretic-64k",
                                "name": "Swift 64K",
                                "reasoning": True,
                                "input": ["text"],
                                "contextWindow": 65536,
                                "maxTokens": 32768,
                            }
                        ],
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(pi_runner, "PI_MODELS_JSON", fake_models)
    monkeypatch.setattr(
        pi_runner,
        "atomic_write_utf8",
        lambda path, text, create_backup=True: path.write_bytes(text.encode("utf-8")),
    )
    pi_runner.ensure_pi_model_registered("swift-qwen4-35b-a3b-heretic-64k", context_window=524288)
    raw = fake_models.read_bytes()
    assert not raw.startswith(b"\xef\xbb\xbf")
    parsed = json.loads(raw.decode("utf-8"))
    by_id = {m["id"]: m for m in parsed["providers"]["polystrata"]["models"]}
    assert by_id["swift-qwen4-35b-a3b-heretic-64k"]["contextWindow"] == 524288
    assert by_id["swift-qwen4-35b-a3b-heretic-64k"]["input"] == ["text", "image"]
    assert by_id["swift-qwen4-35b-a3b-heretic-512k"]["contextWindow"] == 524288
