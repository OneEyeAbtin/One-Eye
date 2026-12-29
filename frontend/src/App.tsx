import { useEffect, useCallback, useState } from 'react';
import { ShieldCheck, AlertTriangle, AlertCircle, HardDrive, ShieldAlert, ScrollText, BookOpen, Globe } from 'lucide-react';
import { HeaderBar } from './components/HeaderBar';
import { OneEyeStage } from './components/OneEye/OneEyeStage';
import { OneEyeChatConsole } from './components/OneEye/OneEyeChatConsole';
import { VoiceStudioPanel } from './components/VoiceStudio/VoiceStudioPanel';
import { MissionLaunchBay } from './components/TelemetryDeck/MissionLaunchBay';
import { ComputeMatrixPanel } from './components/TelemetryDeck/ComputeMatrixPanel';
import { TelemetryRibbon } from './components/TelemetryDeck/TelemetryRibbon';
import { MemoryGuardrailPanel } from './components/TelemetryDeck/MemoryGuardrailPanel';
import { EngineControlPanel } from './components/Dock/EngineControlPanel';
import { ModelBayPanel } from './components/Dock/ModelBayPanel';
import { LinterEditorPanel } from './components/Dock/LinterEditorPanel';
import { PromptsPanel } from './components/Dock/PromptsPanel';
import { SkillsHarnessPanel } from './components/Dock/SkillsHarnessPanel';
import { WebSearchPanel } from './components/Dock/WebSearchPanel';
import { LegacyCockpitView } from './components/Legacy/LegacyCockpitView';
import { NervCockpitView } from './components/Nerv/NervCockpitView';
import { ToastStack } from './components/ToastStack';
import { CockpitWsClient } from './lib/wsClient';
import { api } from './lib/api';
import { useCockpitStore } from './store/cockpitStore';
import type { MissionPad } from './types/cockpit';

const FALLBACK_MISSIONS: MissionPad[] = [
  {
    id: 'qwen4-64k-edge',
    title: 'SWIFT QWEN4 64K',
    subtitle: 'Lossless NVFP4 · swaps 32 · win 6',
    badge_tg: '77.8 TG',
    badge_pp: '965.8 PP',
    context_label: '64K NVFP4',
    engine_kind: 'polystrata-18',
    profile_id: 'strata-qwen4-xxs-64k-nvfp4',
    lossless: true,
    available: true,
    active: false,
    accent: 'crimson',
  },
  {
    id: 'qwen4-64k-dflash2',
    title: 'SWIFT DFLASH2 122 TG',
    subtitle: 'Q4_0 DFlash2 speculative draft',
    badge_tg: '122.0 TG',
    badge_pp: '960 PP',
    context_label: '64K DRAFT',
    engine_kind: 'polystrata-18',
    profile_id: 'strata-qwen4-xxs-64k-dflash2',
    lossless: true,
    available: true,
    active: false,
    accent: 'crimson',
  },
  {
    id: 'qwen4-512k-paged',
    title: 'SWIFT 512K PAGED',
    subtitle: 'BasinKV sphere+wht_int4 · NIAH pass',
    badge_tg: '65.1 TG',
    badge_pp: '946.8 PP',
    context_label: '512K PAGED',
    engine_kind: 'polystrata-18',
    profile_id: 'strata-qwen4-xxs-512k-paged',
    lossless: true,
    available: true,
    active: false,
    accent: 'violet',
  },
  {
    id: 'cascade3-heretic',
    title: 'CASCADE 3 HERETIC',
    subtitle: 'poly.18 64K · uncensored agentic',
    badge_tg: '41.3 TG',
    badge_pp: '710 PP',
    context_label: '64K HERETIC',
    engine_kind: 'polystrata-18',
    profile_id: 'strata-cascade3-heretic',
    lossless: true,
    available: true,
    active: false,
    accent: 'amber',
  },
  {
    id: 'cybertiel-cuda13',
    title: 'CYBERTIEL CUDA 13',
    subtitle: 'RustingStrata 1.8.9 + NVRTC sm_89',
    badge_tg: '45.0–48.6 TG',
    badge_pp: '870–977 PP',
    context_label: '128K CODING',
    engine_kind: 'rustingstrata-cuda13',
    profile_id: 'strata-cybertiel-35b',
    lossless: true,
    available: true,
    active: false,
    accent: 'emerald',
  },
  {
    id: 'hotswap-all',
    title: 'HOT-SWAP ALL',
    subtitle: 'poly.18 --switch-on-request daemon',
    badge_tg: 'AUTO',
    badge_pp: '600s IDLE',
    context_label: 'MULTI-MODEL',
    engine_kind: 'polystrata-hotswap',
    profile_id: 'strata-qwen4-xxs-64k-nvfp4',
    lossless: true,
    available: true,
    active: false,
    accent: 'cyan',
  },
];

