import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../store/appStore';
import { SessionHistory } from './SessionHistory';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const alpha = { id: 1, terminal_id: 'a', label: 'Alpha', started_at: '2026-12-30T10:00:00Z', ended_at: '2026-12-30T10:02:03Z', log_path: '/logs/alpha' };
const beta = { ...alpha, id: 2, terminal_id: 'b', label: 'Beta', log_path: '/logs/beta' };
const noLog = { ...alpha, id: 3, terminal_id: 'c', label: 'No recording', log_path: null, ended_at: null };
let history: (typeof alpha | typeof noLog)[];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function focusBody() {
  const previous = document.body.getAttribute('tabindex');
  document.body.tabIndex = -1;
  document.body.focus();
  if (previous === null) document.body.removeAttribute('tabindex');
  else document.body.setAttribute('tabindex', previous);
}

beforeEach(() => {
  history = [alpha, beta];
  ipc.mockReset();
  ipc.mockImplementation(async (command, args) => {
    if (command === 'get_session_history') return history;
    if (command === 'read_log_file') return `Output from ${(args as { path: string }).path}`;
    if (command === 'delete_session_history') {
      history = history.filter((entry) => entry.id !== (args as { id: number }).id);
      return undefined;
    }
    throw new Error(`Unexpected command: ${command}`);
  });
  useAppStore.setState({ sessionHistoryOpen: true, newTerminalModalOpen: false });
});

afterEach(cleanup);

