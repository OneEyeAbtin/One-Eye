"""Sprint 12 tests: native OpenAI tool-calling loop, HF models/JSON fetch, and Pi chat history pass-through."""
from __future__ import annotations

import asyncio
import json
from unittest.mock import AsyncMock, patch

import httpx

from backend.schemas import ChatMessage, ChatStreamRequest
from backend.services.bench_runner import stream_chat_sse
from backend.services.pi_runner import format_prompt_with_history
from backend.services.web_search import fetch_hf_models


class _FakeStreamResponse:
    def __init__(self, status_code: int, lines: list[str], body: str = "") -> None:
        self.status_code = status_code
        self._lines = lines
        self._body = body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def aiter_lines(self):
        for ln in self._lines:
            yield ln

    async def aread(self) -> bytes:
        return self._body.encode("utf-8")


def test_pi_format_prompt_with_history():
    hist = [
        {"role": "user", "content": "Check hugging face for newest models"},
        {"role": "assistant", "content": "I can inspect that for you."},
    ]
    out = format_prompt_with_history("Yeah, do it", hist)
    assert "[Recent Chat Context]" in out
    assert "USER: Check hugging face for newest models" in out
    assert "ASSISTANT: I can inspect that for you." in out
    assert "[Current Request]\nYeah, do it" in out

    # Empty history leaves prompt untouched
    assert format_prompt_with_history("Hello", []) == "Hello"


def test_chat_stream_native_tool_call_loop():
    calls_seen: list[dict] = []

    class _FakeClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url: str, **kwargs):
            req = httpx.Request("GET", url)
            return httpx.Response(200, json={"data": [{"id": "qwen4-test"}]}, request=req)

        def stream(self, method: str, url: str, json: dict | None = None, **kwargs):
            calls_seen.append(json or {})
            if len(calls_seen) == 1:
                # Round 0: model invokes hf_models tool natively
                assert "tools" in (json or {})
                tool_names = [t["function"]["name"] for t in json["tools"]]
                assert {"web_search", "fetch_url", "hf_models", "system_telemetry"}.issubset(tool_names)
                return _FakeStreamResponse(
                    200,
                    [
                        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_hf_1","type":"function","function":{"name":"hf_models","arguments":"{\\"sort\\":\\"new"}}]}}]}',
                        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"est\\",\\"limit\\":2}}"}}]},"finish_reason":"tool_calls"}]}',
                        "data: [DONE]",
                    ],
                )
            # Round 1: model receives tool result and streams final answer
            msgs = (json or {}).get("messages") or []
            assert any(m.get("role") == "tool" and m.get("name") == "hf_models" for m in msgs)
            return _FakeStreamResponse(
                200,
                [
                    'data: {"choices":[{"delta":{"content":"Top newest: demo/model-a."}}]}',
                    'data: {"choices":[],"usage":{"prompt_tokens":42,"completion_tokens":6}}',
                    "data: [DONE]",
                ],
            )

    fake_hf = {
        "ok": True,
        "sort": "newest",
        "search": "",
        "count": 1,
        "models": [
            {
                "id": "demo/model-a",
                "downloads": 1200,
                "likes": 55,
                "pipeline_tag": "text-generation",
                "tags": ["gguf"],
                "lastModified": "2026-12-27T00:00:00Z",
                "url": "https://huggingface.co/demo/model-a",
            }
        ],
        "elapsed_ms": 12.3,
        "error": None,
    }

    async def _run():
        req = ChatStreamRequest(
            messages=[
                ChatMessage(role="user", content="check hugging face for top newest models"),
                ChatMessage(role="assistant", content="Sure, let me check."),
                ChatMessage(role="user", content="Yeah, do it"),
            ],
            web_search=True,
            persona="one-eye",
            port=8080,
        )
        events = []
        with patch("backend.services.bench_runner.httpx.AsyncClient", _FakeClient), patch(
            "backend.services.bench_runner.fetch_hf_models", new=AsyncMock(return_value=fake_hf)
        ):
            async for chunk in stream_chat_sse(req):
                if chunk.startswith("data: "):
                    events.append(json.loads(chunk[6:].strip()))
        return events

    events = asyncio.run(_run())
    assert len(calls_seen) == 2
    tool_events = [e for e in events if e.get("type") == "tool"]
    assert len(tool_events) == 2
    assert tool_events[0]["name"] == "hf_models" and tool_events[0]["status"] == "start"
    assert tool_events[1]["name"] == "hf_models" and tool_events[1]["status"] == "end"
    assert any(e.get("type") == "sources" and e["results"][0]["url"] == "https://huggingface.co/demo/model-a" for e in events)
    final_text = "".join(e.get("text", "") for e in events if e.get("type") == "delta")
    assert "demo/model-a" in final_text
    assert events[-1]["type"] == "done"


