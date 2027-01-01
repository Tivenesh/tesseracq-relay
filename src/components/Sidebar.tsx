import './RelayWorkspace.css';
import { useEffect, useRef, useState } from 'react';
import { TerminalSquare, FolderOpen, History, Plus, ChevronsRight, ChevronsLeft, ChevronDown, Settings, GitBranch, Flag, UserCog, Workflow, LayoutList, Keyboard } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useAppStore } from '../store/appStore';
import type { SidebarNav } from '../store/appStore';
import { FileTreePanel } from './FileTreePanel';
import { SessionsPanel } from './SessionsPanel';
import { SessionCards } from './SessionCards';
import { RaceSidebarGroups } from './RaceSidebarGroups';
import { OrchestrationSidebarGroups } from './OrchestrationSidebarGroups';
import { RaceHistory } from './RaceHistory';
import { InboxStrip } from './InboxStrip';
import { LimitStrip } from './LimitStrip';
import { useTerminalStore } from '../store/terminalStore';
import { IconTile } from './ui/IconTile';
import { Tooltip } from './ui/Tooltip';

interface NavItem {
  id: SidebarNav;
  label: string;
  Icon: LucideIcon;
}

const NAV: NavItem[] = [
  { id: 'sessions', label: 'Sessions', Icon: TerminalSquare },
  { id: 'files', label: 'Files', Icon: FolderOpen },
  { id: 'history', label: 'History', Icon: History },
];

/**
 * Unified adaptive sidebar (Apple/Xcode navigator model). A segmented switcher
 * at the top swaps a single column between Sessions (open terminals as cards),
 * Files (explorer tree), and History (resumable sessions on disk). Replaces
 * the old icon-rail + stacked Sessions/Explorer layout.
 */
