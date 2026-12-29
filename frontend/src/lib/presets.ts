import type { EngineKind } from '../types/cockpit';

export interface MissionPreset {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
  engineKind: EngineKind;
  profileIdMatch?: string[];
  modelMatch?: string;
  benchBadge: string;
  recommendedArgs: string[];
  recommendedEnv: Record<string, string>;
}

/**
 * Verified mission presets grounded in BENCHMARK_RESULTS.md and 512k_tests/SUMMARY.md.
 */
export const MISSION_PRESETS: MissionPreset[] = [
  {
    id: 'qwen4-64k-champ',
    label: 'QWEN4 64K CHAMP',
    shortLabel: 'Q4 64K',
    description: 'Strict lossless M3_03 champion · NVFP4 + TRIM_STACK=0 + swaps 16 + MTP win 6',
    engineKind: 'polystrata-18',
    profileIdMatch: ['strata-qwen4-xxs-64k-nvfp4'],
    modelMatch: 'Qwen4-35B-A3B-Unbound-RCO-IQ3_XXS',
    benchBadge: '1,025 PP · 74–79 TG',
    recommendedArgs: [
      '--max-context', '65536',
      '--kv', 'nvfp4',
      '--vram-pool',
      '--vram-reserve-mib', '256',
      '--threads', '8',
      '--hc-fp8',
      '--draft-head-q4',
      '--draft-vocab-file', 'D:\\one-eye\\PolyStrata\\terminal\\data\\draft_vocab_en.bin',
      '--mtp-window', '6',
      '--expert-swaps', '16',
      '--leviathan',
    ],
    recommendedEnv: {
      STRATA_RAM_KEEP_GIB: '1',
      STRATA_QWEN4_PLE_AHEAD: '1',
      STRATA_IO_THREADS: '64',
      STRATA_POLY_TRIM_STACK: '0',
      STRATA_ROUTE_TAIL_SKIP: '0',
      STRATA_ROUTE_PRIOR: '0',
      STRATA_KVA: '0',
      STRATA_PREFILL_CPU_SHARE: '0',
    },
  },
  {
    id: 'qwen4-512k-paged',
    label: 'QWEN4 512K PAGED',
    shortLabel: 'Q4 512K',
    description: '512K BasinKV sphere+wht_int4 + hot q8_0 + paged (-2.34 GiB pinned RAM, NIAH PASS)',
    engineKind: 'polystrata-18',
    profileIdMatch: ['strata-qwen4-xxs-512k-paged', 'strata-qwen4-xxs-256k-basinkv'],
    modelMatch: 'Qwen4-35B-A3B-Unbound-RCO-IQ3_XXS',
    benchBadge: '1,335 16K PP · 56–69 TG',
    recommendedArgs: [
      '--max-context', '524288',
      '--basinkv',
      '--basinkv-index', 'sphere',
      '--basinkv-kv-quant', 'wht_int4',
      '--basinkv-hot-quant', 'q8_0',
      '--basinkv-paged',
      '--vram-pool',
      '--vram-reserve-mib', '256',
      '--threads', '8',
      '--hc-fp8',
      '--draft-head-q4',
      '--draft-vocab-file', 'D:\\one-eye\\PolyStrata\\terminal\\data\\draft_vocab_en.bin',
      '--mtp-window', '6',
      '--expert-swaps', '16',
    ],
    recommendedEnv: {
      STRATA_RAM_KEEP_GIB: '1',
      STRATA_QWEN4_PLE_AHEAD: '1',
      STRATA_IO_THREADS: '64',
      STRATA_POLY_TRIM_STACK: '0',
      STRATA_ROUTE_TAIL_SKIP: '0',
      STRATA_ROUTE_PRIOR: '0',
      STRATA_KVA: '0',
      STRATA_PREFILL_CPU_SHARE: '0',
    },
  },
  {
    id: 'cybertiel',
    label: 'CYBERTIEL',
    shortLabel: 'CYBER',
    description: 'Cyber-Tiel-Coder-35B-A3B-MTP · 128K BasinKV lossless coding profile',
    engineKind: 'polystrata-18',
    profileIdMatch: ['strata-cybertiel-35b'],
    modelMatch: 'Cyber-Tiel-Coder-35B',
    benchBadge: '855 PP · 42.7 TG',
    recommendedArgs: [
      '--max-context', '131072',
      '--basinkv',
      '--basinkv-index', 'sphere',
      '--basinkv-kv-quant', 'wht_int4',
      '--vram-pool',
      '--vram-reserve-mib', '256',
      '--threads', '8',
      '--leviathan',
    ],
    recommendedEnv: {
      STRATA_RAM_KEEP_GIB: '1',
      STRATA_ROUTE_TAIL_SKIP: '0',
      STRATA_ROUTE_PRIOR: '0',
      STRATA_PREFILL_CPU_SHARE: '0',
    },
  },
  {
    id: 'hermes',
    label: 'HERMES',
    shortLabel: 'HERMES',
    description: 'Hermes 3.6 35B-A3B APEX Mini · 64K BasinKV --no-draft RP/general profile',
    engineKind: 'polystrata-18',
    profileIdMatch: ['strata-hermes36-35b'],
    modelMatch: 'Hermes3.6-35B',
    benchBadge: '712 PP · 51.6 TG',
    recommendedArgs: [
      '--max-context', '65536',
      '--no-draft',
      '--basinkv',
      '--basinkv-index', 'sphere',
      '--basinkv-kv-quant', 'wht_int4',
      '--vram-pool',
      '--vram-reserve-mib', '256',
      '--threads', '8',
    ],
    recommendedEnv: {
      STRATA_RAM_KEEP_GIB: '1',
      STRATA_ROUTE_TAIL_SKIP: '0',
      STRATA_ROUTE_PRIOR: '0',
      STRATA_PREFILL_CPU_SHARE: '0',
    },
  },
  {
    id: 'bonsai',
    label: 'BONSAI',
    shortLabel: 'BONSAI',
    description: 'Lightweight llama.cpp b12977 fit-on lane for compact / Bonsai GGUF cartridges',
    engineKind: 'llamacpp',
    modelMatch: 'bonsai',
    benchBadge: 'llama.cpp -fit on',
    recommendedArgs: ['-fit', 'on', '-c', '32768', '-t', '8', '--metrics', '--slots'],
    recommendedEnv: {},
  },
];
