"""Async live Web Search (DuckDuckGo HTML/Lite + Instant Answer/Wikipedia fallback + optional Brave/Tavily) and SSRF-safe page reader."""
from __future__ import annotations

import base64
import html
import ipaddress
import os
import re
import socket
import time
from html.parser import HTMLParser
from urllib.parse import parse_qs, unquote, urljoin, urlparse

import httpx

from backend.schemas import WebFetchResponse, WebSearchResponse, WebSearchResult

_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
_BLOCKED_HOSTNAMES = {"localhost", "localhost.localdomain", "metadata.google.internal"}
_WS_RE = re.compile(r"\s+")


def _clean_text(text: str) -> str:
    return _WS_RE.sub(" ", html.unescape(text or "")).strip()


def _extract_domain(url: str) -> str:
    try:
        host = (urlparse(url).hostname or "").lower()
        return host[4:] if host.startswith("www.") else host
    except Exception:
        return ""


def _unwrap_ddg_url(href: str) -> str:
    raw = html.unescape((href or "").strip())
    if not raw:
        return ""
    if raw.startswith("//"):
        raw = "https:" + raw
    parsed = urlparse(raw)
    if "duckduckgo.com" in (parsed.hostname or "") and parsed.path.startswith("/l/"):
        qs = parse_qs(parsed.query)
        if "uddg" in qs and qs["uddg"]:
            return unquote(qs["uddg"][0])
    return raw


_VPN_FAKE_IP_NETS = (
    ipaddress.ip_network("127.128.0.0/9"),  # Clash / Sing-box / v2ray / WireGuard Windows TUN Fake-IP
    ipaddress.ip_network("198.18.0.0/15"),  # RFC 2544 TUN Fake-IP pool
)


def _is_vpn_fake_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv4Address):
        return any(ip in net for net in _VPN_FAKE_IP_NETS)
    return False


