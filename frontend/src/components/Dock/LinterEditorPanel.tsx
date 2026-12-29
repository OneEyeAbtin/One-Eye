import { useEffect, useState } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  AlertCircle,
  Info,
  Wrench,
  Save,
  RotateCcw,
  RefreshCw,
  Braces,
} from 'lucide-react';
import { useCockpitStore } from '../../store/cockpitStore';
import { api } from '../../lib/api';
import type { LintIssue } from '../../types/cockpit';

function applyPatchToConfig(
  cfg: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = JSON.parse(JSON.stringify(cfg));
  const args = Array.isArray(next.args) ? [...(next.args as string[])] : [];
  const env = next.env && typeof next.env === 'object' ? { ...(next.env as Record<string, string>) } : {};

  if (Array.isArray(patch.remove_flags)) {
    for (const flag of patch.remove_flags as string[]) {
      let i = 0;
      while (i < args.length) {
        if (args[i] === flag || String(args[i]).startsWith(`${flag}=`)) {
          args.splice(i, 1);
        } else {
          i += 1;
        }
      }
    }
  }

  if (Array.isArray(patch.remove_kv)) {
    for (const flag of patch.remove_kv as string[]) {
      let i = 0;
      while (i < args.length) {
        if (args[i] === flag) {
          const takesVal = i + 1 < args.length && !String(args[i + 1]).startsWith('-');
          args.splice(i, takesVal ? 2 : 1);
        } else if (String(args[i]).startsWith(`${flag}=`)) {
          args.splice(i, 1);
        } else {
          i += 1;
        }
      }
    }
  }

  const kvEntries = [
    ...(patch.set_args && typeof patch.set_args === 'object' ? Object.entries(patch.set_args as Record<string, unknown>) : []),
    ...(patch.set_kv && typeof patch.set_kv === 'object' ? Object.entries(patch.set_kv as Record<string, unknown>) : []),
  ];
  for (const [flag, val] of kvEntries) {
    const idx = args.findIndex((a) => a === flag || String(a).startsWith(`${flag}=`));
    if (val === null || val === false) {
      if (idx >= 0) args.splice(idx, 1);
    } else if (val === true) {
      if (idx < 0) args.push(flag);
    } else {
      if (idx >= 0) {
        if (String(args[idx]).startsWith(`${flag}=`)) {
          args[idx] = `${flag}=${String(val)}`;
        } else if (idx + 1 < args.length && !String(args[idx + 1]).startsWith('-')) {
          args[idx + 1] = String(val);
        } else {
          args.splice(idx + 1, 0, String(val));
        }
      } else {
        args.push(flag, String(val));
      }
    }
  }

  for (const arr of [patch.add_args, patch.add_flags]) {
    if (Array.isArray(arr)) {
      for (const a of arr) {
        const s = String(a);
        if (!s.startsWith('-') || !args.includes(s)) {
          args.push(s);
        }
      }
    }
  }

  if (patch.set_env && typeof patch.set_env === 'object') {
    Object.assign(env, patch.set_env as Record<string, string>);
  }

  if (Array.isArray(patch.remove_env)) {
    for (const k of patch.remove_env as string[]) {
      delete env[k];
    }
  }

  if (patch.replace_config && typeof patch.replace_config === 'object') {
    return patch.replace_config as Record<string, unknown>;
  }

  next.args = args;
  next.env = env;

  // Also merge top-level direct keys (excluding helper directives)
  const reserved = new Set([
    'remove_flags',
    'remove_kv',
    'set_args',
    'set_kv',
    'add_args',
    'add_flags',
    'set_env',
    'remove_env',
    'replace_config',
    'mmproj_path',
    'engine_kind',
  ]);
  for (const [k, v] of Object.entries(patch)) {
    if (!reserved.has(k)) {
      next[k] = v;
    }
  }

  return next;
}

