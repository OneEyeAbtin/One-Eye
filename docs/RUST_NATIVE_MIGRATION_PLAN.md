# ONE-EYE Native Rust Desktop App — Architecture & Migration Plan

> [!TIP]
> **Short answer: YES — 100% feasible and a massive upgrade.**
> Moving ONE-EYE from a Python FastAPI server + browser tab to a genuine native Windows Rust `.exe` cuts idle RAM by ~250–350 MB, eliminates the Python GIL and cold-start lag (`<180 ms` boot), enables **system-wide Push-to-Talk hotkeys** + **Windows System Tray** even when minimized, and runs your 0-VRAM AVX2 voice models (`TinyASR EN/FA`, `Kokoro`, `Piper FA`, `Silero VAD`) directly in native Rust via `ort` (ONNX Runtime C++ FFI) + `cpal` (WASAPI audio).

---

## 1. Two Viable Rust Architectures (Pick One Before Coding)

| Dimension | Option A: **Tauri v2** (100% Rust Backend + Native WebView2 UI) *(Recommended)* | Option B: **100% Pure Rust** (`egui` / `iced` + `wgpu` Shaders, Zero WebView) |
| :--- | :--- | :--- |
| **Genuine Native `.exe`?** | **Yes** — single native Windows app (`one-eye.exe`, ~18–24 MB), frameless window, system tray, global Win32 hotkeys, zero localhost port / browser tab needed | **Yes** — single self-contained native `.exe` (~15–22 MB), zero WebView2/Chromium runtime |
| **Idle RAM Overhead** | ~140–190 MB (shares OS Edge WebView2) | **~45–75 MB** (lowest possible on Windows) |
| **VRAM Overhead** | ~30–60 MiB (WebGL2/WebGPU inside WebView2) | **~18–35 MiB** (raw `wgpu` DX12 compute/render passes) |
| **Visual Fidelity & Effort** | **Keeps 100% of our visual work immediately**: `ONE-EYE 3D`, `BH CLASSIC`, `BH KERR`, `TOKAMAK`, `ASCII`, **real `@mdrbx/nerv-ui` (`NERV // MAGI-01`)**, `/legacy`, all 12 themes, Markdown/code blocks, and RTL Persian chat | Must **rewrite every UI view & component from scratch** in Rust (`ONE-EYE` + `NERV // MAGI-01` polygonal triad/spectrum/hexfield/waveform + `Voice Studio` + `Launch Bay` + `Systems` + RTL Persian shaping via `cosmic-text`) |
| **Shader & Animation Perf** | 60–120 FPS (already `<12%` GPU with Sprint 27 Kerr overhaul) | Native **120+ FPS** DX12 `wgpu` WGSL shaders with sub-millisecond frame pacing |
| **Voice Stack (`0 MiB` VRAM)** | **100% Rust**: `cpal` (WASAPI mic/speaker) + `ort` (Silero VAD, TinyASR EN/FA, Kokoro FP32, Piper FA) — **zero HTTP/WAV round-trip overhead!** | **100% Rust**: identical `cpal` + `ort` native audio pipeline |
| **Estimated Build Time** | **2–3 Sprints** (keeps UI intact while replacing 100% of Python backend) | **6–9 Sprints** (full ground-up rewrite of both backend and all 4 UIs) |

> [!IMPORTANT]
> **Recommendation:** Start with **Option A (Tauri v2 — 100% Rust core)** first, with all engine, telemetry, and voice crates cleanly decoupled inside a Cargo workspace (`crates/oneeye-core`, `crates/oneeye-voice`, `crates/oneeye-telemetry`, `crates/oneeye-llm`). Because the core crates have zero Tauri dependency, you get a real native `.exe` in days — and if you later want a zero-WebView `wgpu` + `egui` shell (**Option B**), it plugs straight into the exact same Rust crates without rewriting a single line of backend or voice code!

---

## 2. Target Cargo Workspace Architecture

