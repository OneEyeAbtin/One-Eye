export type ThemeId =
  | 'one-eye-kakugan'
  | 'nerv-amber'
  | 'eva-unit01'
  | 'sovereign-gold'
  | 'stark-cyan'
  | 'emerald-matrix'
  | 'cobalt-avionics'
  | 'sakura-ronin'
  | 'solar-flare'
  | 'ultraviolet-synth'
  | 'arctic-ghost'
  | 'paper-daylight';

export interface ThemeMeta {
  id: ThemeId;
  label: string;
  mode: 'dark' | 'light';
  swatch: string;
  bg: string;
}

export const THEMES: ThemeMeta[] = [
  { id: 'one-eye-kakugan', label: 'One-Eye Kakugan', mode: 'dark', swatch: '#ff1e38', bg: '#040406' },
  { id: 'nerv-amber', label: 'NERV 1995 Amber', mode: 'dark', swatch: '#f08724', bg: '#070405' },
  { id: 'eva-unit01', label: 'EVA-01 Berserk', mode: 'dark', swatch: '#a855f7', bg: '#07040d' },
  { id: 'sovereign-gold', label: 'Sovereign Gold', mode: 'dark', swatch: '#f5ae28', bg: '#070604' },
  { id: 'stark-cyan', label: 'Stark Cyan', mode: 'dark', swatch: '#2ed4f5', bg: '#05080d' },
  { id: 'emerald-matrix', label: 'Emerald Matrix', mode: 'dark', swatch: '#2bd999', bg: '#040806' },
  { id: 'cobalt-avionics', label: 'Cobalt Avionics', mode: 'dark', swatch: '#54aeff', bg: '#060a12' },
  { id: 'sakura-ronin', label: 'Sakura Ronin', mode: 'dark', swatch: '#ff4d8d', bg: '#0a0508' },
  { id: 'solar-flare', label: 'Solar Flare', mode: 'dark', swatch: '#ff551a', bg: '#090403' },
  { id: 'ultraviolet-synth', label: 'Ultraviolet Synth', mode: 'dark', swatch: '#e040fb', bg: '#070410' },
  { id: 'arctic-ghost', label: 'Arctic Ghost', mode: 'dark', swatch: '#e2e8f0', bg: '#060709' },
  { id: 'paper-daylight', label: 'Paper Daylight', mode: 'light', swatch: '#c4182a', bg: '#f8f7f3' },
];

export interface ThemePalette {
  mode: 'dark' | 'light';
  bgChassis: string;
  bgSurface: string;
  bgElevated: string;
  bgWell: string;
  borderSubtle: string;
  borderDefault: string;
  inkPrimary: string;
  inkSecondary: string;
  inkMuted: string;
  accent: string;
  accentHot: string;
  accentDim: string;
  ok: string;
  okDim: string;
  warn: string;
  warnDim: string;
  err: string;
  errDim: string;
  mtp: string;
  mtpDim: string;
  reactorVoid: string;
  reactorBus: string;
  reactorRouter: string;
  reactorPlasma: string;
  chartGrid: string;
  chartAxis: string;
  heat: [string, string, string, string, string];
  heatWarn: string;
  trackBg: string;
}

export function readThemePalette(): ThemePalette {
  const s = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => s.getPropertyValue(name).trim() || fallback;
  const themeAttr = document.documentElement.getAttribute('data-theme');
  return {
    mode: themeAttr === 'paper-daylight' ? 'light' : 'dark',
    bgChassis: v('--bg-chassis', '#040406'),
    bgSurface: v('--bg-surface', '#0a0a0e'),
    bgElevated: v('--bg-elevated', '#111118'),
    bgWell: v('--bg-well', '#060609'),
    borderSubtle: v('--border-subtle', 'rgba(244,241,240,0.08)'),
    borderDefault: v('--border-default', 'rgba(244,241,240,0.14)'),
    inkPrimary: v('--ink-primary', '#f4f1f0'),
    inkSecondary: v('--ink-secondary', '#b0a9a8'),
    inkMuted: v('--ink-muted', '#756e6e'),
    accent: v('--signal-accent', '#ff1e38'),
    accentHot: v('--signal-accent-hot', '#ff5c38'),
    accentDim: v('--signal-accent-dim', 'rgba(255,30,56,0.14)'),
    ok: v('--signal-ok', '#2bd999'),
    okDim: v('--signal-ok-dim', 'rgba(43,217,153,0.12)'),
    warn: v('--signal-warn', '#f0ad28'),
    warnDim: v('--signal-warn-dim', 'rgba(240,173,40,0.12)'),
    err: v('--signal-err', '#ff3b52'),
    errDim: v('--signal-err-dim', 'rgba(255,59,82,0.16)'),
    mtp: v('--signal-mtp', '#d6b6b8'),
    mtpDim: v('--signal-mtp-dim', 'rgba(214,182,184,0.12)'),
    reactorVoid: v('--reactor-void', '#040406'),
    reactorBus: v('--reactor-bus', '#ff1e38'),
    reactorRouter: v('--reactor-router', '#ff5c38'),
    reactorPlasma: v('--reactor-plasma', '#ff8e62'),
    chartGrid: v('--chart-grid', 'rgba(244,241,240,0.07)'),
    chartAxis: v('--chart-axis', '#807878'),
    heat: [
      v('--heat-0', '#110f12'),
      v('--heat-1', '#3b1017'),
      v('--heat-2', '#751322'),
      v('--heat-3', '#bf1a31'),
      v('--heat-4', '#ff1e38'),
    ],
    heatWarn: v('--heat-warn', '#ff8e62'),
    trackBg: v('--track-bg', 'rgba(244,241,240,0.10)'),
  };
}