type SystemsSubTab = 'models' | 'linter' | 'prompts' | 'skills' | 'web';

export function App() {
  const theme = useCockpitStore((s) => s.theme);
  const activeView = useCockpitStore((s) => s.activeView);
  const activeTab = useCockpitStore((s) => s.activeTab);
  const wsConnected = useCockpitStore((s) => s.wsConnected);
  const lint = useCockpitStore((s) => s.lint);
  const missions = useCockpitStore((s) => s.missions);
  const modelsCount = useCockpitStore((s) => s.models.length);
  const promptsCount = useCockpitStore((s) => s.prompts.length);
  const skillsCount = useCockpitStore((s) => (s.skills ? s.skills.templates.length + s.skills.vault_files.length : 0));

  const setMissions = useCockpitStore((s) => s.setMissions);
  const ingestSnapshot = useCockpitStore((s) => s.ingestSnapshot);
  const appendLog = useCockpitStore((s) => s.appendLog);
  const setWsConnected = useCockpitStore((s) => s.setWsConnected);
  const setEngines = useCockpitStore((s) => s.setEngines);
  const setProfiles = useCockpitStore((s) => s.setProfiles);
  const setPrompts = useCockpitStore((s) => s.setPrompts);
  const setSelectedProfileId = useCockpitStore((s) => s.setSelectedProfileId);
  const setModelsPayload = useCockpitStore((s) => s.setModelsPayload);
  const setExpertHeat = useCockpitStore((s) => s.setExpertHeat);
  const setLint = useCockpitStore((s) => s.setLint);
  const setSkills = useCockpitStore((s) => s.setSkills);
  const setVoiceStatus = useCockpitStore((s) => s.setVoiceStatus);
  const setVoiceLists = useCockpitStore((s) => s.setVoiceLists);
  const setActiveTab = useCockpitStore((s) => s.setActiveTab);
  const setActiveView = useCockpitStore((s) => s.setActiveView);

  const [systemsTab, setSystemsTab] = useState<SystemsSubTab>('models');

  useEffect(() => {
    if (activeTab === 'models' || activeTab === 'linter' || activeTab === 'prompts' || activeTab === 'skills' || activeTab === 'web') {
      setSystemsTab(activeTab);
    }
  }, [activeTab]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    const onPop = () => {
      const p = window.location.pathname.toLowerCase();
      if (p === '/nerv' || p.startsWith('/nerv/')) setActiveView('nerv');
      else if (p === '/legacy' || p.startsWith('/legacy/')) setActiveView('legacy');
      else setActiveView('one-eye');
    };
    window.addEventListener('popstate', onPop);
    const onNativeView = (ev: Event) => {
      const next = (ev as CustomEvent<string>).detail;
      if (next === 'one-eye' || next === 'voice' || next === 'launch' || next === 'systems' || next === 'nerv' || next === 'legacy') {
        setActiveView(next);
      }
    };
    window.addEventListener('oneeye:open-view', onNativeView);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('oneeye:open-view', onNativeView);
    };
  }, [setActiveView]);

  const refreshMissions = useCallback(async () => {
    try {
      const res = await api.missions();
      if (Array.isArray(res?.missions) && res.missions.length > 0) {
        setMissions(res.missions);
      }
    } catch {
      // keep fallback until backend replies
    }
  }, [setMissions]);

  useEffect(() => {
    let alive = true;

    const hydrate = async () => {
      try {
        const snap = await api.snapshot();
        if (alive) ingestSnapshot(snap);
      } catch {
        // WS reconnect covers offline startup
      }

      const [engRes, profRes, modRes, heatRes, skillRes, misRes, voiceStRes, voiceListRes, promptsRes] = await Promise.allSettled([
        api.engines(),
        api.profiles(),
        api.models(),
        api.expertHeat(),
        api.skills(),
        api.missions(),
        api.voiceStatus(),
        api.voiceVoices(),
        api.prompts(),
      ]);
      if (!alive) return;

      if (engRes.status === 'fulfilled') setEngines(engRes.value.engines);
      if (misRes.status === 'fulfilled' && Array.isArray(misRes.value.missions) && misRes.value.missions.length > 0) {
        setMissions(misRes.value.missions);
      }
      if (profRes.status === 'fulfilled') {
        setProfiles(profRes.value.profiles);
        const def =
          profRes.value.profiles.find((p) => p.is_default) ??
          profRes.value.profiles.find((p) => p.id.includes('64k-nvfp4')) ??
          profRes.value.profiles[0];
        if (def && !useCockpitStore.getState().selectedProfileId) {
          setSelectedProfileId(def.id);
          api
            .lint({
              engine_kind: useCockpitStore.getState().selectedEngineKind,
              profile_id: def.id,
              profile_config: def.config,
            })
            .then((l) => {
              if (alive) setLint(l);
            })
            .catch(() => {});
        }
      }
      if (modRes.status === 'fulfilled') {
        setModelsPayload(
          modRes.value.models,
          modRes.value.mmprojs,
          modRes.value.scan_ms,
          modRes.value.scanned_dirs,
        );
      }
      if (heatRes.status === 'fulfilled') setExpertHeat(heatRes.value);
      if (skillRes.status === 'fulfilled') setSkills(skillRes.value);
      if (voiceStRes.status === 'fulfilled') setVoiceStatus(voiceStRes.value);
      if (voiceListRes.status === 'fulfilled') {
        setVoiceLists(voiceListRes.value.kokoro_voices ?? [], voiceListRes.value.custom_voices ?? []);
      }
      if (promptsRes.status === 'fulfilled' && Array.isArray(promptsRes.value.prompts)) {
        setPrompts(promptsRes.value.prompts);
      }
    };

    void hydrate();

    const ws = new CockpitWsClient(
      (snap) => {
        if (alive) ingestSnapshot(snap);
      },
      (entry) => {
        if (alive) appendLog(entry);
      },
      (connected) => {
        if (alive) setWsConnected(connected);
      },
    );
    ws.connect();

    return () => {
      alive = false;
      ws.dispose();
    };
  }, [
    ingestSnapshot,
    appendLog,
    setWsConnected,
    setEngines,
    setProfiles,
    setPrompts,
    setSelectedProfileId,
    setModelsPayload,
    setExpertHeat,
    setLint,
    setSkills,
    setMissions,
    setVoiceStatus,
    setVoiceLists,
  ]);

  const effectiveMissions = missions.length > 0 ? missions : FALLBACK_MISSIONS;
  const errCount = lint?.error_count ?? 0;
  const warnCount = lint?.warn_count ?? 0;

  const isNerv = activeView === 'nerv';

  return (
    <div
      className="min-h-screen flex flex-col"
      style={{ backgroundColor: isNerv ? '#000000' : 'var(--bg-chassis)', color: 'var(--ink-primary)' }}
    >
      {!isNerv && <HeaderBar />}

      {isNerv && (
        <NervCockpitView missions={effectiveMissions} onLaunched={() => void refreshMissions()} />
      )}

      <main className={isNerv ? 'hidden' : 'flex-1 w-full max-w-[1680px] mx-auto px-4 py-4 space-y-4'}>
        {/* VIEW 1: ONE-EYE (Always mounted so chat, web research, and Pi tasks survive tab switches) */}
        <div
          className={
            activeView === 'one-eye'
              ? 'dock-reveal grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch lg:h-[calc(100vh-124px)] lg:min-h-[620px]'
              : 'hidden'
          }
          aria-hidden={activeView !== 'one-eye'}
        >
          <div className="lg:col-span-7 min-w-0 min-h-0 flex flex-col">
            <OneEyeStage missions={effectiveMissions} active={activeView === 'one-eye'} />
          </div>
          <div className="lg:col-span-5 min-w-0 min-h-0 flex flex-col">
            <OneEyeChatConsole />
          </div>
        </div>

        {/* VIEW 2: VOICE STUDIO */}
        {activeView === 'voice' && (
          <div className="dock-reveal">
            <VoiceStudioPanel />
          </div>
        )}

        {/* VIEW 3: LAUNCH BAY */}
        {activeView === 'launch' && (
          <div className="dock-reveal space-y-4">
            <MissionLaunchBay missions={effectiveMissions} onLaunched={() => void refreshMissions()} />

            <section className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-stretch">
              <div className="lg:col-span-4 min-w-0 flex flex-col">
                <ComputeMatrixPanel />
              </div>
              <div className="lg:col-span-8 min-w-0 flex flex-col">
                <TelemetryRibbon />
              </div>
            </section>

            <section className="grid grid-cols-1 xl:grid-cols-12 gap-3.5 items-stretch">
              <div className="xl:col-span-4 min-w-0 flex flex-col">
                <MemoryGuardrailPanel />
              </div>
              <div className="xl:col-span-8 min-w-0 surface-panel rounded-[6px] p-4">
                <EngineControlPanel />
              </div>
            </section>
          </div>
        )}

        {/* VIEW 4: SYSTEMS */}
        {activeView === 'systems' && (
          <div className="dock-reveal surface-panel rounded-[6px] overflow-hidden">
            <div
              className="grid grid-cols-2 sm:grid-cols-5 border-b"
              style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-well)' }}
              role="tablist"
            >
              {(
                [
                  { id: 'models', label: 'Cartridge Bay', meta: modelsCount > 0 ? `${modelsCount}` : null, icon: HardDrive },
                  {
                    id: 'linter',
                    label: 'Linter & JSON',
                    meta: errCount > 0 ? `${errCount}E` : warnCount > 0 ? `${warnCount}W` : 'OK',
                    icon: ShieldAlert,
                  },
                  { id: 'prompts', label: 'System Prompts', meta: promptsCount > 0 ? `${promptsCount}` : '4', icon: ScrollText },
                  { id: 'skills', label: 'Skills & Sync', meta: skillsCount > 0 ? `${skillsCount}` : null, icon: BookOpen },
                  { id: 'web', label: 'Web Search', meta: null, icon: Globe },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                const open = systemsTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={open}
                    onClick={() => setSystemsTab(t.id)}
                    className="relative px-3.5 py-2.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer border-r last:border-r-0"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: open ? 'var(--bg-surface)' : 'transparent',
                    }}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: open ? 'var(--signal-accent)' : 'var(--ink-muted)' }} />
                      <span
                        className="font-display font-bold text-[11.5px] uppercase tracking-wide truncate"
                        style={{ color: open ? 'var(--ink-primary)' : 'var(--ink-secondary)' }}
                      >
                        {t.label}
                      </span>
                    </span>
                    {t.meta && (
                      <span className="font-mono-tech tnum text-[10px] px-1.5 py-0.5 rounded-[3px]" style={{ backgroundColor: 'var(--bg-elevated)', color: t.id === 'linter' && errCount > 0 ? 'var(--signal-err)' : t.id === 'linter' && warnCount > 0 ? 'var(--signal-warn)' : 'var(--ink-muted)' }}>
                        {t.meta}
                      </span>
                    )}
                    {open && (
                      <span className="absolute bottom-0 inset-x-0 h-[2px]" style={{ backgroundColor: 'var(--signal-accent)' }} />
                    )}
                  </button>
                );
              })}
            </div>

            <div key={systemsTab} className="dock-reveal p-4 min-h-[420px]">
              {systemsTab === 'models' && <ModelBayPanel />}
              {systemsTab === 'linter' && <LinterEditorPanel />}
              {systemsTab === 'prompts' && <PromptsPanel />}
              {systemsTab === 'skills' && <SkillsHarnessPanel />}
              {systemsTab === 'web' && <WebSearchPanel />}
            </div>
          </div>
        )}
        {/* VIEW 5: PRESERVED PRE-ONE-EYE CLASSIC FIELD COCKPIT (/legacy) */}
        {activeView === 'legacy' && (
          <div className="dock-reveal">
            <LegacyCockpitView
              missions={effectiveMissions}
              onLaunched={() => void refreshMissions()}
              onReturnToOneEye={() => setActiveView('one-eye')}
            />
          </div>
        )}
      </main>

      <footer
        className={isNerv ? 'hidden' : 'border-t mt-2'}
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="max-w-[1680px] mx-auto px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-tech">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: wsConnected ? 'var(--signal-ok)' : 'var(--signal-err)' }} />
              <span style={{ color: 'var(--ink-secondary)' }}>
                {wsConnected ? '127.0.0.1:8787' : 'reconnecting…'}
              </span>
            </span>
            <button
              type="button"
              onClick={() => setActiveTab('linter')}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[3px] cursor-pointer"
              style={{
                backgroundColor: errCount > 0 ? 'var(--signal-err-dim)' : warnCount > 0 ? 'var(--signal-warn-dim)' : 'var(--signal-ok-dim)',
                color: errCount > 0 ? 'var(--signal-err)' : warnCount > 0 ? 'var(--signal-warn)' : 'var(--signal-ok)',
              }}
            >
              {errCount > 0 ? <AlertCircle className="w-3 h-3" /> : warnCount > 0 ? <AlertTriangle className="w-3 h-3" /> : <ShieldCheck className="w-3 h-3" />}
              <span>{errCount > 0 ? `${errCount} ERR` : warnCount > 0 ? `${warnCount} WARN` : 'LINT OK'}</span>
            </button>
          </div>
          <span style={{ color: 'var(--ink-muted)' }}>
            ONE-EYE · Three.js GLSL · 0-VRAM Kokoro &amp; Whisper · RTX 4060 8G
          </span>
        </div>
      </footer>

      <ToastStack />
    </div>
  );
}
