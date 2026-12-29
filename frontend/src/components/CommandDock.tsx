import {
  Cpu,
  HardDrive,
  ShieldAlert,
  BookOpen,
  Zap,
  Globe,
} from 'lucide-react';
import { useCockpitStore } from '../store/cockpitStore';
import type { DockTab } from '../types/cockpit';
import { EngineControlPanel } from './Dock/EngineControlPanel';
import { ModelBayPanel } from './Dock/ModelBayPanel';
import { LinterEditorPanel } from './Dock/LinterEditorPanel';
import { SkillsHarnessPanel } from './Dock/SkillsHarnessPanel';
import { QuickBenchPanel } from './Dock/QuickBenchPanel';
import { WebSearchPanel } from './Dock/WebSearchPanel';

const TABS: Array<{
  id: DockTab;
  label: string;
  desc: string;
  icon: typeof Cpu;
}> = [
  { id: 'engine', label: 'Console & Engine', desc: 'Flags, logs, swap', icon: Cpu },
  { id: 'models', label: 'Cartridge Bay', desc: 'GGUF & mmproj', icon: HardDrive },
  { id: 'linter', label: 'Linter & JSON', desc: 'UTF-8 config', icon: ShieldAlert },
  { id: 'skills', label: 'Skills & Sync', desc: 'Vault & Pi CLI', icon: BookOpen },
  { id: 'bench', label: 'Chat & 2-Shot', desc: 'SSE & web search', icon: Zap },
  { id: 'web', label: 'Web Search', desc: 'Live index & reader', icon: Globe },
];

/**
 * Full-width open industrial workspace tabs (zero rainbow styling, crisp hairline grid).
 */
export function CommandDock() {
  const activeTab = useCockpitStore((s) => s.activeTab);
  const setActiveTab = useCockpitStore((s) => s.setActiveTab);
  const modelsCount = useCockpitStore((s) => s.models.length);
  const lint = useCockpitStore((s) => s.lint);
  const logCount = useCockpitStore((s) => s.logs.length);
  const skillsCount = useCockpitStore((s) =>
    s.skills ? s.skills.templates.length + s.skills.vault_files.length : 0,
  );

  const badgeFor = (id: DockTab): { text: string; tone?: 'err' | 'warn' | 'ok' } | null => {
    if (id === 'engine' && logCount > 0) return { text: `${logCount}` };
    if (id === 'models' && modelsCount > 0) return { text: `${modelsCount}` };
    if (id === 'linter' && lint) {
      if (lint.error_count > 0) return { text: `${lint.error_count}E`, tone: 'err' };
      if (lint.warn_count > 0) return { text: `${lint.warn_count}W`, tone: 'warn' };
      return { text: 'OK', tone: 'ok' };
    }
    if (id === 'skills' && skillsCount > 0) return { text: `${skillsCount}` };
    return null;
  };

  return (
    <section aria-label="Cockpit Workspace Modules" className="surface-panel overflow-hidden">
      <div
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border-b"
        style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-well)' }}
        role="tablist"
      >
        {TABS.map((t) => {
          const Icon = t.icon;
          const isOpen = activeTab === t.id;
          const badge = badgeFor(t.id);
          const badgeColor =
            badge?.tone === 'err'
              ? 'var(--signal-err)'
              : badge?.tone === 'warn'
                ? 'var(--signal-warn)'
                : badge?.tone === 'ok'
                  ? 'var(--signal-ok)'
                  : 'var(--ink-muted)';
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={isOpen}
              onClick={() => setActiveTab(t.id)}
              className="px-3 py-2.5 text-left transition-colors cursor-pointer flex items-center justify-between gap-2 min-w-0 relative border-r last:border-r-0"
              style={{
                backgroundColor: isOpen ? 'var(--bg-surface)' : 'transparent',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <Icon
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: isOpen ? 'var(--signal-accent)' : 'var(--ink-muted)' }}
                />
                <div className="min-w-0">
                  <div
                    className="font-display font-bold text-[11.5px] tracking-wide truncate uppercase"
                    style={{ color: isOpen ? 'var(--ink-primary)' : 'var(--ink-secondary)' }}
                  >
                    {t.label}
                  </div>
                  <div className="text-[9.5px] font-mono-tech truncate hidden sm:block" style={{ color: 'var(--ink-muted)' }}>
                    {t.desc}
                  </div>
                </div>
              </div>
              {badge && (
                <span
                  className="text-[9.5px] font-mono-tech tnum px-1 py-0.5 shrink-0"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: badgeColor }}
                >
                  {badge.text}
                </span>
              )}
              {isOpen && (
                <span
                  className="absolute bottom-0 inset-x-0 h-[2px]"
                  style={{ backgroundColor: 'var(--signal-accent)' }}
                />
              )}
            </button>
          );
        })}
      </div>

      <div key={activeTab} className="dock-reveal p-4 min-h-[380px]">
        {activeTab === 'engine' && <EngineControlPanel />}
        {activeTab === 'models' && <ModelBayPanel />}
        {activeTab === 'linter' && <LinterEditorPanel />}
        {activeTab === 'skills' && <SkillsHarnessPanel />}
        {activeTab === 'bench' && <QuickBenchPanel />}
        {activeTab === 'web' && <WebSearchPanel />}
      </div>
    </section>
  );
}