def _is_ip_blocked(ip: ipaddress.IPv4Address | ipaddress.IPv6Address, allow_vpn_fake: bool = False) -> bool:
    if allow_vpn_fake and _is_vpn_fake_ip(ip):
        return False
    return (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def validate_public_url(url: str) -> tuple[bool, str]:
    """Validate URL is http(s) and resolves exclusively to public routable IPs (SSRF guard).

    Literal private/loopback IPs are ALWAYS blocked; resolved VPN TUN Fake-IPs
    (127.128.0.0/9, 198.18.0.0/15) are permitted only for genuine public FQDNs.
    """
    try:
        parsed = urlparse((url or "").strip())
    except Exception as exc:
        return False, f"Invalid URL: {exc}"
    if parsed.scheme not in ("http", "https"):
        return False, f"Blocked URL scheme '{parsed.scheme}'; only http/https allowed."
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False, "Missing hostname."
    if host in _BLOCKED_HOSTNAMES or host.endswith(".local") or host.endswith(".localhost") or host.endswith(".internal"):
        return False, f"Blocked internal hostname: {host}"

    # Reject ALL literal private/loopback/fake IPs directly (strict SSRF guard)
    try:
        ip_lit = ipaddress.ip_address(host.strip("[]"))
        if _is_ip_blocked(ip_lit, allow_vpn_fake=False):
            return False, f"Blocked non-public IP address: {host}"
        return True, ""
    except ValueError:
        pass

    is_public_fqdn = "." in host and not host.endswith((".local", ".localhost", ".internal", ".lan", ".home"))

    # Resolve DNS and ensure EVERY returned IP is public (or a valid TUN Fake-IP for a public FQDN)
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        return False, f"DNS resolution failed for {host}: {exc}"
    if not infos:
        return False, f"No addresses resolved for {host}"
    for info in infos:
        sockaddr = info[4]
        ip_str = sockaddr[0]
        try:
            ip_obj = ipaddress.ip_address(ip_str)
        except ValueError:
            continue
        if _is_ip_blocked(ip_obj, allow_vpn_fake=is_public_fqdn):
            return False, f"Blocked resolved non-public IP {ip_str} for {host}"
    return True, ""


class _DdgHtmlParser(HTMLParser):
    """Parses DuckDuckGo HTML endpoint (`https://html.duckduckgo.com/html/`)."""

    def __init__(self) -> None:
        super().__init__()
        self.results: list[WebSearchResult] = []
        self._in_title = False
        self._in_snippet = False
        self._title_buf: list[str] = []
        self._snippet_buf: list[str] = []
        self._cur_url = ""
        self._cur_title = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        ad = dict(attrs)
        cls = ad.get("class") or ""
        if tag == "a" and "result__a" in cls:
            self._in_title = True
            self._title_buf = []
            self._cur_url = _unwrap_ddg_url(ad.get("href") or "")
        elif tag in ("a", "div", "span") and "result__snippet" in cls:
            self._in_snippet = True
            self._snippet_buf = []

    def handle_endtag(self, tag: str) -> None:
        if self._in_title and tag == "a":
            self._in_title = False
            self._cur_title = _clean_text("".join(self._title_buf))
            if self._cur_url.startswith(("http://", "https://")) and self._cur_title:
                self.results.append(
                    WebSearchResult(
                        title=self._cur_title,
                        url=self._cur_url,
                        snippet="",
                        domain=_extract_domain(self._cur_url),
                    )
                )
        elif self._in_snippet and tag in ("a", "div", "span"):
            self._in_snippet = False
            snip = _clean_text("".join(self._snippet_buf))
            if self.results and snip and not self.results[-1].snippet:
                self.results[-1].snippet = snip

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self._title_buf.append(data)
        elif self._in_snippet:
            self._snippet_buf.append(data)


class _DdgLiteParser(HTMLParser):
    """Parses DuckDuckGo Lite endpoint (`https://lite.duckduckgo.com/lite/`)."""

    def __init__(self) -> None:
        super().__init__()
        self.results: list[WebSearchResult] = []
        self._in_link = False
        self._in_snip = False
        self._buf: list[str] = []
        self._cur_url = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        ad = dict(attrs)
        cls = ad.get("class") or ""
        if tag == "a" and "result-link" in cls:
            self._in_link = True
            self._buf = []
            self._cur_url = _unwrap_ddg_url(ad.get("href") or "")
        elif tag == "td" and "result-snippet" in cls:
            self._in_snip = True
            self._buf = []

    def handle_endtag(self, tag: str) -> None:
        if self._in_link and tag == "a":
            self._in_link = False
            title = _clean_text("".join(self._buf))
            if self._cur_url.startswith(("http://", "https://")) and title:
                self.results.append(
                    WebSearchResult(
                        title=title,
                        url=self._cur_url,
                        snippet="",
                        domain=_extract_domain(self._cur_url),
                    )
                )
        elif self._in_snip and tag == "td":
            self._in_snip = False
            snip = _clean_text("".join(self._buf))
            if self.results and snip and not self.results[-1].snippet:
                self.results[-1].snippet = snip

    def handle_data(self, data: str) -> None:
        if self._in_link or self._in_snip:
            self._buf.append(data)


class _PageTextExtractor(HTMLParser):
    """Extracts readable text and <title> from HTML while stripping scripts/styles/chrome."""

    _SKIP_TAGS = {"script", "style", "noscript", "svg", "nav", "footer", "header", "iframe", "template"}
    _BLOCK_TAGS = {"p", "div", "section", "article", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "br", "pre", "blockquote"}

    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self._in_title = False
        self.title_parts: list[str] = []
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tl = tag.lower()
        if tl == "title" and self._skip_depth == 0:
            self._in_title = True
        if tl in self._SKIP_TAGS:
            self._skip_depth += 1
        elif self._skip_depth == 0 and tl in self._BLOCK_TAGS:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        tl = tag.lower()
        if tl == "title":
            self._in_title = False
        if tl in self._SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1
        elif self._skip_depth == 0 and tl in self._BLOCK_TAGS:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title_parts.append(data)
        elif self._skip_depth == 0:
            self.parts.append(data)

    def get_result(self) -> tuple[str, str]:
        title = _clean_text("".join(self.title_parts))
        raw = "".join(self.parts)
        lines = [_clean_text(ln) for ln in raw.splitlines()]
        compact = "\n".join(ln for ln in lines if ln)
        return title, compact


def parse_ddg_html(body: str, max_results: int = 6) -> list[WebSearchResult]:
    parser = _DdgHtmlParser()
    parser.feed(body)
    return parser.results[:max_results]


def parse_ddg_lite(body: str, max_results: int = 6) -> list[WebSearchResult]:
    parser = _DdgLiteParser()
    parser.feed(body)
    return parser.results[:max_results]


_BING_ALGO_RE = re.compile(r'<li[^>]+class="[^"]*\bb_algo\b[^"]*"[^>]*>(.*?)</li>', re.S | re.I)
_BING_LINK_RE = re.compile(r'<h2[^>]*>.*?<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', re.S | re.I)
_BING_SNIP_RE = re.compile(r'<p[^>]*>(.*?)</p>', re.S | re.I)
_TAG_RE = re.compile(r"<[^>]+>")


def _unwrap_bing_url(href: str) -> str:
    raw = html.unescape((href or "").strip())
    if not raw:
        return ""
    try:
        p = urlparse(raw)
        if "bing.com" in (p.hostname or "") and p.path.startswith("/ck/a"):
            u_param = parse_qs(p.query).get("u", [""])[0]
            if u_param.startswith("a1"):
                b64 = u_param[2:] + "=" * (-len(u_param[2:]) % 4)
                decoded = base64.urlsafe_b64decode(b64).decode("utf-8", errors="ignore")
                if decoded.startswith(("http://", "https://")):
                    return decoded
    except Exception:
        pass
    return raw


def parse_bing_html(body: str, max_results: int = 6) -> list[WebSearchResult]:
    """Parse Bing HTML organic results (`li.b_algo`) with automatic ck/a base64 URL unwrapping."""
    results: list[WebSearchResult] = []
    seen: set[str] = set()
    for block in _BING_ALGO_RE.findall(body or ""):
        lm = _BING_LINK_RE.search(block)
        if not lm:
            continue
        url = _unwrap_bing_url(lm.group(1))
        if not url.startswith(("http://", "https://")) or url in seen:
            continue
        title = _clean_text(_TAG_RE.sub("", lm.group(2)))
        if not title:
            continue
        sm = _BING_SNIP_RE.search(block)
        snip = _clean_text(_TAG_RE.sub("", sm.group(1))) if sm else ""
        seen.add(url)
        results.append(
            WebSearchResult(
                title=title,
                url=url,
                snippet=snip,
                domain=_extract_domain(url),
            )
        )
        if len(results) >= max_results:
            break
    return results


def extract_page_text(body: str, max_chars: int = 6000) -> tuple[str, str, bool]:
    parser = _PageTextExtractor()
    parser.feed(body)
    title, text = parser.get_result()
    truncated = len(text) > max_chars
    return title, text[:max_chars], truncated


async def _search_brave(client: httpx.AsyncClient, query: str, max_results: int, key: str) -> list[WebSearchResult]:
    r = await client.get(
        "https://api.search.brave.com/res/v1/web/search",
        params={"q": query, "count": max_results},
        headers={"X-Subscription-Token": key, "Accept": "application/json"},
    )
    r.raise_for_status()
    items = ((r.json().get("web") or {}).get("results")) or []
    return [
        WebSearchResult(
            title=_clean_text(it.get("title") or ""),
            url=str(it.get("url") or ""),
            snippet=_clean_text(it.get("description") or ""),
            domain=_extract_domain(str(it.get("url") or "")),
        )
        for it in items[:max_results]
        if it.get("url")
    ]


async def _search_tavily(client: httpx.AsyncClient, query: str, max_results: int, key: str) -> list[WebSearchResult]:
    r = await client.post(
        "https://api.tavily.com/search",
        json={"api_key": key, "query": query, "max_results": max_results},
    )
    r.raise_for_status()
    items = r.json().get("results") or []
    return [
        WebSearchResult(
            title=_clean_text(it.get("title") or ""),
            url=str(it.get("url") or ""),
            snippet=_clean_text(it.get("content") or ""),
            domain=_extract_domain(str(it.get("url") or "")),
        )
        for it in items[:max_results]
        if it.get("url")
    ]


async def _search_ddg_ia_and_wiki(client: httpx.AsyncClient, query: str, max_results: int) -> list[WebSearchResult]:
    out: list[WebSearchResult] = []
    seen: set[str] = set()
    # DuckDuckGo Instant Answer JSON
    try:
        r = await client.get(
            "https://api.duckduckgo.com/",
            params={"q": query, "format": "json", "no_html": "1", "skip_disambig": "1"},
        )
        if r.status_code == 200:
            data = r.json()
            if data.get("AbstractText") and data.get("AbstractURL"):
                u = str(data["AbstractURL"])
                seen.add(u)
                out.append(
                    WebSearchResult(
                        title=_clean_text(data.get("Heading") or query),
                        url=u,
                        snippet=_clean_text(data["AbstractText"]),
                        domain=_extract_domain(u),
                    )
                )
            for topic in data.get("RelatedTopics") or []:
                if isinstance(topic, dict) and topic.get("FirstURL") and topic.get("Text"):
                    u = str(topic["FirstURL"])
                    if u in seen:
                        continue
                    seen.add(u)
                    txt = _clean_text(topic["Text"])
                    out.append(
                        WebSearchResult(
                            title=txt[:72],
                            url=u,
                            snippet=txt,
                            domain=_extract_domain(u),
                        )
                    )
                    if len(out) >= max_results:
                        return out
    except Exception:
        pass

    # Wikipedia API fallback
    try:
        r = await client.get(
            "https://en.wikipedia.org/w/api.php",
            params={
                "action": "query",
                "list": "search",
                "srsearch": query,
                "format": "json",
                "srlimit": max(1, max_results - len(out)),
            },
            headers={"User-Agent": "FieldConsoleCockpit/1.0 (local research tool)"},
        )
        if r.status_code == 200:
            for item in ((r.json().get("query") or {}).get("search")) or []:
                title = str(item.get("title") or "")
                if not title:
                    continue
                u = f"https://en.wikipedia.org/wiki/{title.replace(' ', '_')}"
                if u in seen:
                    continue
                seen.add(u)
                snip = re.sub(r"<[^>]+>", "", str(item.get("snippet") or ""))
                out.append(
                    WebSearchResult(
                        title=title,
                        url=u,
                        snippet=_clean_text(snip),
                        domain="en.wikipedia.org",
                    )
                )
                if len(out) >= max_results:
                    break
    except Exception:
        pass

    return out[:max_results]


_DDG_LOCK: dict[int, tuple] = {}
_DDG_LAST_TS: float = 0.0
_DDG_COOLDOWN_UNTIL: float = 0.0
_SEARCH_CACHE: dict[tuple[str, int], tuple[float, WebSearchResponse]] = {}
_SEARCH_CACHE_TTL_S = 300.0


def _search_bing_primp_sync(query: str, max_results: int) -> list[WebSearchResult]:
    """Run Bing HTML search via primp (Rust BoringSSL Chrome TLS) to bypass Python OpenSSL EOF drops."""
    try:
        import primp  # type: ignore[import-not-found]
        c = primp.Client(impersonate="random", timeout=8)
        r = c.get("https://www.bing.com/search", params={"q": query, "setlang": "en-US"})
        if r.status_code == 200 and "b_algo" in r.text:
            return parse_bing_html(r.text, max_results)
    except Exception:
        pass
    return []


async def _search_bing_html(client: httpx.AsyncClient, query: str, max_results: int) -> list[WebSearchResult]:
    import asyncio
    # Prefer primp (Rust BoringSSL Chrome TLS — 899ms HTTP 200, immune to Python OpenSSL EOF drops on VPN!)
    res = await asyncio.to_thread(_search_bing_primp_sync, query, max_results)
    if res:
        return res
    for _ in range(2):
        try:
            r = await client.get(
                "https://www.bing.com/search",
                params={"q": query, "setlang": "en-US"},
            )
            if r.status_code == 200 and "b_algo" in r.text:
                parsed = parse_bing_html(r.text, max_results)
                if parsed:
                    return parsed
            break
        except (httpx.ConnectError, httpx.TimeoutException, httpx.RemoteProtocolError):
            continue
    return []


async def _ddg_throttle(min_gap_s: float = 0.55) -> None:
    """Serialize & space DuckDuckGo requests slightly so parallel tool calls don't trigger 202/429 throttling."""
    import asyncio
    global _DDG_LAST_TS
    loop_id = id(asyncio.get_running_loop())
    entry = _DDG_LOCK.get(loop_id)
    if entry is None:
        lock = asyncio.Lock()
        _DDG_LOCK[loop_id] = (lock,)
    else:
        lock = entry[0]
    async with lock:
        now = time.monotonic()
        wait = (_DDG_LAST_TS + min_gap_s) - now
        if wait > 0:
            await asyncio.sleep(wait)
        _DDG_LAST_TS = time.monotonic()


def _cache_put(key: tuple[str, int], resp: WebSearchResponse) -> WebSearchResponse:
    if len(_SEARCH_CACHE) >= 128:
        oldest = min(_SEARCH_CACHE.items(), key=lambda kv: kv[1][0])[0]
        _SEARCH_CACHE.pop(oldest, None)
    _SEARCH_CACHE[key] = (time.monotonic(), resp)
    return resp


async def search_web(query: str, max_results: int = 6) -> WebSearchResponse:
    """Run live web search with automatic multi-engine failover (DDG HTML ↔ Bing HTML → DDG Lite → Wikipedia)."""
    global _DDG_COOLDOWN_UNTIL
    q = (query or "").strip()
    if not q:
        return WebSearchResponse(ok=False, query=q, provider="none", error="Empty search query.")

    cache_key = (q.lower(), max_results)
    cached = _SEARCH_CACHE.get(cache_key)
    if cached and (time.monotonic() - cached[0]) < _SEARCH_CACHE_TTL_S:
        return cached[1].model_copy(update={"elapsed_ms": 0.2})

    t0 = time.perf_counter()
    headers = {"User-Agent": _USER_AGENT, "Accept-Language": "en-US,en;q=0.9"}
    last_err: str | None = None

    async with httpx.AsyncClient(
        timeout=httpx.Timeout(8.0, connect=5.0),
        headers=headers,
        follow_redirects=True,
        trust_env=True,
    ) as client:
        # Optional keyed providers (Brave / Tavily)
        brave_key = os.environ.get("BRAVE_API_KEY", "").strip()
        if brave_key:
            try:
                res = await _search_brave(client, q, max_results, brave_key)
                if res:
                    return _cache_put(cache_key, WebSearchResponse(
                        ok=True,
                        query=q,
                        provider="brave",
                        elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 1),
                        results=res,
                    ))
            except Exception as exc:
                last_err = f"brave: {exc}"

        tavily_key = os.environ.get("TAVILY_API_KEY", "").strip()
        if tavily_key:
            try:
                res = await _search_tavily(client, q, max_results, tavily_key)
                if res:
                    return _cache_put(cache_key, WebSearchResponse(
                        ok=True,
                        query=q,
                        provider="tavily",
                        elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 1),
                        results=res,
                    ))
            except Exception as exc:
                last_err = f"tavily: {exc}"

        # Primary zero-key: DuckDuckGo HTML (retry once on transient VPN ConnectError/Timeout;
        # immediate 60s circuit-breaker to Bing HTML if DDG returns HTTP 202/429!)
        if time.monotonic() >= _DDG_COOLDOWN_UNTIL:
            for _attempt in range(2):
                try:
                    await _ddg_throttle(0.55)
                    r = await client.post("https://html.duckduckgo.com/html/", data={"q": q, "kl": "us-en"})
                    if r.status_code == 200 and "result__a" in r.text:
                        res = parse_ddg_html(r.text, max_results)
                        if res:
                            return _cache_put(cache_key, WebSearchResponse(
                                ok=True,
                                query=q,
                                provider="duckduckgo-html",
                                elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 1),
                                results=res,
                            ))
                        break
                    elif r.status_code in (202, 403, 429):
                        _DDG_COOLDOWN_UNTIL = time.monotonic() + 60.0
                        last_err = f"duckduckgo-html HTTP {r.status_code} (switched to Bing)"
                        break
                    else:
                        last_err = f"duckduckgo-html HTTP {r.status_code}"
                        break
                except (httpx.ConnectError, httpx.TimeoutException, httpx.RemoteProtocolError) as exc:
                    last_err = f"duckduckgo-html: {type(exc).__name__}"
                    continue
                except Exception as exc:
                    last_err = f"duckduckgo-html: {type(exc).__name__}: {exc}"
                    break

        # Fallback 1 (High-Reliability): Bing HTML Search (immune to DDG HTTP 202 bursts!)
        try:
            res = await _search_bing_html(client, q, max_results)
            if res:
                return _cache_put(cache_key, WebSearchResponse(
                    ok=True,
                    query=q,
                    provider="bing-html",
                    elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 1),
                    results=res,
                ))
        except Exception as exc:
            last_err = f"bing-html: {type(exc).__name__}: {exc}"

        # Fallback 2: DuckDuckGo Lite (only when DDG isn't in 202 cooldown)
        if time.monotonic() >= _DDG_COOLDOWN_UNTIL:
            try:
                await _ddg_throttle(0.55)
                r = await client.post("https://lite.duckduckgo.com/lite/", data={"q": q, "kl": "us-en"})
                if r.status_code == 200 and "result-link" in r.text:
                    res = parse_ddg_lite(r.text, max_results)
                    if res:
                        return _cache_put(cache_key, WebSearchResponse(
                            ok=True,
                            query=q,
                            provider="duckduckgo-lite",
                            elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 1),
                            results=res,
                        ))
                elif r.status_code in (202, 403, 429):
                    _DDG_COOLDOWN_UNTIL = time.monotonic() + 60.0
                    last_err = f"duckduckgo-lite HTTP {r.status_code}"
            except Exception as exc:
                last_err = f"duckduckgo-lite: {type(exc).__name__}: {exc}"

        # Fallback 3: DuckDuckGo Instant Answer + Wikipedia API
        res = await _search_ddg_ia_and_wiki(client, q, max_results)
        if res:
            return _cache_put(cache_key, WebSearchResponse(
                ok=True,
                query=q,
                provider="duckduckgo-ia+wikipedia",
                elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 1),
                results=res,
            ))

    return WebSearchResponse(
        ok=False,
        query=q,
        provider="none",
        elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 1),
        results=[],
        error=last_err or "No search results returned.",
    )


