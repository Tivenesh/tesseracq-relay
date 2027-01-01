import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTerminalStore } from '../store/terminalStore';
import { useAppStore } from '../store/appStore';
import { useUsageLimitStore } from '../store/usageLimitStore';
import { toast, useToastStore } from '../store/toastStore';
import { getLastOutputAt, getLastSubmissionAt } from './terminalActivity';
import { classifySettled, hasReadyPrompt, hasTurnFinishedMarker, isShellPrompt } from './terminalState';
import { readBufferTail } from './terminalScreen';
import { accountReadings, limitedSessions } from './usageLimits';
import type { RaceCheckResult } from './races';

export const HANDOFF_COMMANDS = ['node --test', 'npm test', 'npm run test:run', 'python -m pytest', 'cargo test'] as const;

export interface CheckObservation {
  command: string;
  directory: string;
  status: 'passed' | 'failed' | 'cancelled' | 'timed out';
  exitCode: number | null;
  durationMs: number;
  at: string;
}

interface SavedChecks {
  directory: string;
  command: string;
  latest: CheckObservation | null;
  previous: CheckObservation | null;
}

interface CheckView extends SavedChecks {
  id: string;
  busy: boolean;
  error: string;
  output: string;
}

interface ActiveCheck {
  id: string;
  directory: string;
  command: string;
  runId: string;
  started: number;
  cancelled: boolean;
  discarded: boolean;
}

// Only metadata survives a modal closing, in memory and for live sessions only.
const savedChecks = new Map<string, SavedChecks>();
const runningChecks = new Set<string>();
const checkListeners = new Map<string, Set<() => void>>();
const MAX_SAVED_CHECKS = 128;
const OUTPUT_CHARS = 16 * 1024;
const allowed = (command: string) => (HANDOFF_COMMANDS as readonly string[]).includes(command);
const liveDirectory = (id: string) => useTerminalStore.getState().terminals.get(id)?.config.working_directory;
const matches = (observation: CheckObservation | null, command: string, directory: string) =>
  observation?.command === command && observation.directory === directory ? observation : null;

function pruneChecks() {
  for (const [id, saved] of savedChecks) if (liveDirectory(id) !== saved.directory) savedChecks.delete(id);
}

useTerminalStore.subscribe((state, previous) => {
  if (state.terminals !== previous.terminals) pruneChecks();
});

function remember(id: string, saved: SavedChecks) {
  pruneChecks();
  if (!saved.directory || liveDirectory(id) !== saved.directory || !allowed(saved.command)) return;
  savedChecks.delete(id);
  savedChecks.set(id, { directory: saved.directory, command: saved.command, latest: saved.latest, previous: saved.previous });
  while (savedChecks.size > MAX_SAVED_CHECKS) savedChecks.delete(savedChecks.keys().next().value!);
}

function initialView(id: string, directory: string): CheckView {
  pruneChecks();
  const saved = savedChecks.get(id);
  return {
    id, directory, command: HANDOFF_COMMANDS[0], latest: null, previous: null,
    ...(saved?.directory === directory ? saved : {}), busy: runningChecks.has(id), error: '', output: '',
  };
}

function evidence(observation: CheckObservation): string {
  return [
    `Command: ${JSON.stringify(observation.command)}`,
    `Directory: ${JSON.stringify(observation.directory)}`,
    `Result: ${observation.status}; exit code: ${observation.exitCode ?? 'none'}`,
    `Duration: ${observation.durationMs} ms`,
    `Observed at: ${observation.at}`,
  ].join('\n');
}

export const isHandoffCheckRunning = (id: string): boolean => runningChecks.has(id);

/** Metadata only; output never leaves the local check panel. */
export function appendHandoffChecks(sourceId: string, brief: string): string {
  pruneChecks();
  const current = savedChecks.get(sourceId);
  if (!current || runningChecks.has(sourceId)) return brief;
  const { directory, command } = current;
  const latest = matches(current.latest, command, directory);
  const previous = matches(current.previous, command, directory);
  if (!latest && !previous) return brief;
  return `${brief}\n\n## Relay check observations\n\nThese observations apply to the source folder at run time only. Later edits and other workspaces are not verified. Rerun in the receiving session.\n\n${previous ? `Previous handoff observation:\n${evidence(previous)}\n\n` : ''}${latest ? `Current source-session observation:\n${evidence(latest)}` : 'Current session: not run.'}`;
}

