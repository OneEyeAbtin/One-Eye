import { useState } from 'react';
import { Globe, Search, ExternalLink, FileText, Send, X } from 'lucide-react';
import { api } from '../../lib/api';
import { useCockpitStore } from '../../store/cockpitStore';
import { fmtNum } from '../../lib/format';
import type { WebFetchResponse, WebSearchResponse } from '../../types/cockpit';

export function WebSearchPanel() {
  const setActiveTab = useCockpitStore((s) => s.setActiveTab);
  const setPendingChatQuery = useCockpitStore((s) => s.setPendingChatQuery);
  const triggerReactorFx = useCockpitStore((s) => s.triggerReactorFx);
  const pushToast = useCockpitStore((s) => s.pushToast);

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [data, setData] = useState<WebSearchResponse | null>(null);
  const [fetchingUrl, setFetchingUrl] = useState<string | null>(null);
  const [pageDoc, setPageDoc] = useState<WebFetchResponse | null>(null);

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setPageDoc(null);
    triggerReactorFx('stream');
    try {
      const res = await api.webSearch(q, 8);
      setData(res);
      if (!res.ok) {
        pushToast('warn', res.error ?? 'Search returned no results');
      }
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Web search failed');
    } finally {
      setSearching(false);
    }
  };

  const handleFetch = async (url: string) => {
    setFetchingUrl(url);
    try {
      const res = await api.webFetch(url, 8000);
      setPageDoc(res);
      if (!res.ok) pushToast('warn', res.error ?? 'Failed to fetch page');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Page fetch failed');
    } finally {
      setFetchingUrl(null);
    }
  };

  const handleSendToChat = (q: string) => {
    setPendingChatQuery(q);
    setActiveTab('bench');
    pushToast('info', 'Loaded query into Live Chat with Web Search armed');
  };

  return (
    <div className="space-y-3.5">
      {/* Search Header */}
      <form onSubmit={(e) => void handleSearch(e)} className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[240px]">
          <Search
            className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--ink-muted)' }}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the live web (DuckDuckGo / Wikipedia / Brave / Tavily)…"
            style={{ paddingLeft: '30px', paddingRight: '10px' }}
            className="cockpit-input w-full text-[12px]"
          />
        </div>
        <button type="submit" className="cockpit-btn cockpit-btn-primary" disabled={searching || !query.trim()}>
          {searching ? <span className="search-radar" /> : <Globe className="w-3.5 h-3.5" />}
          <span>{searching ? 'Scanning…' : 'Search Web'}</span>
        </button>
        {query.trim() && (
          <button
            type="button"
            className="cockpit-btn"
            onClick={() => handleSendToChat(query.trim())}
            title="Ask local Qwen4 using live web search context"
          >
            <Send className="w-3.5 h-3.5" style={{ color: 'var(--signal-accent)' }} />
            <span>Ask Qwen4</span>
          </button>
        )}
      </form>

      {/* Meta strip */}
      <div className="flex items-center justify-between text-[10.5px] font-mono-tech pb-2 border-b" style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}>
        <span className="inline-flex items-center gap-2">
          {searching && <span className="led-live led-pulse" style={{ backgroundColor: 'var(--signal-accent)' }} />}
          {data
            ? `${data.results.length} results · provider: ${data.provider} · ${fmtNum(data.elapsed_ms, 0)} ms`
            : searching
              ? 'Scanning web index…'
              : 'Live SSRF-guarded search & page reader wired to local FastAPI daemon'}
        </span>
        <span>Private/loopback URLs blocked</span>
      </div>

      {/* Results + Reader split */}
      <div className={`grid grid-cols-1 ${pageDoc ? 'xl:grid-cols-[1fr_1fr]' : ''} gap-3.5`}>
        <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
          {!data && !searching && (
            <div className="surface-well p-6 text-center space-y-1.5">
              <Globe className="w-5 h-5 mx-auto" style={{ color: 'var(--ink-muted)' }} />
              <div className="text-[12px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                Web Search Ready
              </div>
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                Query docs, releases, benchmarks, or news — inspect full extracted text or send straight to Qwen4 Chat.
              </div>
            </div>
          )}

          {searching && (
            <div className="surface-well p-4 space-y-2.5">
              <div className="flex items-center gap-2 font-mono-tech text-[11px]" style={{ color: 'var(--signal-accent)' }}>
                <span className="search-radar" />
                QUERYING LIVE INDEX FOR “{query}”…
              </div>
              <div className="think-scan-bar" />
            </div>
          )}

          {data && data.results.length === 0 && !searching && (
            <div className="surface-well p-4 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {data.error ?? 'No results matched that query.'}
            </div>
          )}

          {data && !searching && data.results.map((r, i) => (
            <article
              key={`${r.url}-${i}`}
              style={{ animationDelay: `${Math.min(i * 40, 240)}ms` }}
              className="stagger-card surface-well p-3 space-y-1.5"
            >
              <div className="flex items-start justify-between gap-2">
                <a
                  href={r.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[12px] font-semibold leading-snug hover:underline"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {r.title}
                </a>
                <span className="font-mono-tech text-[10px] shrink-0 px-1.5 py-0.5" style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--signal-accent)' }}>
                  {r.domain}
                </span>
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                {r.snippet || 'No snippet provided.'}
              </p>
              <div className="flex items-center justify-between gap-2 pt-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <span className="font-mono-tech text-[10px] truncate" style={{ color: 'var(--ink-muted)' }}>
                  {r.url}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    className="cockpit-btn py-1 px-2 text-[10.5px]"
                    onClick={() => void handleFetch(r.url)}
                    disabled={fetchingUrl === r.url}
                  >
                    <FileText className="w-3 h-3" />
                    {fetchingUrl === r.url ? 'Reading…' : 'Read Page'}
                  </button>
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noreferrer"
                    className="cockpit-btn py-1 px-2 text-[10.5px]"
                    title="Open external URL"
                  >
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>
            </article>
          ))}
        </div>

        {/* Extracted Page Reader */}
        {pageDoc && (
          <div className="surface-well flex flex-col max-h-[380px] overflow-hidden dock-reveal">
            <div className="px-3 py-2 border-b flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}>
              <div className="min-w-0">
                <div className="text-[11.5px] font-semibold truncate" style={{ color: 'var(--ink-primary)' }}>
                  {pageDoc.title || pageDoc.domain || pageDoc.url}
                </div>
                <div className="font-mono-tech text-[10px] truncate" style={{ color: 'var(--ink-muted)' }}>
                  {pageDoc.char_count ?? pageDoc.text.length} chars {pageDoc.truncated ? '(truncated)' : ''} · {pageDoc.elapsed_ms ? `${fmtNum(pageDoc.elapsed_ms, 0)} ms` : ''}
                </div>
              </div>
              <button type="button" className="cockpit-btn py-1 px-1.5" onClick={() => setPageDoc(null)} aria-label="Close reader">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 text-[11.5px] leading-relaxed whitespace-pre-wrap font-mono-tech" style={{ color: 'var(--ink-secondary)' }}>
              {pageDoc.ok ? pageDoc.text : (pageDoc.error ?? 'Could not extract page content.')}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
