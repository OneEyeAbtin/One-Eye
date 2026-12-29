"""Self-tests for GGUF binary header scanner against real local models."""
from pathlib import Path

from backend.services.gguf_scanner import GgufScanner


def test_real_models_scan():
    scanner = GgufScanner()
    res = scanner.scan(force=True)
    assert res.scan_ms >= 0
    # We expect at least Qwen4 (merged 2-shard), Cyber-Tiel, Hermes3.6
    names = [m.name for m in res.models]
    assert any("unbound-rco-iq3_xxs" in n.lower() for n in names), f"Missing Qwen4 Unbound in {names}"
    qwen4 = next(m for m in res.models if "unbound-rco-iq3_xxs" in m.name.lower())
    assert qwen4.shard_count == 2, f"Expected 2 merged shards, got {qwen4.shard_count}"
    assert qwen4.has_ple_table is True
    assert qwen4.has_mtp_tensors is True
    assert qwen4.embedding_length is not None

    # Check mmproj vision compatibility matrix
    if len(res.mmprojs) >= 1:
        dims = {mm.path: mm.projection_dim for mm in res.mmprojs}
        assert any(isinstance(v, int) for v in dims.values()), f"No projection_dim parsed: {dims}"
    print(f"Scanned {len(res.models)} models + {len(res.mmprojs)} mmprojs in {res.scan_ms:.2f} ms")
