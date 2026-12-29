import { Play, Square, FlameKindling, Zap, ShieldCheck, AlertTriangle, AlertCircle } from 'lucide-react';
import { useCockpitStore } from '../store/cockpitStore';
import { api } from '../lib/api';
import { fmtNum } from '../lib/format';

export function PinnedLaunchBar() {
  const wsConnected = useCockpitStore((s) => s.wsConnected);
  const snapshot = useCockpitStore((s) => s.snapshot);
  const selectedEngineKind = useCockpitStore((s) => s.selectedEngineKind);
  const selectedProfileId = useCockpitStore((s) => s.selectedProfileId);
  const selectedModelPath = useCockpitStore((s) => s.selectedModelPath);
  const selectedMmprojPath = useCockpitStore((s) => s.selectedMmprojPath);
  const lint = useCockpitStore((s) => s.lint);
  const busyAction = useCockpitStore((s) => s.busyAction);
  const setBusyAction = useCockpitStore((s) => s.setBusyAction);
  const setActiveTab = useCockpitStore((s) => s.setActiveTab);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const engineState = snapshot?.engine.state ?? 'stopped';
  const isRunning = engineState === 'loading' || engineState === 'ready' || engineState === 'streaming';
  const canLaunch = Boolean(selectedProfileId || selectedModelPath || selectedEngineKind === 'polystrata-hotswap');

  const handleStart = async () => {
    setBusyAction('start');
    try {
      const res = await api.engineStart({
        engine_kind: selectedEngineKind,
        profile_id: selectedProfileId,
        model_path: selectedModelPath,
        mmproj_path: selectedMmprojPath,
      });
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? `Launched ${selectedEngineKind}`);
      setActiveTab('engine');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Launch failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStop = async () => {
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
    setBusyAction('unload');
    try {
      const res = await api.engineUnload();
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'Requested VRAM unload');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Unload failed');
    } finally {
      setBusyAction(null);
    }
  };

  const errCount = lint?.error_count ?? 0;
  const warnCount = lint?.warn_count ?? 0;

  return (
    <footer
      className="fixed bottom-0 inset-x-0 z-30 border-t"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-default)',
      }}
    >
      <div className="max-w-[1680px] mx-auto px-4 py-2 flex items-center justify-between gap-3">
        {/* Left: WS dot + selected profile/engine + lint status */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-mono-tech shrink-0">
            <span
              className="w-2 h-2 rounded-full"
              style={{ backgroundColor: wsConnected ? 'var(--signal-ok)' : 'var(--signal-err)' }}
            />
            <span style={{ color: 'var(--ink-muted)' }}>{wsConnected ? '127.0.0.1:8787' : 'RECONNECTING'}</span>
          </div>

          <div className="h-4 w-px hidden sm:block" style={{ backgroundColor: 'var(--border-subtle)' }} />

          <div className="text-[11px] font-mono-tech truncate hidden sm:block" style={{ color: 'var(--ink-secondary)' }}>
            <span style={{ color: 'var(--ink-primary)' }}>{selectedEngineKind}</span>
            {selectedProfileId && <span> · {selectedProfileId}</span>}
          </div>

          <button
            type="button"
            onClick={() => setActiveTab('linter')}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono-tech cursor-pointer shrink-0"
            style={{
              backgroundColor:
                errCount > 0 ? 'var(--signal-err-dim)' : warnCount > 0 ? 'var(--signal-warn-dim)' : 'var(--signal-ok-dim)',
              color: errCount > 0 ? 'var(--signal-err)' : warnCount > 0 ? 'var(--signal-warn)' : 'var(--signal-ok)',
            }}
            title="Open Pre-Flight Linter"
          >
            {errCount > 0 ? (
              <AlertCircle className="w-3 h-3" />
            ) : warnCount > 0 ? (
              <AlertTriangle className="w-3 h-3" />
            ) : (
              <ShieldCheck className="w-3 h-3" />
            )}
            <span>
              {errCount > 0 ? `${errCount} ERR` : warnCount > 0 ? `${warnCount} WARN` : 'LINT PASS'}
            </span>
          </button>
        </div>

        {/* Center/Right: Live Micro Readout + Primary Controls */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden md:flex items-center gap-3 text-[11px] font-mono-tech tnum mr-2" style={{ color: 'var(--ink-secondary)' }}>
            <span>
              VRAM{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>
                {snapshot?.gpu?.vram_phys_used_mib != null
                  ? `${(snapshot.gpu.vram_phys_used_mib / 1024).toFixed(2)}G`
                  : '—'}
              </strong>
            </span>
            <span>
              TG{' '}
              <strong style={{ color: 'var(--signal-accent)' }}>
                {snapshot?.engine.tg_tps !== null && snapshot?.engine.tg_tps !== undefined
                  ? `${fmtNum(snapshot.engine.tg_tps, 1)} t/s`
                  : '—'}
              </strong>
            </span>
          </div>

          <button
            type="button"
            className="cockpit-btn"
            onClick={handleUnload}
            disabled={busyAction !== null || !isRunning}
            title="Unload model weights to free RTX 4060 VRAM"
          >
            <FlameKindling className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Unload</span>
          </button>

          <button
            type="button"
            className="cockpit-btn"
            onClick={() => setActiveTab('bench')}
            title="Open Live Stream & 2-Shot Benchmark"
          >
            <Zap className="w-3.5 h-3.5" style={{ color: 'var(--signal-accent)' }} />
            <span>Test</span>
          </button>

          {isRunning ? (
            <button
              type="button"
              className="cockpit-btn cockpit-btn-danger"
              onClick={handleStop}
              disabled={busyAction !== null}
            >
              <Square className="w-3.5 h-3.5" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              className="cockpit-btn cockpit-btn-primary"
              onClick={handleStart}
              disabled={busyAction !== null || !canLaunch}
            >
              <Play className="w-3.5 h-3.5" />
              <span>{busyAction === 'start' ? 'Starting…' : 'Start'}</span>
            </button>
          )}
        </div>
      </div>
    </footer>
  );
}