export function transferHandoffChecks(sourceId: string, id: string, worktree: 'same' | 'fork'): void {
  pruneChecks();
  if (id === sourceId || runningChecks.has(sourceId)) return;
  const current = savedChecks.get(sourceId);
  savedChecks.delete(id);
  if (!current || worktree !== 'same' || liveDirectory(id) !== current.directory) return;
  const observation = matches(current.latest, current.command, current.directory) ?? matches(current.previous, current.command, current.directory);
  remember(id, { directory: current.directory, command: current.command, latest: null, previous: observation ? { ...observation } : null });
}

const VERIFICATION_POLL_MS = 250;
const VERIFICATION_QUIET_MS = 1500;
const VERIFICATION_WAIT_MS = 30 * 60_000;
const VERIFICATION_RUN_MS = 610_000; // Native runner has its own 600-second bound.
interface AutomaticVerification {
  directory: string;
  phase: 'waiting' | 'running';
  stopped: boolean;
  cancel: () => void;
}
const automaticVerifications = new Map<string, AutomaticVerification>();
const attemptedVerifications = new Set<string>();
useTerminalStore.subscribe(state => {
  for (const id of attemptedVerifications) if (!state.terminals.has(id)) attemptedVerifications.delete(id);
});

function notifyChecks(id: string): void {
  for (const notify of checkListeners.get(id) ?? []) notify();
}

/** Cancels both the bounded wait and a dispatched check. Never retries. */
export function cancelHandoffVerification(receiverId: string): void {
  automaticVerifications.get(receiverId)?.cancel();
}

