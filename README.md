<div align="center">

<img src="desktop-rust/src-tauri/icons/128x128.png" alt="One-Eye Kakugan Logo" width="112" height="112" />

# ONE-EYE

**Local AI Workstation Cockpit · Evangelion `NERV // MAGI-01` Console · 0-VRAM Bilingual Voice Studio · Native Windows Rust Desktop App**

[![Rust + Tauri v2](https://img.shields.io/badge/Desktop-Rust%20%2B%20Tauri%20v2-ff1e38?style=for-the-badge&logo=rust&logoColor=white)](desktop-rust/)
[![React 19 + Three.js](https://img.shields.io/badge/UI-React%2019%20%2B%20Three.js%20%2B%20GLSL-111118?style=for-the-badge&logo=react&logoColor=2ed4f5)](frontend/)
[![FastAPI + NVML/DXGI](https://img.shields.io/badge/Backend-FastAPI%20%2B%20NVML%2FDXGI-0a110d?style=for-the-badge&logo=fastapi&logoColor=2bd999)](backend/)
[![0-VRAM Voice EN/FA](https://img.shields.io/badge/Voice-0%20MiB%20VRAM%20(EN%20%2B%20Persian)-180f29?style=for-the-badge&logo=audiotechnica&logoColor=a855f7)](#0-vram-bilingual-voice-studio-english--persian)
[![License: MIT](https://img.shields.io/badge/License-MIT-f08724?style=for-the-badge)](LICENSE)

<br />

<img src="assets/hero-kakugan.png" alt="ONE-EYE Kakugan 3D Optical Cockpit" width="100%" />

</div>

---

## Visual Showcase

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/bh-kerr-ultraviolet.png" alt="166 FPS Geodesic Kerr Black Hole" width="100%" />
      <br />
      <b>Geodesic Kerr Black Hole (<code>BH KERR</code>)</b><br />
      <sub>166 FPS · 8.1W GPU · Raymarched Gargantua top/bottom lensing arches + IGN dithering</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/nerv-magi-01.png" alt="Evangelion NERV MAGI-01 Secondary Console" width="100%" />
      <br />
      <b>Evangelion <code>NERV // MAGI-01</code> Secondary UI (<code>/nerv</code>)</b><br />
      <sub>Powered by <code>@mdrbx/nerv-ui</code> · 5 Eva themes · Live MAGI Triad + sticky Neural Comms</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/voice-studio-eva01.png" alt="0-VRAM Bilingual Voice Studio" width="100%" />
      <br />
      <b>0-VRAM Bilingual Voice Studio (English + Persian)</b><br />
      <sub>Telegram TinyASR EN/Persian · Kokoro+Misaki · Pocket-TTS · Persian Piper · OpenVoice V2</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/themes-showcase.png" alt="12 Curated ONE-EYE Color Themes" width="100%" />
      <br />
      <b>12 Curated Themes + Live GLSL Shader Recoloring</b><br />
      <sub>Kakugan, NERV 1995 Amber, EVA-01 Berserk, Stark Cyan, Ultraviolet Synth, Arctic Ghost & more</sub>
    </td>
  </tr>
</table>

---

## Why One-Eye?

Running local 30B–35B MoE models on an 8 GB laptop GPU requires surgical control over WDDM DXGI ceilings, VRAM/RAM expert paging, and zero-VRAM background utilities. **One-Eye** fuses everything into a single fast workstation — available both as a **web cockpit** and as a **7.67 MB native Windows Rust desktop app (`ONE-EYE.exe`)**:

- **5 Audio-Reactive Real-Time Visualizers:**
  1. **`ONE-EYE 3D`** — Procedural Tokyo Ghoul Kakugan anatomical eye (jet-black veined sclera, glowing radial iris stroma, dynamic eyelids, mouse-orbit tracking).
  2. **`BH KERR`** — Geodesic raymarched Kerr singularity with bounding-sphere acceleration, relativistic Doppler beaming, and luminous top & bottom Gargantua arches (**166 FPS / ~8W GPU**).
  3. **`BH CLASSIC`** — Fiery accretion black hole wrapped in 12 obsidian-titanium containment coils.
  4. **`TOKAMAK`** — WebGL2 plasma containment reactor driven by live `tok/s` & VRAM telemetry.
  5. **`ASCII`** — Colorized real-time ASCII optical chamber (`ASCII / DENSE / BLOCKS / 01`).
- **Native Windows Rust Desktop App (`desktop-rust/`):**
  - Genuine standalone Tauri v2 executable (`~7.67 MB`, `~44 MB` host RAM, `400 ms` cold self-boot).
  - Pure-Rust **Win32 Job Object** supervisor (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) guarantees **zero orphaned backend or GPU processes** on exit.
  - **Windows System Tray** (custom Kakugan icon) with 1-click view switching (`ONE-EYE`, `NERV // MAGI-01`, `Voice Studio`, `Classic Legacy`), **Stop GPU Engine**, and clean quit.
  - **System-Wide Global Push-to-Talk Hotkey (`Ctrl+Shift+Space`)** — speak from any app on Windows.
  - **Single-Instance Lock** & pure-Rust loopback TCP boot watcher.
- **Multi-Turn Streaming Chat + Persistent History + Thinking Effort + Agentic Tools + Pi Agent:**
  - **Persistent Multi-Chat History (`≡` Hamburger Slide-Over Drawer):** Atomic disk-backed chat sessions (`/api/chats`) with live search filter, `+ New Chat`, relative timestamps, delete, and smooth GPU-composited open/close slide transitions across both `/` and `/nerv`.
  - **Thinking Effort Customization (`Off | Low | Med | High | XHigh`):** Scales output token budgets up to `24K` (`XHigh`), wires `reasoning_effort` / `chat_template_kwargs` into local LLM chat, and forwards `--thinking <level>` to Pi Agent CLI & terminal sessions.
  - 4-round native OpenAI tool calling (`web_search`, `fetch_url`, `hf_models`, `system_telemetry`) with DuckDuckGo rate-limit cooldown + `primp` Bing failover, VPN Fake-IP-compatible SSRF guard, and streaming `<tool_call>` fallback interceptor.
  - Live **System Prompt Switcher**, **0-VRAM Vision** image upload, **Push-to-Talk (`PTT`)**, **Hands-Free Voice Loop**, smooth UI micro-transitions (CSS Grid Reasoning accordions, popover/toast/message motion, auto-growing composer), and live **Pi Agent** mode.
- **Evangelion `NERV // MAGI-01` Secondary UI (`/nerv`) + Classic Legacy (`/legacy`):**
  - Real `@mdrbx/nerv-ui` components strictly isolated under `.nerv-shell` (zero CSS leakage into `/`) with 5 themes (`1995`, `WILLE`, `MOD`, `MONO`, `BLUE`), hardware-voted **MAGI Triad** (`MELCHIOR-1`, `BALTHASAR-2`, `CASPER-3`), **Model Signature** spectrum, **Neural Sync Harmonics**, **A.T. Field HexField**, **Plug Depth Gauge**, and sticky full-height comms.

---

## 0-VRAM Bilingual Voice Studio (English + Persian)

Every speech model runs strictly on AVX2 CPU (**`0 MiB` GPU VRAM**) so local LLMs keep 100% of your VRAM budget:

| Capability | Engine | Latency / Speed | VRAM | Notes |
| :--- | :--- | :---: | :---: | :--- |
| **English STT** | Telegram `TinyASR` EN INT8 (`sherpa-onnx` + Silero VAD) | `~145 ms` (`22× RT`) | `0 MiB` | Punctuated technical English |
| **Persian STT** | Telegram `TinyASR` Persian (`fa`) INT8 (`sherpa-onnx` + Silero VAD) | `~91 ms` (`42× RT`) | `0 MiB` | Exported from `TelegramMessenger/TinyASR` (`en-fa → fa`), full `؟` / `،` |
| **English TTS (54 voices)** | **Kokoro-82M FP32 + Misaki G2P** | `~750 ms` (`4.5–5.1× RT`) | `0 MiB` | Real Kokoro training G2P + 2-voice blender + silence trim (`24ms/72ms`) |
| **Natural `?` Prosody TTS** | **Kyutai Pocket-TTS 4.0.1** (8 offline voices) | `3.3× RT` | `0 MiB` | End-to-end neural LM (zero phonemizer), trimmed silence (`14ms/67ms`) |
| **Persian TTS** | **Piper ONNX (`Amir`, `Gyro`, `Ganji`)** | `~111 ms` (`19× RT`) | `0 MiB` | Auto-detects Persian replies & routes automatically |
| **Voice Cloning** | **OpenVoice V2 + Phonon-31M** | `0.6–1.0 s` | `0 MiB` | MIT, completely offline, zero `HF_TOKEN` |

---

## System Architecture

```mermaid
flowchart TB
    subgraph Rust["Native Rust Desktop Shell (ONE-EYE.exe · Tauri v2)"]
        TRAY["System Tray + Single Instance"]
        PTT["Global Hotkey (Ctrl+Shift+Space)"]
        JOB["Win32 Job Object Supervisor"]
        WV["Hardware-Accelerated WebView2"]
    end

    subgraph Web["React 19 + Three.js + @mdrbx/nerv-ui SPA"]
        PRIMARY["ONE-EYE Cockpit (/)<br/>5 Visualizers · 12 Themes · Chat + Pi"]
        NERV["NERV // MAGI-01 (/nerv)<br/>5 Eva Themes · Sticky Comms"]
        VOICEUI["Voice Studio<br/>EN & Persian STT/TTS · Cloner"]
    end

    subgraph Core["FastAPI Local Daemon (127.0.0.1:8787)"]
        TEL["NVML + Win32 DXGI + Host Telemetry (4Hz WS)"]
        SUP["Single-GPU Engine Supervisor<br/>PolyStrata · llama.cpp · RustingStrata"]
        VENG["0-VRAM AVX2 CPU Voice Engine<br/>TinyASR EN/FA · Kokoro+Misaki · Pocket-TTS · Piper FA"]
        TOOLS["Streaming Chat + Web Search + HF API + Pi Runner"]
    end

    WV --> Web
    JOB -->|"Manages cleanly (0 orphans)"| Core
    TRAY --> WV
    PTT --> WV
    Web <-->|"REST + WebSocket + SSE"| Core
    SUP -->|"1 Active GPU Process"| GPU["NVIDIA RTX GPU (NVML/DXGI Guarded)"]
```

---

## Verified Hardware Benchmarks

Measured on **Windows 11 · RTX 4060 Laptop 8 GB (`sm_89`) · Intel Core i9-14900HX (AVX2) · 32 GB DDR5-5600**:

| Component | Metric | Result |
| :--- | :--- | :--- |
| **Rust Desktop Host (`ONE-EYE.exe`)** | Binary size / Host RAM / Cold self-boot | **`7.67 MB`** / **`44 MB`** / **`400 ms`** |
| **Geodesic Kerr Black Hole (`BH KERR`)** | Live framerate & GPU draw | **`166 FPS`** at **`8.1 W`** (`14%` GPU) |
| **Telegram TinyASR Persian (`tinyasr-fa`)** | Warm transcription (`3.9s` clip) | **`91.4 ms`** (`0 MiB` VRAM) |
| **Persian Piper TTS (`fa_amir`)** | Warm synthesis (`2.15s` audio) | **`111.4 ms`** (`0 MiB` VRAM) |
| **Backend Test Suite** | `pytest backend/tests` | **`46 / 46 passed`** |

---

## Quick Start

### 1. Clone & Install Backend (Python 3.12+)
```bash
git clone https://github.com/OneEyeAbtin/One-Eye.git
cd One-Eye
pip install -r requirements.txt
uvicorn backend.app:app --host 127.0.0.1 --port 8787
```

### 2. Build Frontend (Node 20+)
```bash
cd frontend
npm install
npm run build
```

### 3. Build Native Windows Rust Desktop App (`ONE-EYE.exe`)
Requires Rust (`stable-x86_64-pc-windows-msvc` or `stable-x86_64-pc-windows-gnullvm` + LLVM-MinGW):
```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-desktop.ps1
```
Output executable: `desktop-rust/target/release/one-eye.exe` (keep `WebView2Loader.dll` beside it).

### 4. Run Backend Tests
```bash
pytest backend/tests -q
```

---

## Repository Layout

```text
One-Eye/
├── assets/           # README showcase screenshots
├── backend/          # FastAPI daemon, NVML/DXGI telemetry, process supervisor, 0-VRAM EN/FA voice engine, tests
├── frontend/         # React 19 + TypeScript + Vite 6 + Tailwind v4 + Three.js + @mdrbx/nerv-ui SPA
├── desktop-rust/     # Native Windows Rust + Tauri v2 desktop app (Win32 Job Object, Tray, Global PTT)
├── profiles/         # Tuned local LLM launch profiles (PolyStrata / llama.cpp / RustingStrata)
├── scripts/          # Desktop build & launcher scripts
├── docs/             # Full native Rust architecture & migration roadmap
├── requirements.txt
└── pyproject.toml
```

---

## License

MIT — see [LICENSE](LICENSE).
