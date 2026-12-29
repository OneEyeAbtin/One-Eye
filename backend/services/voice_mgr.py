"""0-VRAM AVX2 CPU Studio Voice Engine (Sprint 11):
- #1 Instant Studio TTS: Gradium Phonon-31M (ptts 0.10.2, selectable quant q8_0/q4_0/q4k/f32, 13-17ms TTFA, 0 MiB VRAM!)
- #2 Real Ungated Neural Voice Cloning: Phonon-31M + OpenVoice V2 ToneColorConverter (MIT, zero HF_TOKEN, 0.6-1.0s CPU, sim=0.80-0.88!)
- #3 Studio Multi-Voice: Kyutai Pocket-TTS 4.0.1 (8 offline cached presets) + Kokoro-82M INT8 (54 voices + 2-voice blend)
- Legacy Fallback: Piper VITS FP32 (explicit only)
- Bulletproof STT: Silero VAD singleton + sherpa-onnx Moonshine-Tiny-EN-INT8 (t=4, 77-154ms on 10-20s fan noise, 0 hallucination!)
"""
from __future__ import annotations

import asyncio
import io
import json
import os
import re
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import wave
from collections.abc import Iterator
from math import gcd
from pathlib import Path
from typing import Any

import numpy as np

from backend.config import PROFILES_ROOT, VOICE_DEFAULT_PORT, VOICES_DIR

VOICE_AVX2_DIR = PROFILES_ROOT / "engines" / "voice-avx2"
KOKORO_FP32_PATH = VOICE_AVX2_DIR / "kokoro-v1.0.onnx"
KOKORO_MODEL_PATH = VOICE_AVX2_DIR / "kokoro-v1.0.int8.onnx"
KOKORO_VOICES_PATH = VOICE_AVX2_DIR / "voices-v1.0.bin"
SILERO_VAD_PATH = VOICE_AVX2_DIR / "silero_vad.onnx"
MOONSHINE_DIR = VOICE_AVX2_DIR / "sherpa-onnx-moonshine-tiny-en-int8"
TINYASR_DIR = VOICE_AVX2_DIR / "tinyasr-en-sherpa-onnx"
TINYASR_FA_DIR = VOICE_AVX2_DIR / "tinyasr-fa-sherpa-onnx"
OV2_DIR = VOICE_AVX2_DIR / "openvoice-v2" / "converter"
PIPER_RYAN_FP32 = VOICE_AVX2_DIR / "vits-piper-en_US-ryan-medium-fp32" / "en_US-ryan-medium.onnx"
PIPER_LESSAC_FP32 = VOICE_AVX2_DIR / "vits-piper-en_US-lessac-medium-fp32" / "en_US-lessac-medium.onnx"
PIPER_FA_AMIR = VOICE_AVX2_DIR / "vits-piper-fa_IR-amir-medium" / "fa_IR-amir-medium.onnx"
PIPER_FA_GYRO = VOICE_AVX2_DIR / "vits-piper-fa_IR-gyro-medium" / "fa_IR-gyro-medium.onnx"
PIPER_FA_GANJI = VOICE_AVX2_DIR / "vits-piper-fa_IR-ganji-medium" / "fa_IR-ganji-medium.onnx"
FFMPEG_EXE = Path(r"C:\ffmpeg\bin\ffmpeg.exe")

PHONON_MODELS = [
    {"id": "q8_0", "label": "Studio Balanced (Q8_0)", "ttfa_ms": 13, "note": "Default · 13.7x RT"},
    {"id": "q4_0", "label": "Turbo Fast (Q4_0)", "ttfa_ms": 17, "note": "Fastest · 14.1x RT"},
    {"id": "q4k", "label": "Compact K-Quant (Q4K)", "ttfa_ms": 15, "note": "Balanced · 13.0x RT"},
    {"id": "f32", "label": "Full Precision (FP32)", "ttfa_ms": 14, "note": "Reference · 11.4x RT"},
]
VALID_PHONON_QUANTS = {m["id"] for m in PHONON_MODELS}

PHONON_VOICES = [
    {"id": "phonon_default", "voice": "default", "label": "Phonon Default (Offline Studio)", "gender": "neutral", "engine": "phonon-31m", "ttfa_ms": 13},
    {"id": "phonon_miles", "voice": "Miles", "label": "Miles (Phonon Male)", "gender": "male", "engine": "phonon-31m", "ttfa_ms": 13},
    {"id": "phonon_harper", "voice": "Harper", "label": "Harper (Phonon Female)", "gender": "female", "engine": "phonon-31m", "ttfa_ms": 13},
    {"id": "phonon_preston", "voice": "Preston", "label": "Preston (Phonon Male)", "gender": "male", "engine": "phonon-31m", "ttfa_ms": 13},
    {"id": "phonon_zoey", "voice": "Zoey", "label": "Zoey (Phonon Female)", "gender": "female", "engine": "phonon-31m", "ttfa_ms": 13},
    {"id": "phonon_juniper", "voice": "Juniper", "label": "Juniper (Phonon Female)", "gender": "female", "engine": "phonon-31m", "ttfa_ms": 13},
    {"id": "phonon_trevor", "voice": "Trevor", "label": "Trevor (Phonon Male)", "gender": "male", "engine": "phonon-31m", "ttfa_ms": 13},
    {"id": "phonon_delia", "voice": "Delia", "label": "Delia (Phonon Female)", "gender": "female", "engine": "phonon-31m", "ttfa_ms": 13},
]
PHONON_VOICE_MAP = {item["id"]: item["voice"] for item in PHONON_VOICES}

LEGACY_PIPER_VOICES = [
    {"id": "instant_ryan", "label": "Ryan (Legacy Piper FP32)", "gender": "male", "engine": "piper-fp32", "ttfa_ms": 107},
    {"id": "instant_lessac", "label": "Lessac (Legacy Piper FP32)", "gender": "female", "engine": "piper-fp32", "ttfa_ms": 112},
]
PERSIAN_PIPER_VOICES = [
    {"id": "fa_amir", "label": "Amir (Persian Male)", "gender": "male", "lang": "fa", "engine": "piper-fa", "ttfa_ms": 95},
    {"id": "fa_gyro", "label": "Gyro (Persian Male)", "gender": "male", "lang": "fa", "engine": "piper-fa", "ttfa_ms": 95},
    {"id": "fa_ganji", "label": "Ganji (Persian Natural)", "gender": "male", "lang": "fa", "engine": "piper-fa", "ttfa_ms": 95},
]
LEGACY_PIPER_MAP = {
    "instant_ryan": (PIPER_RYAN_FP32, 4),
    "instant_lessac": (PIPER_LESSAC_FP32, 8),
    "fa_amir": (PIPER_FA_AMIR, 4),
    "fa_gyro": (PIPER_FA_GYRO, 4),
    "fa_ganji": (PIPER_FA_GANJI, 4),
}
PERSIAN_VOICE_IDS = {"fa_amir", "fa_gyro", "fa_ganji"}
POCKET_PRESET_VOICES = ["alba", "marius", "javert", "jean", "fantine", "cosette", "eponine", "azelma"]
_KOKORO_PREFIXES = (
    "af_", "am_", "bf_", "bm_", "ef_", "em_", "ff_",
    "hf_", "hm_", "if_", "im_", "jf_", "jm_", "pf_", "pm_", "zf_", "zm_",
)
_POCKET_SET = set(POCKET_PRESET_VOICES)


