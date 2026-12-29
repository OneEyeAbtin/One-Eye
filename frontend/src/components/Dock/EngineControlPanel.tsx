import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Square,
  RotateCcw,
  FlameKindling,
  ArrowRightLeft,
  Copy,
  Trash2,
  Pause,
  PlayCircle,
  Search,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { useCockpitStore } from '../../store/cockpitStore';
import { api } from '../../lib/api';
import { fmtClock, fmtUptime } from '../../lib/format';
import type { EngineKind } from '../../types/cockpit';

type LogFilter = 'all' | 'error' | 'experts' | 'pressure' | 'mtp';

function colorizeLogLine(text: string): string {
  const lower = text.toLowerCase();
  if (lower.includes('error') || lower.includes('fatal') || lower.includes('oom') || lower.includes('traceback')) {
    return 'var(--signal-err)';
  }
  if (lower.includes('pressure guard') || lower.includes('warn') || lower.includes('cliff')) {
    return 'var(--signal-warn)';
  }
  if (lower.includes('drafts accepted') || lower.includes('mtp')) {
    return 'var(--signal-mtp)';
  }
  if (lower.includes('expert') || lower.includes('loaded in') || lower.includes('strata serve:')) {
    return 'var(--signal-accent)';
  }
  return 'var(--ink-secondary)';
}

