import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  Lock,
  Unlock,
  Search,
  Star,
  Plus,
  X,
  Globe,
  AlertTriangle,
  Columns,
  Loader2,
  Info,
  Crosshair,
  ArrowUpRight,
} from 'lucide-react';
import { useBrowserStore, activeTab, type BrowserTab } from '../../store/browserStore';
import { canGoBack, canGoForward } from '../../lib/browser/history';
import { hostOf, isSecure } from '../../lib/browser/address';
import {
  cancelPick,
  closeTab,
  goBack,
  goForward,
  navigateTab,
  placeTab,
  reloadTab,
  setPageSlot,
  showOnly,
  startPick,
} from '../../lib/browser/controller';
import { useOcclusion } from './useOcclusion';
import { Tooltip } from '../ui/Tooltip';
import { ProgressStripe } from '../ui/ProgressStripe';
import { Button } from '../ui/Button';
import '../RelayPanes.css';

const iconBtn =
  'relay-browser-icon-button w-7 h-7 flex items-center justify-center rounded text-text-secondary hover:bg-fill-hover hover:text-text-primary transition-colors duration-100 disabled:opacity-35 disabled:pointer-events-none';

// The element picker is the one toolbar control that talks to the agent, so it
// carries the accent instead of the neutral iconBtn look.
const pickBtn =
  'relay-browser-icon-button relative w-7 h-7 flex items-center justify-center rounded transition-colors duration-100 disabled:opacity-35 disabled:pointer-events-none';
const pickBtnIdle =
  'text-text-secondary hover:text-text-primary hover:bg-fill-hover';
const pickBtnActive = 'bg-fill-active text-accent-primary';

function tabLabel(tab: BrowserTab): string {
  if (!tab.url) return 'New tab';
  return tab.title || hostOf(tab.url);
}

interface Props {
  /** True while the terminal/browser divider is being dragged. */
  resizing: boolean;
}