/** Called only after a confirmed automatic argv/file delivery and metadata transfer. */
export function scheduleHandoffVerification(receiverId: string, command: string): void {
  pruneChecks();
  if (attemptedVerifications.has(receiverId) || automaticVerifications.has(receiverId)) return;
  const source = useTerminalStore.getState().terminals.get(receiverId);
  const saved = savedChecks.get(receiverId);
  const previous = saved && matches(saved.previous, command, saved.directory);
  if (!source || !saved || !previous || !['passed', 'failed'].includes(previous.status)
    || !allowed(command) || saved.command !== command || saved.latest || runningChecks.has(receiverId)
    || source.config.working_directory !== saved.directory
    || !['argv', 'file'].includes(source.config.prompt_delivery?.mode ?? '')
    || !['claude', 'codex'].includes(source.config.agent) || !source.config.created_at
    || source.isShellTerminal || source.scriptParentId || source.scriptName) return;

  attemptedVerifications.add(receiverId);
  const directory = saved.directory;
  const createdAt = source.config.created_at;
  const agent = source.config.agent;
  const submittedAt = getLastSubmissionAt(receiverId);
  const folderSessions = new Map([...useTerminalStore.getState().terminals]
    .filter(([, terminal]) => terminal.config.working_directory === saved.directory)
    .map(([id, terminal]) => [id, { createdAt: terminal.config.created_at, submittedAt: getLastSubmissionAt(id) }]));
  const started = Date.now();
  let sessionId = source.config.claude_session_id || null;
  let sawBusy = false;
  let idleSince: number | undefined;
  let runStarted = 0;
  let runOutputAt: number | undefined;
  let runId: string | undefined;
  let dispatched = false;
  let notice: string | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const subscriptions: (() => void)[] = [];
  const entry: AutomaticVerification = { directory, phase: 'waiting', stopped: false, cancel: () => abort('You cancelled the automatic check.') };
  automaticVerifications.set(receiverId, entry);

  const cleanup = () => {
    if (timer !== undefined) clearInterval(timer);
    subscriptions.splice(0).forEach(unsubscribe => unsubscribe());
    if (notice) useToastStore.getState().removeToast(notice);
  };
  const abort = (reason: string) => {
    if (entry.stopped) return;
    entry.stopped = true;
    cleanup();
    if (runId && dispatched) void invoke<boolean>('cancel_handoff_check', { runId }).catch(() => {});
    if (entry.phase === 'waiting') automaticVerifications.delete(receiverId);
    toast.info('Automatic check cancelled', `${reason} Run the check manually when ready.`);
    notifyChecks(receiverId);
  };
  const blocker = (): string | null => {
    const { terminals } = useTerminalStore.getState();
    const current = terminals.get(receiverId);
    if (!current || current.config.created_at !== createdAt || current.config.agent !== agent
      || current.config.working_directory !== directory || current.isShellTerminal || current.scriptParentId || current.scriptName
      || current.config.status === 'Stopped' || current.config.status === 'Error') return 'The receiving session or folder changed.';
    const limits = useUsageLimitStore.getState();
    const binding = limits.byId[receiverId]?.binding;
    const liveSession = current.config.claude_session_id || binding?.session_id || null;
    if ((binding && (binding.cwd !== directory || (!!current.config.claude_session_id && binding.session_id !== current.config.claude_session_id)))
      || (sessionId && liveSession !== sessionId)) return 'The receiving conversation changed.';
    sessionId ??= liveSession;
    const currentSaved = savedChecks.get(receiverId);
    if (!currentSaved || currentSaved.directory !== directory || currentSaved.command !== command
      || currentSaved.previous !== previous || (entry.phase === 'waiting' && currentSaved.latest)) return 'The selected check or its observation changed.';
    if (getLastSubmissionAt(receiverId) !== submittedAt) return 'The receiving session was used again.';
    const app = useAppStore.getState();
    if (app.promptEditorOpen && (!app.promptEditorTargetId || terminals.get(app.promptEditorTargetId)?.config.working_directory === directory)) return 'A prompt editor opened in this folder.';
    for (const [id, terminal] of terminals) {
      if (terminal.config.working_directory !== directory) continue;
      const original = folderSessions.get(id);
      if (id !== receiverId && (!original || terminal.config.created_at !== original.createdAt
        || getLastSubmissionAt(id) !== original.submittedAt)) return 'Another session was opened or used in this folder.';
      if (app.promptDrafts[id]?.trim() || limits.resumes[id]) return 'A draft or scheduled resume is active in this folder.';
      if (runningChecks.has(id) && (id !== receiverId || entry.phase !== 'running')) return 'Another local check is running in this folder.';
    }
    const readings = [...terminals].flatMap(([id, terminal]) => limits.byId[id] ? [{ id, agent: terminal.config.agent, limits: limits.byId[id] }] : []);
    if (limitedSessions(readings, Date.now()).some(reading => reading.id === receiverId)
      || accountReadings(readings, Date.now()).some(reading => reading.agent === agent && reading.windows.some(window => window.used_percent >= 100))
      || limits.byId[receiverId]?.refusal) return 'The receiving agent has a usage refusal or limit.';
    return null;
  };
  const conflictingWork = () => [...useTerminalStore.getState().terminals].some(([id, terminal]) =>
    id !== receiverId && terminal.config.working_directory === directory
      && ['busy', 'waiting'].includes(useTerminalStore.getState().terminalStates.get(id) ?? ''));

  const execute = async () => {
    entry.phase = 'running';
    runId = crypto.randomUUID();
    runStarted = Date.now();
    runOutputAt = getLastOutputAt(receiverId);
    runningChecks.add(receiverId);
    if (notice) useToastStore.getState().removeToast(notice);
    notice = toast.info('Automatic check running', `${command} · ${directory}`, {
      duration: 0, actions: [{ label: 'Cancel check', onClick: entry.cancel }],
    });
    notifyChecks(receiverId);
    try {
      // Toast/store listeners can cancel synchronously. Recheck at the native boundary.
      tick();
      if (entry.stopped) return;
      dispatched = true;
      const result = await invoke<RaceCheckResult>('run_handoff_check', { id: receiverId, runId, command, expectedDirectory: directory });
      tick();
      if (entry.stopped) return;
      const status: CheckObservation['status'] = result.cancelled ? 'cancelled' : result.timed_out ? 'timed out'
        : result.exit_code === 0 && result.cancelled === false && result.timed_out === false ? 'passed' : 'failed';
      remember(receiverId, { directory, command, previous, latest: {
        command, directory, status, exitCode: result.exit_code, durationMs: result.duration_ms, at: new Date().toISOString(),
      } });
      cleanup();
      entry.stopped = true;
      toast[status === 'passed' ? 'success' : 'warning'](`Automatic check ${status}`, `${command} · ${directory}. Previous check ${previous.status}.`);
    } catch {
      if (!entry.stopped) {
        cleanup();
        entry.stopped = true;
        toast.warning('Automatic check could not run', 'The one-time attempt ended. Check the session and folder, then run it manually.');
      }
    } finally {
      cleanup();
      runningChecks.delete(receiverId);
      if (automaticVerifications.get(receiverId) === entry) automaticVerifications.delete(receiverId);
      notifyChecks(receiverId);
    }
  };
  const tick = () => {
    if (entry.stopped) return;
    const reason = blocker();
    if (reason) { abort(reason); return; }
    const now = Date.now();
    if (now - (entry.phase === 'running' ? runStarted : started) >= (entry.phase === 'running' ? VERIFICATION_RUN_MS : VERIFICATION_WAIT_MS)) {
      abort('The automatic check wait expired.'); return;
    }
    const terminal = useTerminalStore.getState().terminals.get(receiverId)!;
    const state = useTerminalStore.getState().terminalStates.get(receiverId);
    const lines = terminal.xterm ? readBufferTail(terminal.xterm, 20) : [];
    if (state === 'waiting' || state === 'stopped' || classifySettled(lines) === 'waiting' || isShellPrompt(lines)) {
      abort('The receiving agent stopped or needs your input.'); return;
    }
    const last = getLastOutputAt(receiverId);
    const complete = state === 'idle' && !!terminal.xterm && hasReadyPrompt(lines) && hasTurnFinishedMarker(lines)
      && last !== undefined && last >= started && now - last >= VERIFICATION_QUIET_MS;
    if (entry.phase === 'running') {
      if (!complete || last !== runOutputAt || conflictingWork()) abort('The receiving agent or another session became active.');
      return;
    }
    if (state === 'busy' && last !== undefined && last >= started) { sawBusy = true; idleSince = undefined; return; }
    if (!sawBusy || !complete || !sessionId) { idleSince = undefined; return; }
    idleSince ??= now;
    if (now - idleSince < VERIFICATION_QUIET_MS) return;
    if (conflictingWork()) { abort('Another session in this folder is busy or waiting for input.'); return; }
    void execute();
  };

  notice = toast.info('Automatic check scheduled', `After this receiving turn finishes, Relay will run ${command} once in ${directory}.`, {
    duration: 0, actions: [{ label: 'Cancel check', onClick: entry.cancel }],
  });
  if (entry.stopped) { cleanup(); return; }
  subscriptions.push(useTerminalStore.subscribe(tick), useAppStore.subscribe(tick), useUsageLimitStore.subscribe(tick));
  timer = setInterval(tick, VERIFICATION_POLL_MS);
  tick();
}