export function Sidebar() {
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const toggleSidebarCollapse = useAppStore((s) => s.toggleSidebarCollapse);
  const showFileTree = useAppStore((s) => s.showFileTree);
  const nav = useAppStore((s) => s.sidebarNav);
  const setNav = useAppStore((s) => s.setSidebarNav);
  const openNewTerminalModal = useAppStore((s) => s.openNewTerminalModal);
  const openNewTaskModal = useAppStore((s) => s.openNewTaskModal);
  const openNewRaceModal = useAppStore((s) => s.openNewRaceModal);
  const openOrchestrateModal = useAppStore((s) => s.openOrchestrateModal);
  const openOrchestrationsTab = useAppStore((s) => s.openOrchestrationsTab);
  const sessionFilter = useAppStore((s) => s.sessionFilter);
  const setSessionFilter = useAppStore((s) => s.setSessionFilter);
  const taskCount = useTerminalStore((s) => {
    let n = 0;
    for (const t of s.terminals.values()) if (t.config.task) n++;
    return n;
  });
  const openSettings = useAppStore((s) => s.openSettings);
  const openProfileModal = useAppStore((s) => s.openProfileModal);
  const openCommandPalette = useAppStore((s) => s.openCommandPalette);
  const sessionCount = useTerminalStore((s) => s.terminals.size);

  if (sidebarCollapsed) {
    return (
      <div className="relay-workspace-rail relay-workspace-rail--collapsed h-full flex flex-col items-center py-2 gap-1" style={{ width: 'var(--w-rail)' }}>
          <Tooltip label="Expand Sidebar" side="right">
            <button
              onClick={toggleSidebarCollapse}
              aria-label="Expand Sidebar"
              className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-fill-hover text-text-tertiary hover:text-text-secondary transition-colors"
            >
              <ChevronsRight size={15} strokeWidth={1.75} />
            </button>
          </Tooltip>
        <Tooltip label="New Session" side="right">
          <button onClick={() => openNewTerminalModal()} aria-label="New Session" className="sidebar-nav-rail w-8 h-8 flex items-center justify-center rounded-md text-text-primary">
            <Plus size={16} strokeWidth={1.75} />
          </button>
        </Tooltip>
        {NAV.map(({ id, label, Icon }) => (
          <Tooltip key={id} label={label} side="right">
            <button
              onClick={() => { setNav(id); toggleSidebarCollapse(); }}
              aria-label={label}
              aria-pressed={nav === id}
              className="sidebar-nav-rail w-8 h-8 flex items-center justify-center rounded-lg"
            >
              <Icon size={16} strokeWidth={1.75} />
            </button>
          </Tooltip>
        ))}
        <div className="mt-auto flex flex-col items-center gap-1">
          <Tooltip label="Profiles" side="right">
            <button
              onClick={() => openProfileModal()}
              aria-label="Profiles"
              data-tone="user"
              className="tone-btn w-8 h-8 flex items-center justify-center rounded-lg transition-colors"
            >
              <UserCog size={15} strokeWidth={1.75} />
            </button>
          </Tooltip>
          <Tooltip label="Settings" side="right">
            <button
              onClick={openSettings}
              aria-label="Settings"
              data-tone="user"
              className="tone-btn w-8 h-8 flex items-center justify-center rounded-lg transition-colors"
            >
              <Settings size={15} strokeWidth={1.75} />
            </button>
          </Tooltip>

        </div>
      </div>
    );
  }

  return (
    <div className="relay-workspace-rail h-full flex flex-col">
      <div className="sidebar-nav-row px-3 pt-2 pb-4">
        <div className="flex items-center justify-between pl-2 mb-2">
          <span className="text-[10px] font-medium tracking-[0.1em] uppercase text-text-tertiary">Workspace</span>
          <Tooltip label="Collapse Sidebar">
            <button
              onClick={toggleSidebarCollapse}
              aria-label="Collapse Sidebar"
              className="w-6 h-6 flex items-center justify-center rounded text-text-tertiary hover:text-text-primary hover:bg-fill-hover transition-colors"
            >
              <ChevronsLeft size={14} strokeWidth={1.75} />
            </button>
          </Tooltip>
        </div>
        <div className="sidebar-nav" role="group" aria-label="Navigator">
          {NAV.map(({ id, label, Icon }) => (
            <button
              key={id}
              onClick={() => setNav(id)}
              aria-pressed={nav === id}
              className="sidebar-nav-tab"
            >
              <Icon size={15} strokeWidth={1.65} aria-hidden="true" />
              <span>{label}</span>
              {id === 'sessions' && sessionCount > 0 && <span className="sidebar-nav-count">{sessionCount}</span>}
            </button>
          ))}
        </div>
      </div>

      {/* Body - one navigator at a time */}
      <div key={nav} className="relay-workspace-enter flex-1 min-h-0 flex flex-col overflow-hidden">
        {nav === 'sessions' && (
          <>
            {sessionCount > 0 && <div className="flex items-center gap-1.5 px-5 pt-4 pb-2 text-text-secondary text-[11px] font-medium">
              {/* The tab right above already says "Sessions". */}
              <span className="tabular-nums font-medium">
                Open sessions
              </span>
              <div className="ml-auto flex gap-0.5 font-medium" role="radiogroup" aria-label="Session filter">
                {(['all', 'tasks'] as const).map((f) => (
                  <button
                    key={f}
                    role="radio"
                    aria-checked={sessionFilter === f}
                    onClick={() => setSessionFilter(f)}
                    className={`px-1.5 h-[18px] rounded-md text-[10.5px] transition-colors ${
                      sessionFilter === f ? 'bg-fill-active text-text-primary' : 'text-text-tertiary hover:text-text-secondary'
                    }`}
                  >
                    {f === 'all' ? 'All' : `Tasks${taskCount > 0 ? ` ${taskCount}` : ''}`}
                  </button>
                ))}
              </div>
            </div>}
            <InboxStrip />
            <LimitStrip />
            <OrchestrationSidebarGroups />
            <RaceSidebarGroups />
            {sessionCount === 0 ? (
              <div className="relay-sidebar-empty">
                <div className="relay-sidebar-empty-icon" aria-hidden="true"><TerminalSquare size={23} strokeWidth={1.4} /></div>
                <h3>No sessions yet</h3>
                <p>Your active work will appear here.</p>
                <span>Start a session below to begin.</span>
              </div>
            ) : <SessionCards />}
          </>
        )}
        {nav === 'files' && (
          showFileTree ? (
            <FileTreePanel />
          ) : (
            <div className="flex-1 flex items-center justify-center px-4 text-center">
              <p className="text-text-tertiary text-[12px]">
                Explorer is disabled. Enable it in Settings &rarr; Appearance &amp; Behavior.
              </p>
            </div>
          )
        )}
        {nav === 'history' && (
          <div className="flex-1 min-h-0 flex flex-col">
            <RaceHistory />
            <SessionsPanel />
          </div>
        )}
      </div>

      <div className="sidebar-footer p-3 flex flex-col gap-2 border-t border-seam">
        <NewSessionSplitButton
          onNewSession={openNewTerminalModal}
          onNewTask={openNewTaskModal}
          onNewRace={openNewRaceModal}
          onNewOrchestration={openOrchestrateModal}
          onShowOrchestrations={() => openOrchestrationsTab()}
        />
        <div className="flex items-center gap-1">
        <button onClick={openSettings} aria-label="Settings" aria-keyshortcuts="Control+," className="sidebar-utility">
          <Settings size={14} strokeWidth={1.65} /><span>Settings</span>
        </button>
        <button onClick={openCommandPalette} aria-label="Shortcuts and commands" aria-keyshortcuts="Control+P" className="sidebar-utility">
          <Keyboard size={14} strokeWidth={1.65} /><span>Shortcuts</span>
        </button>
        <Tooltip label="Profiles">
          <button
            // No-arg call opens the profile manager list; passing the click event
            // through would be read as a profileId and open the focused editor.
            onClick={(e) => { e.currentTarget.blur(); openProfileModal(); }}
            aria-label="Profiles"
            className="sidebar-foot-btn"
          >
            <UserCog size={16} strokeWidth={1.75} />
          </button>
        </Tooltip>
        </div>
      </div>
    </div>
  );
}

