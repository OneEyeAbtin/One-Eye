import { useMemo, useState } from 'react';
import { RefreshCw, Search, Eye, CheckCircle2, XCircle, AlertTriangle } from 'lucide-react';
import { useCockpitStore } from '../../store/cockpitStore';
import { api } from '../../lib/api';
import { fmtContextLen, fmtNum, basename } from '../../lib/format';

export function ModelBayPanel() {
  const models = useCockpitStore((s) => s.models);
  const mmprojs = useCockpitStore((s) => s.mmprojs);
  const modelsScanMs = useCockpitStore((s) => s.modelsScanMs);
  const modelsScannedDirs = useCockpitStore((s) => s.modelsScannedDirs);
  const setModelsPayload = useCockpitStore((s) => s.setModelsPayload);
  const selectedModelPath = useCockpitStore((s) => s.selectedModelPath);
  const setSelectedModelPath = useCockpitStore((s) => s.setSelectedModelPath);
  const selectedMmprojPath = useCockpitStore((s) => s.selectedMmprojPath);
  const setSelectedMmprojPath = useCockpitStore((s) => s.setSelectedMmprojPath);
  const setActiveTab = useCockpitStore((s) => s.setActiveTab);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const [query, setQuery] = useState('');
  const [archFilter, setArchFilter] = useState('all');
  const [scanning, setScanning] = useState(false);

  const arches = useMemo(() => {
    const set = new Set(models.map((m) => m.arch).filter(Boolean));
    return ['all', ...Array.from(set).sort()];
  }, [models]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models.filter((m) => {
      if (archFilter !== 'all' && m.arch !== archFilter) return false;
      if (q && !m.name.toLowerCase().includes(q) && !m.quant.toLowerCase().includes(q) && !m.primary_path.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [models, query, archFilter]);

  const handleRescan = async () => {
    setScanning(true);
    try {
      const res = await api.rescanModels();
      setModelsPayload(res.models, res.mmprojs, res.scan_ms, res.scanned_dirs);
      pushToast('ok', `Scanned ${res.models.length} models & ${res.mmprojs.length} mmproj in ${res.scan_ms.toFixed(1)} ms`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Rescan failed');
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--ink-muted)' }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search models or quants…"
              style={{ paddingLeft: '30px', paddingRight: '10px' }}
              className="cockpit-input w-52 sm:w-64"
            />
          </div>
          <select
            className="cockpit-input text-[11px]"
            value={archFilter}
            onChange={(e) => setArchFilter(e.target.value)}
          >
            {arches.map((a) => (
              <option key={a} value={a}>
                {a === 'all' ? 'All architectures' : a}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-[11px] font-mono-tech tnum hidden sm:inline" style={{ color: 'var(--ink-muted)' }}>
            {modelsScannedDirs.length > 0 ? modelsScannedDirs.join(', ') : 'D:\\models, E:\\'}{' '}
            {modelsScanMs !== null ? `· ${modelsScanMs.toFixed(1)} ms` : ''}
          </span>
          <button type="button" className="cockpit-btn" onClick={handleRescan} disabled={scanning}>
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
            Rescan
          </button>
        </div>
      </div>

      {/* Model Cards */}
      {filtered.length === 0 ? (
        <div className="surface-well rounded-md p-6 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          {models.length === 0
            ? 'No GGUF models scanned yet — click Rescan to inspect D:\\models and E:\\ binary headers.'
            : 'No models match your filter.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-2.5">
          {filtered.map((m) => {
            const isSelected = selectedModelPath === m.primary_path;
            return (
              <div
                key={m.id}
                className="rounded-md p-3 flex flex-col justify-between gap-2.5"
                style={{
                  backgroundColor: isSelected ? 'var(--signal-accent-dim)' : 'var(--bg-well)',
                  border: `1px solid ${isSelected ? 'var(--signal-accent)' : 'var(--border-subtle)'}`,
                }}
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[12px] font-semibold truncate" style={{ color: 'var(--ink-primary)' }} title={m.name}>
                        {m.name}
                      </div>
                      <div className="text-[10px] font-mono-tech truncate mt-0.5" style={{ color: 'var(--ink-muted)' }} title={m.primary_path}>
                        {m.primary_path}
                      </div>
                    </div>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-mono-tech font-medium shrink-0"
                      style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--signal-accent)' }}
                    >
                      {m.quant}
                    </span>
                  </div>

                  {/* Real Header Metadata Badges */}
                  <div className="flex flex-wrap gap-1 text-[10px] font-mono-tech">
                    <Badge text={m.arch} />
                    <Badge text={`${fmtNum(m.total_gib, 2)} GiB`} />
                    {m.shard_count > 1 && <Badge text={`${m.shard_count} shards`} tone="accent" />}
                    {m.has_mtp_tensors && <Badge text="MTP baked" tone="ok" />}
                    {m.has_ple_table && <Badge text="PLE shard" tone="mtp" />}
                    {m.context_length && <Badge text={`${fmtContextLen(m.context_length)} ctx`} />}
                    {m.embedding_length && <Badge text={`${m.embedding_length}d`} />}
                    {m.expert_count && (
                      <Badge text={`${m.expert_used_count ?? '?'}/${m.expert_count} exp`} />
                    )}
                    {m.is_drive_critical && (
                      <Badge text={`${m.drive} CRIT`} tone="err" />
                    )}
                  </div>
                </div>

                {/* Vision Compatibility + Mount */}
                <div className="flex items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="text-[10px] flex items-center gap-1 min-w-0 truncate" style={{ color: m.compatible_mmprojs.length > 0 ? 'var(--signal-ok)' : 'var(--ink-muted)' }}>
                    <Eye className="w-3 h-3 shrink-0" />
                    {m.compatible_mmprojs.length > 0
                      ? `${m.compatible_mmprojs.length} mmproj OK`
                      : m.incompatible_mmprojs.length > 0
                        ? 'mmproj dim mismatch'
                        : 'Text only'}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      className="cockpit-btn py-1 px-2 text-[11px]"
                      onClick={() => {
                        setSelectedModelPath(m.primary_path);
                        if (m.compatible_mmprojs.length === 0) {
                          setSelectedMmprojPath(null);
                        }
                        pushToast('ok', `Mounted ${m.name}`);
                        setActiveTab('engine');
                      }}
                    >
                      {isSelected ? 'Mounted' : 'Mount'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Vision mmproj Sidecar Compatibility Matrix */}
      <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="text-[11px] font-semibold flex items-center gap-1.5" style={{ color: 'var(--ink-primary)' }}>
          <Eye className="w-3.5 h-3.5" style={{ color: 'var(--signal-accent)' }} />
          Vision mmproj Sidecars ({mmprojs.length})
        </div>
        {mmprojs.length === 0 ? (
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            No mmproj sidecars detected on D:\models or E:\.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {mmprojs.map((mm) => {
              const selected = selectedMmprojPath === mm.path;
              return (
                <div
                  key={mm.id}
                  className="surface-well rounded-md px-3 py-2 flex items-center justify-between gap-2"
                  style={{ borderColor: selected ? 'var(--signal-accent)' : 'var(--border-subtle)' }}
                >
                  <div className="min-w-0">
                    <div className="text-[11px] font-mono-tech font-medium truncate" style={{ color: 'var(--ink-primary)' }}>
                      {basename(mm.path)}
                    </div>
                    <div className="text-[10px] font-mono-tech mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                      {mm.path} · {fmtNum(mm.size_mib, 0)} MiB · dim={mm.projection_dim ?? '?'}
                      {mm.format ? ` · ${mm.format.toUpperCase()}` : ''}
                      {mm.arch_hint ? ` · ${mm.arch_hint}` : ''}
                    </div>
                    <div className="text-[10px] flex items-center gap-1 mt-0.5" style={{ color: mm.compatible_models.length > 0 ? 'var(--signal-ok)' : 'var(--signal-warn)' }}>
                      {mm.compatible_models.length > 0 ? (
                        <>
                          <CheckCircle2 className="w-3 h-3 shrink-0" />
                          <span className="truncate">Matches {mm.compatible_models.join(', ')}</span>
                        </>
                      ) : (
                        <>
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>No matching embedding_length model</span>
                        </>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="cockpit-btn py-1 px-2 text-[11px] shrink-0"
                    onClick={() => setSelectedMmprojPath(selected ? null : mm.path)}
                  >
                    {selected ? (
                      <>
                        <XCircle className="w-3 h-3" /> Clear
                      </>
                    ) : (
                      'Attach'
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function Badge({ text, tone }: { text: string; tone?: 'accent' | 'ok' | 'err' | 'mtp' }) {
  const color =
    tone === 'accent'
      ? 'var(--signal-accent)'
      : tone === 'ok'
        ? 'var(--signal-ok)'
        : tone === 'err'
          ? 'var(--signal-err)'
          : tone === 'mtp'
            ? 'var(--signal-mtp)'
            : 'var(--ink-secondary)';
  const bg =
    tone === 'accent'
      ? 'var(--signal-accent-dim)'
      : tone === 'ok'
        ? 'var(--signal-ok-dim)'
        : tone === 'err'
          ? 'var(--signal-err-dim)'
          : tone === 'mtp'
            ? 'var(--signal-mtp-dim)'
            : 'var(--bg-elevated)';
  return (
    <span className="px-1.5 py-0.5 rounded" style={{ backgroundColor: bg, color }}>
      {text}
    </span>
  );
}
