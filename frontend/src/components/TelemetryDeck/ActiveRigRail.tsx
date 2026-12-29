import {
  Flame,
  Square,
  FlameKindling,
  Terminal,
  MessageSquare,
  HardDrive,
  Thermometer,
  Zap,
  ArrowLeftRight,
  AlertTriangle,
  Eye,
} from 'lucide-react';
import { useCockpitStore } from '../../store/cockpitStore';
import { api } from '../../lib/api';
import { fmtNum } from '../../lib/format';
import { StreamWaveform } from './StreamWaveform';
import { AnimatedNumber } from '../ui/AnimatedNumber';
import type { MissionPad } from '../../types/cockpit';

/**
 * Hero Right Rail: Active Rig Ignition, 1-Click Pi/Chat Launchers & Live Hardware HUD.
 * Matches ObsidianArcReactor height (~396px) so the entire hero locks cleanly above the fold.
 */
export function ActiveRigRail({ missions }: { missions: MissionPad[] }) {
  const snapshot = useCockpitStore((s) => s.snapshot);
  const selectedMissionId = useCockpitStore((s) => s.selectedMissionId);
  const selectedEngineKind = useCockpitStore((s) => s.selectedEngineKind);
  const selectedProfileId = useCockpitStore((s) => s.selectedProfileId);
  const selectedModelPath = useCockpitStore((s) => s.selectedModelPath);
  const selectedMmprojPath = useCockpitStore((s) => s.selectedMmprojPath);
  const busyAction = useCockpitStore((s) => s.busyAction);
  const setBusyAction = useCockpitStore((s) => s.setBusyAction);
  const setActiveTab = useCockpitStore((s) => s.setActiveTab);
  const triggerReactorFx = useCockpitStore((s) => s.triggerReactorFx);
  const reactorFx = useCockpitStore((s) => s.reactorFx);
  const pushToast = useCockpitStore((s) => s.pushToast);
  const visionOn = useCockpitStore((s) => s.visionEnabled);
  const setVisionOn = useCockpitStore((s) => s.setVisionEnabled);

  const gpu = snapshot?.gpu;
  const host = snapshot?.host;
  const eng = snapshot?.engine;
  const engState = eng?.state ?? 'stopped';
  const isRunning = engState === 'loading' || engState === 'ready' || engState === 'streaming';
  const isGenLive = Boolean(eng?.is_generating) || engState === 'streaming' || reactorFx?.mode === 'stream';

  const armedMission =
    missions.find((m) => m.id === selectedMissionId) ??
    missions.find((m) => m.active) ??
    missions[0] ??
    null;

  const handleIgnite = async () => {
    triggerReactorFx('ignite');
    setBusyAction('ignite');
    try {
      if (armedMission) {
        const res = await api.launchMission(armedMission.id, { vision: visionOn });
        pushToast(res.ok ? 'ok' : 'warn', res.message ?? `Launched ${armedMission.title}`);
      } else {
        const res = await api.engineStart({
          engine_kind: selectedEngineKind,
          profile_id: selectedProfileId,
          model_path: selectedModelPath,
          mmproj_path: selectedMmprojPath,
        });
        pushToast(res.ok ? 'ok' : 'warn', res.message ?? `Launched ${selectedEngineKind}`);
      }
      setActiveTab('engine');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Ignition failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStop = async () => {
    triggerReactorFx('cooldown');
    setBusyAction('stop');
    try {
      const res = await api.engineStop();
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'Engine stopped');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Stop failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnload = async () => {
    triggerReactorFx('cooldown');
    setBusyAction('unload');
    try {
      const res = await api.engineUnload();
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'VRAM unloaded');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Unload failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleLaunchHarness = async (harness: 'pi' | 'opencode') => {
    setBusyAction(`harness-${harness}`);
    try {
      const res = await api.launchHarness({ harness });
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? `Opened ${harness} terminal`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : `Failed to launch ${harness}`);
    } finally {
      setBusyAction(null);
    }
  };

  const vramTotal = gpu?.vram_phys_total_mib ?? 8188;
  const vramUsed = gpu?.vram_phys_used_mib ?? 0;
  const dxgiBudget = gpu?.dxgi_budget_mib ?? 0;
  const vramPct = vramTotal > 0 ? Math.min(100, (vramUsed / vramTotal) * 100) : 0;
  const dxgiPct = vramTotal > 0 && dxgiBudget > 0 ? Math.min(100, (dxgiBudget / vramTotal) * 100) : 0;
  const vramWarn = dxgiBudget > 0 && vramUsed >= dxgiBudget * 0.94;

  const commitUsed = host?.commit_used_gb ?? 0;
  const commitLimit = host?.commit_limit_gb ?? 0;
  const commitPct = commitLimit > 0 ? Math.min(100, (commitUsed / commitLimit) * 100) : 0;
  const pfTotal = host?.pagefile_total_gb ?? 0;
  const pfWarn = pfTotal > 0 && pfTotal < 16;

  return (
    <aside
      aria-label="Active Rig Ignition and Hardware HUD"
      className="surface-panel reg-frame p-3.5 flex flex-col justify-between gap-2.5 h-auto lg:h-[470px] min-w-0 overflow-hidden"
    >
      {/* Armed Mission Header */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-display font-bold text-[12px] tracking-[0.12em] uppercase" style={{ color: 'var(--signal-accent)' }}>
            Active Rig Ignition
          </span>
          <span
            className="font-mono-tech text-[10px] px-2 py-0.5 rounded-sm uppercase font-semibold"
            style={{
              backgroundColor:
                engState === 'streaming'
                  ? 'var(--signal-accent-dim)'
                  : engState === 'ready'
                    ? 'var(--signal-ok-dim)'
                    : engState === 'loading'
                      ? 'var(--signal-warn-dim)'
                      : engState === 'error'
                        ? 'var(--signal-err-dim)'
                        : 'var(--track-bg)',
              color:
                engState === 'streaming'
                  ? 'var(--signal-accent)'
                  : engState === 'ready'
                    ? 'var(--signal-ok)'
                    : engState === 'loading'
                      ? 'var(--signal-warn)'
                      : engState === 'error'
                        ? 'var(--signal-err)'
                        : 'var(--ink-secondary)',
            }}
          >
            {engState}
          </span>
        </div>

        <div className="surface-well px-2.5 py-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-display font-bold text-[15px] tracking-wide truncate" style={{ color: 'var(--ink-primary)' }}>
              {armedMission?.title ?? selectedProfileId ?? 'Manual Cartridge'}
            </span>
            {armedMission && (
              <span className="font-mono-tech text-[10px] px-1.5 py-0.5 rounded-sm shrink-0" style={{ backgroundColor: 'var(--signal-ok-dim)', color: armedMission.lossless ? 'var(--signal-ok)' : 'var(--signal-warn)' }}>
                {armedMission.lossless ? 'LOSSLESS' : 'ASYNC'}
              </span>
            )}
          </div>
          <div className="font-mono-tech text-[10px] mt-0.5 truncate" style={{ color: 'var(--ink-muted)' }}>
            {armedMission ? `${armedMission.badge_tg} · ${armedMission.badge_pp} · ${armedMission.context_label}` : selectedEngineKind}
          </div>
        </div>
      </div>

      {/* Big Primary IGNITE + Stop / Unload */}
      <div className="grid grid-cols-[1fr_auto_auto] gap-1.5">
        <button
          type="button"
          className="cockpit-btn cockpit-btn-ignite py-2 text-[12.5px]"
          onClick={() => void handleIgnite()}
          disabled={busyAction !== null || (armedMission ? !armedMission.available : false)}
        >
          <Flame className="w-3.5 h-3.5" />
          <span>{busyAction === 'ignite' ? 'Igniting…' : isRunning ? 'Relaunch' : 'Ignite'}</span>
        </button>
        <button
          type="button"
          className="cockpit-btn cockpit-btn-danger py-2 px-2.5"
          onClick={() => void handleStop()}
          disabled={busyAction !== null || !isRunning}
          title="Stop engine & release VRAM"
        >
          <Square className="w-3.5 h-3.5" />
          <span>Stop</span>
        </button>
        <button
          type="button"
          className="cockpit-btn py-2 px-2"
          onClick={() => void handleUnload()}
          disabled={busyAction !== null || !isRunning}
          title="Unload model weights via /v1/unload"
        >
          <FlameKindling className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 1-Click Agent / Vision / Chat Strip */}
      <div className="grid grid-cols-4 gap-1.5">
        <button
          type="button"
          className="cockpit-btn py-1.5 px-1.5 text-[10px]"
          onClick={() => void handleLaunchHarness('pi')}
          disabled={busyAction !== null}
          title="Open Windows Terminal wired to Pi Agent on :8080"
        >
          <Terminal className="w-3 h-3 shrink-0" style={{ color: 'var(--signal-accent)' }} />
          <span>Pi</span>
        </button>
        <button
          type="button"
          className="cockpit-btn py-1.5 px-1.5 text-[10px]"
          onClick={() => void handleLaunchHarness('opencode')}
          disabled={busyAction !== null}
          title="Open Windows Terminal wired to OpenCode on :8080"
        >
          <Terminal className="w-3 h-3 shrink-0" style={{ color: 'var(--ink-secondary)' }} />
          <span>OC</span>
        </button>
        <button
          type="button"
          className="cockpit-btn py-1.5 px-1.5 text-[10px]"
          onClick={() => setVisionOn(!visionOn)}
          style={
            visionOn
              ? { borderColor: 'var(--signal-accent)', backgroundColor: 'var(--signal-accent-dim)', color: 'var(--signal-accent)' }
              : undefined
          }
          title="Toggle Qwen4 Vision mmproj when launching mission"
        >
          <Eye className="w-3 h-3 shrink-0" />
          <span>{visionOn ? 'VIS ON' : 'VIS'}</span>
        </button>
        <button
          type="button"
          className="cockpit-btn py-1.5 px-1.5 text-[10px]"
          onClick={() => setActiveTab('bench')}
          title="Open Live SSE Stream & 2-Shot Benchmark"
        >
          <MessageSquare className="w-3 h-3 shrink-0" style={{ color: 'var(--signal-ok)' }} />
          <span>Chat</span>
        </button>
      </div>

      {/* Live Hardware Guardrail Telemetry */}
      <div className="space-y-1.5 pt-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
        {/* VRAM vs DXGI */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span style={{ color: 'var(--ink-secondary)' }}>NVML VRAM / DXGI Cliff</span>
            <span className="font-mono-tech tnum" style={{ color: vramWarn ? 'var(--signal-warn)' : 'var(--ink-primary)' }}>
              {gpu?.vram_phys_used_mib != null ? `${fmtNum(vramUsed)} / ${fmtNum(vramTotal)} MiB` : '—'}
            </span>
          </div>
          <div className="relative h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--track-bg)' }}>
            <div
              className="h-full transition-[width] duration-200"
              style={{ width: `${vramPct}%`, backgroundColor: vramWarn ? 'var(--signal-warn)' : 'var(--signal-accent)' }}
            />
            {dxgiPct > 0 && (
              <div
                className="absolute top-0 bottom-0 w-[2px]"
                style={{ left: `${dxgiPct}%`, backgroundColor: 'var(--signal-err)' }}
                title={`DXGI WDDM Cliff ${fmtNum(dxgiBudget)} MiB`}
              />
            )}
          </div>
        </div>

        {/* DDR5 / Commit */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span style={{ color: pfWarn ? 'var(--signal-warn)' : 'var(--ink-secondary)' }}>
              DDR5 / Commit{pfWarn ? ` · PF ${fmtNum(pfTotal, 1)}G` : ''}
            </span>
            <span className="font-mono-tech tnum" style={{ color: 'var(--ink-primary)' }}>
              {host ? `${fmtNum(commitUsed, 1)} / ${fmtNum(commitLimit, 1)} GB` : '—'}
            </span>
          </div>
          <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--track-bg)' }}>
            <div
              className="h-full transition-[width] duration-200"
              style={{
                width: `${commitPct}%`,
                backgroundColor: commitPct >= 90 ? 'var(--signal-err)' : pfWarn ? 'var(--signal-warn)' : 'var(--signal-ok)',
              }}
            />
          </div>
        </div>

        {/* Live GPU Temp / Power / PCIe with Spring-Interpolated Odometers */}
        <div className="grid grid-cols-3 gap-2 text-[11px] font-mono-tech tnum">
          <div className="surface-well px-2 py-1.5">
            <div className="flex items-center gap-1 text-[9.5px]" style={{ color: 'var(--ink-muted)' }}>
              <Thermometer className="w-3 h-3" /> TEMP
            </div>
            <div style={{ color: gpu?.temp_c && gpu.temp_c >= 83 ? 'var(--signal-err)' : 'var(--ink-primary)' }}>
              <AnimatedNumber value={gpu?.temp_c} digits={0} suffix="°C" /> · <AnimatedNumber value={gpu?.util_gpu_pct} digits={0} suffix="%" />
            </div>
          </div>
          <div className="surface-well px-2 py-1.5">
            <div className="flex items-center gap-1 text-[9.5px]" style={{ color: 'var(--ink-muted)' }}>
              <Zap className="w-3 h-3" /> PWR
            </div>
            <div style={{ color: 'var(--ink-primary)' }}>
              <AnimatedNumber value={gpu?.power_w} digits={1} suffix="W" />
            </div>
          </div>
          <div className="surface-well px-2 py-1.5">
            <div className="flex items-center gap-1 text-[9.5px]" style={{ color: 'var(--ink-muted)' }}>
              <ArrowLeftRight className="w-3 h-3" /> BUS
            </div>
            <div className="truncate" style={{ color: isGenLive ? 'var(--signal-accent)' : 'var(--ink-primary)' }}>
              <AnimatedNumber
                value={gpu?.pcie_rx_mbs != null ? gpu.pcie_rx_mbs + (gpu.pcie_tx_mbs ?? 0) : null}
                digits={0}
                suffix="M/s"
              />
            </div>
          </div>
        </div>

        {/* Live Token Velocity / Bus Pulse Waveform */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[9.5px] font-mono-tech">
            <span style={{ color: 'var(--ink-muted)' }}>TOKEN PULSE / BUS OSCILLOSCOPE</span>
            <span style={{ color: engState === 'streaming' || reactorFx?.mode === 'stream' ? 'var(--signal-accent)' : 'var(--ink-muted)' }}>
              {engState === 'streaming'
                ? `${fmtNum(eng?.tg_tps ?? 0, 1)} T/S`
                : reactorFx?.mode === 'stream'
                  ? 'OVERDRIVE'
                  : 'IDLE'}
            </span>
          </div>
          <StreamWaveform activeFx={reactorFx?.mode === 'stream'} />
        </div>

        {/* Drives C:\ D:\ E:\ */}
        <div className="flex items-center gap-1.5">
          <HardDrive className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
          {(host?.disks ?? []).slice(0, 3).map((d) => {
            const col = d.critical ? 'var(--signal-err)' : d.warn ? 'var(--signal-warn)' : 'var(--signal-ok)';
            return (
              <div
                key={d.drive}
                className="flex-1 text-center font-mono-tech tnum text-[10px] py-0.5 rounded-sm border"
                style={{
                  borderColor: d.critical ? 'color-mix(in srgb, var(--signal-err) 50%, transparent)' : 'var(--border-subtle)',
                  backgroundColor: d.critical ? 'var(--signal-err-dim)' : 'var(--bg-well)',
                  color: col,
                }}
              >
                {d.drive} {fmtNum(d.free_gb, d.free_gb < 10 ? 2 : 1)}G{d.critical ? '!' : ''}
              </div>
            );
          })}
          {gpu && gpu.throttle_flags.length > 0 && (
            <span title={gpu.throttle_flags.join(', ')}>
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--signal-err)' }} />
            </span>
          )}
        </div>
      </div>
    </aside>
  );
}