export function BrowserView({ resizing }: Props) {
  const tab = useBrowserStore(activeTab);
  const pickingTabId = useBrowserStore((s) => s.pickingTabId);
  const addressRef = useRef<HTMLInputElement>(null);

  // Esc while the app (not the page) has focus also cancels the picker.
  useEffect(() => {
    if (!pickingTabId) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') cancelPick(pickingTabId);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pickingTabId]);

  return (
    <div className="relay-browser h-full flex flex-col min-w-0" data-testid="browser-view">
      <TabStrip />
      <Toolbar tab={tab} inputRef={addressRef} />
      <BookmarksBar />
      {tab && pickingTabId === tab.id && (
        <div
          role="status"
          className="relay-browser-notice flex items-center gap-2 px-3 py-1.5 border-b text-[12px] text-text-secondary shrink-0"
        >
          <Crosshair size={13} className="text-accent-primary shrink-0" />
          <span className="flex-1 min-w-0 truncate">Click an element on the page. Esc cancels.</span>
        </div>
      )}
      {tab?.notice && (
        <div className="relay-browser-notice flex items-center gap-2 px-3 py-1.5 border-b text-[12px] text-text-secondary shrink-0">
          <Info size={13} className="text-accent-primary shrink-0" />
          <span className="flex-1 min-w-0 truncate">{tab.notice}</span>
          <button
            type="button"
            className={iconBtn}
            aria-label="Dismiss"
            onClick={() => useBrowserStore.getState().patchTab(tab.id, { notice: null })}
          >
            <X size={13} />
          </button>
        </div>
      )}
      <PageArea tab={tab} resizing={resizing} onFocusAddress={() => addressRef.current?.focus()} />
    </div>
  );
}

function TabStrip() {
  const tabs = useBrowserStore((s) => s.tabs);
  const activeTabId = useBrowserStore((s) => s.activeTabId);
  const layout = useBrowserStore((s) => s.layout);
  const setLayout = useBrowserStore((s) => s.setLayout);
  const activate = useBrowserStore((s) => s.activateTab);
  const addTab = useBrowserStore((s) => s.addTab);

  return (
    <div className="relay-browser-tabbar">
      <div className="relay-browser-tabs" role="tablist" aria-label="Browser tabs">
      {tabs.map((t) => {
        const active = t.id === activeTabId;
        const label = tabLabel(t);
        return (
          <div
            key={t.id}
            className={`relay-browser-tab group ${active ? 'is-active' : ''}`}
          >
            {t.loading ? (
              <Loader2 size={13} className="animate-spin text-accent-primary shrink-0" />
            ) : t.error ? (
              <AlertTriangle size={13} className="text-error shrink-0" />
            ) : (
              <Globe size={13} className="shrink-0" />
            )}
            <button
              type="button"
              role="tab"
              aria-selected={active}
              title={t.url || 'New tab'}
              onClick={() => activate(t.id)}
              className="flex-1 min-w-0 text-left text-[12px] font-medium truncate"
            >
              {label}
            </button>
            <button
              type="button"
              aria-label={`Close ${label}`}
              onClick={() => closeTab(t.id)}
              className={`relay-browser-tab-close w-5 h-5 flex items-center justify-center rounded text-text-tertiary hover:bg-fill-hover hover:text-text-primary shrink-0 ${
                active ? '' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
              }`}
            >
              <X size={11} strokeWidth={2.2} />
            </button>
          </div>
        );
      })}
      </div>
      <Tooltip label="New tab">
        <button type="button" className={`${iconBtn} shrink-0`} aria-label="New tab" onClick={() => addTab()}>
          <Plus size={14} />
        </button>
      </Tooltip>
      <Tooltip label={layout === 'split' ? 'Browser full width' : 'Split with terminal'}>
        <button
          type="button"
          aria-label={layout === 'split' ? 'Browser full width' : 'Split with terminal'}
          aria-pressed={layout === 'split'}
          onClick={() => setLayout(layout === 'split' ? 'full' : 'split')}
          className={`${iconBtn} shrink-0 ${layout === 'split' ? 'bg-fill-active text-text-primary' : ''}`}
        >
          <Columns size={15} />
        </button>
      </Tooltip>
    </div>
  );
}

function Toolbar({ tab, inputRef }: { tab: BrowserTab | undefined; inputRef: RefObject<HTMLInputElement> }) {
  const bookmarks = useBrowserStore((s) => s.bookmarks);
  const toggleBookmark = useBrowserStore((s) => s.toggleBookmark);
  const picking = useBrowserStore((s) => !!tab && s.pickingTabId === tab.id);
  const [draft, setDraft] = useState('');

  const url = tab?.url ?? '';
  // Follow the page while the user isn't typing; switching tabs always resets.
  useEffect(() => {
    if (document.activeElement !== inputRef.current) setDraft(url);
  }, [url]);
  useEffect(() => {
    setDraft(url);
    if (tab && !tab.url) inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab?.id]);

  const bookmarked = !!url && bookmarks.some((b) => b.url === url);
  const blank = !url;

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!tab) return;
    if (e.key === 'Enter') {
      void navigateTab(tab.id, draft);
      inputRef.current?.blur();
    } else if (e.key === 'Escape') {
      setDraft(url);
      inputRef.current?.blur();
    }
  };

  return (
    <div className="relay-browser-toolbar relative">
      <Tooltip label="Back">
        <button
          type="button"
          className={iconBtn}
          aria-label="Back"
          disabled={!tab || !canGoBack(tab.history)}
          onClick={() => tab && goBack(tab.id)}
        >
          <ArrowLeft size={15} />
        </button>
      </Tooltip>
      <Tooltip label="Forward">
        <button
          type="button"
          className={iconBtn}
          aria-label="Forward"
          disabled={!tab || !canGoForward(tab.history)}
          onClick={() => tab && goForward(tab.id)}
        >
          <ArrowRight size={15} />
        </button>
      </Tooltip>
      <Tooltip label="Reload">
        <button
          type="button"
          className={iconBtn}
          aria-label="Reload"
          disabled={!tab || blank}
          onClick={() => tab && reloadTab(tab.id)}
        >
          <RotateCw size={14} className={tab?.loading ? 'animate-spin' : ''} />
        </button>
      </Tooltip>
      <Tooltip label={picking ? 'Cancel element picking' : 'Pick an element to send to the agent'}>
        <button
          type="button"
          className={`${pickBtn} ${picking ? pickBtnActive : pickBtnIdle}`}
          aria-label="Pick an element to send to the agent"
          aria-pressed={picking}
          disabled={!tab || !tab.hasWebview || !!tab.error}
          onClick={() => tab && (picking ? cancelPick(tab.id) : startPick(tab.id))}
        >
          {picking && (
            <span
              aria-hidden
              className="relay-browser-picking-ring absolute inset-0 rounded-md ring-1 ring-accent-primary/60 pointer-events-none"
            />
          )}
          <Crosshair size={15} strokeWidth={2.25} className="relative" />
        </button>
      </Tooltip>

      <label className="relay-browser-address flex-1 min-w-0 flex items-center gap-2">
        <span className="sr-only">Address</span>
        {blank ? (
          <Search size={13} className="text-text-tertiary shrink-0" />
        ) : isSecure(url) ? (
          <Lock size={13} className="text-text-tertiary shrink-0" aria-label="Secure connection" />
        ) : (
          <Unlock size={13} className="text-text-tertiary shrink-0" aria-label="Not secure" />
        )}
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => setDraft(url)}
          spellCheck={false}
          autoComplete="off"
          placeholder="Type a URL or search…"
          className="flex-1 min-w-0 bg-transparent outline-none focus-visible:outline-none text-[12.5px] text-text-primary placeholder:text-text-tertiary"
        />
      </label>

      <Tooltip label={bookmarked ? 'Remove bookmark' : 'Bookmark this page'}>
        <button
          type="button"
          className={iconBtn}
          aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark this page'}
          aria-pressed={bookmarked}
          disabled={blank}
          onClick={() => tab && toggleBookmark({ url, title: tab.title || hostOf(url) })}
        >
          <Star
            size={15}
            className={bookmarked ? 'text-accent-primary' : ''}
            fill={bookmarked ? 'currentColor' : 'none'}
          />
        </button>
      </Tooltip>

      <ProgressStripe hidden={!tab?.loading} className="absolute left-0 right-0 bottom-0" />
    </div>
  );
}

