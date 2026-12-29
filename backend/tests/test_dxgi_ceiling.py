"""Tests for adapter-wide WDDM DXGI budget ceiling stabilization."""
from backend.telemetry.collector import TelemetryCollector
from backend.telemetry.log_parsers import ParsedEngineMetrics


class _DummySup:
    def __init__(self):
        self.metrics = ParsedEngineMetrics()


def test_dxgi_budget_does_not_collapse_under_load():
    c = TelemetryCollector(None, None, None, _DummySup())  # type: ignore[arg-type]
    # Idle reading seeds 7188 MiB
    assert c.resolve_dxgi_budget_mib(live_dxgi_mib=7188, phys_total_mib=8188) == 7188
    # Engine takes 6.8 GiB -> daemon's own per-process budget drops to 1162 -> MUST stay 7188
    assert c.resolve_dxgi_budget_mib(live_dxgi_mib=1162, phys_total_mib=8188) == 7188
    # Engine logs exact WDDM ceiling 6857 -> report 6857 accurately
    assert c.resolve_dxgi_budget_mib(live_dxgi_mib=1162, phys_total_mib=8188, log_dxgi_budget_mib=6857) == 6857


def test_dxgi_budget_seeded_when_started_under_load():
    c = TelemetryCollector(None, None, None, _DummySup())  # type: ignore[arg-type]
    # Daemon starts while GPU engine already holds VRAM -> seeds phys_total - 1000 = 7188
    assert c.resolve_dxgi_budget_mib(live_dxgi_mib=1162, phys_total_mib=8188) == 7188


def test_dxgi_budget_capped_below_physical():
    c = TelemetryCollector(None, None, None, _DummySup())  # type: ignore[arg-type]
    assert c.resolve_dxgi_budget_mib(live_dxgi_mib=8150, phys_total_mib=8188) == 7888
