import { useEffect, useState } from 'react';
import {
  BookOpen,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Save,
  RefreshCw,
  GitCompare,
  Check,
  AlertTriangle,
} from 'lucide-react';
import { useCockpitStore } from '../../store/cockpitStore';
import { api } from '../../lib/api';
import { estTokens, fmtNum } from '../../lib/format';
import type { SkillItem, SyncResponse } from '../../types/cockpit';

export function SkillsHarnessPanel() {
  const skills = useCockpitStore((s) => s.skills);
  const setSkills = useCockpitStore((s) => s.setSkills);
  const selectedProfileId = useCockpitStore((s) => s.selectedProfileId);
  const snapshot = useCockpitStore((s) => s.snapshot);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [previewSkill, setPreviewSkill] = useState<{ title: string; content: string; tokens: number } | null>(null);
  const [vaultFilter, setVaultFilter] = useState('');
  const [stacking, setStacking] = useState(false);

  // Harness sync state
  const [syncTarget, setSyncTarget] = useState<'pi' | 'opencode' | 'atomic'>('pi');
  const [syncPreview, setSyncPreview] = useState<SyncResponse | null>(null);
  const [syncLoading, setSyncLoading] = useState(false);

  const loadSkills = async () => {
    try {
      const res = await api.skills();
      setSkills(res);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Failed to load Skills Vault');
    }
  };

  useEffect(() => {
    if (!skills) void loadSkills();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allItems: SkillItem[] = [
    ...(skills?.templates ?? []),
    ...(skills?.vault_files ?? []),
  ];

  const q = vaultFilter.trim().toLowerCase();
  const filteredTemplates = (skills?.templates ?? []).filter(
    (s) => !q || s.name.toLowerCase().includes(q) || (s.description ?? '').toLowerCase().includes(q),
  );
  const filteredVault = (skills?.vault_files ?? []).filter(
    (s) => !q || s.name.toLowerCase().includes(q) || (s.path ?? '').toLowerCase().includes(q),
  );

  const toggleSkill = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const moveSkill = (idx: number, dir: -1 | 1) => {
    setSelectedIds((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const handleInspect = async (item: SkillItem) => {
    if (item.content) {
      setPreviewSkill({
        title: item.name,
        content: item.content,
        tokens: item.token_est ?? estTokens(item.content),
      });
      return;
    }
    if (item.path) {
      try {
        const res = await api.skillFile(item.path);
        setPreviewSkill({ title: item.name, content: res.content, tokens: res.token_est });
      } catch (err) {
        pushToast('err', err instanceof Error ? err.message : 'Failed to read skill file');
      }
    }
  };

  const handleSaveStack = async (arm: boolean) => {
    if (selectedIds.length === 0) {
      pushToast('warn', 'Select at least one skill to build STACKED-AGENTS.md');
      return;
    }
    setStacking(true);
    try {
      const res = await api.stackSkills({
        selected_ids: selectedIds,
        save: true,
        arm_profile_id: arm ? (selectedProfileId ?? undefined) : undefined,
      });
      setPreviewSkill({
        title: 'STACKED-AGENTS.md',
        content: res.markdown,
        tokens: res.token_est,
      });
      pushToast(
        'ok',
        `Saved STACKED-AGENTS.md (${fmtNum(res.token_est)} est. tokens)${arm ? ' & armed' : ''}`,
      );
      await loadSkills();
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Failed to save STACKED-AGENTS.md');
    } finally {
      setStacking(false);
    }
  };

  const runSync = async (target: 'pi' | 'opencode' | 'atomic', dryRun: boolean) => {
    setSyncTarget(target);
    setSyncLoading(true);
    try {
      const res = await api.syncHarness(target, {
        dry_run: dryRun,
        profile_id: selectedProfileId ?? undefined,
        model_id: snapshot?.engine.model_id ?? undefined,
        port: snapshot?.engine.port ?? 8080,
      });
      setSyncPreview(res);
      if (!dryRun && res.wrote) {
        pushToast('ok', `Synced ${target.toUpperCase()} config (${res.path})`);
      }
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : `Sync ${target} failed`);
    } finally {
      setSyncLoading(false);
    }
  };

  const estStackedTokens = selectedIds.reduce((sum, id) => {
    const found = allItems.find((x) => x.id === id);
    return sum + (found?.token_est ?? estTokens(found?.content ?? found?.description ?? ''));
  }, 0);

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[1.25fr_1fr] gap-4">
      {/* Left: Skills Vault Browser + Stacker */}
      <div className="space-y-3 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4" style={{ color: 'var(--signal-accent)' }} />
            <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              Skills Vault &amp; Stacker
            </span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={vaultFilter}
              onChange={(e) => setVaultFilter(e.target.value)}
              placeholder="Filter skills…"
              className="cockpit-input py-1 text-[11px] w-36"
            />
            <button type="button" className="cockpit-btn py-1 px-2" onClick={loadSkills} title="Rescan D:\models\Skills-Vault\">
              <RefreshCw className="w-3 h-3" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {/* Catalog List */}
          <div className="surface-well rounded-md p-2 max-h-[260px] overflow-y-auto space-y-2">
            <div className="text-[10px] font-medium px-1" style={{ color: 'var(--ink-muted)' }}>
              Built-in 12 Templates ({filteredTemplates.length})
            </div>
            {filteredTemplates.map((item) => {
              const active = selectedIds.includes(item.id);
              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-1.5 px-2 py-1.5 rounded text-[11px]"
                  style={{ backgroundColor: active ? 'var(--signal-accent-dim)' : 'transparent' }}
                >
                  <button
                    type="button"
                    className="text-left min-w-0 flex-1 cursor-pointer"
                    onClick={() => void handleInspect(item)}
                  >
                    <div className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>{item.name}</div>
                    {item.description && (
                      <div className="text-[10px] truncate" style={{ color: 'var(--ink-muted)' }}>{item.description}</div>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleSkill(item.id)}
                    className="cockpit-btn py-1 px-1.5 shrink-0"
                    title={active ? 'Remove from stack' : 'Add to stack'}
                  >
                    {active ? <Check className="w-3 h-3" style={{ color: 'var(--signal-accent)' }} /> : <Plus className="w-3 h-3" />}
                  </button>
                </div>
              );
            })}

            <div className="text-[10px] font-medium px-1 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}>
              Live Vault Files ({filteredVault.length})
            </div>
            {filteredVault.slice(0, 60).map((item) => {
              const active = selectedIds.includes(item.id);
              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-1.5 px-2 py-1 rounded text-[11px]"
                  style={{ backgroundColor: active ? 'var(--signal-accent-dim)' : 'transparent' }}
                >
                  <button
                    type="button"
                    className="text-left min-w-0 flex-1 cursor-pointer font-mono-tech text-[10px] truncate"
                    style={{ color: 'var(--ink-secondary)' }}
                    onClick={() => void handleInspect(item)}
                    title={item.path}
                  >
                    {item.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleSkill(item.id)}
                    className="cockpit-btn py-0.5 px-1.5 shrink-0"
                  >
                    {active ? <Check className="w-3 h-3" style={{ color: 'var(--signal-accent)' }} /> : <Plus className="w-3 h-3" />}
                  </button>
                </div>
              );
            })}
          </div>

          {/* Active Stack Order */}
          <div className="surface-well rounded-md p-2 flex flex-col justify-between max-h-[260px]">
            <div className="flex items-center justify-between px-1 mb-1.5">
              <span className="text-[10px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                Stack Order ({selectedIds.length})
              </span>
              <span className="text-[10px] font-mono-tech tnum" style={{ color: 'var(--signal-accent)' }}>
                ~{fmtNum(estStackedTokens)} tok
              </span>
            </div>

            <div className="flex-1 overflow-y-auto space-y-1">
              {selectedIds.length === 0 ? (
                <div className="text-[11px] text-center py-8" style={{ color: 'var(--ink-muted)' }}>
                  Click + on skills to compose STACKED-AGENTS.md
                </div>
              ) : (
                selectedIds.map((id, idx) => {
                  const item = allItems.find((x) => x.id === id);
                  return (
                    <div
                      key={id}
                      className="flex items-center justify-between gap-1 px-2 py-1 rounded text-[11px]"
                      style={{ backgroundColor: 'var(--bg-elevated)' }}
                    >
                      <span className="truncate" style={{ color: 'var(--ink-primary)' }}>
                        {item?.name ?? id}
                      </span>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button type="button" className="p-0.5 cursor-pointer" onClick={() => moveSkill(idx, -1)} aria-label="Move up">
                          <ArrowUp className="w-3 h-3" style={{ color: 'var(--ink-muted)' }} />
                        </button>
                        <button type="button" className="p-0.5 cursor-pointer" onClick={() => moveSkill(idx, 1)} aria-label="Move down">
                          <ArrowDown className="w-3 h-3" style={{ color: 'var(--ink-muted)' }} />
                        </button>
                        <button type="button" className="p-0.5 cursor-pointer" onClick={() => toggleSkill(id)} aria-label="Remove skill">
                          <Trash2 className="w-3 h-3" style={{ color: 'var(--signal-err)' }} />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex gap-1.5 pt-2 mt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                type="button"
                className="cockpit-btn cockpit-btn-primary flex-1 py-1 text-[11px]"
                onClick={() => void handleSaveStack(false)}
                disabled={stacking || selectedIds.length === 0}
              >
                <Save className="w-3 h-3" /> Save Stacked
              </button>
              <button
                type="button"
                className="cockpit-btn py-1 px-2 text-[11px]"
                onClick={() => void handleSaveStack(true)}
                disabled={stacking || selectedIds.length === 0 || !selectedProfileId}
                title="Save STACKED-AGENTS.md and arm in active profile"
              >
                Save &amp; Arm
              </button>
            </div>
          </div>
        </div>

        {/* Markdown Preview */}
        {previewSkill && (
          <div className="surface-well rounded-md p-2.5 space-y-1">
            <div className="flex items-center justify-between text-[10px] font-mono-tech">
              <span style={{ color: 'var(--ink-primary)' }}>{previewSkill.title}</span>
              <span style={{ color: 'var(--ink-muted)' }}>~{fmtNum(previewSkill.tokens)} est. tok</span>
            </div>
            <pre className="text-[10px] font-mono-tech whitespace-pre-wrap max-h-[110px] overflow-y-auto" style={{ color: 'var(--ink-secondary)' }}>
              {previewSkill.content}
            </pre>
          </div>
        )}
      </div>

      {/* Right: 1-Click Harness Sync (Pi / OpenCode / AtomicChat) */}
      <div className="space-y-3 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GitCompare className="w-4 h-4" style={{ color: 'var(--signal-accent)' }} />
            <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              Harness Sync (Dry-Run Diff → Atomic Write)
            </span>
          </div>
        </div>

        <div className="flex gap-1.5">
          {(['pi', 'opencode', 'atomic'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => void runSync(t, true)}
              className="cockpit-btn flex-1 capitalize"
              style={syncTarget === t ? { borderColor: 'var(--signal-accent)', color: 'var(--signal-accent)' } : undefined}
              disabled={syncLoading}
            >
              {t === 'pi' ? 'Pi Agent' : t === 'opencode' ? 'OpenCode' : 'AtomicChat'}
            </button>
          ))}
        </div>

        {syncTarget === 'atomic' && (
          <div
            className="rounded-md px-3 py-2 flex items-start gap-2 text-[11px]"
            style={{ backgroundColor: 'var(--signal-warn-dim)', border: '1px solid color-mix(in srgb, var(--signal-warn) 35%, transparent)', color: 'var(--ink-secondary)' }}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--signal-warn)' }} />
            <span>
              AtomicChat anti-bloat reminder: disable unused MCP/memory prompt injection (~31K hidden tokens) to protect RTX 4060 prefill latency and KV budget.
            </span>
          </div>
        )}

        <div className="surface-well rounded-md overflow-hidden flex flex-col min-h-[260px] max-h-[310px]">
          <div
            className="px-3 py-1.5 border-b flex items-center justify-between gap-2 text-[10px] font-mono-tech"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            <span className="truncate" style={{ color: 'var(--ink-secondary)' }}>
              {syncPreview ? syncPreview.path : 'Click a harness button above to preview JSON diff'}
            </span>
            {syncPreview && (
              <button
                type="button"
                className="cockpit-btn cockpit-btn-primary py-1 px-2 text-[10px]"
                onClick={() => void runSync(syncTarget, false)}
                disabled={syncLoading}
              >
                Write {syncTarget.toUpperCase()}
              </button>
            )}
          </div>
          <div className="flex-1 overflow-auto p-3 font-mono-tech text-[10px] leading-relaxed">
            {!syncPreview ? (
              <div className="h-full flex items-center justify-center text-center" style={{ color: 'var(--ink-muted)' }}>
                Select Pi Agent, OpenCode, or AtomicChat to preview the exact non-destructive UTF-8 merge diff.
              </div>
            ) : (
              (syncPreview.diff_text || syncPreview.proposed_json).split('\n').map((line, i) => {
                const color = line.startsWith('+') && !line.startsWith('+++')
                  ? 'var(--signal-ok)'
                  : line.startsWith('-') && !line.startsWith('---')
                    ? 'var(--signal-err)'
                    : line.startsWith('@@')
                      ? 'var(--signal-accent)'
                      : 'var(--ink-secondary)';
                return (
                  <div key={i} className="whitespace-pre" style={{ color }}>
                    {line}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
