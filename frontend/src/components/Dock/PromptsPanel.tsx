import { useEffect, useMemo, useState } from 'react';
import { ScrollText, Save, RotateCcw, RefreshCw, Check, Play, Lock, Sparkles } from 'lucide-react';
import { useCockpitStore } from '../../store/cockpitStore';
import { api } from '../../lib/api';
import type { OneEyePersona, PromptRecord } from '../../types/cockpit';

const KNOWN_PERSONAS = new Set<string>(['opus-hybrid', 'opus-raw', 'one-eye', 'custom', 'neutral']);

function fmtTok(n: number): string {
  if (n >= 1000) return `~${(n / 1000).toFixed(n >= 10000 ? 1 : 2)}K tok`;
  return `~${n} tok`;
}

export function PromptsPanel() {
  const prompts = useCockpitStore((s) => s.prompts);
  const setPrompts = useCockpitStore((s) => s.setPrompts);
  const upsertPrompt = useCockpitStore((s) => s.upsertPrompt);
  const persona = useCockpitStore((s) => s.persona);
  const setPersona = useCockpitStore((s) => s.setPersona);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const [selectedId, setSelectedId] = useState<string>(persona !== 'neutral' ? persona : 'opus-hybrid');
  const [draft, setDraft] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadPrompts = async (showToast = false) => {
    setLoading(true);
    try {
      const res = await api.prompts();
      const list = Array.isArray(res.prompts) ? res.prompts : [];
      setPrompts(list);
      if (list.length > 0 && !list.some((p) => p.id === selectedId)) {
        const nextId = list.some((p) => p.id === res.default_id) ? res.default_id : list[0].id;
        setSelectedId(nextId);
      }
      if (showToast) pushToast('ok', `Loaded ${list.length} system prompts`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Failed to load prompts');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (prompts.length === 0) {
      void loadPrompts(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected: PromptRecord | null = useMemo(
    () => prompts.find((p) => p.id === selectedId) ?? prompts[0] ?? null,
    [prompts, selectedId],
  );

  useEffect(() => {
    if (selected) {
      setDraft(selected.content);
    }
  }, [selected?.id, selected?.content]);

  const dirty = Boolean(selected && draft !== selected.content);
  const draftChars = draft.length;
  const draftTokEst = Math.max(1, Math.round(draftChars / 4));

  const handleSave = async () => {
    if (!selected || !selected.editable || !dirty) return;
    setSaving(true);
    try {
      const res = await api.savePrompt(selected.id, draft);
      const updated: PromptRecord = res.prompt
        ? res.prompt
        : {
            ...selected,
            content: res.content ?? draft,
            chars: res.chars ?? draftChars,
            tokens_est: res.tokens_est ?? draftTokEst,
          };
      upsertPrompt(updated);
      setDraft(updated.content);
      pushToast(
        'ok',
        res.backup_path ? `Saved ${updated.label} (backup created)` : `Saved ${updated.label}`,
      );
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : `Failed to save ${selected.label}`);
    } finally {
      setSaving(false);
    }
  };

  const handleActivate = (id: string) => {
    if (!KNOWN_PERSONAS.has(id)) return;
    setPersona(id as OneEyePersona);
    const label = prompts.find((p) => p.id === id)?.label ?? id;
    pushToast('ok', `Active chat prompt: ${label}`);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[460px]">
      {/* Left rail: Prompt Vault selector */}
      <aside className="lg:col-span-4 space-y-2.5 min-w-0">
        <div className="flex items-center justify-between gap-2 pb-1.5 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-2 min-w-0">
            <ScrollText className="w-4 h-4 shrink-0" style={{ color: 'var(--signal-accent)' }} />
            <h2 className="font-display font-bold text-[12.5px] tracking-wide uppercase truncate" style={{ color: 'var(--ink-primary)' }}>
              System Prompts
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void loadPrompts(true)}
            disabled={loading}
            className="cockpit-btn py-1 px-2 text-[10px] font-mono-tech"
            title="Reload prompts from disk"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>Reload</span>
          </button>
        </div>

        {prompts.length === 0 ? (
          <div className="surface-well rounded-[4px] p-4 text-[11.5px] text-center" style={{ color: 'var(--ink-muted)' }}>
            {loading ? 'Loading prompt vault…' : 'No prompts returned by /api/prompts yet.'}
          </div>
        ) : (
          <div className="space-y-1.5">
            {prompts.map((p) => {
              const isSelected = selected?.id === p.id;
              const isActive = persona === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedId(p.id)}
                  className="w-full text-left rounded-[5px] border px-3 py-2.5 transition-colors cursor-pointer space-y-1"
                  style={{
                    borderColor: isSelected
                      ? 'var(--border-strong)'
                      : isActive
                        ? 'color-mix(in srgb, var(--signal-ok) 45%, transparent)'
                        : 'var(--border-subtle)',
                    backgroundColor: isSelected ? 'var(--bg-active)' : 'var(--bg-well)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display font-bold text-[12px] truncate" style={{ color: 'var(--ink-primary)' }}>
                      {p.label}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {p.recommended && (
                        <span
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-[3px] font-mono-tech text-[9px] uppercase"
                          style={{ backgroundColor: 'var(--signal-accent-dim)', color: 'var(--signal-accent)' }}
                        >
                          <Sparkles className="w-2.5 h-2.5" />
                          REC
                        </span>
                      )}
                      {isActive && (
                        <span
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-[3px] font-mono-tech text-[9px] uppercase"
                          style={{ backgroundColor: 'var(--signal-ok-dim)', color: 'var(--signal-ok)' }}
                        >
                          <Check className="w-2.5 h-2.5" />
                          LIVE
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="text-[11px] leading-snug line-clamp-2" style={{ color: 'var(--ink-muted)' }}>
                    {p.description}
                  </div>
                  <div className="flex items-center justify-between gap-2 font-mono-tech tnum text-[10px] pt-0.5">
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      {fmtTok(p.tokens_est)} · {p.chars.toLocaleString()} ch
                    </span>
                    <span style={{ color: p.editable ? 'var(--ink-muted)' : 'var(--signal-warn)' }}>
                      {p.editable ? p.id : 'read-only'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        <div className="surface-well rounded-[4px] p-2.5 text-[10.5px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
          Live date awareness and active tool declarations (<code className="font-mono-tech">web_search</code>, <code className="font-mono-tech">fetch_url</code>, <code className="font-mono-tech">hf_models</code>, <code className="font-mono-tech">system_telemetry</code>) are appended dynamically at runtime. Saves write UTF-8 no-BOM with <code className="font-mono-tech">.bak</code> backups.
        </div>
      </aside>

      {/* Right pane: Prompt Editor */}
      <section className="lg:col-span-8 flex flex-col gap-2.5 min-w-0">
        {selected ? (
          <>
            <div
              className="rounded-[5px] border px-3 py-2 flex flex-wrap items-center justify-between gap-2"
              style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-well)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-display font-bold text-[13px] truncate" style={{ color: 'var(--ink-primary)' }}>
                    {selected.label}
                  </span>
                  {!selected.editable && (
                    <span className="inline-flex items-center gap-1 font-mono-tech text-[9.5px] px-1.5 py-0.5 rounded-[3px]" style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--signal-warn)' }}>
                      <Lock className="w-2.5 h-2.5" />
                      READ-ONLY
                    </span>
                  )}
                  {dirty && (
                    <span className="font-mono-tech text-[9.5px] px-1.5 py-0.5 rounded-[3px]" style={{ backgroundColor: 'var(--signal-warn-dim)', color: 'var(--signal-warn)' }}>
                      UNSAVED
                    </span>
                  )}
                </div>
                <div className="font-mono-tech tnum text-[10px] truncate" style={{ color: 'var(--ink-muted)' }}>
                  {selected.path} · {draftChars.toLocaleString()} chars · {fmtTok(draftTokEst)}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {KNOWN_PERSONAS.has(selected.id) && (
                  <button
                    type="button"
                    onClick={() => handleActivate(selected.id)}
                    className="cockpit-btn py-1 px-2.5 text-[10.5px] font-mono-tech"
                    style={
                      persona === selected.id
                        ? { borderColor: 'var(--signal-ok)', color: 'var(--signal-ok)', backgroundColor: 'var(--signal-ok-dim)' }
                        : undefined
                    }
                  >
                    {persona === selected.id ? <Check className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    <span>{persona === selected.id ? 'Active in Chat' : 'Use in Chat'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDraft(selected.content)}
                  disabled={!dirty || saving}
                  className="cockpit-btn py-1 px-2 text-[10.5px] font-mono-tech"
                  title="Discard unsaved edits"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Revert</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={!selected.editable || !dirty || saving}
                  className="cockpit-btn cockpit-btn-primary py-1 px-2.5 text-[10.5px] font-mono-tech"
                >
                  <Save className="w-3 h-3" />
                  <span>{saving ? 'Saving…' : 'Save'}</span>
                </button>
              </div>
            </div>

            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              readOnly={!selected.editable}
              spellCheck={false}
              aria-label={`${selected.label} system prompt editor`}
              className="cockpit-input flex-1 min-h-[380px] w-full resize-y font-mono-tech text-[11.5px] leading-relaxed p-3"
              style={{
                backgroundColor: 'var(--bg-well)',
                color: 'var(--ink-primary)',
                borderColor: dirty ? 'var(--signal-warn)' : 'var(--border-default)',
              }}
            />
          </>
        ) : (
          <div className="surface-well rounded-[6px] flex-1 flex items-center justify-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            Select a system prompt from the vault to inspect or edit it.
          </div>
        )}
      </section>
    </div>
  );
}