def _route_voice_engine(voice: str, engine: str, blend: str | None, custom_map: dict[str, Any]) -> str:
    """Smart voice-first routing so a stale UI `engine` flag never hijacks the chosen voice."""
    v = (voice or "").strip()
    vl = v.lower()
    if vl in PERSIAN_VOICE_IDS:
        return "piper_fa"
    if blend:
        return "kokoro"
    if vl in custom_map:
        return "clone"
    if vl in _POCKET_SET:
        return "pocket"
    if any(vl.startswith(p) for p in _KOKORO_PREFIXES):
        return "kokoro"
    if vl in LEGACY_PIPER_MAP and engine == "piper":
        return "piper"
    if vl in PHONON_VOICE_MAP or vl.startswith("phonon_"):
        return "phonon"
    if engine in ("piper", "piper_fa", "kokoro", "pocket", "clone", "phonon", "instant"):
        return "phonon" if engine == "instant" else engine
    return "kokoro"
STT_MODELS = [
    {"id": "tinyasr", "label": "Telegram TinyASR EN INT8 (Default · Silero VAD)", "est_ms": 145},
    {"id": "tinyasr-fa", "label": "Telegram TinyASR Persian INT8 (Silero VAD)", "est_ms": 95},
    {"id": "moonshine", "label": "Silero VAD + Moonshine-Tiny EN INT8 (Fast)", "est_ms": 95},
    {"id": "tiny.en", "label": "Silero VAD + Whisper Tiny.en (Fast)", "est_ms": 280},
    {"id": "base.en", "label": "Silero VAD + Whisper Base.en (Accurate)", "est_ms": 450},
]
CURATED_FIRST = [
    "af_heart", "af_bella", "af_nicole", "af_sarah", "af_sky",
    "am_adam", "am_michael", "bm_george", "bf_emma", "bm_fable",
]

_HANN_CACHE: dict[tuple[int, Any, Any], Any] = {}


def _ov2_spec(y, n_fft: int, hop: int, win: int):
    import torch  # type: ignore[import-not-found]
    key = (win, y.dtype, y.device)
    if key not in _HANN_CACHE:
        _HANN_CACHE[key] = torch.hann_window(win, dtype=y.dtype, device=y.device)
    pad = int((n_fft - hop) / 2)
    y = torch.nn.functional.pad(y.unsqueeze(1), (pad, pad), mode="reflect").squeeze(1)
    stft = torch.stft(
        y, n_fft, hop_length=hop, win_length=win, window=_HANN_CACHE[key],
        center=False, pad_mode="reflect", normalized=False, onesided=True, return_complex=True,
    )
    return torch.sqrt(stft.real.pow(2) + stft.imag.pow(2) + 1e-6)


def _slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (name or "custom-voice").lower()).strip("-")[:48] or "custom-voice"


def _parse_blend(blend: str | None) -> list[tuple[str, float]]:
    if not blend or not blend.strip():
        return []
    items: list[tuple[str, float]] = []
    for part in blend.split("+"):
        part = part.strip()
        if not part:
            continue
        if ":" in part:
            v, w_str = part.split(":", 1)
            try:
                w = float(w_str.strip())
            except ValueError:
                w = 1.0
        else:
            v, w = part, 1.0
        if v.strip() and w > 0:
            items.append((v.strip(), w))
    total = sum(w for _, w in items)
    return [(v, w / total) for v, w in items] if total > 0 else []


def _make_ort_cpu_session(onnx_path: Path, intra_threads: int):
    import onnxruntime as ort  # type: ignore[import-not-found]
    so = ort.SessionOptions()
    so.intra_op_num_threads = intra_threads
    so.inter_op_num_threads = 1
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    return ort.InferenceSession(str(onnx_path), sess_options=so, providers=["CPUExecutionProvider"])