export function EngineControlPanel() {
  const engines = useCockpitStore((s) => s.engines);
  const profiles = useCockpitStore((s) => s.profiles);
  const models = useCockpitStore((s) => s.models);
  const mmprojs = useCockpitStore((s) => s.mmprojs);
  const snapshot = useCockpitStore((s) => s.snapshot);
  const logs = useCockpitStore((s) => s.logs);
  const clearLogs = useCockpitStore((s) => s.clearLogs);

  const selectedEngineKind = useCockpitStore((s) => s.selectedEngineKind);
  const setSelectedEngineKind = useCockpitStore((s) => s.setSelectedEngineKind);
  const selectedProfileId = useCockpitStore((s) => s.selectedProfileId);
  const setSelectedProfileId = useCockpitStore((s) => s.setSelectedProfileId);
  const selectedModelPath = useCockpitStore((s) => s.selectedModelPath);
  const setSelectedModelPath = useCockpitStore((s) => s.setSelectedModelPath);
  const selectedMmprojPath = useCockpitStore((s) => s.selectedMmprojPath);
  const setSelectedMmprojPath = useCockpitStore((s) => s.setSelectedMmprojPath);
  const contextOverride = useCockpitStore((s) => s.contextOverride);
  const setContextOverride = useCockpitStore((s) => s.setContextOverride);

  const busyAction = useCockpitStore((s) => s.busyAction);
  const setBusyAction = useCockpitStore((s) => s.setBusyAction);
  const pushToast = useCockpitStore((s) => s.pushToast);

  // Flag overrides for quick launch tweaks
  const [kvMode, setKvMode] = useState<'nvfp4' | 'basinkv-paged' | 'basinkv' | 'q4_0' | 'profile'>('profile');
  const [threads, setThreads] = useState<string>('8');
  const [expertSwaps, setExpertSwaps] = useState<string>('32');
  const [mtpWindow, setMtpWindow] = useState<string>('6');
  const [trimStackOff, setTrimStackOff] = useState(true);
  const [ioThreads64, setIoThreads64] = useState(true);
  const [deferRank4, setDeferRank4] = useState(false);

  // Terminal state
  const [logFilter, setLogFilter] = useState<LogFilter>('all');
  const [logSearch, setLogSearch] = useState('');
  const [followLogs, setFollowLogs] = useState(true);
  const logContainerRef = useRef<HTMLDivElement | null>(null);

  const engineState = snapshot?.engine.state ?? 'stopped';
  const isRunning = engineState === 'loading' || engineState === 'ready' || engineState === 'streaming';

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return logs.filter((entry) => {
      const txt = (entry.clean || entry.raw).toLowerCase();
      if (logFilter === 'error' && !(txt.includes('error') || txt.includes('fail') || txt.includes('oom') || txt.includes('warn'))) {
        return false;
      }
      if (logFilter === 'experts' && !txt.includes('expert')) return false;
      if (logFilter === 'pressure' && !(txt.includes('pressure') || txt.includes('dxgi') || txt.includes('ram'))) return false;
      if (logFilter === 'mtp' && !(txt.includes('mtp') || txt.includes('draft'))) return false;
      if (q && !txt.includes(q)) return false;
      return true;
    });
  }, [logs, logFilter, logSearch]);

  useEffect(() => {
    if (followLogs && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [filteredLogs.length, followLogs]);

  const buildOverrides = () => {
    const args: string[] = [];
    const env: Record<string, string> = {};
    if (selectedEngineKind === 'polystrata-18' || selectedEngineKind === 'polystrata-hotswap') {
      if (threads) args.push('--threads', threads);
      if (expertSwaps) args.push('--expert-swaps', expertSwaps);
      if (mtpWindow) args.push('--mtp-window', mtpWindow);
      if (kvMode === 'nvfp4') args.push('--kv', 'nvfp4');
      if (kvMode === 'q4_0') args.push('--kv', 'q4_0');
      if (kvMode === 'basinkv-paged') {
        args.push('--basinkv', '--basinkv-index', 'sphere', '--basinkv-kv-quant', 'wht_int4', '--basinkv-hot-quant', 'q8_0', '--basinkv-paged');
      }
      if (kvMode === 'basinkv') {
        args.push('--basinkv', '--basinkv-index', 'sphere', '--basinkv-kv-quant', 'wht_int4');
      }
      if (deferRank4) args.push('--defer-rank', '4');
      if (trimStackOff) env.STRATA_POLY_TRIM_STACK = '0';
      if (ioThreads64) env.STRATA_IO_THREADS = '64';
    }
    return { args, env };
  };

  const handleAction = async (kind: 'start' | 'stop' | 'restart' | 'unload' | 'load' | 'switch') => {
    setBusyAction(kind);
    try {
      const overrides = buildOverrides();
      if (kind === 'start') {
        const res = await api.engineStart({
          engine_kind: selectedEngineKind,
          profile_id: selectedProfileId,
          model_path: selectedModelPath,
          mmproj_path: selectedMmprojPath,
          context_size: contextOverride ?? undefined,
          args: kvMode === 'profile' ? [] : overrides.args,
          env: overrides.env,
        });
        pushToast(res.ok ? 'ok' : 'warn', res.message ?? `Start requested (${res.status})`);
      } else if (kind === 'restart') {
        const res = await api.engineRestart({
          engine_kind: selectedEngineKind,
          profile_id: selectedProfileId,
          model_path: selectedModelPath,
          mmproj_path: selectedMmprojPath,
          context_size: contextOverride ?? undefined,
          args: kvMode === 'profile' ? [] : overrides.args,
          env: overrides.env,
        });
        pushToast(res.ok ? 'ok' : 'warn', res.message ?? `Restart requested (${res.status})`);
      } else if (kind === 'stop') {
        const res = await api.engineStop();
        pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'Stopped');
      } else if (kind === 'unload') {
        const res = await api.engineUnload();
        pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'Unloaded VRAM');
      } else if (kind === 'load') {
        const res = await api.engineLoad({ profile_id: selectedProfileId ?? undefined });
        pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'Loaded model');
      } else if (kind === 'switch') {
        const res = await api.engineSwitch({ profile_id: selectedProfileId ?? undefined });
        pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'Hot-swap requested');
      }
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : `Action ${kind} failed`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyLogs = async () => {
    const txt = filteredLogs.map((l) => `[${fmtClock(l.ts_ms)}] ${l.clean || l.raw}`).join('\n');
    try {
      await navigator.clipboard.writeText(txt);
      pushToast('ok', `Copied ${filteredLogs.length} log lines`);
    } catch {
      pushToast('err', 'Clipboard access blocked');
    }
  };

  const engineOptions: Array<{ id: EngineKind; label: string; hint: string }> = [
    { id: 'polystrata-18', label: 'PolyStrata poly.18', hint: 'Single profile · fastest Qwen4/MoE' },
    { id: 'polystrata-hotswap', label: 'PolyStrata Hot-Swap', hint: '--switch-on-request --idle-unload 600' },
    { id: 'rustingstrata-cuda13', label: 'RustingStrata CUDA 13', hint: '--addr 127.0.0.1:8080 + NVRTC' },
    { id: 'llamacpp', label: 'llama.cpp b12977', hint: 'llama-server.exe -fit on' },
  ];

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[440px_1fr] gap-4">
      {/* Left: Engine & Profile Controls */}
      <div className="space-y-3.5 min-w-0">
        <div>
          <div className="text-[11px] font-medium mb-1.5" style={{ color: 'var(--ink-secondary)' }}>
            Inference Engine Runtime
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {engineOptions.map((opt) => {
              const info = engines.find((e) => e.id === opt.id || (opt.id === 'polystrata-hotswap' && e.id === 'polystrata-18'));
              const active = selectedEngineKind === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSelectedEngineKind(opt.id)}
                  className="text-left px-2.5 py-2 rounded-md cursor-pointer transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--signal-accent-dim)' : 'var(--bg-well)',
                    border: `1px solid ${active ? 'var(--signal-accent)' : 'var(--border-subtle)'}`,
                  }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[12px] font-medium truncate" style={{ color: 'var(--ink-primary)' }}>
                      {opt.label}
                    </span>
                    {info ? (
                      info.exists ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--signal-ok)' }} />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--signal-err)' }} />
                      )
                    ) : null}
                  </div>
                  <div className="text-[10px] truncate mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                    {opt.hint}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Profile / Model / mmproj selectors */}
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_118px] gap-2">
            <div>
              <label htmlFor="rig-profile" className="block text-[11px] mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Active Profile JSON
              </label>
              <select
                id="rig-profile"
                className="cockpit-input w-full font-mono-tech text-[11px]"
                value={selectedProfileId ?? ''}
                onChange={(e) => setSelectedProfileId(e.target.value || null)}
              >
                <option value="">(Manual model launch — no profile)</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="rig-ctx" className="block text-[11px] mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Context Override
              </label>
              <select
                id="rig-ctx"
                className="cockpit-input w-full font-mono-tech text-[11px]"
                value={contextOverride ?? ''}
                onChange={(e) => setContextOverride(e.target.value ? Number(e.target.value) : null)}
                title="Override launch context window (auto-upgrades to BasinKV at 256K/512K)"
              >
                <option value="">Auto</option>
                <option value="16384">16K</option>
                <option value="32768">32K</option>
                <option value="65536">64K</option>
                <option value="131072">128K</option>
                <option value="262144">256K</option>
                <option value="524288">512K</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label htmlFor="rig-model" className="block text-[11px] mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Model Cartridge (Override)
              </label>
              <select
                id="rig-model"
                className="cockpit-input w-full font-mono-tech text-[11px]"
                value={selectedModelPath ?? ''}
                onChange={(e) => setSelectedModelPath(e.target.value || null)}
              >
                <option value="">(Use profile default)</option>
                {models.map((m) => (
                  <option key={m.id} value={m.primary_path}>
                    {m.name} ({m.quant})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="rig-mmproj" className="block text-[11px] mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Vision Sidecar (mmproj)
              </label>
              <select
                id="rig-mmproj"
                className="cockpit-input w-full font-mono-tech text-[11px]"
                value={selectedMmprojPath ?? ''}
                onChange={(e) => setSelectedMmprojPath(e.target.value || null)}
              >
                <option value="">Disabled (text-only)</option>
                {mmprojs.map((mm) => (
                  <option key={mm.id} value={mm.path}>
                    {mm.name} ({mm.projection_dim ?? '?'}d)
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Winning Tuning Overrides (poly.18 M3_03 / 512K Paged) */}
        {(selectedEngineKind === 'polystrata-18' || selectedEngineKind === 'polystrata-hotswap') && (
          <div className="surface-well rounded-md p-3 space-y-2.5">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-primary)' }}>
              Quick Tuning Overrides (poly.18 Verified Defaults)
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div>
                <label className="block text-[10px] mb-0.5" style={{ color: 'var(--ink-muted)' }}>KV Mode</label>
                <select
                  className="cockpit-input w-full text-[11px] py-1"
                  value={kvMode}
                  onChange={(e) => setKvMode(e.target.value as typeof kvMode)}
                >
                  <option value="profile">Profile</option>
                  <option value="nvfp4">nvfp4 (64K)</option>
                  <option value="basinkv-paged">BasinKV Paged</option>
                  <option value="basinkv">BasinKV</option>
                  <option value="q4_0">q4_0</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] mb-0.5" style={{ color: 'var(--ink-muted)' }}>Threads</label>
                <input className="cockpit-input w-full text-[11px] py-1 font-mono-tech" value={threads} onChange={(e) => setThreads(e.target.value)} />
              </div>
              <div>
                <label className="block text-[10px] mb-0.5" style={{ color: 'var(--ink-muted)' }}>Swaps</label>
                <input className="cockpit-input w-full text-[11px] py-1 font-mono-tech" value={expertSwaps} onChange={(e) => setExpertSwaps(e.target.value)} />
              </div>
              <div>
                <label className="block text-[10px] mb-0.5" style={{ color: 'var(--ink-muted)' }}>MTP Win</label>
                <input className="cockpit-input w-full text-[11px] py-1 font-mono-tech" value={mtpWindow} onChange={(e) => setMtpWindow(e.target.value)} />
              </div>
            </div>
            <div className="flex flex-wrap gap-3 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={trimStackOff} onChange={(e) => setTrimStackOff(e.target.checked)} />
                <span className="font-mono-tech text-[10px]">TRIM_STACK=0</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={ioThreads64} onChange={(e) => setIoThreads64(e.target.checked)} />
                <span className="font-mono-tech text-[10px]">IO_THREADS=64</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={deferRank4} onChange={(e) => setDeferRank4(e.target.checked)} />
                <span className="font-mono-tech text-[10px]">--defer-rank 4</span>
              </label>
            </div>
          </div>
        )}

        {/* Lifecycle Action Row */}
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            className="cockpit-btn cockpit-btn-primary flex-1"
            onClick={() => handleAction('start')}
            disabled={busyAction !== null || isRunning}
          >
            <Play className="w-3.5 h-3.5" /> Launch
          </button>
          <button
            type="button"
            className="cockpit-btn cockpit-btn-danger"
            onClick={() => handleAction('stop')}
            disabled={busyAction !== null || !isRunning}
          >
            <Square className="w-3.5 h-3.5" /> Stop
          </button>
          <button
            type="button"
            className="cockpit-btn"
            onClick={() => handleAction('restart')}
            disabled={busyAction !== null}
          >
            <RotateCcw className="w-3.5 h-3.5" /> Restart
          </button>
          <button
            type="button"
            className="cockpit-btn"
            onClick={() => handleAction('unload')}
            disabled={busyAction !== null || !isRunning}
            title="Free VRAM via /v1/unload"
          >
            <FlameKindling className="w-3.5 h-3.5" /> Unload
          </button>
          <button
            type="button"
            className="cockpit-btn"
            onClick={() => handleAction('switch')}
            disabled={busyAction !== null || !selectedProfileId}
            title="Hot-swap active profile"
          >
            <ArrowRightLeft className="w-3.5 h-3.5" /> Swap
          </button>
        </div>

        {/* Live Process Summary */}
        <div className="surface-well rounded-md px-3 py-2 flex items-center justify-between text-[11px] font-mono-tech tnum">
          <span style={{ color: 'var(--ink-muted)' }}>
            PID: <strong style={{ color: 'var(--ink-primary)' }}>{snapshot?.engine.pid ?? '—'}</strong> · Port:{' '}
            <strong style={{ color: 'var(--ink-primary)' }}>{snapshot?.engine.port ?? 8080}</strong>
          </span>
          <span style={{ color: 'var(--ink-muted)' }}>
            Uptime: <strong style={{ color: 'var(--ink-primary)' }}>{fmtUptime(snapshot?.engine.uptime_s)}</strong>
          </span>
        </div>
      </div>

      {/* Right: Live ANSI-Clean Log Console */}
      <div className="flex flex-col surface-well rounded-md overflow-hidden min-h-[340px] max-h-[430px] min-w-0">
        <div
          className="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <div className="flex items-center gap-1">
            {(['all', 'error', 'experts', 'pressure', 'mtp'] as LogFilter[]).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setLogFilter(f)}
                className="px-2 py-0.5 rounded text-[10px] font-medium capitalize cursor-pointer"
                style={{
                  backgroundColor: logFilter === f ? 'var(--signal-accent-dim)' : 'transparent',
                  color: logFilter === f ? 'var(--signal-accent)' : 'var(--ink-muted)',
                }}
              >
                {f}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <div className="relative">
              <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--ink-muted)' }} />
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Filter logs…"
                style={{ paddingLeft: '26px', paddingRight: '8px' }}
                className="cockpit-input py-1 text-[11px] w-32 sm:w-40"
              />
            </div>
            <button
              type="button"
              className="cockpit-btn py-1 px-2"
              onClick={() => setFollowLogs((v) => !v)}
              title={followLogs ? 'Pause auto-scroll' : 'Resume auto-scroll'}
            >
              {followLogs ? <Pause className="w-3 h-3" /> : <PlayCircle className="w-3 h-3" />}
            </button>
            <button type="button" className="cockpit-btn py-1 px-2" onClick={handleCopyLogs} title="Copy filtered logs">
              <Copy className="w-3 h-3" />
            </button>
            <button type="button" className="cockpit-btn py-1 px-2" onClick={clearLogs} title="Clear console view">
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        </div>

        <div
          ref={logContainerRef}
          className="flex-1 overflow-y-auto p-3 font-mono-tech text-[11px] leading-[1.55] select-text"
        >
          {filteredLogs.length === 0 ? (
            <div className="h-full flex items-center justify-center text-center" style={{ color: 'var(--ink-muted)' }}>
              {logs.length === 0
                ? 'No engine log lines yet — launch an engine to stream live stdout/stderr and PolyStrata log output.'
                : 'No lines match the current filter.'}
            </div>
          ) : (
            filteredLogs.map((line, i) => {
              const text = line.clean || line.raw;
              return (
                <div key={`${line.ts_ms}-${i}`} className="flex gap-2 break-all">
                  <span className="shrink-0 tnum select-none" style={{ color: 'var(--ink-muted)' }}>
                    {fmtClock(line.ts_ms)}
                  </span>
                  <span style={{ color: colorizeLogLine(text) }}>{text}</span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
