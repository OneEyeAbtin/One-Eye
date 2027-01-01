import { useState, useRef, useEffect } from 'react';
import {
  Palette,
  RotateCcw,
  Square,
  Check,
  ChevronDown,
  Eye,
  AudioLines,
  Rocket,
  SlidersHorizontal,
  History,
  ShieldAlert,
} from 'lucide-react';
import { useCockpitStore } from '../store/cockpitStore';
import { THEMES } from '../lib/theme';
import { api } from '../lib/api';
import { fmtNum } from '../lib/format';
import type { EngineState, TopView } from '../types/cockpit';

const NAV_ITEMS: Array<{ id: TopView; label: string; icon: typeof Eye }> = [
  { id: 'one-eye', label: 'ONE-EYE', icon: Eye },
  { id: 'voice', label: 'VOICE STUDIO', icon: AudioLines },
  { id: 'launch', label: 'LAUNCH BAY', icon: Rocket },
  { id: 'systems', label: 'SYSTEMS', icon: SlidersHorizontal },
];

function statusMeta(state: EngineState, wsConnected: boolean): {
  label: string;
  dotColor: string;
  bgColor: string;
  textColor: string;
} {
  if (!wsConnected) {
    return { label: 'OFFLINE', dotColor: 'var(--ink-muted)', bgColor: 'var(--track-bg)', textColor: 'var(--ink-muted)' };
  }
  switch (state) {
    case 'streaming':
      return { label: 'STREAMING', dotColor: 'var(--signal-accent)', bgColor: 'var(--signal-accent-dim)', textColor: 'var(--signal-accent)' };
    case 'ready':
      return { label: 'READY', dotColor: 'var(--signal-ok)', bgColor: 'var(--signal-ok-dim)', textColor: 'var(--signal-ok)' };
    case 'loading':
      return { label: 'LOADING', dotColor: 'var(--signal-warn)', bgColor: 'var(--signal-warn-dim)', textColor: 'var(--signal-warn)' };
    case 'external':
      return { label: 'EXTERNAL', dotColor: 'var(--signal-mtp)', bgColor: 'var(--signal-mtp-dim)', textColor: 'var(--signal-mtp)' };
    case 'error':
      return { label: 'ERROR', dotColor: 'var(--signal-err)', bgColor: 'var(--signal-err-dim)', textColor: 'var(--signal-err)' };
    default:
      return { label: 'STANDBY', dotColor: 'var(--ink-muted)', bgColor: 'var(--track-bg)', textColor: 'var(--ink-secondary)' };
  }
}

