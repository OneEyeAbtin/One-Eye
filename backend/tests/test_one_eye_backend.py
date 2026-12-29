"""Tests for Sprint 10 ONE-EYE Chat fixes, Phonon-31M 14ms Studio TTS, Silero VAD + Moonshine STT (<350ms on 10s noise), Pi Agent bridge, and Legacy route."""
import asyncio
import io
import json
import time

import numpy as np
import soundfile as sf

from backend.config import LEGACY_COCKPIT_INDEX
from backend.schemas import ChatMessage, ChatStreamRequest
from backend.services.bench_runner import _ThinkTagSplitter, stream_chat_sse
from backend.services.pi_runner import PiAgentManager
from backend.services.voice_mgr import VoiceSidecarManager, _parse_blend


def test_think_tag_splitter_across_chunks():
    sp = _ThinkTagSplitter()
    events = []
    for chunk in ["<thi", "nk>step 1 ", "and 2</th", "ink>Hello ", "world!"]:
        events.extend(sp.feed(chunk))
    events.extend(sp.flush())
    assert "".join(t for k, t in events if k == "thinking") == "step 1 and 2"
    assert "".join(t for k, t in events if k == "delta") == "Hello world!"


def test_chat_sse_actionable_error_when_engine_stopped():
    async def _run():
        evs = []
        req = ChatStreamRequest(
            messages=[ChatMessage(role="user", content="Hello ONE-EYE")],
            port=19998,
            persona="one-eye",
        )
        async for chunk in stream_chat_sse(req):
            if chunk.startswith("data: "):
                evs.append(json.loads(chunk[6:].strip()))
        return evs

    evs = asyncio.run(_run())
    errs = [e for e in evs if e.get("type") == "error"]
    assert errs and ("IGNITE" in errs[0]["message"] or "19998" in errs[0]["message"])
    assert evs[-1]["type"] == "done"


def test_blend_parser():
    parts = _parse_blend("af_heart:0.6+am_adam:0.4")
    assert len(parts) == 2 and abs(parts[0][1] - 0.6) < 1e-6 and abs(parts[1][1] - 0.4) < 1e-6


def test_legacy_cockpit_snapshot_exists():
    assert LEGACY_COCKPIT_INDEX.is_file() and LEGACY_COCKPIT_INDEX.stat().st_size == 475597


def test_pi_agent_open_terminal_dry_run_no_semicolons():
    mgr = PiAgentManager()
    res = mgr.open_terminal(cwd=r"D:\one-eye", initial_prompt="Check git status", dry_run=True)
    assert res["ok"] is True
    assert res["launched"] is False
    assert ";" not in res["command"]
    assert "launch_pi_chat.ps1" in res["command"]


def test_sprint10_phonon_tts_and_silero_vad_moonshine_stt():
    vm = VoiceSidecarManager()

    async def _run():
        st = await vm.status()
        assert st["zero_vram"] is True
        assert st["kokoro_fp32_available"] is True
        assert st["phonon_available"] is True
        assert st["silero_vad_available"] is True
        assert st["moonshine_available"] is True
        assert st["tinyasr_available"] is True
        assert st["default_tts"] == "af_heart"
        assert st["default_stt"] == "tinyasr"
        assert len(st["voices"]) >= 50

        # Warm Phonon-31M Studio Instant TTS
        ok, wav_w, err, eng, _ = await vm.synthesize("OK.", voice="phonon_default", engine="instant")
        assert ok is True and wav_w[:4] == b"RIFF", f"Phonon warm failed: {err}"
        assert "phonon-31m" in eng

        # Timed full clause synth + streaming TTFA (speed=1.0 bypasses atempo subprocess for raw engine latency)
        ok, wav_fast, err, eng, ms_tts = await vm.synthesize(
            "Systems online. Ready for your command.",
            voice="phonon_default",
            engine="instant",
            speed=1.0,
        )
        assert ok is True and wav_fast[:4] == b"RIFF"
        print(f"\n[BENCH] Phonon-31M full 39ch TTS: {ms_tts:.1f} ms ({eng})")
        assert ms_tts < 550.0, f"Phonon full TTS too slow: {ms_tts}ms"

        # Streaming TTFA check
        t0 = time.perf_counter()
        lbl, sr, it = vm.stream_wav_chunks("Systems online. Ready for your command.", voice="phonon_default", engine="instant", speed=1.0)
        hdr = next(it)
        first_pcm = next(it)
        ttfa_ms = (time.perf_counter() - t0) * 1000.0
        print(f"[BENCH] Phonon-31M stream TTFA: {ttfa_ms:.1f} ms ({lbl}, sr={sr}, pcm={len(first_pcm)}B)")
        assert hdr[:4] == b"RIFF" and len(first_pcm) > 0 and ttfa_ms < 250.0

        # Decode synthesized speech, pad to 10s with laptop fan-noise level (0.02 RMS)
        speech_np, sr_in = sf.read(io.BytesIO(wav_fast), dtype="float32")
        rng = np.random.default_rng(42)
        pad_pre = rng.normal(0, 0.018, sr_in * 3).astype(np.float32)
        pad_post = rng.normal(0, 0.018, sr_in * 5).astype(np.float32)
        noisy_10s = np.concatenate([pad_pre, speech_np, pad_post])
        buf_noisy = io.BytesIO()
        sf.write(buf_noisy, noisy_10s, sr_in, format="WAV", subtype="PCM_16")

        # Warm VAD + Moonshine
        await vm.transcribe(buf_noisy.getvalue(), model="moonshine")
        stt = await vm.transcribe(buf_noisy.getvalue(), model="moonshine")
        assert stt["ok"] is True
        print(f"[BENCH] Silero+Moonshine 10s fan-noise STT: {stt['elapsed_ms']:.1f} ms -> {stt['text']!r} ({stt['engine']})")
        assert stt["elapsed_ms"] < 350.0, f"10s noisy STT exceeded 350ms: {stt['elapsed_ms']}ms"
        assert "system" in stt["text"].lower() or "online" in stt["text"].lower()

        # 10s pure fan noise -> instant empty, zero hallucination!
        pure_noise = rng.normal(0, 0.02, 16000 * 10).astype(np.float32)
        buf_sil = io.BytesIO()
        sf.write(buf_sil, pure_noise, 16000, format="WAV", subtype="PCM_16")
        stt_sil = await vm.transcribe(buf_sil.getvalue(), model="moonshine")
        print(f"[BENCH] Silero 10s pure fan-noise STT: {stt_sil['elapsed_ms']:.1f} ms -> {stt_sil['text']!r} ({stt_sil['engine']})")
        assert stt_sil["ok"] is True and stt_sil["text"] == "" and stt_sil["elapsed_ms"] < 250.0

    asyncio.run(_run())