export function useHandoffChecks(sourceId: string, directory: string) {
  const currentDirectory = useTerminalStore(state => state.terminals.get(sourceId)?.config.working_directory);
  const [view, setView] = useState(() => initialView(sourceId, directory));
  const viewRef = useRef(view);
  const identity = useRef({ id: sourceId, directory });
  identity.current = { id: sourceId, directory };
  const mounted = useRef(false);
  const active = useRef<ActiveCheck | null>(null);

  const update = useCallback((patch: Partial<CheckView>) => {
    viewRef.current = { ...viewRef.current, ...patch };
    remember(viewRef.current.id, viewRef.current);
    setView(viewRef.current);
  }, []);

  const isCurrent = useCallback((id: string, expectedDirectory: string) =>
    mounted.current && identity.current.id === id && identity.current.directory === expectedDirectory
    && !!expectedDirectory && liveDirectory(id) === expectedDirectory, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const running = active.current;
      active.current = null;
      if (running) {
        running.discarded = true;
        void invoke<boolean>('cancel_handoff_check', { runId: running.runId }).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    const listeners = checkListeners.get(sourceId) ?? new Set<() => void>();
    const refresh = () => {
      if (!isCurrent(sourceId, directory) || active.current) return;
      const next = initialView(sourceId, directory);
      viewRef.current = next;
      setView(next);
    };
    listeners.add(refresh);
    checkListeners.set(sourceId, listeners);
    return () => {
      listeners.delete(refresh);
      if (!listeners.size) checkListeners.delete(sourceId);
    };
  }, [sourceId, directory, isCurrent]);

  useEffect(() => {
    const running = active.current;
    if (running && (running.id !== sourceId || running.directory !== directory || currentDirectory !== directory)) {
      running.discarded = true;
      active.current = null;
      void invoke<boolean>('cancel_handoff_check', { runId: running.runId }).catch(() => {});
    }
    const next = initialView(sourceId, directory);
    viewRef.current = next;
    setView(next);
  }, [sourceId, directory, currentDirectory]);

  const setCommand = useCallback((command: string) => {
    if (!isCurrent(sourceId, directory) || command === viewRef.current.command) return;
    cancelHandoffVerification(sourceId);
    const running = active.current;
    if (running) {
      running.discarded = true;
      void invoke<boolean>('cancel_handoff_check', { runId: running.runId }).catch(() => {
        if (active.current === running && isCurrent(sourceId, directory)) update({ error: 'Could not stop the check. Wait for it to finish.' });
      });
    }
    savedChecks.delete(sourceId);
    update({ command, latest: null, previous: null, output: '', error: allowed(command) ? '' : 'Choose an allowed check command.' });
  }, [sourceId, directory, isCurrent, update]);

  const run = useCallback(async (): Promise<void> => {
    if (isCurrent(sourceId, directory)) {
      for (const [id, verification] of automaticVerifications) {
        if (verification.directory !== directory) continue;
        cancelHandoffVerification(id);
        if (runningChecks.has(id)) {
          update({ error: 'An automatic check is stopping in this folder. Wait for it to finish.' });
          return;
        }
      }
    }
    if (active.current || runningChecks.has(sourceId)) return;
    if (!isCurrent(sourceId, directory)) {
      if (mounted.current && identity.current.id === sourceId && identity.current.directory === directory) {
        update({ latest: null, previous: null, output: '', error: 'The source session or working directory is no longer available.' });
      }
      return;
    }
    const command = viewRef.current.command;
    if (!allowed(command)) { update({ error: 'Choose an allowed check command.' }); return; }
    const running: ActiveCheck = {
      id: sourceId, directory, command, runId: crypto.randomUUID(), started: Date.now(), cancelled: false, discarded: false,
    };
    active.current = running;
    runningChecks.add(sourceId);
    update({ busy: true, latest: null, output: '', error: '' });
    const canPublish = () => active.current === running && !running.discarded && isCurrent(sourceId, directory)
      && viewRef.current.command === command;
    try {
      const result = await invoke<RaceCheckResult>('run_handoff_check', { id: sourceId, runId: running.runId, command, expectedDirectory: directory });
      if (!canPublish()) return;
      const status: CheckObservation['status'] = running.cancelled || result.cancelled ? 'cancelled'
        : result.timed_out ? 'timed out'
          : result.exit_code === 0 && result.cancelled === false && result.timed_out === false ? 'passed' : 'failed';
      update({
        latest: { command, directory, status, exitCode: result.exit_code, durationMs: result.duration_ms, at: new Date().toISOString() },
        output: result.output_tail.slice(-OUTPUT_CHARS), error: '',
      });
    } catch {
      if (!canPublish()) return;
      if (running.cancelled) {
        update({ latest: { command, directory, status: 'cancelled', exitCode: null, durationMs: Date.now() - running.started, at: new Date().toISOString() }, output: '' });
      } else update({ error: 'Could not run the check. Confirm the session and folder are available, then retry.' });
    } finally {
      runningChecks.delete(sourceId);
      if (active.current === running) {
        active.current = null;
        if (isCurrent(sourceId, directory)) update({ busy: false });
      }
    }
  }, [sourceId, directory, isCurrent, update]);

  const cancel = useCallback(async (): Promise<void> => {
    if (isCurrent(sourceId, directory) && automaticVerifications.has(sourceId)) {
      cancelHandoffVerification(sourceId);
      return;
    }
    const running = active.current;
    if (!running || running.cancelled || !isCurrent(sourceId, directory) || running.id !== sourceId || running.directory !== directory) return;
    running.cancelled = true;
    if (isCurrent(sourceId, directory)) update({ latest: null, output: '', error: '' });
    try { await invoke<boolean>('cancel_handoff_check', { runId: running.runId }); }
    catch {
      if (active.current === running && isCurrent(sourceId, directory)) update({ error: 'Could not stop the check. Wait for it to finish.' });
    }
  }, [sourceId, directory, isCurrent, update]);

  const clear = useCallback(() => {
    if (!isCurrent(sourceId, directory)) return;
    cancelHandoffVerification(sourceId);
    const running = active.current;
    if (running) {
      running.discarded = true;
      void invoke<boolean>('cancel_handoff_check', { runId: running.runId }).catch(() => {
        if (active.current === running && isCurrent(sourceId, directory)) update({ error: 'Could not stop the check. Wait for it to finish.' });
      });
    }
    savedChecks.delete(sourceId);
    update({ latest: null, previous: null, output: '', error: '' });
  }, [sourceId, directory, isCurrent, update]);

  const appendTo = useCallback((brief: string): string => {
    if (!isCurrent(sourceId, directory) || active.current) return brief;
    return appendHandoffChecks(sourceId, brief);
  }, [sourceId, directory, isCurrent]);

  const transfer = useCallback((id: string, worktree: 'same' | 'fork'): void => {
    if (id === sourceId || active.current || !isCurrent(sourceId, directory)) return;
    transferHandoffChecks(sourceId, id, worktree);
  }, [sourceId, directory, isCurrent]);

  const sameView = view.id === sourceId && view.directory === directory;
  const visible = sameView && currentDirectory === directory;
  return {
    command: visible ? view.command : HANDOFF_COMMANDS[0], setCommand, run, cancel,
    busy: visible && view.busy, error: sameView ? view.error : '',
    latest: visible ? matches(view.latest, view.command, directory) : null,
    previous: visible ? matches(view.previous, view.command, directory) : null,
    output: visible ? view.output : '', clear, appendTo, transfer,
  };
}
