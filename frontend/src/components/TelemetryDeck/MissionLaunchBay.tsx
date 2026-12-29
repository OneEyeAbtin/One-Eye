import { Rocket, AlertCircle, Terminal, Eye } from 'lucide-react';
import { useCockpitStore } from '../../store/cockpitStore';
import { api } from '../../lib/api';
import type { MissionPad } from '../../types/cockpit';

/**
 * Anti-Slop Industrial 1-Click Mission Launch Bay (Symmetrical 3×2 Grid).
 * Neutral machined graphite bezels, uniform typography, zero rainbow outline soup.
 * Signal accent illuminates strictly when ARMED, LAUNCHING, or LIVE.
 */
export function MissionLaunchBay({
  missions,
  onLaunched,
}: {
  missions: MissionPad[];
  onLaunched: () => void;
}) {
  const selectedMissionId = useCockpitStore((s) => s.selectedMissionId);
  const setSelectedMissionId = useCockpitStore((s) => s.setSelectedMissionId);
  const setSelectedProfileId = useCockpitStore((s) => s.setSelectedProfileId);
  const setSelectedEngineKind = useCockpitStore((s) => s.setSelectedEngineKind);
  const setActiveTab = useCockpitStore((s) => s.setActiveTab);
  const triggerReactorFx = useCockpitStore((s) => s.triggerReactorFx);
  const visionEnabled = useCockpitStore((s) => s.visionEnabled);
  const setVisionEnabled = useCockpitStore((s) => s.setVisionEnabled);
  const contextOverride = useCockpitStore((s) => s.contextOverride);
  const setContextOverride = useCockpitStore((s) => s.setContextOverride);
  const busyAction = useCockpitStore((s) => s.busyAction);
  const setBusyAction = useCockpitStore((s) => s.setBusyAction);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const handleLaunchHarness = async (harness: 'pi' | 'opencode') => {
    setBusyAction(`harness-${harness}`);
    try {
      const res = await api.launchHarness({ harness });
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? `Launched ${harness}`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : `Failed to launch ${harness}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSelect = (m: MissionPad) => {
    setSelectedMissionId(m.id);
    setSelectedEngineKind(m.engine_kind);
    if (m.profile_id) setSelectedProfileId(m.profile_id);
  };

  const handleLaunch = async (m: MissionPad) => {
    handleSelect(m);
    triggerReactorFx('ignite');
    setBusyAction(`mission-${m.id}`);
    try {
      const res = await api.launchMission(m.id, {
        vision: visionEnabled,
        context_size: contextOverride ?? undefined,
      });
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? `Launched ${m.title}${visionEnabled ? ' (Vision ON)' : ''}`);
      setActiveTab('engine');
      onLaunched();
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : `Failed to launch ${m.title}`);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section aria-label="1-Click Mission Launch Bay" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center gap-2">
          <Rocket className="w-3.5 h-3.5" style={{ color: 'var(--signal-accent)' }} />
          <h2 className="font-display font-bold text-[12px] tracking-[0.12em] uppercase" style={{ color: 'var(--ink-primary)' }}>
            Mission Launch Bay
          </h2>
          <span className="font-mono-tech text-[10px] hidden sm:inline" style={{ color: 'var(--ink-muted)' }}>
            {missions.length} verified profiles
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <select
            aria-label="Context window override"
            value={contextOverride ?? ''}
            onChange={(e) => setContextOverride(e.target.value ? Number(e.target.value) : null)}
            className="cockpit-input py-1 px-2 text-[10px] font-mono-tech"
            title="Override launch context window (auto-upgrades to BasinKV at 256K/512K)"
          >
            <option value="">CTX: Auto</option>
            <option value="16384">CTX: 16K</option>
            <option value="32768">CTX: 32K</option>
            <option value="65536">CTX: 64K</option>
            <option value="131072">CTX: 128K</option>
            <option value="262144">CTX: 256K</option>
            <option value="524288">CTX: 512K</option>
          </select>
          <button
            type="button"
            className="cockpit-btn py-1 px-2 text-[10px] font-mono-tech"
            onClick={() => setVisionEnabled(!visionEnabled)}
            style={
              visionEnabled
                ? { borderColor: 'var(--border-strong)', backgroundColor: 'var(--signal-accent-dim)', color: 'var(--signal-accent)' }
                : undefined
            }
          >
            <Eye className="w-3 h-3" />
            <span>VIS {visionEnabled ? 'ON' : 'OFF'}</span>
          </button>
          <button
            type="button"
            className="cockpit-btn py-1 px-2 text-[10px] font-mono-tech"
            onClick={() => void handleLaunchHarness('pi')}
            disabled={busyAction !== null}
          >
            <Terminal className="w-3 h-3" style={{ color: 'var(--signal-accent)' }} />
            <span>Launch Pi</span>
          </button>
          <button
            type="button"
            className="cockpit-btn py-1 px-2 text-[10px] font-mono-tech"
            onClick={() => void handleLaunchHarness('opencode')}
            disabled={busyAction !== null}
          >
            <Terminal className="w-3 h-3" />
            <span>OpenCode</span>
          </button>
        </div>
      </div>

      {/* Symmetrical 3x2 compartment grid */}
      <div
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-px border rounded-[6px] overflow-hidden"
        style={{ backgroundColor: 'var(--border-subtle)', borderColor: 'var(--border-default)' }}
      >
        {missions.map((m) => {
          const isArmed = selectedMissionId === m.id;
          const isLaunching = busyAction === `mission-${m.id}`;
          const active = m.active;
          return (
            <div
              key={m.id}
              onClick={() => handleSelect(m)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleSelect(m);
                }
              }}
              className="p-3 flex flex-col justify-between gap-2.5 transition-colors cursor-pointer relative overflow-hidden"
              style={{
                backgroundColor: active
                  ? 'var(--bg-active)'
                  : isArmed
                    ? 'var(--bg-elevated)'
                    : 'var(--bg-surface)',
                boxShadow: active
                  ? 'inset 0 2px 0 var(--signal-ok)'
                  : isArmed
                    ? 'inset 0 2px 0 var(--signal-accent)'
                    : 'none',
              }}
            >
              <div className="space-y-1.5 min-w-0">
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`led-live ${active || isLaunching ? 'led-pulse' : ''}`}
                      style={{
                        backgroundColor: active
                          ? 'var(--signal-ok)'
                          : isArmed
                            ? 'var(--signal-accent)'
                            : 'var(--border-default)',
                      }}
                    />
                    <span className="font-display font-bold text-[12.5px] tracking-wide truncate" style={{ color: 'var(--ink-primary)' }}>
                      {m.title}
                    </span>
                  </div>
                  {!m.available && (
                    <span title={m.unavailable_reason ?? 'Missing binary/model'}>
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--signal-warn)' }} />
                    </span>
                  )}
                </div>

                <div className="text-[11px] leading-snug line-clamp-2" style={{ color: 'var(--ink-muted)' }}>
                  {m.subtitle}
                </div>

                <div className="font-mono-tech tnum text-[10.5px] flex items-center gap-1.5 pt-0.5">
                  <span className="font-semibold" style={{ color: active ? 'var(--signal-ok)' : isArmed ? 'var(--signal-accent)' : 'var(--ink-primary)' }}>
                    {m.badge_tg}
                  </span>
                  <span style={{ color: 'var(--ink-muted)' }}>/</span>
                  <span style={{ color: 'var(--ink-secondary)' }}>{m.badge_pp}</span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-1.5 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <span className="font-mono-tech text-[9.5px] truncate" style={{ color: 'var(--ink-muted)' }}>
                  {m.context_label} · {m.lossless ? 'LOSSLESS' : 'ASYNC'}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleLaunch(m);
                  }}
                  disabled={busyAction !== null || !m.available}
                  className="cockpit-btn py-1 px-2 text-[10px] font-mono-tech font-semibold uppercase shrink-0"
                  style={
                    active
                      ? { borderColor: 'var(--signal-ok)', color: 'var(--signal-ok)', backgroundColor: 'var(--signal-ok-dim)' }
                      : isArmed
                        ? { borderColor: 'var(--signal-accent)', color: 'var(--signal-accent)', backgroundColor: 'var(--signal-accent-dim)' }
                        : undefined
                  }
                >
                  {isLaunching ? 'BOOT' : active ? 'RELOAD' : 'LAUNCH'}
                </button>
              </div>
              {isLaunching && <div className="mission-launch-beam" aria-hidden="true" />}
            </div>
          );
        })}
      </div>
    </section>
  );
}