function BookmarksBar() {
  const bookmarks = useBrowserStore((s) => s.bookmarks);
  const removeBookmark = useBrowserStore((s) => s.removeBookmark);
  const tab = useBrowserStore(activeTab);

  if (bookmarks.length === 0) return null;

  return (
    <div
      className="relay-browser-bookmarks flex items-center gap-0.5 h-[30px] px-2 border-b shrink-0 overflow-x-auto"
      aria-label="Bookmarks"
    >
      {bookmarks.map((b) => (
          <div
            key={b.url}
            className="group flex items-center h-[22px] rounded-md text-text-secondary hover:bg-fill-hover hover:text-text-primary focus-within:bg-fill-hover max-w-[200px] shrink-0"
          >
            <button
              type="button"
              title={`${b.url}\nMiddle-click to remove`}
              onClick={() => tab && void navigateTab(tab.id, b.url)}
              onAuxClick={(e) => {
                if (e.button === 1) removeBookmark(b.url);
              }}
              className="flex items-center gap-1.5 h-full pl-2 pr-1 min-w-0 text-[11.5px] font-medium"
            >
              <Globe size={12} className="shrink-0" />
              <span className="truncate">{b.title}</span>
            </button>
            <button
              type="button"
              aria-label={`Remove bookmark ${b.title}`}
              title="Remove bookmark"
              onClick={() => removeBookmark(b.url)}
              className="w-4 h-4 mr-1 flex items-center justify-center rounded shrink-0 text-text-tertiary hover:text-text-primary hover:bg-fill-hover opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              data-testid="bookmark-remove"
            >
              <X size={11} />
            </button>
          </div>
        ))}
    </div>
  );
}

