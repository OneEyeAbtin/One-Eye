import { ArrowLeft } from 'lucide-react';
import { ObsidianArcReactor } from '../TelemetryDeck/ObsidianArcReactor';
import { ActiveRigRail } from '../TelemetryDeck/ActiveRigRail';
import { MissionLaunchBay } from '../TelemetryDeck/MissionLaunchBay';
import { ComputeMatrixPanel } from '../TelemetryDeck/ComputeMatrixPanel';
import { TelemetryRibbon } from '../TelemetryDeck/TelemetryRibbon';
import { CommandDock } from '../CommandDock';
import type { MissionPad } from '../../types/cockpit';

/**
 * Preserved Pre-ONE-EYE Obsidian Field Cockpit (classic Sprint 6/7 React UI).
 * Accessible at `/legacy` AND via the Header "Legacy Cockpit" toggle button.
 */
export function LegacyCockpitView({
  missions,
  onLaunched,
  onReturnToOneEye,
}: {
  missions: MissionPad[];
  onLaunched: () => void;
  onReturnToOneEye: () => void;
}) {
  return (
    <div className="space-y-4">
      <div
        className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div>
          <h1 className="font-display font-bold text-[14px] tracking-[0.1em] uppercase" style={{ color: 'var(--ink-primary)' }}>
            Obsidian Reactor — Classic Field Cockpit
          </h1>
          <div className="font-mono-tech text-[10px]" style={{ color: 'var(--ink-muted)' }}>
            Preserved pre-ONE-EYE multi-panel hardware deck
          </div>
        </div>
        <button
          type="button"
          onClick={onReturnToOneEye}
          className="cockpit-btn cockpit-btn-primary py-1.5 px-3 text-[11px]"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Return to ONE-EYE</span>
        </button>
      </div>

      {/* HERO: Classic Obsidian Arc Reactor + Active Rig Ignition Rail */}
      <section
        aria-label="Obsidian Arc Reactor Hero and Rig Ignition"
        className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-stretch"
      >
        <div className="lg:col-span-8 min-w-0">
          <ObsidianArcReactor />
        </div>
        <div className="lg:col-span-4 min-w-0">
          <ActiveRigRail missions={missions} />
        </div>
      </section>

      {/* 3x2 MISSION LAUNCH BAY */}
      <MissionLaunchBay missions={missions} onLaunched={onLaunched} />

      {/* LIVE CORE MATRIX + SYNCHRONIZED uPLOT TELEMETRY RIBBONS */}
      <section
        aria-label="Core Matrix and Real-Time Telemetry Ribbons"
        className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-stretch"
      >
        <div className="lg:col-span-4 min-w-0 flex flex-col">
          <ComputeMatrixPanel />
        </div>
        <div className="lg:col-span-8 min-w-0 flex flex-col">
          <TelemetryRibbon />
        </div>
      </section>

      {/* OPEN WORKSPACE DOCK */}
      <CommandDock />
    </div>
  );
}