```mermaid
flowchart TB
    subgraph Workspace["one-eye-rs/ (Cargo Workspace)"]
        direction TB
        SHELL["apps/oneeye-tauri (Option A)\nOR apps/oneeye-wgpu (Option B)"]
        CORE["crates/oneeye-core\nProcess Supervisor · Win32 Job Objects\nHIGH_PRIORITY_CLASS · Profile & Prompt Vault"]
        TELEM["crates/oneeye-telemetry\nnvml-wrapper · windows DXGI COM\nSysinfo P/E-Core · 4Hz Ring Buffer"]
        VOICE["crates/oneeye-voice\ncpal (WASAPI) · ort (AVX2 CPU)\nSilero VAD · TinyASR EN/FA · Kokoro · Piper FA"]
        LLM["crates/oneeye-llm\nreqwest SSE Streaming · Tool Calling\nWeb Search · HF API · Pi Agent Runner"]
    end

    SHELL --> CORE
    SHELL --> TELEM
    SHELL --> VOICE
    SHELL --> LLM

    CORE -->|"Spawns & Guards (0 orphans)"| ENGINES["strata-poly.exe / llama-server.exe / RustingStrata"]
    VOICE -->|"0 MiB VRAM · Direct PCM Audio"| AUDIO["Windows WASAPI Mic & Speakers"]
    TELEM -->|"Zero-alloc FFI"| HW["RTX 4060 NVML + DXGI + i9-14900HX"]
```

---

## 3. Exact Rust Crate Stack (Hardware-Matched to i9-14900HX AVX2 + RTX 4060 8 GB)