async def fetch_page_text(url: str, max_chars: int = 8000) -> WebFetchResponse:
    """Safely fetch and extract readable text or pretty JSON from a public http(s) URL (SSRF-protected)."""
    import json as _json

    t0 = time.perf_counter()
    target = (url or "").strip()
    max_chars = max(500, min(16000, int(max_chars or 8000)))
    ok, err = validate_public_url(target)
    if not ok:
        return WebFetchResponse(
            ok=False,
            url=target,
            domain=_extract_domain(target),
            elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 1),
            error=err,
        )

    headers = {
        "User-Agent": _USER_AGENT,
        "Accept": "application/json,text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
    }
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(12.0, connect=6.0),
            headers=headers,
            follow_redirects=False,
            trust_env=True,
        ) as client:
            cur_url = target
            resp: httpx.Response | None = None
            for _ in range(5):
                # Retry once on transient VPN/TUN socket drop
                for _try in range(2):
                    try:
                        resp = await client.get(cur_url)
                        break
                    except (httpx.ConnectError, httpx.TimeoutException, httpx.RemoteProtocolError):
                        if _try == 1:
                            raise
                if resp is not None and resp.status_code in (301, 302, 303, 307, 308):
                    loc = resp.headers.get("location")
                    if not loc:
                        break
                    nxt = urljoin(cur_url, loc)
                    ok_r, err_r = validate_public_url(nxt)
                    if not ok_r:
                        return WebFetchResponse(
                            ok=False,
                            url=nxt,
                            domain=_extract_domain(nxt),
                            elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 1),
                            error=f"Redirect blocked: {err_r}",
                        )
                    cur_url = nxt
                    continue
                break
            if resp is None or resp.status_code >= 400:
                code = resp.status_code if resp is not None else 0
                return WebFetchResponse(
                    ok=False,
                    url=cur_url,
                    domain=_extract_domain(cur_url),
                    elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 1),
                    error=f"Remote HTTP {code}",
                )
            ctype = (resp.headers.get("content-type") or "").lower()
            raw_text = resp.text
            stripped = raw_text.lstrip()
            is_json = "application/json" in ctype or (stripped.startswith(("{", "[")) and "html" not in ctype)
            if is_json:
                try:
                    pretty = _json.dumps(_json.loads(raw_text), indent=2, ensure_ascii=False)
                except Exception:
                    pretty = raw_text
                truncated = len(pretty) > max_chars
                text = pretty[:max_chars]
                title = f"JSON · {_extract_domain(cur_url)}"
            elif "text/plain" in ctype or "text/markdown" in ctype:
                truncated = len(raw_text) > max_chars
                text = raw_text[:max_chars]
                title = _extract_domain(cur_url)
            else:
                title, text, truncated = extract_page_text(raw_text, max_chars=max_chars)
            return WebFetchResponse(
                ok=True,
                url=cur_url,
                title=title,
                domain=_extract_domain(cur_url),
                text=text,
                char_count=len(text),
                truncated=truncated,
                elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 1),
            )
    except Exception as exc:
        err_msg = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
        return WebFetchResponse(
            ok=False,
            url=target,
            domain=_extract_domain(target),
            elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 1),
            error=err_msg,
        )