interface SplitProps {
  onNewSession: () => void;
  onNewTask: () => void;
  onNewRace: () => void;
  onNewOrchestration: () => void;
  onShowOrchestrations: () => void;
}

/**
 * Primary "New Session" with a caret that opens Task / Race above it. Every
 * trigger blurs itself before its modal opens: otherwise the modal's focus
 * trap hands focus back to the button on close, and an Enter meant for the new
 * terminal re-clicks it and reopens the modal (#58).
 */
function NewSessionSplitButton({ onNewSession, onNewTask, onNewRace, onNewOrchestration, onShowOrchestrations }: SplitProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (e: React.MouseEvent<HTMLButtonElement>, action: () => void) => {
    e.currentTarget.blur();
    setOpen(false);
    action();
  };

  const itemClass =
    'w-full h-9 px-2 rounded-lg flex items-center gap-2.5 whitespace-nowrap text-[12.5px] font-medium text-text-primary hover:bg-fill-hover transition-colors';

  return (
    <div ref={rootRef} className="relative flex-1 min-w-0">
      {open && (
        <div role="menu" aria-label="Start something new" className="material-popover absolute bottom-full left-0 right-0 mb-1.5 rounded-xl p-1 z-20">
          <button role="menuitem" aria-label="New Task" aria-keyshortcuts="Control+Shift+T" onClick={(e) => pick(e, onNewTask)} className={itemClass}>
            <IconTile icon={GitBranch} tone="green" size={18} />
            Task
            <kbd className="split-menu-kbd ml-auto pl-2 text-[10px] font-mono text-text-tertiary">Ctrl+Shift+T</kbd>
          </button>
          <button role="menuitem" aria-label="New Race" aria-keyshortcuts="Control+Shift+R" onClick={(e) => pick(e, onNewRace)} className={itemClass}>
            <IconTile icon={Flag} tone="orange" size={18} />
            Race
            <kbd className="split-menu-kbd ml-auto pl-2 text-[10px] font-mono text-text-tertiary">Ctrl+Shift+R</kbd>
          </button>
          <button role="menuitem" aria-label="New Orchestration" onClick={(e) => pick(e, onNewOrchestration)} className={itemClass}>
            <IconTile icon={Workflow} tone="blue" size={18} />
            Orchestration
          </button>
          <button role="menuitem" aria-label="Show Orchestrations" onClick={(e) => pick(e, onShowOrchestrations)} className={itemClass}>
            <IconTile icon={LayoutList} tone="gray" size={18} />
            All orchestrations
          </button>
        </div>
      )}
      <div className="new-session-split w-full h-9">
        <button
          onClick={(e) => { e.currentTarget.blur(); setOpen(false); onNewSession(); }}
          aria-label="New Session"
          className="new-session-main"
        >
          <Plus size={15} strokeWidth={2.25} className="flex-shrink-0 text-accent-primary" />
          <span>New<span className="new-session-word"> Session</span></span>
        </button>
        <span className="w-px h-4 bg-seam-strong flex-shrink-0" aria-hidden="true" />
        <button
          onClick={() => setOpen((v) => !v)}
          aria-label="More ways to start"
          aria-haspopup="menu"
          aria-expanded={open}
          className="new-session-caret"
        >
          <ChevronDown size={14} strokeWidth={2.25} className={`transition-transform duration-150 ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>
    </div>
  );
}
