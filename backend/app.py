"""FastAPI entrypoint for the Field Console Cockpit daemon (127.0.0.1:8787)."""
from __future__ import annotations

import sys

# Mandatory Windows Python 3.12 WMI deadlock guard (matches PolyStrata workaround)
if sys.platform == "win32":
    sys.modules["_wmi"] = None  # type: ignore[assignment]

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles

from backend.config import APP_HOST, APP_PORT, APP_VERSION, FRONTEND_DIST, LEGACY_COCKPIT_INDEX, ensure_runtime_dirs
from backend.routers import bench_api, chats_api, configs_api, engine_api, missions_api, models_api, pi_api, prompts_api, skills_api, telemetry_ws, voice_api, web_api
from backend.services.gguf_scanner import GgufScanner
from backend.services.pi_runner import PiAgentManager
from backend.services.process_mgr import EngineSupervisor
from backend.services.voice_mgr import VoiceSidecarManager
from backend.telemetry.collector import TelemetryCollector
from backend.telemetry.dxgi_ctypes import DxgiBudgetProbe
from backend.telemetry.engine_adapters import EngineHttpPoller
from backend.telemetry.host_metrics import HostMetricsProbe
from backend.telemetry.nvml_ctypes import NvmlProbe


@asynccontextmanager
async def lifespan(app: FastAPI):
    ensure_runtime_dirs()
    nvml = NvmlProbe(gpu_index=0)
    dxgi = DxgiBudgetProbe()
    host = HostMetricsProbe()
    poller = EngineHttpPoller()
    supervisor = EngineSupervisor(poller)
    collector = TelemetryCollector(nvml, dxgi, host, supervisor)
    scanner = GgufScanner()
    voice = VoiceSidecarManager()
    pi_mgr = PiAgentManager()

    app.state.nvml = nvml
    app.state.dxgi = dxgi
    app.state.host = host
    app.state.poller = poller
    app.state.supervisor = supervisor
    app.state.collector = collector
    app.state.scanner = scanner
    app.state.voice = voice
    app.state.pi = pi_mgr

    collector.start()
    voice.start_prewarm_background()
    try:
        yield
    finally:
        await collector.stop()
        await pi_mgr.stop()
        await voice.shutdown()
        await supervisor.shutdown()
        await poller.close()
        nvml.shutdown()


def create_app() -> FastAPI:
    app = FastAPI(
        title="Field Console Cockpit API",
        version=APP_VERSION,
        lifespan=lifespan,
    )

    # Strict loopback CORS for Vite dev server + production origin
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://127.0.0.1:8787",
            "http://localhost:8787",
            "http://127.0.0.1:5173",
            "http://localhost:5173",
            "http://tauri.localhost",
            "https://tauri.localhost",
            "tauri://localhost",
        ],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/api/health")
    async def api_health():
        return {
            "status": "ok",
            "version": APP_VERSION,
            "build_id": "sprint28-oneeye",
            "host": APP_HOST,
            "port": APP_PORT,
            "protected_paths_locked": True,
        }

    app.include_router(telemetry_ws.router)
    app.include_router(models_api.router)
    app.include_router(engine_api.router)
    app.include_router(missions_api.router)
    app.include_router(configs_api.router)
    app.include_router(skills_api.router)
    app.include_router(bench_api.router)
    app.include_router(chats_api.router)
    app.include_router(web_api.router)
    app.include_router(voice_api.router)
    app.include_router(pi_api.router)
    app.include_router(prompts_api.router)

    @app.get("/mkxv")
    @app.get("/mkxv/")
    async def serve_mkxv_html():
        if LEGACY_COCKPIT_INDEX.is_file():
            return FileResponse(str(LEGACY_COCKPIT_INDEX), media_type="text/html")
        return HTMLResponse(
            "<html><body style='background:#090b0f;color:#e5e7eb;font-family:monospace;padding:24px'>"
            "<h2>MK-XV HTML snapshot not found</h2>"
            "<p>Expected at <code>D:\\one-eye\\best-run-profiles\\legacy-cockpit\\index.html</code>.</p>"
            "</body></html>",
            status_code=404,
        )

    @app.get("/legacy")
    @app.get("/legacy/")
    async def serve_legacy_cockpit():
        # Serve the React SPA so /legacy renders our Classic Pre-ONE-EYE Obsidian Field Cockpit!
        index_file = FRONTEND_DIST / "index.html"
        if index_file.is_file():
            return FileResponse(str(index_file), media_type="text/html")
        raise HTTPException(status_code=404, detail="Frontend build not found")

    @app.get("/nerv")
    @app.get("/nerv/")
    async def serve_nerv_cockpit():
        # Serve the React SPA so /nerv renders our Secondary Evangelion NERV / MAGI UI!
        index_file = FRONTEND_DIST / "index.html"
        if index_file.is_file():
            return FileResponse(str(index_file), media_type="text/html")
        raise HTTPException(status_code=404, detail="Frontend build not found")

    # Serve compiled React SPA from frontend/dist/ if present
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        if full_path.startswith("api/") or full_path.startswith("ws/"):
            raise HTTPException(status_code=404, detail="Not found")
        if FRONTEND_DIST.exists():
            candidate = (FRONTEND_DIST / full_path).resolve()
            try:
                candidate.relative_to(FRONTEND_DIST.resolve())
                if candidate.is_file():
                    return FileResponse(str(candidate))
            except ValueError:
                pass
            index_file = FRONTEND_DIST / "index.html"
            if index_file.is_file():
                return FileResponse(str(index_file))
        return HTMLResponse(
            "<html><body style='background:#090b0f;color:#e5e7eb;font-family:monospace;padding:24px'>"
            "<h2>Field Console Cockpit Backend Running (:8787)</h2>"
            "<p>API is live at <a style='color:#22d3ee' href='/api/health'>/api/health</a> and "
            "<a style='color:#22d3ee' href='/api/telemetry/snapshot'>/api/telemetry/snapshot</a>.</p>"
            "<p>Frontend build not yet found at <code>cockpit-app/frontend/dist/index.html</code>.</p>"
            "</body></html>",
            status_code=200,
        )

    return app


app = create_app()

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("backend.app:app", host=APP_HOST, port=APP_PORT, reload=False, log_level="info")
