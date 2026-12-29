"""Tests for Sprint 4 Web Search, SSRF guard, page text extractor, and grounded chat SSE."""
import asyncio
import json

from backend.schemas import ChatMessage, ChatStreamRequest, WebSearchResponse, WebSearchResult
from backend.services import bench_runner
from backend.services.web_search import (
    extract_page_text,
    parse_ddg_html,
    parse_ddg_lite,
    validate_public_url,
)


def test_ssrf_guard_blocks_internal_targets():
    blocked = [
        "http://127.0.0.1:8787/api/health",
        "http://localhost:8080/v1/models",
        "http://10.0.0.5/admin",
        "http://172.16.0.1/",
        "http://192.168.1.1/",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]:8080/",
        "http://printer.local/status",
        "file:///C:/Windows/win.ini",
        "ftp://example.com/file.txt",
        "javascript:alert(1)",
    ]
    for url in blocked:
        ok, err = validate_public_url(url)
        assert ok is False, f"SSRF guard failed to block {url}"
        assert err


def test_parse_ddg_html_and_lite():
    html_sample = """
    <div class="result">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fqwen4">Qwen4 <b>Benchmark</b></a>
      <a class="result__snippet">Fast 35B MoE running at 77 tok/s &amp; lossless.</a>
    </div>
    """
    res = parse_ddg_html(html_sample, max_results=5)
    assert len(res) == 1
    assert res[0].url == "https://example.com/qwen4"
    assert res[0].title == "Qwen4 Benchmark"
    assert res[0].domain == "example.com"
    assert "77 tok/s & lossless." in res[0].snippet

    lite_sample = """
    <table>
      <tr><td><a class="result-link" href="https://docs.python.org/3/">Python Docs</a></td></tr>
      <tr><td class="result-snippet">Official Python 3 documentation.</td></tr>
    </table>
    """
    res2 = parse_ddg_lite(lite_sample, max_results=5)
    assert len(res2) == 1
    assert res2[0].url == "https://docs.python.org/3/"
    assert res2[0].title == "Python Docs"
    assert res2[0].snippet == "Official Python 3 documentation."


def test_extract_page_text_strips_scripts_and_truncates():
    page = """
    <html>
      <head><title>Hello &amp; World</title><style>body{color:red}</style></head>
      <body>
        <nav>Menu Item</nav>
        <script>console.log('secret')</script>
        <main><h1>Header</h1><p>Useful paragraph one.</p><p>Useful paragraph two.</p></main>
        <footer>Copyright 2026</footer>
      </body>
    </html>
    """
    title, text, truncated = extract_page_text(page, max_chars=25)
    assert title == "Hello & World"
    assert "secret" not in text
    assert "Menu Item" not in text
    assert "Copyright" not in text
    assert truncated is True
    assert len(text) == 25


def test_chat_sse_emits_search_events(monkeypatch):
    async def _fake_search(query: str, max_results: int = 5):
        return WebSearchResponse(
            ok=True,
            query=query,
            provider="duckduckgo-html",
            elapsed_ms=42.5,
            results=[
                WebSearchResult(
                    title="Example Result",
                    url="https://example.com/info",
                    snippet="Verified snippet text.",
                    domain="example.com",
                )
            ],
        )

    monkeypatch.setattr(bench_runner, "search_web", _fake_search)

    async def _collect():
        events = []
        req = ChatStreamRequest(
            messages=[ChatMessage(role="user", content="What is Qwen4?")],
            port=19999,  # nothing listening — we only verify search SSE precedes upstream call
            web_search=True,
            agent_tools=False,
            web_max_results=3,
        )
        async for chunk in bench_runner.stream_chat_sse(req):
            if chunk.startswith("data: "):
                events.append(json.loads(chunk[6:].strip()))
        return events

    events = asyncio.run(_collect())
    types = [e["type"] for e in events]
    assert types[0] == "search_status" and events[0]["state"] == "searching"
    assert types[1] == "sources" and len(events[1]["results"]) == 1
    assert types[2] == "search_status" and events[2]["state"] == "done"
    assert "done" in types
