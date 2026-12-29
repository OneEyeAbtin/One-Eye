"""Live Web Search and SSRF-safe page reader REST endpoints."""
from __future__ import annotations

from fastapi import APIRouter

from backend.schemas import WebFetchRequest, WebFetchResponse, WebSearchRequest, WebSearchResponse
from backend.services.web_search import fetch_page_text, search_web

router = APIRouter()


@router.post("/api/web/search", response_model=WebSearchResponse)
async def api_web_search(req: WebSearchRequest):
    return await search_web(req.query, max_results=req.max_results)


@router.post("/api/web/fetch", response_model=WebFetchResponse)
async def api_web_fetch(req: WebFetchRequest):
    return await fetch_page_text(req.url, max_chars=req.max_chars)