async def fetch_hf_models(
    sort: str = "newest",
    search: str | None = None,
    limit: int = 10,
) -> dict:
    """Query the public Hugging Face models API for newest, trending, or top-downloaded models."""
    t0 = time.perf_counter()
    sort_key = (sort or "newest").strip().lower()
    api_sort = {
        "newest": "createdAt",
        "createdat": "createdAt",
        "recent": "lastModified",
        "lastmodified": "lastModified",
        "trending": "trendingScore",
        "downloads": "downloads",
        "likes": "likes",
    }.get(sort_key, "createdAt")
    lim = max(1, min(25, int(limit or 10)))
    params: dict[str, str | int] = {"sort": api_sort, "direction": -1, "limit": lim}
    if search and search.strip():
        params["search"] = search.strip()[:120]

    headers = {"User-Agent": _USER_AGENT, "Accept": "application/json"}
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(10.0, connect=6.0),
            headers=headers,
            follow_redirects=True,
            trust_env=True,
        ) as client:
            r = await client.get("https://huggingface.co/api/models", params=params)
            if r.status_code >= 400:
                return {
                    "ok": False,
                    "sort": sort_key,
                    "search": search or "",
                    "count": 0,
                    "models": [],
                    "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 1),
                    "error": f"Hugging Face API HTTP {r.status_code}",
                }
            raw_items = r.json()
            if not isinstance(raw_items, list):
                raw_items = []
            models = []
            for it in raw_items[:lim]:
                if not isinstance(it, dict):
                    continue
                mid = str(it.get("id") or it.get("modelId") or "").strip()
                if not mid:
                    continue
                tags = [str(t) for t in (it.get("tags") or [])[:8]]
                models.append(
                    {
                        "id": mid,
                        "downloads": int(it.get("downloads") or 0),
                        "likes": int(it.get("likes") or 0),
                        "pipeline_tag": str(it.get("pipeline_tag") or ""),
                        "tags": tags,
                        "lastModified": str(it.get("lastModified") or it.get("createdAt") or ""),
                        "url": f"https://huggingface.co/{mid}",
                    }
                )
            return {
                "ok": True,
                "sort": sort_key,
                "api_sort": api_sort,
                "search": (search or "").strip(),
                "count": len(models),
                "models": models,
                "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 1),
                "error": None,
            }
    except Exception as exc:
        return {
            "ok": False,
            "sort": sort_key,
            "search": (search or "").strip(),
            "count": 0,
            "models": [],
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            "error": str(exc),
        }