def _wav_stream_header(sample_rate: int = 24000, channels: int = 1, bits: int = 16) -> bytes:
    byte_rate = sample_rate * channels * (bits // 8)
    block_align = channels * (bits // 8)
    return struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF", 0xFFFFFFFF, b"WAVE",
        b"fmt ", 16, 1, channels, sample_rate, byte_rate, block_align, bits,
        b"data", 0xFFFFFFFF,
    )


def _float32_to_pcm16(samples: np.ndarray) -> bytes:
    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    return b"" if arr.size == 0 else (np.clip(arr, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def _trim_speech_silence(
    samples: np.ndarray, sr: int, lead_ms: float = 28.0, trail_ms: float = 80.0, thresh: float = 0.008
) -> np.ndarray:
    """Trim bloated leading/trailing neural TTS silence (e.g. Pocket-TTS 642ms lead -> 28ms!) for snappy cadence."""
    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    if arr.size < int(sr * 0.15):
        return arr
    nz = np.where(np.abs(arr) > thresh)[0]
    if nz.size == 0:
        return arr
    start = max(0, int(nz[0]) - int(sr * lead_ms / 1000.0))
    end = min(arr.size, int(nz[-1]) + int(sr * trail_ms / 1000.0))
    out = arr[start:end].copy()
    fade = min(int(sr * 0.006), out.size // 4)
    if fade > 0:
        out[:fade] *= np.linspace(0.0, 1.0, fade, dtype=np.float32)
        out[-fade:] *= np.linspace(1.0, 0.0, fade, dtype=np.float32)
    return out


def _apply_atempo_speed(samples: np.ndarray, sr: int, speed: float) -> np.ndarray:
    """Pitch-preserving ffmpeg atempo time-stretch (<15ms, 0 VRAM) for Phonon & OpenVoice V2."""
    sp = max(0.6, min(1.8, float(speed or 1.0)))
    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    if arr.size == 0 or abs(sp - 1.0) <= 0.02:
        return arr
    ff = str(FFMPEG_EXE) if FFMPEG_EXE.exists() else shutil.which("ffmpeg")
    if not ff:
        return arr
    try:
        proc = subprocess.run(
            [
                ff, "-hide_banner", "-loglevel", "error",
                "-f", "f32le", "-ar", str(int(sr)), "-ac", "1", "-i", "pipe:0",
                "-filter:a", f"atempo={sp:.3f}",
                "-f", "f32le", "pipe:1",
            ],
            input=arr.tobytes(),
            capture_output=True,
            timeout=5.0,
            creationflags=0x08000000,
        )
        if proc.returncode == 0 and proc.stdout:
            return np.frombuffer(proc.stdout, dtype=np.float32).copy()
    except Exception:
        pass
    return arr


def _decode_to_float32(audio_bytes: bytes, target_sr: int | None = None) -> tuple[np.ndarray, int]:
    """Decode WAV/FLAC/OGG via soundfile, falling back to ffmpeg for WebM/Opus/M4A."""
    try:
        import soundfile as sf  # type: ignore[import-not-found]
        data, sr = sf.read(io.BytesIO(audio_bytes), dtype="float32", always_2d=False)
        if data.ndim > 1:
            data = np.mean(data, axis=1)
        sr_int = int(sr)
    except Exception:
        ff = str(FFMPEG_EXE) if FFMPEG_EXE.exists() else shutil.which("ffmpeg")
        if not ff:
            raise
        out_sr = target_sr or 16000
        proc = subprocess.run(
            [ff, "-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-ar", str(out_sr), "-ac", "1", "-f", "f32le", "pipe:1"],
            input=audio_bytes, capture_output=True, timeout=10.0, creationflags=0x08000000,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"ffmpeg decode failed: {proc.stderr.decode('utf-8', errors='replace')[:200]}")
        return np.frombuffer(proc.stdout, dtype=np.float32).copy(), out_sr

    if target_sr and sr_int != target_sr and len(data) > 0:
        from scipy.signal import resample_poly  # type: ignore[import-not-found]
        g = gcd(sr_int, target_sr)
        data = resample_poly(data, target_sr // g, sr_int // g).astype(np.float32)
        sr_int = target_sr
    return np.asarray(data, dtype=np.float32), sr_int


class VoiceSidecarManager:
    """Pre-warmed 0-VRAM AVX2 CPU Voice Engine (Phonon-31M + OpenVoice V2 + Silero VAD + Moonshine-Tiny)."""

    def __init__(self) -> None:
        self._phonon_models: dict[str, Any] = {}
        self._phonon_lock = threading.Lock()
        self._ov2: Any = None
        self._ov2_hps: Any = None
        self._ov2_checked: bool = False
        self._ov2_src_se: Any = None
        self._ov2_se_cache: dict[str, Any] = {}
        self._ov2_lock = threading.Lock()
        self._kokoro: Any = None
        self._misaki_g2p: dict[str, Any] = {}
        self._misaki_lock = threading.Lock()
        self._tinyasr: Any = None
        self._tinyasr_fa: Any = None
        self._moonshine: Any = None
        self._vad: Any = None
        self._vad_lock = threading.Lock()
        self._piper_voices: dict[str, Any] = {}
        self._pocket: Any = None
        self._pocket_checked: bool = False
        self._pocket_has_cloning: bool = False
        self._pocket_state_cache: dict[str, Any] = {}
        self._whispers: dict[str, Any] = {}
        self._running: bool = False
        self._warmed: bool = False
        self._started_at: float | None = None
        self._last_error: str | None = None
        self._lock = asyncio.Lock()
        self._prewarm_task: asyncio.Task | None = None
        VOICES_DIR.mkdir(parents=True, exist_ok=True)

    def is_phonon_available(self) -> bool:
        try:
            import importlib.util
            return bool(importlib.util.find_spec("ptts"))
        except Exception:
            return False

    def is_openvoice_installed(self) -> bool:
        return (OV2_DIR / "config.json").exists() and (OV2_DIR / "checkpoint.pth").exists()

    def is_silero_installed(self) -> bool:
        return SILERO_VAD_PATH.exists()

    def is_tinyasr_installed(self) -> bool:
        return all(
            (TINYASR_DIR / fn).exists()
            for fn in ("encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt")
        )

    def is_tinyasr_fa_installed(self) -> bool:
        return all(
            (TINYASR_FA_DIR / fn).exists()
            for fn in ("encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt")
        )

    def is_persian_tts_installed(self) -> bool:
        return PIPER_FA_AMIR.exists() or PIPER_FA_GYRO.exists() or PIPER_FA_GANJI.exists()

    def is_moonshine_installed(self) -> bool:
        return all(
            (MOONSHINE_DIR / fn).exists()
            for fn in ("preprocess.onnx", "encode.int8.onnx", "uncached_decode.int8.onnx", "cached_decode.int8.onnx", "tokens.txt")
        )

    def is_piper_installed(self) -> bool:
        return PIPER_RYAN_FP32.exists() or PIPER_LESSAC_FP32.exists()

    def is_kokoro_fp32_installed(self) -> bool:
        return KOKORO_FP32_PATH.exists() and KOKORO_VOICES_PATH.exists()

    def is_installed(self) -> bool:
        return self.is_kokoro_fp32_installed() or (KOKORO_MODEL_PATH.exists() and KOKORO_VOICES_PATH.exists()) or self.is_phonon_available() or self.is_piper_installed()

    def _load_phonon_sync(self, quant: str = "q8_0", temperature: float = 0.72) -> Any | None:
        q = quant if (quant in VALID_PHONON_QUANTS) else "q8_0"
        t_bucket = round(max(0.2, min(1.0, float(temperature or 0.72))), 1)
        cache_key = f"{q}@{t_bucket:.1f}"
        with self._phonon_lock:
            if cache_key in self._phonon_models:
                return self._phonon_models[cache_key]
            try:
                import ptts  # type: ignore[import-not-found]
                ptts.set_num_threads(8)
                model = ptts.TTS(lang="en", quant=q, device="cpu", temperature=t_bucket)
                self._phonon_models[cache_key] = model
                return model
            except Exception as exc:
                self._last_error = f"phonon ({cache_key}) load error: {exc}"
                return None

    def _load_ov2_sync(self) -> tuple[Any, Any] | tuple[None, None]:
        with self._ov2_lock:
            if self._ov2 is not None and self._ov2_hps is not None:
                return self._ov2, self._ov2_hps
            if self._ov2_checked and self._ov2 is None:
                return None, None
            self._ov2_checked = True
            if not self.is_openvoice_installed():
                return None, None
            try:
                import torch  # type: ignore[import-not-found]
                from openvoice import utils as ov_utils  # type: ignore[import-not-found]
                from openvoice.models import SynthesizerTrn  # type: ignore[import-not-found]
                torch.set_num_threads(8)
                hps = ov_utils.get_hparams_from_file(str(OV2_DIR / "config.json"))
                ov2 = SynthesizerTrn(
                    len(getattr(hps, "symbols", [])),
                    hps.data.filter_length // 2 + 1,
                    n_speakers=hps.data.n_speakers,
                    **hps.model,
                )
                ov2.eval()
                ckpt = torch.load(str(OV2_DIR / "checkpoint.pth"), map_location="cpu", weights_only=False)
                ov2.load_state_dict(ckpt["model"], strict=False)
                self._ov2 = ov2
                self._ov2_hps = hps
                return ov2, hps
            except Exception as exc:
                self._last_error = f"openvoice v2 load error: {exc}"
                self._ov2 = None
                return None, None

    def _extract_ov2_se_sync(self, audio: np.ndarray, sr: int, max_sec: float = 15.0):
        import torch  # type: ignore[import-not-found]
        from scipy.signal import resample_poly  # type: ignore[import-not-found]
        ov2, hps = self._load_ov2_sync()
        if ov2 is None or hps is None:
            raise RuntimeError("OpenVoice V2 ToneColorConverter unavailable.")
        target_sr = int(hps.data.sampling_rate)
        if audio.ndim > 1:
            audio = np.mean(audio, axis=1)
        if sr != target_sr and len(audio) > 0:
            g = gcd(int(sr), target_sr)
            audio = resample_poly(audio, target_sr // g, int(sr) // g).astype(np.float32)
        peak = float(np.max(np.abs(audio))) if len(audio) else 1.0
        norm = np.clip(audio / (peak + 1e-6) * 0.9, -1.0, 1.0)[: int(target_sr * max_sec)]
        spec = _ov2_spec(
            torch.FloatTensor(norm).unsqueeze(0),
            hps.data.filter_length, hps.data.hop_length, hps.data.win_length,
        )
        with torch.no_grad():
            return ov2.ref_enc(spec.transpose(1, 2)).unsqueeze(-1)

    def _get_ov2_source_se_sync(self, phonon_model: Any):
        if self._ov2_src_se is not None:
            return self._ov2_src_se
        cache_path = VOICE_AVX2_DIR / "openvoice-v2" / "phonon_default_src_se.pt"
        import torch  # type: ignore[import-not-found]
        if cache_path.exists():
            self._ov2_src_se = torch.load(str(cache_path), map_location="cpu", weights_only=False)
            return self._ov2_src_se
        ref_clip = np.asarray(
            phonon_model.synth("Systems online and ready for your command. All voice channels nominal.", voice="default"),
            dtype=np.float32,
        )
        se = self._extract_ov2_se_sync(ref_clip, int(phonon_model.sample_rate), max_sec=8.0)
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        torch.save(se, str(cache_path))
        self._ov2_src_se = se
        return se

    def _convert_ov2_sync(self, src_audio: np.ndarray, src_sr: int, tgt_se, phonon_model: Any, tau: float = 0.35) -> tuple[np.ndarray, int]:
        import torch  # type: ignore[import-not-found]
        from scipy.signal import resample_poly  # type: ignore[import-not-found]
        ov2, hps = self._load_ov2_sync()
        if ov2 is None or hps is None:
            return src_audio, src_sr
        src_se = self._get_ov2_source_se_sync(phonon_model)
        target_sr = int(hps.data.sampling_rate)
        if src_audio.ndim > 1:
            src_audio = np.mean(src_audio, axis=1)
        if src_sr != target_sr and len(src_audio) > 0:
            g = gcd(int(src_sr), target_sr)
            src_audio = resample_poly(src_audio, target_sr // g, int(src_sr) // g).astype(np.float32)
        spec = _ov2_spec(
            torch.FloatTensor(src_audio).unsqueeze(0),
            hps.data.filter_length, hps.data.hop_length, hps.data.win_length,
        )
        with torch.no_grad():
            out = ov2.voice_conversion(
                spec, torch.LongTensor([spec.size(-1)]), sid_src=src_se, sid_tgt=tgt_se, tau=tau
            )[0][0, 0].cpu().numpy()
        return np.asarray(out, dtype=np.float32), target_sr

    def _ensure_custom_ov2_se(self, custom_meta: dict[str, Any]):
        import torch  # type: ignore[import-not-found]
        slug = custom_meta["id"]
        if slug in self._ov2_se_cache:
            return self._ov2_se_cache[slug]
        vdir = VOICES_DIR / slug
        se_path = vdir / "se.pt"
        if se_path.exists():
            se = torch.load(str(se_path), map_location="cpu", weights_only=False)
            self._ov2_se_cache[slug] = se
            return se
        # Auto-migrate legacy reference.wav on first use!
        wav_path = Path(custom_meta["wav_path"])
        if not wav_path.exists():
            return None
        audio, sr = _decode_to_float32(wav_path.read_bytes())
        se = self._extract_ov2_se_sync(audio, sr, max_sec=15.0)
        torch.save(se, str(se_path))
        self._ov2_se_cache[slug] = se
        # Persist upgraded metadata
        meta_file = vdir / "meta.json"
        custom_meta["engine"] = "openvoice-v2+phonon-31m"
        custom_meta["neural_ready"] = True
        try:
            meta_file.write_text(json.dumps(custom_meta, indent=2) + "\n", encoding="utf-8")
        except Exception:
            pass
        return se

    def _load_vad_sync(self) -> Any | None:
        if self._vad is not None:
            return self._vad
        if not self.is_silero_installed():
            return None
        import sherpa_onnx  # type: ignore[import-not-found]
        vad_cfg = sherpa_onnx.VadModelConfig()
        vad_cfg.silero_vad.model = str(SILERO_VAD_PATH)
        vad_cfg.silero_vad.threshold = 0.42
        vad_cfg.silero_vad.min_silence_duration = 0.25
        vad_cfg.silero_vad.min_speech_duration = 0.12
        vad_cfg.silero_vad.window_size = 512
        vad_cfg.sample_rate = 16000
        vad_cfg.num_threads = 1
        vad_cfg.provider = "cpu"
        self._vad = sherpa_onnx.VoiceActivityDetector(vad_cfg, buffer_size_in_seconds=30)
        return self._vad

    def _vad_trim_sync(self, samples: np.ndarray) -> np.ndarray:
        vad = self._load_vad_sync()
        if vad is None or samples.size == 0:
            return samples
        if samples.size > 16000 * 30:
            samples = samples[-16000 * 30 :]
        with self._vad_lock:
            vad.reset()
            pad = (-len(samples)) % 512
            padded = np.pad(samples, (0, pad)) if pad else samples
            for i in range(0, len(padded), 512):
                vad.accept_waveform(padded[i : i + 512])
            vad.flush()
            segs = []
            while not vad.empty():
                segs.append(np.asarray(vad.front.samples, dtype=np.float32))
                vad.pop()
        return np.concatenate(segs) if segs else np.zeros(0, dtype=np.float32)

    def _load_tinyasr_sync(self) -> Any:
        if self._tinyasr is None:
            import sherpa_onnx  # type: ignore[import-not-found]
            self._tinyasr = sherpa_onnx.OfflineRecognizer.from_transducer(
                encoder=str(TINYASR_DIR / "encoder.int8.onnx"),
                decoder=str(TINYASR_DIR / "decoder.int8.onnx"),
                joiner=str(TINYASR_DIR / "joiner.int8.onnx"),
                tokens=str(TINYASR_DIR / "tokens.txt"),
                num_threads=4,  # Verified AVX2 sweet spot (124-195ms, RTF 0.043-0.056)
                provider="cpu",
                model_type="nemo_transducer",
                decoding_method="greedy_search",
            )
        return self._tinyasr

    def _load_tinyasr_fa_sync(self) -> Any:
        if self._tinyasr_fa is None:
            import sherpa_onnx  # type: ignore[import-not-found]
            self._tinyasr_fa = sherpa_onnx.OfflineRecognizer.from_transducer(
                encoder=str(TINYASR_FA_DIR / "encoder.int8.onnx"),
                decoder=str(TINYASR_FA_DIR / "decoder.int8.onnx"),
                joiner=str(TINYASR_FA_DIR / "joiner.int8.onnx"),
                tokens=str(TINYASR_FA_DIR / "tokens.txt"),
                num_threads=4,
                provider="cpu",
                model_type="nemo_transducer",
                decoding_method="greedy_search",
            )
        return self._tinyasr_fa

    def _get_misaki_g2p(self, british: bool = False) -> Any | None:
        key = "gb" if british else "us"
        with self._misaki_lock:
            if key in self._misaki_g2p:
                return self._misaki_g2p[key]
            try:
                from misaki import en, espeak  # type: ignore[import-not-found]
                fb = espeak.EspeakFallback(british=british)
                g2p = en.G2P(trf=False, british=british, fallback=fb)
                self._misaki_g2p[key] = g2p
                return g2p
            except Exception:
                self._misaki_g2p[key] = None
                return None

    def _load_moonshine_sync(self) -> Any:
        if self._moonshine is None:
            import sherpa_onnx  # type: ignore[import-not-found]
            self._moonshine = sherpa_onnx.OfflineRecognizer.from_moonshine(
                preprocessor=str(MOONSHINE_DIR / "preprocess.onnx"),
                encoder=str(MOONSHINE_DIR / "encode.int8.onnx"),
                uncached_decoder=str(MOONSHINE_DIR / "uncached_decode.int8.onnx"),
                cached_decoder=str(MOONSHINE_DIR / "cached_decode.int8.onnx"),
                tokens=str(MOONSHINE_DIR / "tokens.txt"),
                num_threads=4,
                provider="cpu",
            )
        return self._moonshine

    def _load_piper_sync(self, voice_id: str) -> Any:
        if voice_id in self._piper_voices:
            return self._piper_voices[voice_id]
        onnx_path, threads = LEGACY_PIPER_MAP.get(voice_id, (PIPER_RYAN_FP32, 4))
        try:
            from piper_tts import PiperVoice  # type: ignore[import-not-found]
        except ImportError:
            from piper.voice import PiperVoice  # type: ignore[import-not-found]
        voice = PiperVoice.load(str(onnx_path), use_cuda=False)
        voice.session = _make_ort_cpu_session(onnx_path, intra_threads=threads)
        self._piper_voices[voice_id] = voice
        return voice

    def _load_kokoro_sync(self) -> Any:
        if self._kokoro is None:
            os.environ["ONNX_PROVIDER"] = "CPUExecutionProvider"
            from kokoro_onnx import Kokoro  # type: ignore[import-not-found]
            model_path = KOKORO_FP32_PATH if KOKORO_FP32_PATH.exists() else KOKORO_MODEL_PATH
            threads = 8 if model_path == KOKORO_FP32_PATH else 6  # AVX2 FP32 t=8 is 3.9x faster than INT8!
            if hasattr(Kokoro, "from_session"):
                sess = _make_ort_cpu_session(model_path, intra_threads=threads)
                self._kokoro = Kokoro.from_session(sess, str(KOKORO_VOICES_PATH))
            else:
                self._kokoro = Kokoro(str(model_path), str(KOKORO_VOICES_PATH))
        return self._kokoro

    def _load_whisper_sync(self, model_name: str = "tiny.en") -> Any:
        use_name = model_name if model_name in ("tiny.en", "base.en", "small.en") else "tiny.en"
        if use_name not in self._whispers:
            from faster_whisper import WhisperModel  # type: ignore[import-not-found]
            dl_root = VOICE_AVX2_DIR / "whisper-cache"
            dl_root.mkdir(parents=True, exist_ok=True)
            self._whispers[use_name] = WhisperModel(
                use_name, device="cpu", compute_type="int8", cpu_threads=6,
                download_root=str(dl_root), local_files_only=True,
            )
        return self._whispers[use_name]

    def _prewarm_sync(self) -> None:
        try:
            if self.is_silero_installed():
                self._load_vad_sync()
            if self.is_tinyasr_installed():
                rec_ta = self._load_tinyasr_sync()
                st_ta = rec_ta.create_stream()
                st_ta.accept_waveform(16000, np.zeros(8000, dtype=np.float32))
                rec_ta.decode_stream(st_ta)
            elif self.is_moonshine_installed():
                rec = self._load_moonshine_sync()
                st = rec.create_stream()
                st.accept_waveform(16000, np.zeros(8000, dtype=np.float32))
                rec.decode_stream(st)
            # Pre-warm #1 Expressive Neural TTS: Pocket-TTS (true end-to-end human prosody/questions, 0 espeak!)
            # AND Kokoro-82M FP32 (5.1x RT, 54 voices)
            try:
                from pocket_tts import TTSModel  # type: ignore[import-not-found]
                if self._pocket is None and not self._pocket_checked:
                    self._pocket_checked = True
                    self._pocket = TTSModel.load_model()
                if self._pocket is not None and "alba" not in self._pocket_state_cache:
                    self._pocket_state_cache["alba"] = self._pocket.get_state_for_audio_prompt("alba")
            except Exception:
                pass
            if self.is_kokoro_fp32_installed() or (KOKORO_MODEL_PATH.exists() and KOKORO_VOICES_PATH.exists()):
                kokoro = self._load_kokoro_sync()
                g2p_us = self._get_misaki_g2p(british=False)
                if g2p_us is not None:
                    ph_ok, _ = g2p_us("OK.")
                    _ = kokoro.create(ph_ok, voice="af_heart", speed=1.0, is_phonemes=True, sentence_pause=0.0, clause_pause=0.0)
                else:
                    _ = kokoro.create("OK.", voice="af_heart", speed=1.0, lang="en-us", sentence_pause=0.0, clause_pause=0.0)
            if self.is_tinyasr_fa_installed():
                rec_fa = self._load_tinyasr_fa_sync()
                st_fa = rec_fa.create_stream()
                st_fa.accept_waveform(16000, np.zeros(8000, dtype=np.float32))
                rec_fa.decode_stream(st_fa)
            if self.is_openvoice_installed():
                self._load_ov2_sync()
                ph = self._load_phonon_sync("q8_0")
                if ph is not None:
                    self._get_ov2_source_se_sync(ph)
            self._running = True
            self._warmed = True
            self._started_at = time.monotonic()
        except Exception as exc:
            self._last_error = str(exc)

    def start_prewarm_background(self) -> None:
        if self._prewarm_task is None or self._prewarm_task.done():
            self._prewarm_task = asyncio.create_task(asyncio.to_thread(self._prewarm_sync))

    def _all_kokoro_voices(self) -> list[str]:
        if self._kokoro is None and KOKORO_MODEL_PATH.exists() and KOKORO_VOICES_PATH.exists():
            try:
                self._load_kokoro_sync()
            except Exception:
                pass
        if self._kokoro is not None:
            try:
                avail = sorted(self._kokoro.get_voices())
                if avail:
                    head = [v for v in CURATED_FIRST if v in avail]
                    return head + [v for v in avail if v not in head]
            except Exception:
                pass
        return list(CURATED_FIRST)

    def list_custom_voices(self) -> list[dict[str, Any]]:
        VOICES_DIR.mkdir(parents=True, exist_ok=True)
        out: list[dict[str, Any]] = []
        ov2_ok = self.is_openvoice_installed()
        for d in sorted(VOICES_DIR.iterdir()):
            if not d.is_dir():
                continue
            meta_file, wav_file = d / "meta.json", d / "reference.wav"
            if not meta_file.exists() or not wav_file.exists():
                continue
            try:
                meta = json.loads(meta_file.read_text(encoding="utf-8"))
                meta["wav_exists"] = True
                if ov2_ok:
                    meta["neural_ready"] = True
                    meta["engine"] = "openvoice-v2+phonon-31m"
                out.append(meta)
            except Exception:
                continue
        return out

    async def status(self) -> dict[str, Any]:
        kokoro_voices = await asyncio.to_thread(self._all_kokoro_voices)
        custom_voices = self.list_custom_voices()
        ph_ok = self.is_phonon_available()
        ov2_ok = self.is_openvoice_installed()
        default_stt = "tinyasr" if self.is_tinyasr_installed() else ("moonshine" if self.is_moonshine_installed() else "base.en")
        stt_label = (
            "telegram-tinyasr-int8 + silero-vad (CPU)"
            if self.is_tinyasr_installed()
            else ("silero-vad+moonshine-tiny-en-int8 (CPU)" if self.is_moonshine_installed() else "faster-whisper-int8 (CPU)")
        )
        kokoro_ok = self.is_kokoro_fp32_installed() or KOKORO_MODEL_PATH.exists()
        kokoro_fp32 = self.is_kokoro_fp32_installed()
        default_tts = "af_heart" if kokoro_ok else ("phonon_default" if ph_ok else "alba")
        tts_label = "kokoro-fp32+pocket-tts+openvoice-v2+phonon" if kokoro_fp32 else "kokoro-int8+pocket-tts+openvoice-v2+phonon"
        return {
            "installed": self.is_installed(),
            "running": self._running or self._warmed or kokoro_ok or ph_ok,
            "ready": self._warmed or kokoro_ok or ph_ok,
            "warmed": self._warmed,
            "port": VOICE_DEFAULT_PORT,
            "pid": os.getpid() if self._running else None,
            "tts_engine": tts_label,
            "stt_model": stt_label,
            "default_stt": default_stt,
            "default_tts": default_tts,
            "default_tts_engine": "kokoro" if kokoro_ok else "phonon",
            "kokoro_fp32_available": kokoro_fp32,
            "phonon_available": ph_ok,
            "phonon_models": PHONON_MODELS,
            "silero_vad_available": self.is_silero_installed(),
            "tinyasr_available": self.is_tinyasr_installed(),
            "tinyasr_fa_available": self.is_tinyasr_fa_installed(),
            "persian_tts_available": self.is_persian_tts_installed(),
            "persian_voices": PERSIAN_PIPER_VOICES,
            "moonshine_available": self.is_moonshine_installed(),
            "piper_available": self.is_piper_installed(),
            "kokoro_available": kokoro_ok,
            "clone_available": ov2_ok,
            "clone_engine": "openvoice-v2 + phonon-31m (MIT, 0-VRAM neural, ZERO HF_TOKEN!)" if ov2_ok else "unavailable",
            "clone_neural_active": ov2_ok,
            "clone_requires_hf_token": False,
            "instant_voices": PHONON_VOICES if ph_ok else LEGACY_PIPER_VOICES,
            "pocket_voices": POCKET_PRESET_VOICES,
            "legacy_piper_voices": LEGACY_PIPER_VOICES,
            "voices": kokoro_voices,
            "custom_voices": custom_voices,
            "zero_vram": True,
            "uptime_s": round(time.monotonic() - self._started_at, 1) if (self._running and self._started_at) else None,
            "last_error": self._last_error,
            "models_dir": str(VOICE_AVX2_DIR),
            "voices_dir": str(VOICES_DIR),
        }

    async def voices_payload(self) -> dict[str, Any]:
        kokoro_voices = await asyncio.to_thread(self._all_kokoro_voices)
        ph_ok = self.is_phonon_available()
        ov2_ok = self.is_openvoice_installed()
        return {
            "instant_voices": PHONON_VOICES if ph_ok else LEGACY_PIPER_VOICES,
            "phonon_models": PHONON_MODELS,
            "pocket_voices": POCKET_PRESET_VOICES,
            "kokoro_voices": kokoro_voices,
            "persian_voices": PERSIAN_PIPER_VOICES,
            "legacy_piper_voices": LEGACY_PIPER_VOICES,
            "custom_voices": self.list_custom_voices(),
            "stt_models": STT_MODELS,
            "default_stt": "tinyasr" if self.is_tinyasr_installed() else ("moonshine" if self.is_moonshine_installed() else "base.en"),
            "default_tts": "af_heart" if (self.is_kokoro_fp32_installed() or KOKORO_MODEL_PATH.exists()) else ("phonon_default" if ph_ok else "alba"),
            "default_tts_engine": "kokoro" if (self.is_kokoro_fp32_installed() or KOKORO_MODEL_PATH.exists()) else "phonon",
            "kokoro_fp32_available": self.is_kokoro_fp32_installed(),
            "phonon_available": ph_ok,
            "tinyasr_available": self.is_tinyasr_installed(),
            "tinyasr_fa_available": self.is_tinyasr_fa_installed(),
            "persian_tts_available": self.is_persian_tts_installed(),
            "silero_vad_available": self.is_silero_installed(),
            "warmed": self._warmed,
            "clone_available": ov2_ok,
            "clone_engine": "openvoice-v2 + phonon-31m (MIT, 0-VRAM neural, ZERO HF_TOKEN!)" if ov2_ok else "unavailable",
            "clone_neural_active": ov2_ok,
            "clone_requires_hf_token": False,
        }

    async def start(self, tts_engine: str = "phonon", threads: int = 8) -> dict[str, Any]:
        async with self._lock:
            self._last_error = None
            await asyncio.to_thread(self._prewarm_sync)
            return {
                "ok": True,
                "message": "0-VRAM Studio Voice ready (Phonon-31M ~13ms + OpenVoice V2 neural cloning + Silero/Moonshine ~95ms STT).",
                "status": await self.status(),
            }

    async def stop(self) -> dict[str, Any]:
        async with self._lock:
            self._phonon_models.clear()
            self._ov2 = None
            self._ov2_hps = None
            self._ov2_src_se = None
            self._ov2_se_cache.clear()
            self._kokoro = None
            self._tinyasr = None
            self._tinyasr_fa = None
            self._moonshine = None
            self._piper_voices.clear()
            self._whispers.clear()
            self._running = False
            self._warmed = False
            self._started_at = None
            return {"ok": True, "message": "0-VRAM Voice unloaded from RAM.", "status": await self.status()}

    async def shutdown(self) -> None:
        if self._prewarm_task and not self._prewarm_task.done():
            self._prewarm_task.cancel()
        await self.stop()

    def _clone_voice_sync(self, audio_bytes: bytes, name: str, filename: str) -> dict[str, Any]:
        import soundfile as sf  # type: ignore[import-not-found]
        import torch  # type: ignore[import-not-found]
        slug = _slugify(name)
        vdir = VOICES_DIR / slug
        counter, base_slug = 2, slug
        while vdir.exists():
            slug = f"{base_slug}-{counter}"
            vdir = VOICES_DIR / slug
            counter += 1
        vdir.mkdir(parents=True, exist_ok=True)
        wav_path = vdir / "reference.wav"

        audio, sr = _decode_to_float32(audio_bytes)
        duration_s = round(float(len(audio)) / max(1, sr), 2)
        sf.write(str(wav_path), audio, sr, format="WAV", subtype="PCM_16")

        neural_ready, engine_used = False, "unavailable"
        if self.is_openvoice_installed():
            se = self._extract_ov2_se_sync(audio, sr, max_sec=15.0)
            torch.save(se, str(vdir / "se.pt"))
            self._ov2_se_cache[slug] = se
            neural_ready = True
            engine_used = "openvoice-v2+phonon-31m"

        meta = {
            "id": slug, "slug": slug, "name": (name or slug).strip(),
            "wav_path": str(wav_path), "source_filename": filename,
            "engine": engine_used, "neural_ready": neural_ready,
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "duration_s": duration_s, "sample_rate": sr,
        }
        (vdir / "meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
        return meta

    async def clone_voice(self, audio_bytes: bytes, name: str, filename: str = "sample.wav") -> dict[str, Any]:
        if not audio_bytes:
            return {"ok": False, "error": "Empty audio sample."}
        try:
            meta = await asyncio.to_thread(self._clone_voice_sync, audio_bytes, name, filename)
            return {
                "ok": True,
                "voice": meta,
                "message": f"Cloned '{meta['name']}' with OpenVoice V2 neural tone-color embedding (0-VRAM CPU, ~0.6–1.0s per reply!).",
            }
        except Exception as exc:
            self._last_error = str(exc)
            return {"ok": False, "error": str(exc)}

    def delete_voice(self, voice_id: str) -> tuple[bool, str]:
        safe_id = Path(voice_id).name
        if not safe_id or safe_id in (".", ".."):
            return False, "Invalid voice id."
        target = VOICES_DIR / safe_id
        if not target.exists() or not target.is_dir():
            return False, f"Voice '{safe_id}' not found."
        shutil.rmtree(target)
        self._ov2_se_cache.pop(safe_id, None)
        return True, f"Deleted custom voice '{safe_id}'."

    def _synthesize_phonon_sync(
        self, text: str, voice_id: str, quant: str = "q8_0", temperature: float = 0.72, speed: float = 1.0
    ) -> tuple[np.ndarray, int, str]:
        ph = self._load_phonon_sync(quant, temperature=temperature)
        if ph is None:
            raise RuntimeError("Gradium Phonon-31M (ptts) unavailable.")
        v_name = PHONON_VOICE_MAP.get(voice_id, "default")
        try:
            samples = np.asarray(ph.synth(text[:1200], voice=v_name), dtype=np.float32)
        except Exception:
            v_name = "default"
            samples = np.asarray(ph.synth(text[:1200], voice="default"), dtype=np.float32)
        sr = int(ph.sample_rate)
        samples = _apply_atempo_speed(samples, sr, speed)
        t_bucket = round(max(0.2, min(1.0, float(temperature or 0.72))), 1)
        return samples, sr, f"phonon-31m-{ph.quant}@t{t_bucket:.1f}:{v_name}"

    def _synthesize_piper_sync(self, text: str, voice_id: str, speed: float) -> bytes:
        import soundfile as sf  # type: ignore[import-not-found]
        try:
            from piper_tts.config import SynthesisConfig  # type: ignore[import-not-found]
        except ImportError:
            from piper.config import SynthesisConfig  # type: ignore[import-not-found]
        pv = self._load_piper_sync(voice_id)
        syn_cfg = SynthesisConfig(
            length_scale=max(0.55, min(1.65, 1.0 / max(0.6, min(1.8, float(speed))))),
            noise_scale=0.667,
            noise_w_scale=0.8,
        )
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            pv.synthesize_wav(text[:2200], wf, syn_config=syn_cfg)
        # Trim bloated lead/trail silence so consecutive Persian/English sentences flow tightly
        raw_arr, sr = _decode_to_float32(buf.getvalue())
        trimmed = _trim_speech_silence(raw_arr, sr, lead_ms=25.0, trail_ms=75.0)
        out_buf = io.BytesIO()
        sf.write(out_buf, trimmed, sr, format="WAV", subtype="PCM_16")
        return out_buf.getvalue()

    def _synthesize_kokoro_sync(self, text: str, voice: str, speed: float, blend: str | None = None) -> bytes:
        import soundfile as sf  # type: ignore[import-not-found]
        from backend.services.tts_normalizer import normalize_for_speech_segments
        kokoro = self._load_kokoro_sync()
        avail = set(kokoro.get_voices())
        blend_parts = _parse_blend(blend)
        style_arg: Any = None
        if blend_parts:
            valid = [(v, w) for v, w in blend_parts if v in avail]
            if valid:
                ws = sum(w for _, w in valid)
                acc = None
                for vn, w in valid:
                    st = np.asarray(kokoro.get_voice_style(vn), dtype=np.float32) * (w / ws)
                    acc = st if acc is None else (acc + st)
                style_arg = acc
        if style_arg is None:
            style_arg = voice if voice in avail else ("af_heart" if "af_heart" in avail else next(iter(avail)))

        spd = max(0.6, min(1.8, float(speed)))
        v_str = style_arg if isinstance(style_arg, str) else (voice or "af_heart")
        is_gb = v_str.startswith(("bf_", "bm_"))
        kokoro_lang = "en-gb" if is_gb else "en-us"
        # Use Kokoro's REAL native training G2P (misaki[en] + EspeakFallback) instead of raw espeak-ng!
        # Eliminates word-by-word ˈ stress and restores genuine rising ? question intonation & fluid phrasing.
        g2p = self._get_misaki_g2p(british=is_gb)
        segs = normalize_for_speech_segments(text[:2200], dash_pause_ms=0)
        if not segs:
            segs = [(text[:2200], 0)]
        chunks: list[np.ndarray] = []
        sr_out = 24000
        for seg_txt, pause_ms in segs:
            use_phonemes = False
            synth_input = seg_txt
            if g2p is not None:
                try:
                    ph_str, _ = g2p(seg_txt)
                    ph_str = (ph_str or "").replace("❓", "").strip()
                    if ph_str:
                        synth_input = ph_str
                        use_phonemes = True
                except Exception:
                    use_phonemes = False
            seg_wav, sr = kokoro.create(
                synth_input,
                voice=style_arg,
                speed=spd,
                lang=kokoro_lang,
                is_phonemes=use_phonemes,
                sentence_pause=0.0,
                clause_pause=0.0,
            )
            sr_out = int(sr)
            arr = _trim_speech_silence(np.asarray(seg_wav, dtype=np.float32).reshape(-1), sr_out, lead_ms=24.0, trail_ms=72.0)
            chunks.append(arr)
            if pause_ms > 0:
                chunks.append(np.zeros(int(sr_out * pause_ms / 1000.0), dtype=np.float32))
        samples = np.concatenate(chunks) if len(chunks) > 1 else chunks[0]
        buf = io.BytesIO()
        sf.write(buf, samples, sr_out, format="WAV", subtype="PCM_16")
        return buf.getvalue()

    def _synthesize_cloned_sync(
        self, text: str, custom_meta: dict[str, Any], quant: str = "q8_0", temperature: float = 0.72, speed: float = 1.0
    ) -> tuple[bytes, str]:
        import soundfile as sf  # type: ignore[import-not-found]
        ph = self._load_phonon_sync(quant, temperature=temperature)
        if ph is None:
            raise RuntimeError("Phonon-31M unavailable for OpenVoice V2 base generation.")
        tgt_se = self._ensure_custom_ov2_se(custom_meta)
        src_audio = np.asarray(ph.synth(text[:1200], voice="default"), dtype=np.float32)
        src_sr = int(ph.sample_rate)
        if tgt_se is not None and self.is_openvoice_installed():
            out_audio, out_sr = self._convert_ov2_sync(src_audio, src_sr, tgt_se, ph, tau=0.35)
            label = f"openvoice-v2:{custom_meta['id']}"
        else:
            out_audio, out_sr = src_audio, src_sr
            label = f"phonon-31m-{ph.quant}:default"
        out_audio = _apply_atempo_speed(out_audio, out_sr, speed)
        buf = io.BytesIO()
        sf.write(buf, out_audio, out_sr, format="WAV", subtype="PCM_16")
        return buf.getvalue(), label

    def _synthesize_sync(
        self, text: str, voice: str, speed: float, engine: str, blend: str | None, phonon_quant: str | None, temperature: float = 0.72
    ) -> tuple[bytes, str]:
        import soundfile as sf  # type: ignore[import-not-found]
        from backend.services.tts_normalizer import is_persian_text, normalize_for_speech
        raw_text = text
        q = phonon_quant if (phonon_quant in VALID_PHONON_QUANTS) else "q8_0"
        custom_map = {str(v["id"]).lower(): v for v in self.list_custom_voices()}
        target = _route_voice_engine(voice, engine, blend, custom_map)
        kokoro_tag = "kokoro-fp32" if KOKORO_FP32_PATH.exists() else "kokoro-int8"
        text = normalize_for_speech(raw_text) or raw_text

        # 0. Persian (Farsi) Piper ONNX TTS — explicit Persian voice OR automatic routing when text is Persian!
        if (target == "piper_fa" or is_persian_text(raw_text)) and self.is_persian_tts_installed():
            fa_vid = voice if voice in PERSIAN_VOICE_IDS else "fa_amir"
            return self._synthesize_piper_sync(text, fa_vid, speed), f"piper-fa:{fa_vid}"

        # 1. Real OpenVoice V2 + Phonon-31M neural voice cloning (MIT, zero HF_TOKEN, ~0.6-1.0s CPU!)
        if target == "clone":
            custom_meta = custom_map.get((voice or "").strip().lower())
            if custom_meta is not None:
                return self._synthesize_cloned_sync(text, custom_meta, quant=q, temperature=temperature, speed=speed)

        # 2. Pocket-TTS presets (true end-to-end neural LM with natural rising ? questions + silence trimmed!)
        if target == "pocket":
            try:
                from pocket_tts import TTSModel  # type: ignore[import-not-found]
                if self._pocket is None and not self._pocket_checked:
                    self._pocket_checked = True
                    try:
                        self._pocket = TTSModel.load_model()
                    except Exception:
                        self._pocket = None
                if self._pocket is not None:
                    v_state = self._pocket_state_cache.get(voice)
                    if v_state is None:
                        v_state = self._pocket.get_state_for_audio_prompt(voice)
                        self._pocket_state_cache[voice] = v_state
                    wav_t = self._pocket.generate_audio(v_state, text[:1200])
                    arr = np.asarray(wav_t.detach().cpu().numpy() if hasattr(wav_t, "detach") else wav_t, dtype=np.float32).reshape(-1)
                    sr = int(getattr(self._pocket, "sample_rate", 24000))
                    # Trim Pocket-TTS's massive 642ms lead & 257ms trail silence -> crisp 26ms / 75ms!
                    arr = _trim_speech_silence(arr, sr, lead_ms=26.0, trail_ms=75.0)
                    arr = _apply_atempo_speed(arr, sr, speed)
                    buf = io.BytesIO()
                    sf.write(buf, arr, sr, format="WAV", subtype="PCM_16")
                    return buf.getvalue(), f"pocket-tts:{voice}"
            except Exception as exc:
                self._last_error = f"pocket-tts ({voice}) unavailable: {exc}"
            # Distinct voice mapping via Kokoro so Pocket presets stay audibly distinct offline
            _pocket_kokoro = {
                "alba": "af_heart", "fantine": "af_bella", "cosette": "af_sky",
                "eponine": "af_sarah", "azelma": "af_nicole",
                "marius": "am_adam", "javert": "bm_george", "jean": "am_michael",
            }
            kv = _pocket_kokoro.get((voice or "").lower(), "af_heart")
            return self._synthesize_kokoro_sync(text=raw_text, voice=kv, speed=speed, blend=None), f"{kokoro_tag}:{kv} (pocket:{voice})"

        # 3. #1 Default Expressive TTS: Kokoro-82M FP32 (5.1x RT, 3.9x faster than INT8, 54 voices + 2-voice blend)
        if target == "kokoro":
            return self._synthesize_kokoro_sync(text=raw_text, voice=voice, speed=speed, blend=blend), f"{kokoro_tag}:{voice if not blend else 'blend'}"

        # 4. Explicit legacy Piper FP32
        if target == "piper" and self.is_piper_installed():
            vid = voice if voice in LEGACY_PIPER_MAP else "instant_ryan"
            return self._synthesize_piper_sync(text, vid, speed), f"piper-fp32:{vid}"

        # 5. Optional Turbo Engine: Gradium Phonon-31M (selectable quant q8_0/q4_0/q4k/f32 + temperature + ffmpeg atempo speed!)
        if self.is_phonon_available():
            samples, sr, label = self._synthesize_phonon_sync(
                text, voice if voice in PHONON_VOICE_MAP else "phonon_default",
                quant=q, temperature=temperature, speed=speed,
            )
            buf = io.BytesIO()
            sf.write(buf, samples, sr, format="WAV", subtype="PCM_16")
            return buf.getvalue(), label

        return self._synthesize_kokoro_sync(text=text, voice=voice, speed=speed, blend=blend), kokoro_tag

    def stream_wav_chunks(
        self,
        text: str,
        voice: str = "af_heart",
        speed: float = 1.0,
        engine: str = "auto",
        blend: str | None = None,
        phonon_quant: str | None = "q8_0",
        temperature: float = 0.72,
    ) -> tuple[str, int, Iterator[bytes]]:
        from backend.services.tts_normalizer import normalize_for_speech
        raw_text = text
        q = phonon_quant if (phonon_quant in VALID_PHONON_QUANTS) else "q8_0"
        custom_map = {str(v["id"]).lower(): v for v in self.list_custom_voices()}
        target = _route_voice_engine(voice, engine, blend, custom_map)
        sp = max(0.6, min(1.8, float(speed or 1.0)))
        if target != "kokoro":
            text = normalize_for_speech(raw_text) or raw_text

        if target == "phonon" and self.is_phonon_available():
            ph = self._load_phonon_sync(q, temperature=temperature)
            if ph is not None:
                v_name = PHONON_VOICE_MAP.get(voice, "default")
                sr = int(ph.sample_rate)
                t_bucket = round(max(0.2, min(1.0, float(temperature or 0.72))), 1)

                if abs(sp - 1.0) > 0.02:
                    # Apply pitch-preserving ffmpeg atempo cleanly when speed != 1.0
                    samples = np.asarray(ph.synth(text[:1200], voice=v_name), dtype=np.float32)
                    samples = _apply_atempo_speed(samples, sr, sp)
                    def _gen_ph_fast() -> Iterator[bytes]:
                        yield _wav_stream_header(sr)
                        yield _float32_to_pcm16(samples)
                    return f"phonon-31m-{ph.quant}@t{t_bucket:.1f}:{v_name}", sr, _gen_ph_fast()

                def _gen_ph() -> Iterator[bytes]:
                    yield _wav_stream_header(sr)
                    try:
                        for chunk in ph.stream(text[:1200], voice=v_name):
                            yield _float32_to_pcm16(np.asarray(chunk, dtype=np.float32))
                    except Exception:
                        samples = np.asarray(ph.synth(text[:1200], voice="default"), dtype=np.float32)
                        yield _float32_to_pcm16(samples)

                return f"phonon-31m-{ph.quant}@t{t_bucket:.1f}:{v_name}", sr, _gen_ph()

        wav_bytes, label = self._synthesize_sync(text, voice, speed, engine, blend, phonon_quant=q, temperature=temperature)

        def _gen_once() -> Iterator[bytes]:
            yield wav_bytes

        return label, 22050 if label.startswith("openvoice-v2") else 24000, _gen_once()

    def _transcribe_sync(self, audio_bytes: bytes, model_name: str = "tinyasr") -> tuple[str, str, str]:
        samples, _ = _decode_to_float32(audio_bytes, target_sr=16000)
        trimmed = self._vad_trim_sync(samples)
        if trimmed.size < 1600:
            used_def = "tinyasr" if self.is_tinyasr_installed() else "moonshine"
            return "", used_def, "silero-vad-silence"

        req_m = (model_name or "").strip().lower()
        if req_m in ("tinyasr-fa", "fa", "persian", "farsi") and self.is_tinyasr_fa_installed():
            try:
                rec = self._load_tinyasr_fa_sync()
                stream = rec.create_stream()
                stream.accept_waveform(16000, trimmed)
                rec.decode_stream(stream)
                return str(stream.result.text).strip(), "tinyasr-fa", "silero+telegram-tinyasr-fa-int8"
            except Exception as exc:
                self._last_error = f"tinyasr-fa fallback: {exc}"

        if req_m in ("tinyasr", "telegram", "telegram-tinyasr", "") and self.is_tinyasr_installed():
            try:
                rec = self._load_tinyasr_sync()
                stream = rec.create_stream()
                stream.accept_waveform(16000, trimmed)
                rec.decode_stream(stream)
                return str(stream.result.text).strip(), "tinyasr", "silero+telegram-tinyasr-int8"
            except Exception as exc:
                self._last_error = f"tinyasr fallback: {exc}"

        if req_m in ("moonshine", "instant", "tinyasr", "telegram", "") and self.is_moonshine_installed():
            try:
                rec = self._load_moonshine_sync()
                stream = rec.create_stream()
                stream.accept_waveform(16000, trimmed)
                rec.decode_stream(stream)
                return str(stream.result.text).strip(), "moonshine", "silero+moonshine-tiny-int8"
            except Exception as exc:
                self._last_error = f"moonshine fallback: {exc}"

        use_name = model_name if model_name in ("tiny.en", "base.en", "small.en") else "base.en"
        try:
            model = self._load_whisper_sync(use_name)
        except Exception:
            use_name = "base.en"
            model = self._load_whisper_sync(use_name)
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            import soundfile as sf  # type: ignore[import-not-found]
            sf.write(tf.name, trimmed, 16000, format="WAV", subtype="PCM_16")
            tmp_path = tf.name
        try:
            segments, _info = model.transcribe(tmp_path, beam_size=1, best_of=1, vad_filter=False)
            return " ".join(seg.text.strip() for seg in segments if seg.text.strip()).strip(), use_name, f"silero+whisper-{use_name}-int8"
        finally:
            try:
                os.remove(tmp_path)
            except OSError:
                pass

    async def synthesize(
        self,
        text: str,
        voice: str = "af_heart",
        speed: float = 1.0,
        engine: str = "auto",
        blend: str | None = None,
        phonon_quant: str | None = "q8_0",
        temperature: float = 0.72,
    ) -> tuple[bool, bytes, str, str, float]:
        if not self.is_installed():
            return False, b"", "No CPU TTS model installed.", "none", 0.0
        t0 = time.perf_counter()
        try:
            if not self._running:
                self._running = True
                self._started_at = time.monotonic()
            wav, used_engine = await asyncio.to_thread(
                self._synthesize_sync, text, voice, speed, engine, blend, phonon_quant, temperature
            )
            return True, wav, "", used_engine, round((time.perf_counter() - t0) * 1000.0, 1)
        except Exception as exc:
            self._last_error = str(exc)
            return False, b"", str(exc), "error", round((time.perf_counter() - t0) * 1000.0, 1)

    async def transcribe(
        self,
        audio_bytes: bytes,
        filename: str = "mic.wav",
        content_type: str = "audio/wav",
        model: str = "tinyasr",
    ) -> dict[str, Any]:
        t0 = time.perf_counter()
        try:
            if not self._running:
                self._running = True
                self._started_at = time.monotonic()
            text, used_model, used_engine = await asyncio.to_thread(self._transcribe_sync, audio_bytes, model)
            return {"ok": True, "text": text, "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 1), "model": used_model, "engine": used_engine}
        except Exception as exc:
            self._last_error = str(exc)
            return {"ok": False, "text": "", "error": str(exc), "model": model, "engine": "error"}
