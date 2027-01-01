import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, Clock, FileText, Loader2, Plus, Trash2 } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../store/appStore';
import { reportInvokeFailure } from '../lib/errorReporter';
import { LatestRequest } from '../lib/latestRequest';
import { Button } from './ui/Button';
import { Modal } from './ui/Modal';
import './SessionHistory.css';

interface SessionHistoryEntry {
  id: number;
  terminal_id: string;
  label: string;
  started_at: string;
  ended_at: string | null;
  log_path: string | null;
}

interface DeleteFocusIntent {
  entryId: number;
  version: number;
  hadFocus: boolean;
  index: number;
  failed?: boolean;
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : 'Unknown date';
}

function formatDuration(start: string, end: string | null) {
  if (!end) return 'Running';
  const seconds = Math.floor((new Date(end).getTime() - new Date(start).getTime()) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return 'Duration unavailable';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Static vector artwork: one brief arrival, no canvas or idle animation. */
function HistoryOrbit() {
  const id = useId().replace(/:/g, '');
  return (
    <div className="session-history-orbit" aria-hidden="true">
      <svg viewBox="0 0 224 154" fill="none" focusable="false">
        <defs>
          <linearGradient id={`${id}-face`} x1="78" y1="38" x2="146" y2="116" gradientUnits="userSpaceOnUse">
            <stop className="session-history-clock-top" />
            <stop offset="1" className="session-history-clock-bottom" />
          </linearGradient>
          <linearGradient id={`${id}-edge`} x1="68" y1="32" x2="152" y2="120" gradientUnits="userSpaceOnUse">
            <stop stopColor="currentColor" stopOpacity=".56" />
            <stop offset=".5" stopColor="currentColor" stopOpacity=".08" />
            <stop offset="1" stopColor="currentColor" stopOpacity=".32" />
          </linearGradient>
        </defs>
        <ellipse cx="112" cy="79" rx="93" ry="36" transform="rotate(-24 112 79)" className="session-history-orbit-line" />
        <ellipse cx="112" cy="79" rx="83" ry="48" transform="rotate(28 112 79)" className="session-history-orbit-line session-history-orbit-line--faint" />
        <circle cx="112" cy="77" r="46" fill={`url(#${id}-face)`} stroke={`url(#${id}-edge)`} />
        <circle cx="112" cy="77" r="36" className="session-history-clock-inner" />
        <g className="session-history-clock-ticks" strokeLinecap="round">
          {Array.from({ length: 12 }, (_, index) => (
            <path key={index} d="M112 47v3" transform={`rotate(${index * 30} 112 77)`} />
          ))}
        </g>
        <path d="M112 59v18l13 8" className="session-history-clock-hands" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="112" cy="77" r="3" className="session-history-orbit-dot" />
        <circle cx="192" cy="53" r="4" className="session-history-orbit-dot" />
        <circle cx="37" cy="60" r="2.5" className="session-history-orbit-satellite" />
        <path d="M174 115h6m-3-3v6" className="session-history-orbit-line" strokeLinecap="round" />
      </svg>
    </div>
  );
}

export function SessionHistory() {
  const closeSessionHistory = useAppStore((state) => state.closeSessionHistory);
  const openNewTerminalModal = useAppStore((state) => state.openNewTerminalModal);
  const [entries, setEntries] = useState<SessionHistoryEntry[]>([]);
  const [selectedEntry, setSelectedEntry] = useState<SessionHistoryEntry | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [refreshingHistory, setRefreshingHistory] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [logContent, setLogContent] = useState('');
  const [logError, setLogError] = useState(false);
  const [loadingLog, setLoadingLog] = useState(false);
  const [deletingIds, setDeletingIds] = useState(new Set<number>());
  const [deleteError, setDeleteError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const historyRequestRef = useRef(new LatestRequest());
  const logRequestRef = useRef(new LatestRequest());
  const selectedEntryRef = useRef<SessionHistoryEntry | null>(null);
  const deletingRef = useRef(new Set<number>());
  const deletedIdsRef = useRef(new Set<number>());
  const mountedRef = useRef(false);
  const entriesRef = useRef(entries);
  const listRef = useRef<HTMLUListElement>(null);
  const newSessionRef = useRef<HTMLButtonElement>(null);
  const historyRetryRef = useRef<HTMLButtonElement>(null);
  const interactionVersionRef = useRef(0);
  const focusAfterDeleteRef = useRef<DeleteFocusIntent | null>(null);
  entriesRef.current = entries;

  const loadHistory = useCallback(async (background = false) => {
    const request = historyRequestRef.current.begin();
    if (background) setRefreshingHistory(true);
    else setLoadingHistory(true);
    setHistoryError(false);
    try {
      const history = await invoke<SessionHistoryEntry[]>('get_session_history');
      if (historyRequestRef.current.isCurrent(request)) {
        // The database returns only its newest 100 records. Refill after a
        // deletion, and never resurrect a row from an older in-flight read.
        const current = history.filter((entry) => !deletedIdsRef.current.has(entry.id));
        entriesRef.current = current;
        setEntries(current);
        const selected = selectedEntryRef.current;
        if (selected) {
          const refreshed = current.find((entry) => entry.id === selected.id) ?? null;
          selectedEntryRef.current = refreshed;
          setSelectedEntry(refreshed);
          if (!refreshed) {
            logRequestRef.current.invalidate();
            setLogContent('');
            setLogError(false);
            setLoadingLog(false);
          }
        }
      }
    } catch (error) {
      if (historyRequestRef.current.isCurrent(request)) setHistoryError(true);
      reportInvokeFailure('get_session_history', error);
    } finally {
      if (historyRequestRef.current.isCurrent(request)) {
        setLoadingHistory(false);
        setRefreshingHistory(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const markInteraction = () => { interactionVersionRef.current += 1; };
    const onFocus = (event: FocusEvent) => {
      // Chromium can send focus to body when a focused button is disabled.
      // Only a new control focus (or another pointer action) cancels recovery.
      if (event.target !== document.body && event.target !== document.documentElement) markInteraction();
    };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('pointerdown', markInteraction);
    void loadHistory();
    return () => {
      mountedRef.current = false;
      historyRequestRef.current.invalidate();
      logRequestRef.current.invalidate();
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('pointerdown', markInteraction);
    };
  }, [loadHistory]);

  const focusStillIntended = (intent: DeleteFocusIntent) => {
    const active = document.activeElement;
    return active?.closest('[data-history-entry]')?.getAttribute('data-history-entry') === String(intent.entryId)
      || (intent.hadFocus && interactionVersionRef.current === intent.version
        && (active === document.body || active === document.documentElement));
  };

  useEffect(() => {
    const intent = focusAfterDeleteRef.current;
    if (!intent) return;
    if (!focusStillIntended(intent)) {
      focusAfterDeleteRef.current = null;
      return;
    }
    let next: HTMLButtonElement | null | undefined;
    if (intent.failed) {
      next = listRef.current?.querySelector<HTMLButtonElement>(`[data-history-delete="${intent.entryId}"]`);
    } else if (entries.length) {
      const entry = entries[Math.min(intent.index, entries.length - 1)];
      next = listRef.current?.querySelector<HTMLButtonElement>(`[data-history-select="${entry.id}"]`);
    } else if (!loadingHistory && !refreshingHistory) {
      next = historyError ? historyRetryRef.current : newSessionRef.current;
    }
    if (next && !next.disabled) {
      next.focus();
      focusAfterDeleteRef.current = null;
    }
  }, [entries, deletingIds, loadingHistory, refreshingHistory, historyError]);

  const handleSelect = async (entry: SessionHistoryEntry) => {
    const request = logRequestRef.current.begin();
    selectedEntryRef.current = entry;
    setSelectedEntry(entry);
    setLogContent('');
    setLogError(false);
    setLoadingLog(Boolean(entry.log_path));
    if (!entry.log_path) return;
    try {
      const content = await invoke<string>('read_log_file', { path: entry.log_path });
      if (logRequestRef.current.isCurrent(request)) setLogContent(content);
    } catch (error) {
      if (logRequestRef.current.isCurrent(request)) setLogError(true);
      reportInvokeFailure('read_log_file', error);
    } finally {
      if (logRequestRef.current.isCurrent(request)) setLoadingLog(false);
    }
  };

  const handleDelete = async (entry: SessionHistoryEntry) => {
    if (deletingRef.current.has(entry.id)) return;
    // Capture before disabled can move focus to body. A later deliberate
    // focus or pointer action must take precedence over automatic recovery.
    const focusIntent: DeleteFocusIntent = {
      entryId: entry.id,
      version: interactionVersionRef.current,
      hadFocus: document.activeElement?.closest('[data-history-entry]')?.getAttribute('data-history-entry') === String(entry.id),
      index: Math.max(0, entriesRef.current.findIndex((item) => item.id === entry.id)),
    };
    deletingRef.current.add(entry.id);
    setDeletingIds(new Set(deletingRef.current));
    setDeleteError('');
    try {
      await invoke('delete_session_history', { id: entry.id, logPath: entry.log_path });
      if (!mountedRef.current) return;
      if (focusStillIntended(focusIntent)) {
        focusAfterDeleteRef.current = {
          ...focusIntent,
          hadFocus: true,
          version: interactionVersionRef.current,
          index: Math.max(0, entriesRef.current.findIndex((item) => item.id === entry.id)),
        };
      }
      if (selectedEntryRef.current?.id === entry.id) {
        logRequestRef.current.invalidate();
        selectedEntryRef.current = null;
        setSelectedEntry(null);
        setLogContent('');
        setLogError(false);
        setLoadingLog(false);
      }
      deletedIdsRef.current.add(entry.id);
      const remaining = entriesRef.current.filter((item) => item.id !== entry.id);
      entriesRef.current = remaining;
      setEntries(remaining);
      setAnnouncement(`Deleted ${entry.label || 'untitled session'}.`);
      await loadHistory(true);
    } catch (error) {
      if (mountedRef.current) {
        if (focusStillIntended(focusIntent)) {
          focusAfterDeleteRef.current = { ...focusIntent, hadFocus: true, version: interactionVersionRef.current, failed: true };
        }
        setDeleteError(`Could not delete ${entry.label || 'this session'}. Try again.`);
      }
      reportInvokeFailure('delete_session_history', error);
    } finally {
      deletingRef.current.delete(entry.id);
      if (mountedRef.current) setDeletingIds(new Set(deletingRef.current));
    }
  };

  const newSession = () => {
    closeSessionHistory();
    openNewTerminalModal();
  };
  const populated = entries.length > 0;

  return (
    <Modal
      onClose={closeSessionHistory}
      title="Session history"
      icon={<Clock size={16} strokeWidth={1.65} />}
      showHeader
      panelClassName={`session-history-modal${populated ? ' session-history-modal--populated' : ''}`}
    >
      <span className="sr-only" role="status">{announcement}</span>
      {loadingHistory || (!populated && refreshingHistory) ? (
        <div className="session-history-state" role="status">
          <Loader2 size={22} className="session-history-spinner" aria-hidden="true" />
          <p>Loading session history…</p>
        </div>
      ) : historyError && !populated ? (
        <div className="session-history-state session-history-state--error">
          <span className="session-history-state-icon"><AlertCircle size={23} strokeWidth={1.5} /></span>
          <h3>History could not be loaded</h3>
          <p role="alert">Your session history is unavailable. Try again.</p>
          <Button ref={historyRetryRef} onClick={() => void loadHistory()}>Try again</Button>
        </div>
      ) : !populated ? (
        <div className="session-history-empty session-history-arrival">
          <HistoryOrbit />
          <h3>No session history yet</h3>
          <p>Your terminal sessions and saved logs<br className="session-history-copy-break" /> will appear here.</p>
          <Button ref={newSessionRef} variant="primary" icon={<Plus size={15} />} onClick={newSession}>New session</Button>
          <span className="session-history-empty-note"><FileText size={11} aria-hidden="true" /> Saved on this device</span>
        </div>
      ) : (
        <>
          {historyError && <div className="session-history-delete-error" role="alert"><AlertCircle size={14} aria-hidden="true" />History could not be refreshed.<Button size="sm" variant="ghost" onClick={() => void loadHistory(true)}>Try again</Button></div>}
          {deleteError && <div className="session-history-delete-error" role="alert"><AlertCircle size={14} aria-hidden="true" />{deleteError}</div>}
          <div className="session-history-workspace">
            <aside className="session-history-rail" aria-label="Saved sessions">
              <div className="session-history-rail-heading"><span>Sessions</span><span className="session-history-count">{entries.length}</span></div>
              <ul ref={listRef} className="session-history-list">
                {entries.map((entry) => (
                  <li key={entry.id} data-history-entry={entry.id} className={`session-history-entry${selectedEntry?.id === entry.id ? ' is-selected' : ''}`}>
                    <button
                      type="button"
                      className="session-history-select"
                      data-history-select={entry.id}
                      aria-label={`View log for ${entry.label || 'untitled session'}`}
                      aria-pressed={selectedEntry?.id === entry.id}
                      onClick={() => void handleSelect(entry)}
                    >
                      <span className="session-history-entry-label">{entry.label || 'Untitled session'}</span>
                      <span className="session-history-entry-date">{formatDate(entry.started_at)}</span>
                      <span className="session-history-entry-duration"><Clock size={10} aria-hidden="true" />{formatDuration(entry.started_at, entry.ended_at)}</span>
                    </button>
                    <button
                      type="button"
                      className="session-history-delete"
                      data-history-delete={entry.id}
                      disabled={deletingIds.has(entry.id)}
                      aria-label={`Delete session ${entry.label || 'untitled session'}`}
                      title="Delete session and saved log"
                      onClick={() => void handleDelete(entry)}
                    >
                      {deletingIds.has(entry.id) ? <Loader2 size={13} className="session-history-spinner" /> : <Trash2 size={13} />}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="session-history-rail-footer"><FileText size={11} aria-hidden="true" /> Saved on this device</div>
            </aside>
            <section className="session-history-preview" aria-label="Session log">
              {selectedEntry ? (
                <div key={selectedEntry.id} className="session-history-log-view session-history-arrival">
                  <div className="session-history-log-heading">
                    <span className="session-history-log-icon"><FileText size={17} strokeWidth={1.6} aria-hidden="true" /></span>
                    <div><h3>{selectedEntry.label || 'Untitled session'}</h3><p>{formatDate(selectedEntry.started_at)}{selectedEntry.ended_at && ` – ${formatDate(selectedEntry.ended_at)}`}</p></div>
                  </div>
                  <div className="session-history-log-content" aria-busy={loadingLog}>
                    {loadingLog ? (
                      <div className="session-history-log-state" role="status"><Loader2 size={18} className="session-history-spinner" aria-hidden="true" /><span>Loading log…</span></div>
                    ) : logError ? (
                      <div className="session-history-log-state"><AlertCircle size={21} aria-hidden="true" /><p role="alert">Could not load this log.</p><Button size="sm" onClick={() => void handleSelect(selectedEntry)}>Try again</Button></div>
                    ) : !selectedEntry.log_path ? (
                      <div className="session-history-log-state"><FileText size={23} strokeWidth={1.4} aria-hidden="true" /><p>No log file available</p><span>This session does not have a saved log.</span></div>
                    ) : !logContent ? (
                      <div className="session-history-log-state"><FileText size={23} strokeWidth={1.4} aria-hidden="true" /><p>This log is empty</p><span>No terminal output was saved.</span></div>
                    ) : (
                      <pre tabIndex={0} aria-label={`Saved log for ${selectedEntry.label || 'untitled session'}`}>{logContent}</pre>
                    )}
                  </div>
                </div>
              ) : (
                <div className="session-history-log-state session-history-log-prompt"><span className="session-history-preview-icon"><FileText size={27} strokeWidth={1.25} /></span><h3>Revisit a session</h3><p>Choose a session to read its saved log.</p></div>
              )}
            </section>
          </div>
        </>
      )}
    </Modal>
  );
}
