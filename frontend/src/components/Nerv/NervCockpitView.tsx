import { useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Countdown,
  EmergencyBanner,
  HexField,
  LevelBars,
  NervShell,
  PatternSpectrum,
  PlugDepthGauge,
  SegmentedControl,
  StatTile,
  SystemMap,
  Waveform,
  type BloodTypePattern,
  type NervTheme,
  type TriadNode,
  type TriadVoteState,
} from '@mdrbx/nerv-ui';
import { telemetryRingBuffer, useCockpitStore } from '../../store/cockpitStore';
import { api } from '../../lib/api';
import { fmtNum } from '../../lib/format';
import { audioLevel } from '../../lib/audioEngine';
import { OneEyeChatConsole } from '../OneEye/OneEyeChatConsole';
import type { MissionPad } from '../../types/cockpit';
import '../../styles/nerv.css';

const THEME_OPTIONS = [
  { value: 'original', label: '1995' },
  { value: 'wille', label: 'WILLE' },
  { value: 'modern', label: 'MOD' },
  { value: 'mono', label: 'MONO' },
  { value: 'blueprint', label: 'BLUE' },
];

export function NervCockpitView({
  missions,
  onLaunched,
}: {
  missions: MissionPad[];
  onLaunched: () => void;
}) {
  const [nervTheme, setNervTheme] = useState<NervTheme>(() => {
    try {
      const saved = localStorage.getItem('oneeye.nervTheme.v1');
      if (saved === 'original' || saved === 'wille' || saved === 'modern' || saved === 'mono' || saved === 'blueprint') {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'original';
  });

  const snapshot = useCockpitStore((s) => s.snapshot);
  const wsConnected = useCockpitStore((s) => s.wsConnected);
  const setActiveView = useCockpitStore((s) => s.setActiveView);
  const selectedMissionId = useCockpitStore((s) => s.selectedMissionId);
  const setSelectedMissionId = useCockpitStore((s) => s.setSelectedMissionId);
  const contextOverride = useCockpitStore((s) => s.contextOverride);
  const setContextOverride = useCockpitStore((s) => s.setContextOverride);
  const visionEnabled = useCockpitStore((s) => s.visionEnabled);
  const setVisionEnabled = useCockpitStore((s) => s.setVisionEnabled);
  const selectedVoice = useCockpitStore((s) => s.selectedVoice);
  const voiceEngine = useCockpitStore((s) => s.voiceEngine);
  const sttModel = useCockpitStore((s) => s.sttModel);
  const busyAction = useCockpitStore((s) => s.busyAction);
  const setBusyAction = useCockpitStore((s) => s.setBusyAction);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const gpu = snapshot?.gpu;
  const host = snapshot?.host;
  const eng = snapshot?.engine;
  const engState = eng?.state ?? 'stopped';
  const isRunning = engState === 'ready' || engState === 'streaming' || engState === 'loading' || engState === 'external';
  const isGenerating = engState === 'streaming' || Boolean(eng?.is_generating);

  const vramTotal = gpu?.vram_phys_total_mib ?? 8188;
  const vramUsed = gpu?.vram_phys_used_mib ?? 0;
  const dxgiBudget = gpu?.dxgi_budget_mib ?? 0;
  const vramPct = vramTotal > 0 ? Math.min(100, (vramUsed / vramTotal) * 100) : 0;
  const dxgiRatio = dxgiBudget > 0 ? vramUsed / dxgiBudget : vramPct / 100;
  const ramPct = host && host.ram_total_gb > 0 ? (host.ram_used_gb / host.ram_total_gb) * 100 : 0;

  const isEmergency = engState === 'error' || (gpu?.temp_c ?? 0) >= 92 || ramPct >= 92;
  const isCaution = !isEmergency && (dxgiRatio >= 0.94 || (gpu?.temp_c ?? 0) >= 84 || ramPct >= 80);

  // Real MAGI-01 Triad votes strictly driven by live GPU / Host / Engine telemetry
  const triadNodes: TriadNode[] = useMemo(() => {
    const melchiorState: TriadVoteState = !gpu?.available
      ? 'standby'
      : (gpu.temp_c ?? 0) >= 92
        ? 'breached'
        : dxgiRatio >= 0.96 || (gpu.temp_c ?? 0) >= 84
          ? 'rejected'
          : 'accepted';

    const balthasarState: TriadVoteState = !host
      ? 'standby'
      : ramPct >= 92
        ? 'breached'
        : ramPct >= 82
          ? 'rejected'
          : 'accepted';

    const casperState: TriadVoteState =
      engState === 'error'
        ? 'breached'
        : isGenerating || engState === 'loading'
          ? 'computing'
          : engState === 'ready' || engState === 'external'
            ? 'accepted'
            : 'standby';

    return [
      { id: 'balthasar', name: 'BALTHASAR-2', role: `CPU ${host ? `${fmtNum(host.p_core_avg_pct, 0)}%P` : '—'} · RAM ${fmtNum(ramPct, 0)}%`, state: balthasarState },
      { id: 'melchior', name: 'MELCHIOR-1', role: `GPU ${(vramUsed / 1024).toFixed(2)}G · ${gpu?.temp_c ?? '—'}°C`, state: melchiorState },
      { id: 'casper', name: 'CASPER-3', role: isGenerating && eng?.live_tg_tps ? `${fmtNum(eng.live_tg_tps, 1)} T/S` : engState.toUpperCase(), state: casperState },
    ];
  }, [gpu?.available, gpu?.temp_c, dxgiRatio, host, ramPct, vramUsed, engState, isGenerating, eng?.live_tg_tps]);

  // Real sparkline histories pulled directly from telemetryRingBuffer
  const rb = telemetryRingBuffer;
  const tgSpark = rb.tgTps.slice(-24).map((v) => v ?? 0);
  const vramSpark = rb.vramUsedMib.slice(-24).map((v) => (v ?? 0) / 1024);
  const gpuUtilSpark = rb.gpuUtilPct.slice(-24).map((v) => v ?? 0);
  const ramSeries = rb.pCoreAvg.slice(-24).map((v) => v ?? 0);

  // Plug depth mapped directly to real DXGI/VRAM saturation (+20 idle -> -180 cliff)
  const plugDepth = Math.round((20 - Math.max(0, Math.min(1, dxgiRatio)) * 185) * 10) / 10;
  const bloodPattern: BloodTypePattern = isEmergency
    ? 'red'
    : isGenerating
      ? 'blue'
      : engState === 'loading' || isCaution
        ? 'orange'
        : 'green';

  const waveAmp = isGenerating
    ? Math.min(1.08, 0.72 + (eng?.live_tg_tps ?? 40) / 180)
    : audioLevel.activeMode !== 'idle'
      ? Math.min(1.05, 0.58 + Math.max(audioLevel.speakingLevel, audioLevel.listeningLevel) * 0.6)
      : 0.45 + Math.min(0.35, (gpu?.util_gpu_pct ?? 0) / 300);

  const pCoreChannels = (host?.p_cores ?? [0, 0, 0, 0, 0, 0, 0, 0]).slice(0, 8).map((val, idx) => ({
    id: `p${idx}`,
    label: `P${idx}`,
    value: Math.round(val),
    tone: (val >= 90 ? 'alert' : val >= 72 ? 'warning' : 'nominal') as 'alert' | 'warning' | 'nominal',
  }));

  const activeMission =
    missions.find((m) => m.id === selectedMissionId) ??
    missions.find((m) => m.id === 'qwen4-64k-dflash2') ??
    missions[0] ??
    null;

  const handleThemeChange = (next: string) => {
    const t = next as NervTheme;
    setNervTheme(t);
    try {
      localStorage.setItem('oneeye.nervTheme.v1', t);
    } catch {
      // ignore
    }
  };

  const handleLaunch = async (missionId?: string) => {
    const id = missionId ?? activeMission?.id;
    if (!id) return;
    setSelectedMissionId(id);
    setBusyAction(`nerv-${id}`);
    try {
      const res = await api.launchMission(id, {
        vision: visionEnabled,
        context_size: contextOverride ?? undefined,
      });
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? `Launched ${id}`);
      onLaunched();
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : `Launch failed: ${id}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleStop = async () => {
    setBusyAction('nerv-stop');
    try {
      const res = await api.engineStop();
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'Engine stopped');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Stop failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenPi = async () => {
    try {
      const res = await api.piOpenTerminal({
        cwd: useCockpitStore.getState().piCwd,
        model_id: eng?.model_id ?? undefined,
      });
      pushToast(res.ok ? 'ok' : 'warn', res.message ?? 'Pi terminal launched');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Pi launch failed');
    }
  };

  return (
    <NervShell
      theme={nervTheme}
      onThemeChange={handleThemeChange}
      density="compact"
      grid
      scanlines
      className="nerv-route-root"
    >
      {/* Top NERV Command Bar */}
      <header className="nerv-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <div style={{ lineHeight: 1.05 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span
                className="nerv-type-title"
                style={{ fontSize: '1.15rem', letterSpacing: '0.16em', color: 'var(--nerv-accent)' }}
              >
                NERV // MAGI-01
              </span>
              <Badge variant="solid" tone={isEmergency ? 'alert' : isCaution ? 'warning' : isGenerating ? 'info' : isRunning ? 'nominal' : 'neutral'}>
                {isEmergency ? 'EMERGENCY' : isCaution ? 'CAUTION' : isGenerating ? 'SYNCING' : isRunning ? 'NORMAL' : 'STANDBY'}
              </Badge>
              <span className="nerv-type-jp" style={{ fontSize: '0.75rem', color: 'var(--nerv-ink-muted)' }}>
                特務機関 · 同期制御
              </span>
            </div>
            <div className="nerv-type-mono" style={{ fontSize: '0.62rem', color: 'var(--nerv-ink-muted)', marginTop: '0.18rem' }}>
              {wsConnected ? 'LINK ONLINE · 127.0.0.1:8787' : 'LINK RECONNECTING'} · {gpu?.name ?? 'RTX 4060'} · {voiceEngine.toUpperCase()} / {sttModel.toUpperCase()}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <SegmentedControl
            options={THEME_OPTIONS}
            value={nervTheme}
            onValueChange={handleThemeChange}
            aria-label="NERV Theme"
          />
          <Button size="sm" variant="outline" onClick={() => setActiveView('voice')}>
            Voice
          </Button>
          <Button size="sm" variant="outline" onClick={() => setActiveView('launch')}>
            Launch Bay
          </Button>
          <Button size="sm" variant="outline" onClick={() => setActiveView('systems')}>
            Systems
          </Button>
          <Button size="sm" variant="nominal" onClick={() => setActiveView('one-eye')}>
            ← ONE-EYE
          </Button>
        </div>
      </header>

      {/* Real Hardware Fault / Pressure Emergency Banner */}
      {(isEmergency || isCaution) && (
        <div style={{ padding: '0.65rem 1rem 0' }}>
          <EmergencyBanner
            tone={isEmergency ? 'alert' : 'warning'}
            code={isEmergency ? 'CODE: RED' : 'CODE: AMBER'}
            title={isEmergency ? 'MAGI CRITICAL THRESHOLD' : 'RESOURCE HEADROOM CAUTION'}
            subtitle={
              engState === 'error'
                ? eng?.last_error ?? 'Engine reported fault state.'
                : `VRAM ${(vramUsed / 1024).toFixed(2)}G / DXGI ${(dxgiBudget / 1024).toFixed(2)}G · GPU ${gpu?.temp_c ?? '—'}°C · RAM ${fmtNum(ramPct, 0)}%`
            }
          />
        </div>
      )}

      {/* Main Authentic NERV / MAGI Dashboard Grid */}
      <main className="nerv-main-grid">
        {/* LEFT COLUMN: Real @mdrbx/nerv-ui Canon Instruments */}
        <div className="nerv-col">
          {/* Row 1: 4 Real StatTiles with live telemetryRingBuffer sparklines */}
          <div className="nerv-stats-row">
            <StatTile
              label="DECODE RATE"
              jpLabel="出力"
              value={
                eng?.live_tg_tps != null
                  ? fmtNum(eng.live_tg_tps, 1)
                  : eng?.last_tg_tps != null
                    ? fmtNum(eng.last_tg_tps, 1)
                    : '0.0'
              }
              unit="T/S"
              tone={isGenerating ? 'info' : isRunning ? 'nominal' : 'neutral'}
              caption={eng?.pp_tps != null ? `PP ${fmtNum(eng.pp_tps, 0)} T/S` : engState.toUpperCase()}
              sparkline={tgSpark}
            />
            <StatTile
              label="VRAM / DXGI"
              jpLabel="記憶"
              value={(vramUsed / 1024).toFixed(2)}
              unit="GiB"
              tone={dxgiRatio >= 0.96 ? 'warning' : 'accent'}
              caption={`DXGI ${(dxgiBudget / 1024).toFixed(2)}G · ${gpu?.temp_c ?? '—'}°C`}
              sparkline={vramSpark}
            />
            <StatTile
              label="GPU LOAD"
              jpLabel="負荷"
              value={gpu?.util_gpu_pct != null ? fmtNum(gpu.util_gpu_pct, 0) : '—'}
              unit="%"
              tone={(gpu?.temp_c ?? 0) >= 88 ? 'alert' : 'nominal'}
              caption={`${gpu?.power_w != null ? fmtNum(gpu.power_w, 0) : '—'}W · PCIe ${gpu?.pcie_rx_mbs != null ? fmtNum(gpu.pcie_rx_mbs, 0) : '—'}M`}
              sparkline={gpuUtilSpark}
            />
            <StatTile
              label="DDR5 HOST"
              jpLabel="主記"
              value={host ? fmtNum(host.ram_used_gb, 1) : '—'}
              unit="GiB"
              tone={ramPct >= 90 ? 'alert' : ramPct >= 78 ? 'warning' : 'nominal'}
              caption={`P ${host ? fmtNum(host.p_core_avg_pct, 0) : '—'}% · E ${host ? fmtNum(host.e_core_avg_pct, 0) : '—'}%`}
              sparkline={ramSeries}
            />
          </div>

          {/* Row 2: Canon MAGI-01 Interlocking Triad (SystemMap) + Blood-Type PatternSpectrum */}
          <div className="nerv-pair">
            <SystemMap
              title="MAGI-01 TRIAD CONSENSUS"
              jpLabel="三層決議"
              code={isEmergency ? 'ALERT // 601' : isGenerating ? 'SYNC // LIVE' : 'CODE: 601 // AAA'}
              mode="triad"
              triadNodes={triadNodes}
              interactive={false}
            />
            <PatternSpectrum
              title="MODEL SIGNATURE"
              jpLabel="血型解析"
              pattern={bloodPattern}
              designation={eng?.model_id ?? activeMission?.title ?? 'STANDBY'}
              matchPct={eng?.vram_expert_hit_pct != null ? Math.round(eng.vram_expert_hit_pct) : isRunning ? 96 : 0}
              cameraPlaque
              height={322}
              animated={isRunning || isGenerating}
            />
          </div>

          {/* Row 3: Canon 3D Multi-Strand Waveform Sync Ribbon */}
          <Waveform
            title="NEURAL SYNC HARMONICS // TOK/S & AUDIO FFT"
            jpLabel="同期率"
            frequencyA={isGenerating ? 1.55 : 1.15}
            amplitudeA={waveAmp}
            amplitudeB={Math.max(0.45, Math.min(1.02, waveAmp * 0.88))}
            phaseOffsetDeg={isGenerating ? 26 : 16}
            speed={isGenerating ? 1.55 : 0.7}
            height={176}
            showHeader
            showAxis
            showEllipses
            interactive
          />

          {/* Row 4: Canon A.T. Field HexField + PlugDepthGauge (VRAM vs DXGI cliff) */}
          <div className="nerv-pair">
            <HexField
              mode={isEmergency ? 'breaching' : isGenerating ? 'neutralizing' : 'holding'}
              height={224}
              interactive
              showFrame
              showHud
              unitLabel="RTX-4060"
              statusLabel={isEmergency ? 'CLIFF BREACH' : isGenerating ? 'FIELD ACTIVE' : 'A.T. FIELD NOMINAL'}
              subStatusLabel={`${(vramUsed / 1024).toFixed(2)}G / ${(vramTotal / 1024).toFixed(1)}G`}
              strength={Math.max(0, Math.min(100, Math.round((1 - Math.max(0, dxgiRatio - 0.5) * 0.8) * 100)))}
            />
            <PlugDepthGauge
              title="VRAM / DXGI DEPTH"
              jpLabel="深度計測"
              depth={plugDepth}
              dangerLine={-120}
              lclPurity={Math.max(0, Math.min(100, Math.round((100 - ramPct * 0.3) * 10) / 10))}
              bpm={isGenerating ? Math.round(72 + (eng?.live_tg_tps ?? 30) * 0.7) : isRunning ? 68 : 0}
              height={224}
              animated={isRunning || isGenerating}
            />
          </div>

          {/* Row 5: P-Core LevelBars + 7-Segment Active Countdown */}
          <div className="nerv-pair">
            <LevelBars
              title="i9-14900HX P-CORE LOAD (P0–P7)"
              channels={pCoreChannels}
              threshold={88}
              alertWhen="above"
              height={124}
              segments={12}
              unit="%"
            />
            <Countdown
              initialSeconds={600}
              label="IDLE UNLOAD / HOT-SWAP TIMER"
              jpLabel="活動限界まで"
              powerSource={isRunning ? 'external' : 'internal'}
              tempo={isGenerating ? 'racing' : isRunning ? 'normal' : 'stop'}
              digitHeight={40}
              showControls
            />
          </div>

          {/* Row 6: Compact Tactical Mission Launch Deck */}
          <Card title="TACTICAL LAUNCH DECK // PROFILES" variant="chassis">
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.65rem' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.4rem' }}>
                <select
                  aria-label="NERV context window override"
                  value={contextOverride ?? ''}
                  onChange={(e) => setContextOverride(e.target.value ? Number(e.target.value) : null)}
                  className="nerv-select-ctrl"
                >
                  <option value="">CTX: AUTO</option>
                  <option value="16384">CTX: 16K</option>
                  <option value="32768">CTX: 32K</option>
                  <option value="65536">CTX: 64K</option>
                  <option value="131072">CTX: 128K</option>
                  <option value="262144">CTX: 256K</option>
                  <option value="524288">CTX: 512K</option>
                </select>
                <Button
                  size="sm"
                  variant={visionEnabled ? 'nominal' : 'outline'}
                  onClick={() => setVisionEnabled(!visionEnabled)}
                >
                  VIS {visionEnabled ? 'ON' : 'OFF'}
                </Button>
                <Button size="sm" variant="outline" onClick={() => void handleOpenPi()}>
                  Open Pi
                </Button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                {isRunning ? (
                  <Button size="sm" variant="danger" disabled={busyAction !== null} onClick={() => void handleStop()}>
                    Abort Engine
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busyAction !== null || !activeMission?.available}
                    onClick={() => void handleLaunch()}
                  >
                    Ignite {activeMission?.title ?? 'Model'}
                  </Button>
                )}
              </div>
            </div>

            <div className="nerv-missions-grid">
              {missions.map((m) => {
                const armed = selectedMissionId === m.id;
                return (
                  <div
                    key={m.id}
                    className="nerv-mission-item"
                    data-armed={armed ? 'true' : undefined}
                    data-live={m.active ? 'true' : undefined}
                    onClick={() => setSelectedMissionId(m.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedMissionId(m.id);
                      }
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.35rem' }}>
                        <span className="nerv-type-mono" style={{ fontSize: '0.72rem', fontWeight: 700, color: m.active ? 'var(--nerv-nominal)' : 'var(--nerv-accent)' }}>
                          {m.title}
                        </span>
                        <Badge variant="outline" tone={m.active ? 'nominal' : armed ? 'warning' : 'neutral'}>
                          {m.active ? 'LIVE' : m.context_label}
                        </Badge>
                      </div>
                      <div style={{ fontSize: '0.64rem', color: 'var(--nerv-ink-muted)', marginTop: '0.2rem' }}>
                        {m.subtitle}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem' }}>
                      <span className="nerv-type-mono" style={{ fontSize: '0.66rem', color: 'var(--nerv-ink)' }}>
                        {m.badge_tg} / {m.badge_pp}
                      </span>
                      <Button
                        size="sm"
                        variant={m.active ? 'nominal' : 'primary'}
                        disabled={busyAction !== null || !m.available}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleLaunch(m.id);
                        }}
                      >
                        {m.active ? 'RELOAD' : 'LAUNCH'}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>

        {/* RIGHT COLUMN: Sticky Full-Height ONE-EYE Neural Comms (auto-skinned to active NERV theme!) */}
        <div className="nerv-chat-host">
          <div className="nerv-chat-panel">
            <Card title={`MAGI NEURAL COMMS // ${selectedVoice.toUpperCase()} · ${sttModel.toUpperCase()}`} variant="chassis">
              <div>
                <OneEyeChatConsole />
              </div>
            </Card>
          </div>
        </div>
      </main>
    </NervShell>
  );
}