function PageArea({ tab, resizing, onFocusAddress }: { tab: BrowserTab | undefined; resizing: boolean; onFocusAddress: () => void }) {
  const slotRef = useRef<HTMLDivElement>(null);
  const occluded = useOcclusion(slotRef);
  const tabs = useBrowserStore((s) => s.tabs);

  const pageVisible = !!tab && tab.hasWebview && !tab.error && !occluded && !resizing;
  const visibleId = pageVisible ? tab.id : null;

  useLayoutEffect(() => {
    setPageSlot(slotRef.current);
    return () => {
      setPageSlot(null);
      // Browser closed or unmounted: no webview may stay on screen.
      showOnly(null);
    };
  }, []);

  // Place before showing so a tab never flashes at a stale position.
  useLayoutEffect(() => {
    if (visibleId) placeTab(visibleId);
    showOnly(visibleId);
  }, [visibleId, tabs]);

  useEffect(() => {
    const el = slotRef.current;
    if (!el || !visibleId) return;
    const place = () => placeTab(visibleId);
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener('resize', place);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [visibleId]);

  return (
    <div className="relay-browser-page flex-1 min-h-0 relative">
      <div ref={slotRef} className="absolute inset-0" data-testid="browser-page-slot" />
      {tab && !tab.url && <NewTabPage tabId={tab.id} onFocusAddress={onFocusAddress} />}
      {tab?.error && <LoadError key={`${tab.id}:${tab.url}`} tab={tab} />}
      {tab && tab.url && !tab.error && !pageVisible && (
        <div className="absolute inset-0 flex items-center justify-center text-[12px] text-text-tertiary">
          {resizing || occluded ? 'Page hidden while this is open' : tab.loading ? 'Loading…' : ''}
        </div>
      )}
    </div>
  );
}

function NewTabPage({ tabId, onFocusAddress }: { tabId: string; onFocusAddress: () => void }) {
  const bookmarks = useBrowserStore((s) => s.bookmarks);
  return (
    <div className="relay-browser-newtab absolute inset-0 overflow-auto">
      <div className="relay-browser-welcome">
        <svg className="relay-browser-emblem" width="108" height="83" viewBox="0 0 108 83" fill="none" aria-hidden>
          <rect x="16.5" y="7.5" width="79" height="58" rx="11" className="relay-browser-emblem-back" />
          <rect x="8.5" y="15.5" width="79" height="58" rx="11" className="relay-browser-emblem-front" />
          <path d="M9 29h78M17 22.5h1m4 0h1m4 0h1" stroke="currentColor" strokeLinecap="round" />
          <circle cx="48" cy="50" r="14" stroke="currentColor" />
          <ellipse cx="48" cy="50" rx="6" ry="14" stroke="currentColor" />
          <path d="M34 50h28m-26-7h24m-24 14h24" stroke="currentColor" />
          <path d="m78 56 20 8-9 4-4 9-7-21Z" className="relay-browser-emblem-cursor" strokeLinejoin="round" />
        </svg>
        <span className="relay-browser-eyebrow">Project browser</span>
        <h2>Preview your work</h2>
        <p>Open a URL or search above{bookmarks.length ? ', or choose a saved page.' : ' to get started.'}</p>
        <button type="button" className="relay-pane-action relay-browser-start" onClick={onFocusAddress}>Enter address <ArrowUpRight size={13} /></button>
      </div>
      {bookmarks.length > 0 && (
        <div className="relay-browser-saved flex flex-wrap justify-center gap-2.5 max-w-[560px]">
          {bookmarks.map((b) => (
            <button
              key={b.url}
              type="button"
              onClick={() => void navigateTab(tabId, b.url)}
              className="relay-browser-saved-page w-40 p-3 rounded-md border text-left flex flex-col gap-1.5"
            >
              <span className="text-[12.5px] font-semibold text-text-primary truncate w-full">{b.title}</span>
              <span className="text-[11px] font-mono text-text-tertiary truncate w-full">{hostOf(b.url)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function externalErrorTarget(raw: string): { url: string; googleVerification: boolean } | null {
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    const googleVerification = ['google.com', 'www.google.com'].includes(url.hostname)
      && (url.pathname === '/sorry' || url.pathname.startsWith('/sorry/'));
    // Never replay a challenge URL or follow its page-controlled continue URL.
    return { url: googleVerification ? 'https://www.google.com/' : url.href, googleVerification };
  } catch {
    return null;
  }
}

function LoadError({ tab }: { tab: BrowserTab }) {
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const target = externalErrorTarget(tab.url);
  const openExternal = async () => {
    if (!target || opening) return;
    setOpening(true);
    setOpenError(null);
    try {
      await invoke('open_external_url', { url: target.url });
    } catch (error) {
      const detail = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
      setOpenError(`Could not open the default browser.${detail ? ` ${detail}` : ''}`);
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="relay-browser-error absolute inset-0 overflow-auto flex items-center justify-center p-6">
      <div role="alert" className="relay-browser-error-card w-[420px] max-w-full p-6 rounded-xl border flex flex-col gap-2.5">
        <div className="flex items-center gap-2.5">
          <AlertTriangle size={20} className="text-error shrink-0" />
          <h2 className="text-[15px] font-semibold text-text-primary">
            {target?.googleVerification ? 'Google needs verification' : "This page couldn't load"}
          </h2>
        </div>
        <p className="text-[12.5px] text-text-secondary leading-relaxed">
          <span className="font-mono text-text-primary">{hostOf(tab.url)}</span>: {tab.error}
        </p>
        {target?.googleVerification && (
          <p className="text-[12.5px] text-text-secondary leading-relaxed">
            Google redirected this search to a verification page. Open Google in your default browser and search there.
          </p>
        )}
        <div className="flex flex-wrap gap-2 mt-1.5">
          <Button variant="primary" size="sm" onClick={() => reloadTab(tab.id)}>
            Retry
          </Button>
          {canGoBack(tab.history) && (
            <Button variant="ghost" size="sm" onClick={() => goBack(tab.id)}>
              Go back
            </Button>
          )}
          {target && (
            <Button variant="secondary" size="sm" loading={opening} onClick={() => void openExternal()}>
              {target.googleVerification ? 'Open Google in default browser' : 'Open in default browser'}
            </Button>
          )}
        </div>
        {openError && <p role="status" className="text-[12.5px] text-error">{openError}</p>}
      </div>
    </div>
  );
}
