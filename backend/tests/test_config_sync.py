"""Tests for protected-path refusal and UTF-8 no-BOM atomic writes."""
from pathlib import Path

from backend.config import is_protected_path
from backend.services.config_sync import ProtectedPathError, atomic_write_utf8


def test_protected_paths_refused():
    targets = [
        Path(r"D:\one-eye\legacy\cockpit_reference.html"),
        Path(r"D:\one-eye\PolyStrata\terminal\serve\server.py"),
        Path(r"D:\one-eye\strata\foo.txt"),
        Path(r"D:\one-eye\llamacpp\llama-server.exe"),
    ]
    for p in targets:
        assert is_protected_path(p) is True
        try:
            atomic_write_utf8(p, "nope")
            assert False, f"Expected ProtectedPathError for {p}"
        except ProtectedPathError:
            pass


def test_utf8_no_bom_roundtrip(tmp_path):
    # Use a temporary file under cockpit-app/backups (allowlisted)
    target = Path(r"D:\one-eye\best-run-profiles\cockpit-app\backups\_test_nobom.json")
    try:
        atomic_write_utf8(target, '{"ok": true, "label": "café"}\n', create_backup=False)
        raw = target.read_bytes()
        assert not raw.startswith(b"\xef\xbb\xbf")
        assert b"caf\xc3\xa9" in raw
    finally:
        if target.exists():
            target.unlink()
