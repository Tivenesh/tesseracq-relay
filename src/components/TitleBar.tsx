import './RelayWorkspace.css';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import appIcon from '../assets/app-icon.png';
import {
  GitBranch,
  ChevronDown,
  Check,
  Loader2,
  Search as SearchIcon,
  Upload,
  PanelRight,
  Globe,
  LayoutGrid,
  PanelLeft,
  Settings,
} from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../store/appStore';
import { useTerminalStore } from '../store/terminalStore';
import { useBrowserStore } from '../store/browserStore';
import { toast } from '../store/toastStore';
import { WaitingPill } from './titlebar/WaitingPill';
import { TrafficLights, CaptionButtons, isMac } from './titlebar/WindowControls';
import { Tooltip } from './ui/Tooltip';
import { ThemeToggle } from './ui/ThemeToggle';
import { ListRow } from './ui/ListRow';
import { pickBreadcrumb } from '../lib/breadcrumb';
import { SessionIdentity, SessionActions, useSessionHeaderVisible } from './titlebar/SessionHeader';
import { useElementWidth } from '../hooks/useElementWidth';
import { RelayMotionSurface, useRelayReducedMotion } from './ui/RelayMotion';
import { stationaryMotion } from '../lib/motionTokens';

const viewMenuMotion = {
  initial: { opacity: 0, y: -5 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4 },
  transition: { duration: 0.14, ease: [0.2, 0.7, 0.2, 1] as const },
};

/** Below these toolbar widths the panel words fall back to icons. The row
 *  carries far more while a session's identity is in it. */
const COMPACT_BELOW_WITH_SESSION = 1100;
const COMPACT_BELOW = 760;
/** Tighter still, the project name goes too (its dot and tooltip stay), so the
 *  session name keeps its room. */
const DOT_ONLY_BELOW = 820;


/**
 * Toolbar row: absolutely positioned over the solid `.toolbar-band` that
 * App.tsx paints at the top --h-toolbar of each content card, so the controls
 * sit on chrome, never over terminal output. Everything hangs on one line:
 * no boxes, and an open panel is underlined on the band's hairline. The row itself is the window drag region; only its
 * controls are no-drag.
 */