export function LinterEditorPanel() {
  const profiles = useCockpitStore((s) => s.profiles);
  const selectedProfileId = useCockpitStore((s) => s.selectedProfileId);
  const setSelectedProfileId = useCockpitStore((s) => s.setSelectedProfileId);
  const selectedEngineKind = useCockpitStore((s) => s.selectedEngineKind);
  const setSelectedEngineKind = useCockpitStore((s) => s.setSelectedEngineKind);
  const selectedModelPath = useCockpitStore((s) => s.selectedModelPath);
  const selectedMmprojPath = useCockpitStore((s) => s.selectedMmprojPath);
  const setSelectedMmprojPath = useCockpitStore((s) => s.setSelectedMmprojPath);
  const upsertProfile = useCockpitStore((s) => s.upsertProfile);
  const lint = useCockpitStore((s) => s.lint);
  const setLint = useCockpitStore((s) => s.setLint);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const activeProfile = profiles.find((p) => p.id === selectedProfileId) ?? profiles[0] ?? null;
  const [editorText, setEditorText] = useState('');
  const [parseErr, setParseErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [linting, setLinting] = useState(false);

  // Sync editor when active profile changes
  useEffect(() => {
    if (activeProfile) {
      setEditorText(JSON.stringify(activeProfile.config, null, 2));
      setParseErr(null);
    } else {
      setEditorText('{}');
      setParseErr(null);
    }
  }, [activeProfile?.id, activeProfile?.mtime_ms]);

  const parsedConfig = (() => {
    try {
      const obj = JSON.parse(editorText);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        return obj as Record<string, unknown>;
      }
      return null;
    } catch {
      return null;
    }
  })();

  const dirty = activeProfile
    ? editorText.trim() !== JSON.stringify(activeProfile.config, null, 2).trim()
    : false;

  const runLint = async (cfgOverride?: Record<string, unknown>) => {
    setLinting(true);
    try {
      const cfg = cfgOverride ?? parsedConfig;
      const res = await api.lint({
        engine_kind: selectedEngineKind,
        profile_id: activeProfile?.id ?? null,
        profile_config: cfg ?? null,
        model_path: selectedModelPath,
        mmproj_path: selectedMmprojPath,
      });
      setLint(res);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Lint check failed');
    } finally {
      setLinting(false);
    }
  };

  useEffect(() => {
    if (!parsedConfig) return;
    const t = window.setTimeout(() => {
      void runLint(parsedConfig);
    }, 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorText, selectedEngineKind, selectedModelPath, selectedMmprojPath, activeProfile?.id]);

  const handleApplyFix = (issue: LintIssue) => {
    if (!issue.fix_patch) return;
    if (issue.fix_patch.mmproj_path === null || issue.fix_patch.mmproj_path === '') {
      setSelectedMmprojPath(null);
    } else if (typeof issue.fix_patch.mmproj_path === 'string') {
      setSelectedMmprojPath(issue.fix_patch.mmproj_path);
    }
    if (typeof issue.fix_patch.engine_kind === 'string') {
      setSelectedEngineKind(issue.fix_patch.engine_kind as typeof selectedEngineKind);
    }
    if (parsedConfig) {
      const patched = applyPatchToConfig(parsedConfig, issue.fix_patch);
      setEditorText(JSON.stringify(patched, null, 2));
      setParseErr(null);
    }
    pushToast('ok', `Applied fix: ${issue.fix_label ?? issue.code}`);
  };

  const handleSave = async () => {
    if (!activeProfile) {
      pushToast('warn', 'Select a profile JSON to save');
      return;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(editorText) as Record<string, unknown>;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid JSON';
      setParseErr(msg);
      pushToast('err', `Cannot save: ${msg}`);
      return;
    }
    setSaving(true);
    try {
      const res = await api.saveProfile(activeProfile.id, parsed);
      if (res && res.config) {
        upsertProfile(res);
      }
      pushToast('ok', `Saved ${activeProfile.filename} (UTF-8 no-BOM + .bak backup)`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleFormat = () => {
    if (!parsedConfig) return;
    setEditorText(JSON.stringify(parsedConfig, null, 2));
    setParseErr(null);
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[440px_1fr] gap-4">
      {/* Left: Pre-Flight Linter */}
      <div className="space-y-3 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              Pre-Flight Conflict Linter
            </span>
            {lint && (
              <span
                className="text-[10px] font-mono-tech px-1.5 py-0.5 rounded"
                style={{
                  backgroundColor:
                    lint.error_count > 0
                      ? 'var(--signal-err-dim)'
                      : lint.warn_count > 0
                        ? 'var(--signal-warn-dim)'
                        : 'var(--signal-ok-dim)',
                  color:
                    lint.error_count > 0
                      ? 'var(--signal-err)'
                      : lint.warn_count > 0
                        ? 'var(--signal-warn)'
                        : 'var(--signal-ok)',
                }}
              >
                {lint.error_count} ERR · {lint.warn_count} WARN
              </span>
            )}
          </div>
          <button type="button" className="cockpit-btn py-1 px-2 text-[11px]" onClick={() => runLint()} disabled={linting}>
            <RefreshCw className={`w-3 h-3 ${linting ? 'animate-spin' : ''}`} />
            Check
          </button>
        </div>

        <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
          {!lint || lint.issues.length === 0 ? (
            <div
              className="rounded-md p-4 flex items-center gap-3"
              style={{ backgroundColor: 'var(--signal-ok-dim)', border: '1px solid color-mix(in srgb, var(--signal-ok) 35%, transparent)' }}
            >
              <ShieldCheck className="w-5 h-5 shrink-0" style={{ color: 'var(--signal-ok)' }} />
              <div>
                <div className="text-[12px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  All pre-flight checks pass
                </div>
                <div className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  No mmproj dim mismatch, DXGI cliff breach, or benchmark-disproven trap flags detected.
                </div>
              </div>
            </div>
          ) : (
            lint.issues.map((issue, idx) => {
              const color =
                issue.severity === 'error'
                  ? 'var(--signal-err)'
                  : issue.severity === 'warn'
                    ? 'var(--signal-warn)'
                    : 'var(--signal-accent)';
              const bg =
                issue.severity === 'error'
                  ? 'var(--signal-err-dim)'
                  : issue.severity === 'warn'
                    ? 'var(--signal-warn-dim)'
                    : 'var(--signal-accent-dim)';
              const Icon =
                issue.severity === 'error'
                  ? AlertCircle
                  : issue.severity === 'warn'
                    ? AlertTriangle
                    : Info;
              return (
                <div
                  key={`${issue.code}-${idx}`}
                  className="rounded-md p-3 space-y-1.5"
                  style={{ backgroundColor: bg, border: `1px solid color-mix(in srgb, ${color} 35%, transparent)` }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Icon className="w-3.5 h-3.5 shrink-0" style={{ color }} />
                      <span className="text-[11px] font-semibold truncate" style={{ color: 'var(--ink-primary)' }}>
                        {issue.title}
                      </span>
                    </div>
                    <span className="text-[9px] font-mono-tech shrink-0" style={{ color }}>
                      {issue.code}
                    </span>
                  </div>
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                    {issue.message}
                  </p>
                  {issue.fix_patch && issue.fix_label && (
                    <button
                      type="button"
                      className="cockpit-btn py-1 px-2 text-[11px] mt-1"
                      onClick={() => handleApplyFix(issue)}
                    >
                      <Wrench className="w-3 h-3" style={{ color }} />
                      {issue.fix_label}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Right: UTF-8 No-BOM Atomic Profile JSON Editor */}
      <div className="flex flex-col space-y-2 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <select
              className="cockpit-input font-mono-tech text-[11px] py-1 max-w-[260px]"
              value={activeProfile?.id ?? ''}
              onChange={(e) => setSelectedProfileId(e.target.value || null)}
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.filename}
                </option>
              ))}
            </select>
            {activeProfile?.has_backup && (
              <span className="text-[10px] font-mono-tech px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--bg-well)', color: 'var(--ink-muted)' }}>
                .bak ok
              </span>
            )}
            {dirty && (
              <span className="text-[10px] font-mono-tech px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--signal-warn-dim)', color: 'var(--signal-warn)' }}>
                unsaved
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button type="button" className="cockpit-btn py-1 px-2 text-[11px]" onClick={handleFormat} disabled={!parsedConfig}>
              <Braces className="w-3 h-3" /> Format
            </button>
            <button
              type="button"
              className="cockpit-btn py-1 px-2 text-[11px]"
              onClick={() => {
                if (activeProfile) {
                  setEditorText(JSON.stringify(activeProfile.config, null, 2));
                  setParseErr(null);
                }
              }}
              disabled={!dirty}
            >
              <RotateCcw className="w-3 h-3" /> Revert
            </button>
            <button
              type="button"
              className="cockpit-btn cockpit-btn-primary py-1 px-2.5 text-[11px]"
              onClick={handleSave}
              disabled={saving || !activeProfile || Boolean(parseErr)}
            >
              <Save className="w-3 h-3" /> {saving ? 'Saving…' : 'Save UTF-8'}
            </button>
          </div>
        </div>

        <textarea
          value={editorText}
          onChange={(e) => {
            setEditorText(e.target.value);
            try {
              JSON.parse(e.target.value);
              setParseErr(null);
            } catch (err) {
              setParseErr(err instanceof Error ? err.message : 'Invalid JSON');
            }
          }}
          spellCheck={false}
          aria-label="Profile JSON Editor"
          className="cockpit-input font-mono-tech text-[11px] leading-relaxed w-full flex-1 min-h-[320px] max-h-[380px] resize-y"
        />
        <div className="flex items-center justify-between text-[10px] font-mono-tech" style={{ color: parseErr ? 'var(--signal-err)' : 'var(--ink-muted)' }}>
          <span>{parseErr ? `JSON syntax error: ${parseErr}` : 'Atomic write · UTF-8 (no BOM) · Protected paths locked'}</span>
          <span className="truncate ml-2">{activeProfile?.path ?? ''}</span>
        </div>
      </div>
    </div>
  );
}