| Subsystem | Current Python Implementation | Native Rust Replacement | Key Benefit |
| :--- | :--- | :--- | :--- |
| **Async Runtime** | `uvicorn` + `asyncio` | `tokio` (`multi_thread`) | Sub-ms latency, zero GIL contention |
| **GPU Telemetry** | `ctypes` NVML + `ctypes` DXGI | `nvml-wrapper` + `windows` crate (`IDXGIFactory4` / `IDXGIAdapter3::QueryVideoMemoryInfo`) | Type-safe zero-overhead WDDM budget & NVML reads at `<0.1%` CPU |
| **Host Telemetry** | `psutil` | `sysinfo` + Win32 `GetPerformanceInfo` | Exact P-Core (0–15) vs E-Core (16–31) + DDR5 + pagefile |
| **Process Supervisor** | `subprocess` + `ctypes` Win32 Job | `tokio::process` + `windows` (`CreateJobObjectW`, `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, `HIGH_PRIORITY_CLASS`) | Zero orphaned `strata-poly.exe` processes even on crash |
| **Audio I/O & FFT** | Browser `MediaRecorder` + HTTP WAV upload/download | `cpal` (Windows WASAPI shared low-latency) + `rustfft` | **Eliminates browser audio latency & autoplay bugs**; streams raw PCM straight into VAD/TTS and pushes 64-bin FFT directly to shaders |
| **STT (EN + FA)** | `sherpa-onnx` Python | `sherpa-rs` or direct `ort` (ONNX Runtime v2) + `silero_vad.onnx` + `tinyasr-en` + `tinyasr-fa` | `<110 ms` EN/FA transcription with `0 MiB` VRAM, native AVX2 |
| **TTS (EN + FA)** | `kokoro-onnx` + `misaki` + `piper` + `pocket_tts` | `ort` running `kokoro-v1.0.onnx` + `fa_IR-amir/gyro/ganji.onnx` + Rust/espeak-ng FFI G2P (`espeak-rs`) + optional Candle (`candle-core`) for Pocket-TTS | Native sentence-streaming PCM playback directly into WASAPI with zero HTTP overhead |
| **Global PTT & Tray** | Browser-only button | `global-hotkey` (e.g., `Ctrl+Space` or `Alt+V`) + `tray-icon` | Talk to ONE-EYE while gaming, coding in VS Code, or browsing — hands-free OS companion |
| **LLM & Web Tools** | `httpx` + `ddgs` + `pi_runner.py` | `reqwest` (rustls, `no_proxy()` on `127.0.0.1`!) + `eventsource-stream` + native `pi` runner | Zero Windows proxy/VPN `ConnectTimeout` bugs |
| **3D Shaders (Option B)** | Three.js WebGL2 | `wgpu` (DX12 backend) + WGSL compute/fragment ports of `OneEye`, `BH Classic`, `BH Kerr`, `Tokamak` | 120 FPS, `<5%` GPU, instant shader reload |

---

## 4. Phased Implementation Plan

### Phase 0 — Toolchain Bootstrap (15 mins)
1. Install Rust via `winget install Rustlang.Rustup` (MSVC toolchain `x86_64-pc-windows-msvc` — already compatible with your existing Visual Studio / C++ build tools, or install VS Build Tools C++ workload if absent).
2. Create isolated workspace at `D:\one-eye\one-eye-rs\` (never touching existing `cockpit-app\`, `PolyStrata\`, `strata\`, `llamacpp\`, or legacy reference HTML).

### Phase 1 — Core Telemetry & Engine Supervisor (`oneeye-core` + `oneeye-telemetry`)
1. Port `nvml_ctypes.py` + `dxgi_ctypes.py` + `host_metrics.py` into `oneeye-telemetry` (verified against `nvidia-smi` and WDDM DXGI `7.02 GiB` ceiling).
2. Port `process_mgr.py` + `missions.py` + `config_sync.py` + `linter.py` + `prompts_mgr.py` into `oneeye-core` with Win32 Job Objects, `HIGH_PRIORITY_CLASS` child elevation, live `CTX` override (`16K–512K`), `VIS ON/OFF`, and Pi `models.json` sync.
3. Add Rust unit tests (`cargo test`) mirroring all existing `pytest` suites (DXGI ceiling, poison-key stripping, live `tok/s` parser, mission configs).

### Phase 2 — Native 0-VRAM Audio & Voice Crate (`oneeye-voice`)
1. Implement `cpal` WASAPI capture + playback ring buffer + `rustfft` 64-bin real-time FFT emitter.
2. Load `silero_vad.onnx`, `tinyasr-en-sherpa-onnx`, `tinyasr-fa-sherpa-onnx` (Telegram Persian STT!), `kokoro-v1.0.onnx` (FP32 AVX2 `t=8`), and Persian `fa_IR-amir/gyro/ganji` ONNX directly via `ort`.
3. Port `tts_normalizer.py` (EN + FA normalizer) and silence-trimmer into pure Rust (`<0.2 ms` per sentence).
4. Optional: keep Pocket-TTS / OpenVoice V2 either via `candle-core` (Rust PyTorch-free inference) or a lazy on-demand micro-helper only when voice cloning is invoked.

### Phase 3 — LLM Streaming, Tool Calling & Pi Agent (`oneeye-llm`)
1. Implement OpenAI-compatible SSE client (`127.0.0.1:8080`, `no_proxy()`), 4-round native tool calling (`web_search`, `fetch_url`, `hf_models`, `system_telemetry`, `<tool_call>` XML fallback), and Pi Agent direct `node cli.js` runner.

### Phase 4 — Native App Shell
- **If Option A (Tauri v2):** Wrap our existing Vite/React/Three.js/`@mdrbx/nerv-ui` frontend inside `apps/oneeye-tauri`, swap `fetch('/api/...')` to zero-overhead Tauri IPC commands + streaming events, wire System Tray + Global PTT Hotkey (`Alt+Space`), and compile release `one-eye.exe` (`cargo tauri build`).
- **If Option B (Pure Rust `egui`/`iced` + `wgpu`):** Port the 4 visualizers to WGSL (`wgpu`), build native NERV // MAGI-01 vector panels and ONE-EYE chat with `cosmic-text` (full Persian RTL + English BiDi + monospace code blocks), and compile a single zero-WebView `one-eye.exe`.

### Phase 5 — Verification & Packaging
- Cold-start benchmark (`<250 ms` to interactive window).
- Simultaneous Qwen4-35B-A3B decode + native voice + Kerr Black Hole GPU/VRAM check (`0 MiB` voice VRAM, `<10%` UI GPU, full `66–97+ tok/s` Qwen4 speed, `0` orphaned GPU processes on exit).

---

## Decision Needed From You
Reply with **Option A (Tauri v2 — Rust core + existing ONE-EYE & NERV UIs, fastest to ship)** or **Option B (100% Pure Rust `egui`/`wgpu`, zero WebView2, longer build)** once you want us to install `rustup` and start Phase 1!