export function TitleBar({ homeMode = false, homeNavigationOpen = false, onToggleHomeNavigation }: {
  homeMode?: boolean;
  homeNavigationOpen?: boolean;
  onToggleHomeNavigation?: () => void;
} = {}) {
  const reducedMotion = useRelayReducedMotion();
  const menuMotion = reducedMotion ? stationaryMotion : viewMenuMotion;
  const { triggerChangesRefresh } = useAppStore();
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const { terminals, activeTerminalId, gitInfoCache } = useTerminalStore();
  const fetchGitInfo = useTerminalStore.getState().fetchGitInfo;
  // Inspector state - one titlebar toggle; the tab switcher lives inside
  // the Inspector itself.
  const changesOpen = useAppStore((s) => s.changesOpen);
  const workspacesOpen = useAppStore((s) => s.workspacesOpen);
  const hintsOpen = useAppStore((s) => s.hintsOpen);
  const toggleChanges = useAppStore((s) => s.toggleChanges);
  const toggleWorkspaces = useAppStore((s) => s.toggleWorkspaces);
  const toggleHints = useAppStore((s) => s.toggleHints);
  const learnOpen = useAppStore((s) => s.learnOpen);
  const learnEnabled = useAppStore((s) => s.learnEnabled);
  const toggleLearn = useAppStore((s) => s.toggleLearn);
  const inspectorOpen = changesOpen || workspacesOpen || hintsOpen || (learnOpen && learnEnabled);
  const gridMode = useAppStore((s) => s.gridMode);
  const gridCount = useAppStore((s) => s.gridTerminalIds.length);
  const toggleGridMode = useAppStore((s) => s.toggleGridMode);
  const browserOpen = useBrowserStore((s) => s.open);
  const toggleBrowser = useBrowserStore((s) => s.toggleOpen);
  const toggleInspector = () => {
    if (changesOpen) toggleChanges();
    else if (workspacesOpen) toggleWorkspaces();
    else if (hintsOpen) toggleHints();
    else if (learnOpen) toggleLearn();
    else toggleChanges();
  };
  const appWindow = getCurrentWindow();
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [checkoutTarget, setCheckoutTarget] = useState<string | null>(null);
  const [branchFilter, setBranchFilter] = useState('');
  const branchMenuRef = useRef<HTMLDivElement>(null);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [viewMenuExiting, setViewMenuExiting] = useState(false);
  const closeViewMenu = useCallback(() => {
    setViewMenuExiting(true);
    setViewMenuOpen(false);
  }, []);
  const viewMenuRef = useRef<HTMLDetailsElement>(null);
  // Session identity + actions live in this row (no second header strip).
  const showSession = useSessionHeaderVisible();
  // Measured on the row, not the window: the sidebar resizes independently.
  const toolbarRef = useRef<HTMLDivElement>(null);
  const toolbarWidth = useElementWidth(toolbarRef);
  const compact =
    toolbarWidth !== null && toolbarWidth < (showSession ? COMPACT_BELOW_WITH_SESSION : COMPACT_BELOW);
  const projectAsDot = showSession && toolbarWidth !== null && toolbarWidth < DOT_ONLY_BELOW;

  const active = activeTerminalId ? terminals.get(activeTerminalId) : null;
  const hasActiveSession = Boolean(active);
  const gitInfo = activeTerminalId ? gitInfoCache.get(activeTerminalId) : null;
  const breadcrumb = useMemo(
    () => pickBreadcrumb(active?.config.working_directory),
    [active?.config.working_directory]
  );

  useEffect(() => {
    if (hasActiveSession) {
      setViewMenuOpen(false);
      setViewMenuExiting(false);
      return;
    }
    if (!viewMenuOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !viewMenuRef.current?.contains(event.target)) {
        closeViewMenu();
      }
    };
    // A newly opened blank browser focuses its address field outside this
    // disclosure. Consume Escape before that field or app shortcuts act on it.
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [aria-modal="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      closeViewMenu();
      // Only restore an in-menu focus target. Blurring an external address
      // field would discard the browser's unsent URL draft.
      if (event.target instanceof Node && viewMenuRef.current?.contains(event.target)) {
        viewMenuRef.current.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [viewMenuOpen, hasActiveSession, closeViewMenu]);

  const openBranchMenu = useCallback(async () => {
    if (!active?.config.working_directory) return;
    setBranchMenuOpen(true);
    setBranchFilter('');
    setBranchesLoading(true);
    try {
      const list = await invoke<string[]>('get_repo_branches', {
        path: active.config.working_directory,
      });
      setBranches(list);
    } catch (err) {
      toast.error('Branches', typeof err === 'string' ? err : 'Failed to list branches');
      setBranchMenuOpen(false);
    } finally {
      setBranchesLoading(false);
    }
  }, [active?.config.working_directory]);

  const handleCheckout = useCallback(async (branch: string) => {
    if (!active?.config.working_directory || !activeTerminalId) return;
    if (branch === gitInfo?.current_branch) { setBranchMenuOpen(false); return; }
    setCheckoutTarget(branch);
    try {
      await invoke('checkout_branch', {
        path: active.config.working_directory,
        branch,
      });
      toast.success('Checkout', `Switched to ${branch}`);
      setBranchMenuOpen(false);
      await fetchGitInfo(activeTerminalId);
      triggerChangesRefresh();
    } catch (err) {
      toast.error('Checkout failed', typeof err === 'string' ? err : 'Unknown error');
    } finally {
      setCheckoutTarget(null);
    }
  }, [active?.config.working_directory, activeTerminalId, gitInfo?.current_branch, fetchGitInfo, triggerChangesRefresh]);

  // Close on outside click + Escape
  useEffect(() => {
    if (!branchMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (branchMenuRef.current && !branchMenuRef.current.contains(e.target as Node)) {
        setBranchMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBranchMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [branchMenuOpen]);

  const filteredBranches = useMemo(() => {
    const q = branchFilter.trim().toLowerCase();
    if (!q) return branches;
    return branches.filter((b) => b.toLowerCase().includes(q));
  }, [branches, branchFilter]);
  const statusDot = !active
    ? 'bg-text-tertiary'
    : active.config.status === 'Running'
    ? 'bg-success'
    : active.config.status === 'Idle'
    ? 'bg-warning'
    : active.config.status === 'Error'
    ? 'bg-error'
    : 'bg-text-tertiary';

  return (
    <div
      ref={toolbarRef}
      onMouseDown={(e) => {
        // Portal events bubble through the React tree even when their DOM
        // nodes are outside the title bar. Starting a native drag there
        // consumes mouseup/click, leaving dialog buttons unresponsive.
        const target = e.target;
        if (
          e.buttons === 1 &&
          target instanceof Element &&
          e.currentTarget.contains(target) &&
          target.closest('.no-drag') === null
        ) {
          appWindow.startDragging();
        }
      }}
      className={`relay-workspace-titlebar absolute inset-x-0 top-0 z-20 h-[var(--h-toolbar)] flex items-center justify-between gap-2 pl-4 drag-region select-none${homeMode ? ' relay-home-titlebar' : ''}`}
      data-toolbar
      data-home-chrome={homeMode || undefined}
    >
      {homeMode && <div className="relay-home-window-drag" aria-hidden="true" />}
      {/* Leading: window controls + brand only while the sidebar (their
          normal home) is hidden, then the project, session and branch. */}
      <div className="flex items-center self-stretch gap-2 min-w-0">
        {homeMode && <button type="button" className="relay-home-navigation no-drag"
          aria-label={homeNavigationOpen ? 'Close navigation' : 'Open navigation'} aria-pressed={homeNavigationOpen}
          aria-keyshortcuts="Control+B" onClick={onToggleHomeNavigation}>
          <PanelLeft size={17} strokeWidth={1.5} /><span>Workspace</span>
        </button>}
        {(!sidebarOpen || homeMode) && isMac && <span className="pl-2"><TrafficLights /></span>}
        {!sidebarOpen && !homeMode && (
          <span className="flex items-center gap-2 flex-shrink-0">
            <img src={appIcon} alt="" className="w-[26px] h-[26px]" draggable={false} />
            <span className="text-[13px] font-semibold text-text-primary tracking-tight">Tesseracq Relay</span>
          </span>
        )}

        <div className="flex items-center min-w-0">
        <div className="flex items-center h-8 min-w-0">
        {/* Project breadcrumb - static status display, not a control (user
            decision: no click target, no chevron). */}
        {active && <Tooltip label={active.config.working_directory || 'No working folder'}>
        <div className={`flex items-center gap-1.5 h-7 pl-2 pr-2 max-w-[360px] cursor-default select-none ${
          // The session name outranks the project name when space runs out.
          projectAsDot ? 'flex-shrink-0' : showSession ? 'min-w-[72px] flex-shrink-[100]' : 'min-w-0 flex-shrink'
        }`}>
          <span className={`w-1.5 h-1.5 rounded-full ${statusDot} flex-shrink-0`} />
          {/* The parent segment is dropped while the session identity follows
              (full path stays in the tooltip) to keep the merged row short. */}
          {breadcrumb.sub && !showSession && (
            <>
              <span className="text-text-tertiary text-[12px] truncate max-w-[100px]">
                {breadcrumb.sub}
              </span>
              <span className="text-text-tertiary/60 text-[11px]">/</span>
            </>
          )}
          {!projectAsDot && (
            <span className={`text-[12.5px] truncate ${showSession ? 'text-text-secondary' : 'text-text-primary font-semibold'}`}>
              {breadcrumb.project}
            </span>
          )}
        </div>
        </Tooltip>}
        {!active && sidebarOpen && !homeMode && <span className="text-[12px] text-text-tertiary">Workspace</span>}

        {showSession && <SessionIdentity />}

        {/* Branch switcher */}
        {gitInfo?.is_git_repo && gitInfo.current_branch && (
          <>
            <div className="relative no-drag flex-shrink-0" ref={branchMenuRef}>
              <Tooltip label={compact ? `Switch branch (${gitInfo.current_branch})` : 'Switch branch'} disabled={branchMenuOpen}>
              <button
                onClick={() => (branchMenuOpen ? setBranchMenuOpen(false) : openBranchMenu())}
                aria-label={`Switch branch, current: ${gitInfo.current_branch}`}
                aria-expanded={branchMenuOpen}
                className={`flex items-center gap-1.5 h-7 px-2 rounded-md transition-colors ${
                  branchMenuOpen
                    ? 'bg-fill-active text-text-primary'
                    : 'text-text-secondary hover:bg-fill-hover hover:text-text-primary'
                }`}
              >
                <GitBranch size={12} strokeWidth={1.75} />
                {!(compact && showSession) && (
                  <span className="text-[12px] font-mono truncate max-w-[140px]">
                    {gitInfo.current_branch}
                  </span>
                )}
                <ChevronDown size={11} strokeWidth={2} className="text-text-tertiary" />
              </button>
              </Tooltip>

              {branchMenuOpen && (
                <div
                  // Same `material-popover` glass as the session context menu
                  // and tooltips, so every menu out of the toolbar capsules
                  // reads as one family (the old opaque `--elevation-4` slab
                  // rendered as a saturated blue block in dark mode).
                  className="absolute left-0 top-full mt-1.5 z-50 w-[260px] material-popover ct-pop-in rounded-lg overflow-hidden"
                  style={{ transformOrigin: 'top left' }}
                >
                  <div className="p-1.5 border-b border-seam">
                    <div className="relative">
                      <SearchIcon size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-tertiary" strokeWidth={1.75} />
                      <input
                        autoFocus
                        type="text"
                        value={branchFilter}
                        onChange={(e) => setBranchFilter(e.target.value)}
                        placeholder="Filter branches…"
                        className="w-full bg-fill-hover ring-1 ring-inset ring-seam rounded-md h-7 pl-7 pr-2 text-[12px] text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-accent-primary/60 transition-shadow"
                      />
                    </div>
                  </div>
                  <div className="max-h-[320px] overflow-y-auto py-1">
                    {branchesLoading && (
                      <div className="flex items-center gap-2 px-3 py-2 text-text-tertiary text-[12px]">
                        <Loader2 size={12} className="animate-spin" />
                        Loading branches…
                      </div>
                    )}
                    {!branchesLoading && filteredBranches.length === 0 && (
                      <div className="px-3 py-2 text-text-tertiary text-[12px]">
                        {branches.length === 0 ? 'No branches' : 'No match'}
                      </div>
                    )}
                    {!branchesLoading && filteredBranches.map((b) => {
                      const isCurrent = b === gitInfo.current_branch;
                      const isChecking = checkoutTarget === b;
                      return (
                        // The current branch is NOT `disabled`: ListRow dims
                        // disabled rows to 50%, which made the one row the
                        // user looks for the hardest to read. Clicking it is
                        // a no-op instead.
                        <ListRow
                          key={b}
                          selected={isCurrent}
                          disabled={isChecking}
                          onClick={() => { if (!isCurrent) handleCheckout(b); }}
                          className={isCurrent ? 'cursor-default' : ''}
                          trailing={
                            isChecking ? (
                              <Loader2 size={11} className="animate-spin text-text-tertiary" />
                            ) : isCurrent ? (
                              <Check size={12} strokeWidth={2.25} className="text-accent-primary" />
                            ) : null
                          }
                        >
                          <span className={`truncate font-mono text-[12px] ${isCurrent ? 'text-text-primary font-medium' : 'text-text-secondary group-hover:text-text-primary'}`}>
                            {b}
                          </span>
                        </ListRow>
                      );
                    })}
                  </div>
                  <div className="border-t border-seam p-1">
                    <button
                      onClick={() => {
                        const path = active?.config.working_directory;
                        if (path) {
                          setBranchMenuOpen(false);
                          useAppStore.getState().openPushModal(path);
                        }
                      }}
                      className="group w-full flex items-center gap-2 h-7 px-2 rounded-md text-[12px] text-text-primary hover:bg-fill-hover transition-colors"
                      aria-keyshortcuts="Control+Shift+K"
                    >
                      <Upload size={12} strokeWidth={1.75} className="text-text-tertiary group-hover:text-text-secondary" />
                      <span className="flex-1 text-left">Push to remote…</span>
                      <kbd className="font-sans text-[10.5px] text-text-tertiary">{isMac ? '⇧⌘K' : 'Ctrl+Shift+K'}</kbd>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        </div>
        {showSession && <SessionActions />}
        </div>

        {/* Only shows when another session is blocked on the user. App-level,
            so it sits on the chrome next to the tab, not inside it. */}
        <WaitingPill compact={compact} />
      </div>

      {/* Trailing: panels, app tools, caption buttons. Carries its own band so
          no word is cut by the gap between the content card and an open
          Inspector, which this group can straddle. */}
      <div className="toolbar-band flex items-center gap-2 h-full pl-2 no-drag flex-shrink-0">

        <Tooltip label="Search commands" shortcut="Ctrl+P">
          <button onClick={() => useAppStore.getState().openCommandPalette()} aria-label="Search commands" aria-keyshortcuts="Control+P" className="toolbar-command">
            <SearchIcon size={14} strokeWidth={1.75} />
            {!active && !homeMode && <><span>Commands</span><kbd>Ctrl P</kbd></>}
          </button>
        </Tooltip>

        <details
          ref={viewMenuRef}
          className={`toolbar-views ${active ? 'toolbar-views-inline' : ''}`}
          open={hasActiveSession || viewMenuOpen || viewMenuExiting}
        >
          <summary
            aria-label="View options"
            aria-expanded={hasActiveSession || viewMenuOpen}
            aria-controls="relay-workspace-views"
            className="toolbar-view-summary"
            onClick={(event) => {
              event.preventDefault();
              if (!active) {
                if (viewMenuOpen) closeViewMenu();
                else setViewMenuOpen(true);
              }
            }}
          >
            <PanelRight size={14} strokeWidth={1.75} /><span>View</span><ChevronDown size={11} />
          </summary>
          <RelayMotionSurface>
          <AnimatePresence initial={false} onExitComplete={() => setViewMenuExiting(false)}>
          {(hasActiveSession || viewMenuOpen) && <motion.div
            key="workspace-views"
            {...menuMotion}
            initial={hasActiveSession ? false : menuMotion.initial}
            exit={{ ...menuMotion.exit, pointerEvents: 'none' }}
            id="relay-workspace-views"
            className="toolbar-view-content"
            data-browser-overlay={!active ? '' : undefined}
          >
        <MotionConfig reducedMotion={reducedMotion ? 'always' : 'never'}>
        <div className="relay-view-menu-heading">Workspace views</div>

        {/* Independent on/off panels: an open one is underlined on the band's
            hairline (`.toolbar-toggle` in index.css). Words while there is
            room, icons when the row is tight. ONE inspector toggle - the
            Changes/Agents/Commands switcher lives inside the Inspector
            itself. Reopens on the Changes tab. */}
        <div
          className={`flex items-center h-[var(--h-toolbar)] ${compact ? 'gap-1 mr-1' : 'gap-4 mr-2'}`}
          role="group"
          aria-label="Panels"
        >
          <Tooltip label={browserOpen ? 'Close browser' : 'Open browser'}>
            <button
              onClick={toggleBrowser}
              aria-label={browserOpen ? 'Close browser' : 'Open browser'}
              aria-pressed={browserOpen}
              className="toolbar-toggle"
            >
              {(!active || compact) && <Globe size={15} strokeWidth={1.75} />}{(!active || !compact) && <span className="toolbar-toggle-label">Browser</span>}
            </button>
          </Tooltip>
          <Tooltip label={gridCount > 0 ? `Toggle Grid View (${gridCount} in grid)` : 'Toggle Grid View'} shortcut="Ctrl+G">
            <button
              onClick={toggleGridMode}
              aria-label="Toggle Grid View"
              aria-keyshortcuts="Control+G"
              aria-pressed={gridMode}
              className="toolbar-toggle"
            >
              {(!active || compact) && <LayoutGrid size={15} strokeWidth={1.75} />}{(!active || !compact) && <span className="toolbar-toggle-label">Grid</span>}
              {gridCount > 0 && <span className="toolbar-toggle-count">{gridCount}</span>}
            </button>
          </Tooltip>
          <Tooltip label={inspectorOpen ? 'Close Inspector' : 'Open Inspector'}>
            <button
              onClick={toggleInspector}
              aria-label={inspectorOpen ? 'Close Inspector' : 'Open Inspector'}
              aria-pressed={inspectorOpen}
              className="toolbar-toggle"
            >
              {(!active || compact) && <PanelRight size={15} strokeWidth={1.75} />}{(!active || !compact) && <span className="toolbar-toggle-label">Inspector</span>}
            </button>
          </Tooltip>
        </div>

        <div className="toolbar-group h-8 px-0.5">
          <span className="relay-view-theme-label">Theme</span><ThemeToggle />
        </div>
        </MotionConfig>
          </motion.div>}
          </AnimatePresence>
          </RelayMotionSurface>
        </details>

        {homeMode && <Tooltip label="Settings"><button type="button" className="relay-home-settings"
          aria-label="Settings" onClick={() => useAppStore.getState().openSettings()}><Settings size={16} strokeWidth={1.5} /></button></Tooltip>}

        {!isMac && (
          <>
            <span className="w-px h-4 bg-seam-strong mx-0.5" aria-hidden />
            <CaptionButtons />
          </>
        )}
      </div>
    </div>
  );
}
