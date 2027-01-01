import '../RelayWorkspace.css';
import { useState, useMemo, useEffect, useRef, lazy, Suspense } from 'react';
import { X } from 'lucide-react';
import { useDragControls } from 'framer-motion';
import { useAppStore } from '../../store/appStore';
import { Modal } from '../ui/Modal';
import { SettingsNav } from './SettingsNav';
import { PageHeaderModeContext, PageHighlightContext } from './SettingRow';
import { NAV_SECTIONS, pageKey, searchSettings, sectionForPage, type NavSectionId } from './index';

// Loaders, not just lazy components: each page module registers its searchable
// settings at import time, so search only knows pages whose module has loaded.
const loaders: Record<string, () => Promise<{ default: React.ComponentType }>> = {
  'appearance-behavior.appearance':       () => import('./categories/AppearancePage'),
  'appearance-behavior.notifications':    () => import('./categories/NotificationsPage'),
  'appearance-behavior.startup-session':  () => import('./categories/StartupSessionPage'),
  'appearance-behavior.keymap':           () => import('./categories/KeymapPage'),
  'editor.general':                       () => import('./categories/EditorGeneralPage'),
  'editor.font':                          () => import('./categories/EditorFontPage'),
  'editor.language-servers':              () => import('./categories/LanguageServersPage'),
  'terminal.appearance':                  () => import('./categories/TerminalAppearancePage'),
  'terminal.behavior':                    () => import('./categories/TerminalBehaviorPage'),
  'terminal.pastes':                      () => import('./categories/TerminalPastesPage'),
  'vcs.git':                              () => import('./categories/GitPage'),
  'vcs.changelists':                      () => import('./categories/ChangelistsPage'),
  'claude.agents-keys':                   () => import('./categories/AgentsKeysPage'),
  'claude.defaults':                      () => import('./categories/ClaudeDefaultsPage'),
  'claude.learn':                         () => import('./categories/LearnPage'),
  'claude.updates':                       () => import('./categories/ClaudeUpdatesPage'),
  'tools.launchers':                      () => import('./categories/ToolsLaunchersPage'),
  'tools.preview':                        () => import('./categories/PreviewPage'),
  'privacy-about.privacy':                () => import('./categories/PrivacyPage'),
  'privacy-about.about':                  () => import('./categories/AboutPage'),
};

const pages = Object.fromEntries(
  Object.entries(loaders).map(([key, load]) => [key, lazy(load)]),
);

export function SettingsWindow() {
  const dragControls = useDragControls();
  const closeSettings = useAppStore((s) => s.closeSettings);
  const [active, setActive] = useState<NavSectionId>('general');
  const [query, setQuery] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  // Load every page module up front (cheap, already code-split) so the search
  // index is complete; re-run the search once they have all registered.
  const [indexReady, setIndexReady] = useState(false);
  useEffect(() => {
    let alive = true;
    Promise.all(Object.values(loaders).map((load) => load()))
      .then(() => { if (alive) setIndexReady(true); })
      // A failed chunk shows up again (and is reported) when its page renders.
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const highlightedPages = useMemo(() => {
    if (!query.trim()) return undefined;
    return new Set(searchSettings(query).map((m) => pageKey(m.category)));
    // indexReady: recompute once late-loading pages have registered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, indexReady]);

  // Search navigates instead of only dimming: on each new query, stay in the
  // current section if it has a hit, else jump to the first section that does,
  // then scroll the first matching page into view. Runs only when the query's
  // results change, so clicking another section mid-search is not overridden.
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    if (!highlightedPages || highlightedPages.size === 0) return;
    const inCurrent = NAV_SECTIONS.find((s) => s.id === activeRef.current)!
      .pages.find((p) => highlightedPages.has(p));
    const target = inCurrent
      ?? NAV_SECTIONS.flatMap((s) => s.pages).find((p) => highlightedPages.has(p))!;
    const targetSection = sectionForPage(target)!;
    if (targetSection !== activeRef.current) setActive(targetSection);

    // Pages are lazy: retry for a few frames until the target has mounted.
    let frames = 0;
    let raf = 0;
    const tryScroll = () => {
      const el = scrollRef.current?.querySelector(`[data-page-key="${target}"]`);
      if (el) {
        const reduceMotion = document.documentElement.dataset.reduceMotion === 'true'
          || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        el.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
      }
      else if (frames++ < 30) raf = requestAnimationFrame(tryScroll);
    };
    raf = requestAnimationFrame(tryScroll);
    return () => cancelAnimationFrame(raf);
  }, [highlightedPages]);

  const section = NAV_SECTIONS.find((s) => s.id === active)!;
  const headerMode = section.pages.length > 1 ? 'sub' : 'hidden';

  return (
    <Modal
      onClose={closeSettings}
      ariaLabel="Settings"
      closeOn="click"
      dragControls={dragControls}
      panelClassName="relay-settings grid grid-rows-[52px_minmax(0,1fr)] w-[92vw] max-w-[1080px] h-[84vh] max-h-[780px]"
    >
      <div
        className="relay-dialog-header flex items-center justify-between px-5 border-b border-seam cursor-move select-none touch-none"
        onPointerDown={(event) => {
          if (event.button !== 0 || !(event.target instanceof Element)) return;
          if (event.target.closest('button, input, [data-no-drag]')) return;
          dragControls.start(event);
        }}
      >
        <span className="text-text-primary text-[13px] font-semibold">Settings <span className="ml-2 font-normal text-text-secondary">Tesseracq Relay</span></span>
        <button
          onClick={closeSettings}
          className="relay-dialog-close w-7 h-7 flex items-center justify-center rounded-lg hover:bg-fill-hover text-text-secondary hover:text-text-primary transition-colors"
          title="Close (Esc)"
          aria-label="Close settings"
        >
          <X size={14} />
        </button>
      </div>

      <div className="relay-settings-layout grid grid-cols-[192px_minmax(0,1fr)] lg:grid-cols-[224px_minmax(0,1fr)] overflow-hidden">
        <SettingsNav
          active={active}
          onSelect={setActive}
          query={query}
          onQueryChange={setQuery}
          highlightedPages={highlightedPages}
        />
        {/* Keyed by section so switching sections starts at the top. */}
        <div key={section.id} ref={scrollRef} className="relay-settings-content relay-workspace-enter overflow-y-auto px-6 py-7 lg:px-9">
          <header className="mb-7">
            <h2 className="text-text-primary text-[22px] tracking-tight font-semibold">{section.label}</h2>
            <p className="text-text-secondary text-[12px] leading-relaxed mt-1.5">{section.description}</p>
          </header>
          <Suspense fallback={<div className="text-text-tertiary text-[12px]">Loading…</div>}>
            <PageHeaderModeContext.Provider value={headerMode}>
              {section.pages.map((key) => {
                const PageComponent = pages[key];
                if (!PageComponent) return null;
                return (
                  <div key={key} data-page-key={key} className="scroll-mt-4 [&+&]:mt-8">
                    <PageHighlightContext.Provider value={highlightedPages?.has(key) ?? false}>
                      <PageComponent />
                    </PageHighlightContext.Provider>
                  </div>
                );
              })}
            </PageHeaderModeContext.Provider>
          </Suspense>
        </div>
      </div>
    </Modal>
  );
}