describe('Session history', () => {
  it('waits for real history before showing one compact empty state', async () => {
    const pending = deferred<[]>();
    ipc.mockReturnValue(pending.promise);
    render(<SessionHistory />);
    expect(screen.getByRole('dialog', { name: 'Session history' })).toBeTruthy();
    expect(screen.getByText('Loading session history…')).toBeTruthy();
    expect(screen.queryByText('No session history yet')).toBeNull();
    await act(async () => pending.resolve([]));
    expect(screen.getByText('No session history yet')).toBeTruthy();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Session log' })).toBeNull();
    expect(screen.queryByText(/Choose a session/)).toBeNull();
  });

  it('opens the existing chooser by keyboard without starting a session', async () => {
    history = [];
    render(<SessionHistory />);
    const action = await screen.findByRole('button', { name: 'New session' });
    action.focus();
    await userEvent.keyboard('{Enter}');
    expect(useAppStore.getState().sessionHistoryOpen).toBe(false);
    expect(useAppStore.getState().newTerminalModalOpen).toBe(true);
    expect(ipc.mock.calls.map(([command]) => command)).toEqual(['get_session_history']);
  });

  it('shows an accessible history failure and retries without claiming it is empty', async () => {
    ipc.mockRejectedValueOnce(new Error('Database unavailable'));
    render(<SessionHistory />);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Your session history is unavailable. Try again.');
    expect(screen.queryByText('No session history yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'View log for Alpha' })).toBeTruthy();
    expect(ipc.mock.calls.filter(([command]) => command === 'get_session_history')).toHaveLength(2);
  });

  it('uses native keyboard selection, exposes selected state and renders logs as plain text', async () => {
    const source = '<img src=x onerror="bad()">\nSaved terminal output';
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => command === 'read_log_file' ? Promise.resolve(source) : original(command, args, options));
    render(<SessionHistory />);
    const row = await screen.findByRole('button', { name: 'View log for Alpha' });
    expect(row.getAttribute('aria-pressed')).toBe('false');
    row.focus();
    await userEvent.keyboard(' ');
    const log = await screen.findByLabelText('Saved log for Alpha');
    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(log.textContent).toBe(source);
    expect(log.querySelector('img')).toBeNull();
    expect(log.tabIndex).toBe(0);
    expect(ipc).toHaveBeenCalledWith('read_log_file', { path: alpha.log_path });
  });

  it.each(['resolve', 'reject'] as const)('ignores an older log %s after selecting another session', async (outcome) => {
    const pending = deferred<string>();
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => command === 'read_log_file' && (args as { path: string }).path === alpha.log_path
      ? pending.promise : original(command, args, options));
    render(<SessionHistory />);
    fireEvent.click(await screen.findByRole('button', { name: 'View log for Alpha' }));
    expect(screen.getByText('Loading log…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View log for Beta' }));
    const log = await screen.findByLabelText('Saved log for Beta');
    await act(async () => outcome === 'resolve' ? pending.resolve('Stale Alpha') : pending.reject(new Error('Old failure')));
    expect(log.textContent).toBe('Output from /logs/beta');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Loading log…')).toBeNull();
  });

  it('clears pending output when selecting a session without a log', async () => {
    history = [alpha, noLog];
    const pending = deferred<string>();
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => command === 'read_log_file' ? pending.promise : original(command, args, options));
    render(<SessionHistory />);
    fireEvent.click(await screen.findByRole('button', { name: 'View log for Alpha' }));
    fireEvent.click(screen.getByRole('button', { name: 'View log for No recording' }));
    expect(screen.getByText('No log file available')).toBeTruthy();
    await act(async () => pending.resolve('Outdated output'));
    expect(screen.queryByText('Outdated output')).toBeNull();
    expect(screen.getByText('Running')).toBeTruthy();
    expect(ipc.mock.calls.filter(([command]) => command === 'read_log_file')).toHaveLength(1);
  });

  it('lets a failed log retry and distinguishes an empty saved log', async () => {
    let reads = 0;
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => {
      if (command === 'read_log_file') return ++reads === 1 ? Promise.reject(new Error('File busy')) : Promise.resolve('');
      return original(command, args, options);
    });
    render(<SessionHistory />);
    fireEvent.click(await screen.findByRole('button', { name: 'View log for Alpha' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Could not load this log.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('This log is empty')).toBeTruthy();
    expect(reads).toBe(2);
  });

  it('blocks repeated deletion and leaves the newer selected session intact', async () => {
    const pending = deferred<void>();
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => command === 'delete_session_history' ? pending.promise : original(command, args, options));
    render(<SessionHistory />);
    fireEvent.click(await screen.findByRole('button', { name: 'View log for Alpha' }));
    await screen.findByLabelText('Saved log for Alpha');
    const remove = screen.getByRole('button', { name: 'Delete session Alpha' });
    fireEvent.click(remove);
    fireEvent.click(remove);
    expect((remove as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'View log for Beta' }));
    await screen.findByLabelText('Saved log for Beta');
    await act(async () => pending.resolve());
    expect(screen.getByLabelText('Saved log for Beta').textContent).toBe('Output from /logs/beta');
    expect(screen.queryByRole('button', { name: 'View log for Alpha' })).toBeNull();
    expect(ipc.mock.calls.filter(([command]) => command === 'delete_session_history')).toHaveLength(1);
    expect(ipc).toHaveBeenCalledWith('delete_session_history', { id: alpha.id, logPath: alpha.log_path });
  });

  it('invalidates the deleted session log and returns keyboard focus to the empty action', async () => {
    history = [alpha];
    const pending = deferred<string>();
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => command === 'read_log_file' ? pending.promise : original(command, args, options));
    render(<SessionHistory />);
    fireEvent.click(await screen.findByRole('button', { name: 'View log for Alpha' }));
    const remove = screen.getByRole('button', { name: 'Delete session Alpha' });
    remove.focus();
    await userEvent.keyboard('{Enter}');
    const action = await screen.findByRole('button', { name: 'New session' });
    expect(document.activeElement).toBe(action);
    await act(async () => pending.resolve('Deleted log output'));
    expect(screen.queryByText('Deleted log output')).toBeNull();
    expect(screen.getByText('No session history yet')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Deleted Alpha.');
  });

  it('keeps sessions and current output on delete failure, then allows retry', async () => {
    let attempts = 0;
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => command === 'delete_session_history'
      ? ++attempts === 1 ? Promise.reject(new Error('Database busy')) : Promise.resolve(undefined)
      : original(command, args, options));
    render(<SessionHistory />);
    fireEvent.click(await screen.findByRole('button', { name: 'View log for Alpha' }));
    await screen.findByLabelText('Saved log for Alpha');
    const remove = screen.getByRole('button', { name: 'Delete session Alpha' });
    fireEvent.click(remove);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Could not delete Alpha. Try again.');
    expect(screen.getByLabelText('Saved log for Alpha').textContent).toBe('Output from /logs/alpha');
    expect((remove as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(remove);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'View log for Alpha' })).toBeNull());
    expect(attempts).toBe(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores the obsolete StrictMode history request and supports Escape dismissal', async () => {
    const old = deferred<typeof history>();
    ipc.mockReturnValueOnce(old.promise);
    render(<StrictMode><SessionHistory /></StrictMode>);
    await screen.findByRole('button', { name: 'View log for Alpha' });
    await act(async () => old.resolve([]));
    expect(screen.getByRole('button', { name: 'View log for Alpha' })).toBeTruthy();
    expect(screen.queryByText('No session history yet')).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(useAppStore.getState().sessionHistoryOpen).toBe(false);
  });

  it('renders malformed timestamps without NaN or a false duration', async () => {
    history = [{ ...alpha, started_at: 'invalid', ended_at: 'invalid' }];
    render(<SessionHistory />);
    await screen.findByRole('button', { name: 'View log for Alpha' });
    expect(screen.getByText('Unknown date')).toBeTruthy();
    expect(screen.getByText('Duration unavailable')).toBeTruthy();
    expect(screen.queryByText(/NaN/)).toBeNull();
  });

  it('refills the capped 100-row list from 101 records and preserves a different selected log', async () => {
    history = Array.from({ length: 101 }, (_, index) => ({ ...alpha, id: index + 1, label: `Session ${index + 1}`, log_path: `/logs/${index + 1}` }));
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => command === 'get_session_history'
      ? Promise.resolve(history.slice(0, 100)) : original(command, args, options));
    render(<SessionHistory />);
    fireEvent.click(await screen.findByRole('button', { name: 'View log for Session 2' }));
    await screen.findByLabelText('Saved log for Session 2');
    expect(screen.getAllByRole('button', { name: /^View log/ })).toHaveLength(100);
    expect(screen.queryByRole('button', { name: 'View log for Session 101' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete session Session 1' }));
    expect(await screen.findByRole('button', { name: 'View log for Session 101' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^View log/ })).toHaveLength(100);
    expect(screen.getByLabelText('Saved log for Session 2').textContent).toBe('Output from /logs/2');
    expect(ipc.mock.calls.filter(([command]) => command === 'read_log_file')).toHaveLength(1);
    expect(ipc.mock.calls.filter(([command]) => command === 'get_session_history')).toHaveLength(2);
  });

  it('ignores out-of-order deletion refreshes without resurrecting rows or clearing the latest selection', async () => {
    const gamma = { ...alpha, id: 3, label: 'Gamma', log_path: '/logs/gamma' };
    history = [alpha, beta, gamma];
    const older = deferred<typeof history>();
    const newer = deferred<typeof history>();
    let reads = 0;
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => {
      if (command === 'get_session_history') {
        reads += 1;
        return reads === 1 ? Promise.resolve(history) : reads === 2 ? older.promise : newer.promise;
      }
      return original(command, args, options);
    });
    render(<SessionHistory />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete session Alpha' }));
    await waitFor(() => expect(reads).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: 'Delete session Beta' }));
    await waitFor(() => expect(reads).toBe(3));
    fireEvent.click(screen.getByRole('button', { name: 'View log for Gamma' }));
    await screen.findByLabelText('Saved log for Gamma');
    await act(async () => newer.resolve([alpha, beta, gamma]));
    await act(async () => older.resolve([beta, gamma]));
    expect(screen.queryByRole('button', { name: 'View log for Alpha' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'View log for Beta' })).toBeNull();
    expect(screen.getAllByRole('button', { name: /^View log/ })).toHaveLength(1);
    expect(screen.getByLabelText('Saved log for Gamma').textContent).toBe('Output from /logs/gamma');
  });

  it('keeps the current log on refresh failure and retries the real history read', async () => {
    let reads = 0;
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => {
      if (command === 'get_session_history' && ++reads === 2) return Promise.reject(new Error('Database busy'));
      return original(command, args, options);
    });
    render(<SessionHistory />);
    fireEvent.click(await screen.findByRole('button', { name: 'View log for Beta' }));
    await screen.findByLabelText('Saved log for Beta');
    fireEvent.click(screen.getByRole('button', { name: 'Delete session Alpha' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'History could not be refreshed.Try again');
    expect(screen.getByLabelText('Saved log for Beta').textContent).toBe('Output from /logs/beta');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(reads).toBe(3);
    expect(screen.getByLabelText('Saved log for Beta').textContent).toBe('Output from /logs/beta');
  });

  it('recovers focus after a disabled Delete drops it to body during a delayed request', async () => {
    const pending = deferred<void>();
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => command === 'delete_session_history' ? pending.promise : original(command, args, options));
    render(<SessionHistory />);
    const remove = await screen.findByRole('button', { name: 'Delete session Alpha' });
    remove.focus();
    fireEvent.click(remove);
    expect((remove as HTMLButtonElement).disabled).toBe(true);
    // jsdom does not perform Chromium's native disabled-button blur.
    focusBody();
    expect(document.activeElement).toBe(document.body);
    await act(async () => pending.resolve());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'View log for Beta' }));
  });

  it('waits for final-row reconciliation before showing empty and recovering New session focus', async () => {
    history = [alpha];
    const pending = deferred<void>();
    const refresh = deferred<typeof history>();
    let reads = 0;
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => {
      if (command === 'get_session_history') return ++reads === 1 ? Promise.resolve(history) : refresh.promise;
      if (command === 'delete_session_history') return pending.promise;
      return original(command, args, options);
    });
    render(<SessionHistory />);
    const remove = await screen.findByRole('button', { name: 'Delete session Alpha' });
    remove.focus();
    fireEvent.click(remove);
    focusBody();
    await act(async () => pending.resolve());
    expect(screen.getByText('Loading session history…')).toBeTruthy();
    expect(screen.queryByText('No session history yet')).toBeNull();
    await act(async () => refresh.resolve([]));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New session' }));
  });

  it('restores a failed delayed Delete after it is reenabled without losing the row', async () => {
    const pending = deferred<void>();
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => command === 'delete_session_history' ? pending.promise : original(command, args, options));
    render(<SessionHistory />);
    const remove = await screen.findByRole('button', { name: 'Delete session Alpha' });
    remove.focus();
    fireEvent.click(remove);
    focusBody();
    await act(async () => pending.reject(new Error('Database busy')));
    expect((remove as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(remove);
    expect(screen.getByRole('alert').textContent).toBe('Could not delete Alpha. Try again.');
  });

  it.each(['other control', 'other control then body', 'pointer action'] as const)('does not steal focus after a deliberate %s while deletion is pending', async (interaction) => {
    const pending = deferred<void>();
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) => command === 'delete_session_history' ? pending.promise : original(command, args, options));
    render(<SessionHistory />);
    const remove = await screen.findByRole('button', { name: 'Delete session Alpha' });
    remove.focus();
    fireEvent.click(remove);
    focusBody();
    const other = screen.getByRole('button', { name: 'View log for Beta' });
    if (interaction === 'pointer action') fireEvent.pointerDown(screen.getByRole('heading', { name: 'Session history' }));
    else {
      other.focus();
      if (interaction === 'other control then body') other.blur();
    }
    const intended = document.activeElement;
    await act(async () => pending.resolve());
    expect(document.activeElement).toBe(intended);
  });
});