export function HeaderBar() {
  const wsConnected = useCockpitStore((s) => s.wsConnected);
  const snapshot = useCockpitStore((s) => s.snapshot);
  const theme = useCockpitStore((s) => s.theme);
  const setTheme = useCockpitStore((s) => s.setTheme);
  const activeView = useCockpitStore((s) => s.activeView);
  const setActiveView = useCockpitStore((s) => s.setActiveView);
  const selectedEngineKind = useCockpitStore((s) => s.selectedEngineKind);
  const selectedProfileId = useCockpitStore((s) => s.selectedProfileId);
  const selectedModelPath = useCockpitStore((s) => s.selectedModelPath);
  const selectedMmprojPath = useCockpitStore((s) => s.selectedMmprojPath);
  const selectedMissionId = useCockpitStore((s) => s.selectedMissionId);
  const visionEnabled = useCockpitStore((s) => s.visionEnabled);
  const busyAction = useCockpitStore((s) => s.busyAction);
  const setBusyAction = useCockpitStore((s) => s.setBusyAction);
  const triggerReactorFx = useCockpitStore((s) => s.triggerReactorFx);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const gpu = snapshot?.gpu;
  const host = snapshot?.host;
  const engineState: EngineState = snapshot?.engine.state ?? 'stopped';
  const badge = statusMeta(engineState, wsConnected);

  const vramTotal = gpu?.vram_phys_total_mib ?? 8188;
  const vramUsed = gpu?.vram_phys_used_mib ?? 0;
  const dxgiBudget = gpu?.dxgi_budget_mib ?? 0;
  const vramPct = vramTotal > 0 ? Math.min(100, (vramUsed / vramTotal) * 100) : 0;
  const dxgiPct = vramTotal > 0 && dxgiBudget > 0 ? Math.min(100, (dxgiBudget / vramTotal) * 100) : 0;
  const vramOverDxgi = dxgiBudget > 0 && vramUsed >= dxgiBudget * 0.94;

  const ramTotal = host?.ram_total_gb ?? 0;
  const ramUsed = host?.ram_used_gb ?? 0;
  const ramPct = ramTotal > 0 ? Math.min(100, (ramUsed / ramTotal) * 100) : 0;
  const pagefileLow = (host?.pagefile_total_gb ?? 0) > 0 && (host?.pagefile_total_gb ?? 0) < 16;

  const isRunning = engineState === 'loading' || engineState === 'ready' || engineState === 'streaming';

  const handleStop = async () => {
    triggerReactorFx('cooldown');
    setBusyAction('stop');
    try {
      const res = await api.engineStop();
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'Engine stopped');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Failed to stop engine');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestart = async () => {
    triggerReactorFx('ignite');
    setBusyAction('restart');
    try {
      const res = selectedMissionId
        ? await api.launchMission(selectedMissionId, { vision: visionEnabled })
        : await api.engineRestart({
            engine_kind: selectedEngineKind,
            profile_id: selectedProfileId,
            model_path: selectedModelPath,
            mmproj_path: selectedMmprojPath,
          });
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? `Engine restarted (${res.status})`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Restart failed');
    } finally {
      setBusyAction(null);
    }
  };

  const activeThemeMeta = THEMES.find((t) => t.id === theme) ?? THEMES[0];

  return (
    <header
      className="sticky top-0 z-30 border-b"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
    >
      <div className="max-w-[1680px] mx-auto px-4 py-2 flex flex-wrap items-center justify-between gap-3">
        {/* ONE-EYE Kakugan Monogram & Status */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setActiveView('one-eye')}
            className="flex items-center gap-2.5 shrink-0 cursor-pointer text-left"
          >
            <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
              <circle cx="16" cy="16" r="14" fill="var(--reactor-void)" stroke="var(--border-default)" strokeWidth="1.1" />
              <circle cx="16" cy="16" r="9.4" fill="none" stroke="var(--signal-accent)" strokeWidth="1.7" opacity="0.9" />
              <circle cx="16" cy="16" r="5.6" fill="var(--signal-accent)" opacity="0.28" />
              <circle cx="16" cy="16" r="3.8" fill="var(--reactor-void)" />
              <circle cx="13.5" cy="13.2" r="1.25" fill="var(--ink-primary)" opacity="0.85" />
            </svg>
            <div className="leading-tight">
              <div className="font-display font-bold text-[14px] tracking-[0.12em] uppercase" style={{ color: 'var(--ink-primary)' }}>
                ONE-EYE
              </div>
              <div className="text-[9.5px] font-mono-tech" style={{ color: 'var(--ink-muted)' }}>
                KAKUGAN · NEURAL CORE
              </div>
            </div>
          </button>

          <div
            className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[4px] text-[10px] font-mono-tech font-medium shrink-0 border"
            style={{ backgroundColor: badge.bgColor, color: badge.textColor, borderColor: 'var(--border-subtle)' }}
            role="status"
            aria-live="polite"
          >
            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: badge.dotColor }} />
            {badge.label}
          </div>
        </div>

        {/* 4 Clean Top-Level Navigation Views */}
        <nav aria-label="Primary Navigation" className="flex items-center gap-1 order-3 lg:order-2 w-full lg:w-auto justify-center">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className="relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[4px] text-[11px] font-display font-semibold tracking-[0.06em] transition-colors cursor-pointer whitespace-nowrap"
                style={{
                  backgroundColor: active ? 'var(--bg-active)' : 'transparent',
                  color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                  border: active ? '1px solid var(--border-strong)' : '1px solid transparent',
                }}
              >
                <Icon className="w-3.5 h-3.5" style={{ color: active ? 'var(--signal-accent)' : 'var(--ink-muted)' }} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Compact Live VRAM/RAM + Stop/Restart + Theme */}
        <div className="flex items-center gap-3 shrink-0 order-2 lg:order-3">
          <div className="w-[116px] hidden xl:block">
            <div className="flex items-center justify-between text-[9.5px] mb-0.5">
              <span style={{ color: 'var(--ink-muted)' }}>VRAM</span>
              <span className="font-mono-tech tnum" style={{ color: vramOverDxgi ? 'var(--signal-warn)' : 'var(--ink-primary)' }}>
                {gpu?.vram_phys_used_mib != null ? `${(vramUsed / 1024).toFixed(2)}G` : '—'}
              </span>
            </div>
            <div className="relative h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--track-bg)' }}>
              <div
                className="h-full transition-[width] duration-200"
                style={{ width: `${vramPct}%`, backgroundColor: vramOverDxgi ? 'var(--signal-warn)' : 'var(--signal-accent)' }}
              />
              {dxgiPct > 0 && (
                <div className="absolute top-0 bottom-0 w-[2px]" style={{ left: `${dxgiPct}%`, backgroundColor: 'var(--signal-err)' }} />
              )}
            </div>
          </div>

          <div className="w-[104px] hidden 2xl:block">
            <div className="flex items-center justify-between text-[9.5px] mb-0.5">
              <span style={{ color: pagefileLow ? 'var(--signal-warn)' : 'var(--ink-muted)' }}>DDR5</span>
              <span className="font-mono-tech tnum" style={{ color: 'var(--ink-primary)' }}>
                {host ? `${fmtNum(ramUsed, 1)}G` : '—'}
              </span>
            </div>
            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--track-bg)' }}>
              <div
                className="h-full transition-[width] duration-200"
                style={{ width: `${ramPct}%`, backgroundColor: ramPct > 88 ? 'var(--signal-err)' : ramPct > 74 ? 'var(--signal-warn)' : 'var(--signal-ok)' }}
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveView(activeView === 'nerv' ? 'one-eye' : 'nerv')}
              className="cockpit-btn py-1.5 px-2 hidden sm:inline-flex font-mono-tech"
              title="Open Evangelion NERV // MAGI-01 Secondary UI (/nerv)"
              style={{
                borderColor: 'rgba(255, 152, 48, 0.55)',
                color: '#ff9830',
                backgroundColor: activeView === 'nerv' ? 'rgba(255, 152, 48, 0.2)' : 'rgba(255, 152, 48, 0.08)',
              }}
            >
              <ShieldAlert className="w-3 h-3" />
              <span className="hidden md:inline">NERV</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveView(activeView === 'legacy' ? 'one-eye' : 'legacy')}
              className="cockpit-btn py-1.5 px-2 hidden sm:inline-flex"
              title="Toggle Classic Pre-ONE-EYE Obsidian Field Cockpit (/legacy)"
              style={
                activeView === 'legacy'
                  ? { borderColor: 'var(--border-strong)', color: 'var(--signal-accent)', backgroundColor: 'var(--signal-accent-dim)' }
                  : { color: 'var(--ink-secondary)' }
              }
            >
              <History className="w-3 h-3" />
              <span className="hidden md:inline">{activeView === 'legacy' ? 'ONE-EYE' : 'Legacy'}</span>
            </button>
            <button
              type="button"
              className="cockpit-btn cockpit-btn-danger py-1.5 px-2"
              onClick={() => void handleStop()}
              disabled={busyAction !== null || !isRunning}
              title="Stop engine & free VRAM"
            >
              <Square className="w-3 h-3" />
              <span className="hidden sm:inline">Stop</span>
            </button>
            <button
              type="button"
              className="cockpit-btn py-1.5 px-2"
              onClick={() => void handleRestart()}
              disabled={busyAction !== null || (!selectedProfileId && !selectedModelPath)}
              title="Restart active engine"
            >
              <RotateCcw className="w-3 h-3" />
            </button>

            <div className="relative" ref={menuRef}>
              <button
                type="button"
                className="cockpit-btn py-1.5 px-2"
                onClick={() => setThemeMenuOpen((v) => !v)}
                aria-expanded={themeMenuOpen}
                aria-haspopup="menu"
                title="Switch theme"
              >
                <Palette className="w-3.5 h-3.5" style={{ color: 'var(--signal-accent)' }} />
                <span className="hidden xl:inline">{activeThemeMeta.label}</span>
                <ChevronDown
                  className="w-3 h-3 transition-transform duration-200 ease-out"
                  style={{ color: 'var(--ink-muted)', transform: themeMenuOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}
                />
              </button>

              {themeMenuOpen && (
                <div
                  role="menu"
                  className="popover-enter absolute right-0 mt-1.5 w-[336px] max-w-[92vw] rounded-[6px] p-1.5 z-50 border grid grid-cols-2 gap-1"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-default)',
                    boxShadow: '0 12px 30px rgba(0,0,0,0.48)',
                  }}
                >
                  {THEMES.map((item) => {
                    const selected = item.id === theme;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setTheme(item.id);
                          setThemeMenuOpen(false);
                        }}
                        className="w-full flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-[4px] text-left text-[11.5px] transition-colors cursor-pointer border"
                        style={{
                          backgroundColor: selected ? 'var(--bg-active)' : 'transparent',
                          borderColor: selected ? 'var(--border-strong)' : 'transparent',
                          color: 'var(--ink-primary)',
                        }}
                      >
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full border shrink-0"
                            style={{ backgroundColor: item.swatch, borderColor: 'rgba(255,255,255,0.28)' }}
                          />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {selected && <Check className="w-3 h-3 shrink-0" style={{ color: 'var(--signal-accent)' }} />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      <div
        className={`conduit-track ${engineState === 'streaming' || engineState === 'loading' ? 'conduit-track-active' : ''}`}
        aria-hidden="true"
      />
    </header>
  );
}