def test_fetch_hf_models_live_contract():
    res = asyncio.run(fetch_hf_models(sort="newest", limit=2))
    assert "ok" in res and "models" in res and "elapsed_ms" in res
    if res["ok"]:
        assert len(res["models"]) >= 1
        assert res["models"][0]["url"].startswith("https://huggingface.co/")


def test_chat_stream_strips_and_executes_raw_xml_tool_call():
    calls_seen: list[dict] = []

    class _FakeClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url: str, **kwargs):
            return httpx.Response(200, json={"data": [{"id": "qwen4-test"}]}, request=httpx.Request("GET", url))

        def stream(self, method: str, url: str, json: dict | None = None, **kwargs):
            calls_seen.append(json or {})
            if len(calls_seen) == 1:
                # Web OFF: only system_telemetry should be passed + mentioned in system prompt
                tools = [t["function"]["name"] for t in (json or {}).get("tools") or []]
                assert tools == ["system_telemetry"]
                sys_msg = next(m["content"] for m in (json or {})["messages"] if m["role"] == "system")
                assert "system_telemetry" in sys_msg and "web_search" not in sys_msg
                # Simulate Qwen4 emitting raw <tool_call> XML across chunk boundaries
                return _FakeStreamResponse(
                    200,
                    [
                        'data: {"choices":[{"delta":{"content":"Checking stats. <tool_"}}]}',
                        'data: {"choices":[{"delta":{"content":"call><function=system_telemetry></function></tool_call>"}}]}',
                        "data: [DONE]",
                    ],
                )
            msgs = (json or {}).get("messages") or []
            assert any(m.get("role") == "tool" and m.get("name") == "system_telemetry" for m in msgs)
            return _FakeStreamResponse(
                200,
                [
                    'data: {"choices":[{"delta":{"content":"RAM telemetry received."}}]}',
                    "data: [DONE]",
                ],
            )

    async def _run():
        req = ChatStreamRequest(
            messages=[ChatMessage(role="user", content="How is my PC doing?")],
            web_search=False,
            agent_tools=True,
            persona="one-eye",
            port=8080,
        )
        events = []
        with patch("backend.services.bench_runner.httpx.AsyncClient", _FakeClient):
            async for chunk in stream_chat_sse(req):
                if chunk.startswith("data: "):
                    events.append(json.loads(chunk[6:].strip()))
        return events

    events = asyncio.run(_run())
    visible = "".join(e.get("text", "") for e in events if e.get("type") == "delta")
    assert "<tool_call>" not in visible and "<function=" not in visible and "system_telemetry" not in visible
    assert "RAM telemetry received." in visible
    tool_events = [e for e in events if e.get("type") == "tool"]
    assert len(tool_events) == 2
    assert tool_events[0]["name"] == "system_telemetry" and tool_events[0]["status"] == "start"
    assert tool_events[1]["name"] == "system_telemetry" and tool_events[1]["status"] == "end"
    assert tool_events[0]["id"] == tool_events[1]["id"]
    assert len(calls_seen) == 2
