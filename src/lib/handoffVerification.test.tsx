import { act, cleanup, renderHook } from '@testing-library/react';
import type { Terminal } from '@xterm/xterm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { useTerminalStore, type TerminalConfig, type TerminalInstance } from '../store/terminalStore';
import { useAppStore } from '../store/appStore';
import { useUsageLimitStore } from '../store/usageLimitStore';
import { useToastStore } from '../store/toastStore';
import { clearTerminalActivity, markTerminalActive, markTerminalSubmission } from './terminalActivity';
import { cancelHandoffVerification, scheduleHandoffVerification, useHandoffChecks } from './handoffChecks';
import type { RaceCheckResult } from './races';

const native = vi.mocked(invoke);
const resultOf = (overrides: Partial<RaceCheckResult> = {}): RaceCheckResult => ({
  exit_code: 0, timed_out: false, cancelled: false, duration_ms: 42,
  output_tail: 'private local output', truncated: false, ...overrides,
});
let screen: string[];
const terminal = (id: string, agent: 'claude' | 'codex', directory = '/repo'): TerminalInstance => ({
  config: {
    id, agent, label: id, working_directory: directory, created_at: '2027-01-01T00:00:00Z',
    status: 'Running', claude_session_id: `${id}-conversation`, prompt_delivery: { mode: 'argv' },
  } as TerminalConfig,
  isWorktree: false,
  xterm: id === 'receiver' ? {
    rows: 25,
    buffer: { active: { baseY: 0, get length() { return screen.length; }, getLine: (row: number) => ({
      translateToString: () => screen[row] ?? '', isWrapped: false,
    }) } },
  } as unknown as Terminal : null,
});

function receiverPatch(patch: Partial<TerminalConfig>) {
  useTerminalStore.setState(state => {
    const terminals = new Map(state.terminals);
    const current = terminals.get('receiver')!;
    terminals.set('receiver', { ...current, config: { ...current.config, ...patch } });
    return { terminals };
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function transfer(command = 'node --test', previous: Partial<RaceCheckResult> = { exit_code: 1 }) {
  native.mockResolvedValueOnce(resultOf(previous));
  const source = renderHook(() => useHandoffChecks('source', '/repo'));
  act(() => source.result.current.setCommand(command));
  await act(async () => { await source.result.current.run(); });
  const observation = source.result.current.latest;
  act(() => source.result.current.transfer('receiver', 'same'));
  source.unmount();
  return observation;
}

function busy() {
  screen = ['Working…', '❯'];
  markTerminalActive('receiver');
  useTerminalStore.getState().setTerminalState('receiver', 'busy');
}

function completed(agent: 'claude' | 'codex' = 'codex') {
  screen = agent === 'claude' ? ['✻ Worked for 2s', '❯'] : ['─ Worked for 2s', '›'];
  markTerminalActive('receiver');
  useTerminalStore.getState().setTerminalState('receiver', 'idle');
}

async function completeTurn(agent: 'claude' | 'codex' = 'codex') {
  act(busy);
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  act(() => completed(agent));
  await act(async () => { await vi.advanceTimersByTimeAsync(3500); });
}

const receiverRuns = () => native.mock.calls.filter(([name, args]) => name === 'run_handoff_check' && (args as { id?: string })?.id === 'receiver');
const cancellations = () => native.mock.calls.filter(([name]) => name === 'cancel_handoff_check');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
  native.mockReset();
  native.mockResolvedValue(resultOf());
  screen = ['Welcome', '❯'];
  for (const id of ['source', 'receiver', 'other']) clearTerminalActivity(id);
  useTerminalStore.setState({ terminals: new Map(), terminalStates: new Map() });
  useAppStore.setState({ promptEditorOpen: false, promptEditorTargetId: null, promptDrafts: {} });
  useUsageLimitStore.setState({ byId: {}, resumes: {} });
  useToastStore.getState().clearAll();
  useTerminalStore.setState({ terminals: new Map([
    ['source', terminal('source', 'claude')], ['receiver', terminal('receiver', 'codex')],
  ]) });
});

afterEach(() => {
  cleanup();
  useTerminalStore.setState({ terminals: new Map(), terminalStates: new Map() });
  useToastStore.getState().clearAll();
  vi.useRealTimers();
});

describe('automatic handoff verification', () => {
  it('never reruns without the explicit scheduling opt-in', async () => {
    await transfer();
    await completeTurn();
    expect(receiverRuns()).toHaveLength(0);
  });

  it.each(['claude', 'codex'] as const)('reruns exactly once after a real %s completion and persists only comparable metadata', async agent => {
    receiverPatch({ agent });
    const previous = await transfer('npm run test:run');
    const receiver = renderHook(() => useHandoffChecks('receiver', '/repo'));
    act(() => scheduleHandoffVerification('receiver', 'npm run test:run'));
    await completeTurn(agent);
    expect(receiverRuns()).toEqual([['run_handoff_check', {
      id: 'receiver', runId: expect.any(String), command: 'npm run test:run', expectedDirectory: '/repo',
    }]]);
    expect(receiver.result.current.latest).toMatchObject({ command: 'npm run test:run', directory: '/repo', status: 'passed', exitCode: 0, durationMs: 42 });
    expect(receiver.result.current.previous).toEqual(previous);
    expect(receiver.result.current.output).toBe('');
    expect(receiver.result.current.busy).toBe(false);
    expect(receiver.result.current.appendTo('brief')).not.toContain('private local output');
    expect(useToastStore.getState().toasts.some(toast => toast.title === 'Automatic check passed')).toBe(true);
    receiver.unmount();
    const reopened = renderHook(() => useHandoffChecks('receiver', '/repo'));
    expect(reopened.result.current.latest?.status).toBe('passed');
    act(() => scheduleHandoffVerification('receiver', 'npm run test:run'));
    await completeTurn(agent);
    expect(receiverRuns()).toHaveLength(1);
  });

  it('requires actual busy, completed-turn marker, ready prompt and stable quiet rather than welcome or silence', async () => {
    await transfer();
    scheduleHandoffVerification('receiver', 'node --test');
    completed();
    await vi.advanceTimersByTimeAsync(4000);
    expect(receiverRuns()).toHaveLength(0);
    busy();
    screen = ['Welcome', '❯'];
    useTerminalStore.getState().setTerminalState('receiver', 'idle');
    await vi.advanceTimersByTimeAsync(4000);
    expect(receiverRuns()).toHaveLength(0);
    completed();
    await vi.advanceTimersByTimeAsync(2750);
    expect(receiverRuns()).toHaveLength(0);
    markTerminalActive('receiver');
    await vi.advanceTimersByTimeAsync(2750);
    expect(receiverRuns()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(750);
    expect(receiverRuns()).toHaveLength(1);
  });

  it.each(['npm test', 'node --test ', 'node --test; echo extra'])('does not substitute or extend the selected command %j', async command => {
    await transfer();
    scheduleHandoffVerification('receiver', command);
    await completeTurn();
    expect(receiverRuns()).toHaveLength(0);
  });

  it.each(['staged', 'missing', 'cancelled', 'timed out', 'different folder', 'no observation', 'current result'] as const)(
    'requires confirmed delivery and matching previous passed/failed evidence: %s', async invalid => {
      if (invalid !== 'no observation') await transfer('node --test', invalid === 'cancelled' ? { cancelled: true }
        : invalid === 'timed out' ? { timed_out: true } : { exit_code: 1 });
      if (invalid === 'staged') receiverPatch({ prompt_delivery: { mode: 'staged' } });
      if (invalid === 'missing') receiverPatch({ prompt_delivery: undefined });
      if (invalid === 'different folder') receiverPatch({ working_directory: '/elsewhere' });
      if (invalid === 'current result') {
        const receiver = renderHook(() => useHandoffChecks('receiver', '/repo'));
        await act(async () => { await receiver.result.current.run(); });
        native.mockClear();
      }
      scheduleHandoffVerification('receiver', 'node --test');
      await completeTurn();
      expect(receiverRuns()).toHaveLength(0);
    },
  );

  it('shows persistent explicit cancellation and never reschedules the same attempt', async () => {
    await transfer();
    scheduleHandoffVerification('receiver', 'node --test');
    const notice = useToastStore.getState().toasts.find(toast => toast.title === 'Automatic check scheduled')!;
    expect(notice.duration).toBe(0);
    expect(notice.actions?.[0].label).toBe('Cancel check');
    notice.actions![0].onClick();
    scheduleHandoffVerification('receiver', 'node --test');
    await completeTurn();
    expect(receiverRuns()).toHaveLength(0);
    expect(cancellations()).toHaveLength(0);
    useToastStore.getState().clearAll();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('expires its bounded wait and cleans subscriptions and timers after removal', async () => {
    await transfer();
    scheduleHandoffVerification('receiver', 'node --test');
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(useToastStore.getState().toasts.some(toast => toast.message?.includes('wait expired'))).toBe(true);
    await completeTurn();
    expect(receiverRuns()).toHaveLength(0);
    useToastStore.getState().clearAll();
    expect(vi.getTimerCount()).toBe(0);
    useTerminalStore.setState({ terminals: new Map() });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['folder', 'agent', 'creation', 'conversation', 'waiting', 'failed', 'closed', 'draft', 'editor', 'resume', 'submission', 'source submission', 'new session', 'refusal'] as const)(
    'aborts before dispatch after unsafe %s change', async change => {
      await transfer();
      scheduleHandoffVerification('receiver', 'node --test');
      busy();
      if (change === 'folder') receiverPatch({ working_directory: '/other' });
      if (change === 'agent') receiverPatch({ agent: 'claude' });
      if (change === 'creation') receiverPatch({ created_at: '2027-01-01T12:00:01Z' });
      if (change === 'conversation') receiverPatch({ claude_session_id: 'replacement-conversation' });
      if (change === 'waiting') useTerminalStore.getState().setTerminalState('receiver', 'waiting');
      if (change === 'failed') receiverPatch({ status: 'Error' });
      if (change === 'closed') useTerminalStore.setState(state => ({ terminals: new Map([...state.terminals].filter(([id]) => id !== 'receiver')) }));
      if (change === 'draft') useAppStore.setState({ promptDrafts: { receiver: 'unsent text' } });
      if (change === 'editor') useAppStore.setState({ promptEditorOpen: true, promptEditorTargetId: 'receiver' });
      if (change === 'resume') useUsageLimitStore.getState().schedule('source', { resetsAt: 1, submittedAt: undefined });
      if (change === 'submission') { vi.advanceTimersByTime(1); markTerminalSubmission('receiver'); }
      if (change === 'source submission') { vi.advanceTimersByTime(1); markTerminalSubmission('source'); }
      if (change === 'new session') useTerminalStore.setState(state => ({ terminals: new Map([...state.terminals, ['other', terminal('other', 'claude')]]) }));
      if (change === 'refusal') useUsageLimitStore.setState({ byId: { receiver: {
        at: Date.now(), windows: [], hit: null, refusal: { at: Date.now(), resets_at: null, window_minutes: null },
        binding: { session_id: 'receiver-conversation', cwd: '/repo' },
      } } });
      await completeTurn();
      expect(receiverRuns()).toHaveLength(0);
      expect(cancellations()).toHaveLength(0);
    },
  );

  it('learns an initially unbound receiver session once, then rejects rotation', async () => {
    await transfer();
    receiverPatch({ claude_session_id: null });
    scheduleHandoffVerification('receiver', 'node --test');
    busy();
    useUsageLimitStore.setState({ byId: { receiver: {
      at: Date.now(), windows: [], hit: null, binding: { session_id: 'new-conversation', cwd: '/repo' },
    } } });
    receiverPatch({ claude_session_id: 'new-conversation' });
    completed();
    await vi.advanceTimersByTimeAsync(3500);
    expect(receiverRuns()).toHaveLength(1);
  });

  it('allows source refusal redraws during startup but rejects conflicting work at dispatch', async () => {
    await transfer();
    useTerminalStore.getState().setTerminalState('source', 'busy');
    scheduleHandoffVerification('receiver', 'node --test');
    await completeTurn();
    expect(receiverRuns()).toHaveLength(0);
    useTerminalStore.getState().setTerminalState('source', 'idle');
    scheduleHandoffVerification('receiver', 'node --test');
    await completeTurn();
    expect(receiverRuns()).toHaveLength(0);
  });

  it('does run after transient source busy settles before the receiver completes', async () => {
    await transfer();
    useTerminalStore.getState().setTerminalState('source', 'busy');
    scheduleHandoffVerification('receiver', 'node --test');
    busy();
    useTerminalStore.getState().setTerminalState('source', 'idle');
    completed();
    await vi.advanceTimersByTimeAsync(3500);
    expect(receiverRuns()).toHaveLength(1);
  });

  it.each(['run', 'clear', 'command', 'cancel'] as const)('respects manual %s controls while waiting', async control => {
    await transfer();
    const receiver = renderHook(() => useHandoffChecks('receiver', '/repo'));
    scheduleHandoffVerification('receiver', 'node --test');
    await act(async () => {
      if (control === 'run') await receiver.result.current.run();
      if (control === 'clear') receiver.result.current.clear();
      if (control === 'command') receiver.result.current.setCommand('npm test');
      if (control === 'cancel') await receiver.result.current.cancel();
    });
    await completeTurn();
    expect(receiverRuns()).toHaveLength(control === 'run' ? 1 : 0);
  });

  it.each(['cancel', 'busy', 'output', 'folder', 'conversation'] as const)('cancels the native check on %s and discards late success without retry', async unsafe => {
    await transfer();
    const pending = deferred<RaceCheckResult>();
    native.mockImplementation(name => name === 'run_handoff_check' ? pending.promise : Promise.resolve(true));
    const receiver = renderHook(() => useHandoffChecks('receiver', '/repo'));
    scheduleHandoffVerification('receiver', 'node --test');
    await completeTurn();
    expect(receiver.result.current.busy).toBe(true);
    expect(receiverRuns()).toHaveLength(1);
    act(() => {
      if (unsafe === 'cancel') cancelHandoffVerification('receiver');
      if (unsafe === 'busy') busy();
      if (unsafe === 'output') markTerminalActive('receiver');
      if (unsafe === 'folder') receiverPatch({ working_directory: '/other' });
      if (unsafe === 'conversation') receiverPatch({ claude_session_id: 'replacement' });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(cancellations()).toHaveLength(1);
    await act(async () => { await receiver.result.current.run(); });
    expect(receiverRuns()).toHaveLength(1);
    await act(async () => { pending.resolve(resultOf()); await Promise.resolve(); });
    expect(receiver.result.current.latest).toBeNull();
    expect(receiver.result.current.busy).toBe(false);
    scheduleHandoffVerification('receiver', 'node --test');
    await completeTurn();
    expect(receiverRuns()).toHaveLength(1);
  });

  it.each([
    [{ exit_code: 1 }, 'failed'],
    [{ timed_out: true, exit_code: null }, 'timed out'],
    [{ cancelled: true }, 'cancelled'],
  ] as const)('records native result %j as %s without output transfer', async (nativeResult, status) => {
    await transfer();
    native.mockResolvedValue(resultOf(nativeResult));
    const receiver = renderHook(() => useHandoffChecks('receiver', '/repo'));
    scheduleHandoffVerification('receiver', 'node --test');
    await completeTurn();
    expect(receiver.result.current.latest).toMatchObject({ status, exitCode: resultOf(nativeResult).exit_code });
    expect(receiver.result.current.previous?.status).toBe('failed');
    expect(receiver.result.current.output).toBe('');
  });

  it.each(['Automatic check scheduled', 'Automatic check running'])('honors synchronous cancellation from the %s notice before dispatch', async title => {
    await transfer();
    const unsubscribe = useToastStore.subscribe(state => {
      if (state.toasts.some(toast => toast.title === title)) cancelHandoffVerification('receiver');
    });
    scheduleHandoffVerification('receiver', 'node --test');
    await completeTurn();
    unsubscribe();
    expect(receiverRuns()).toHaveLength(0);
    expect(cancellations()).toHaveLength(0);
    expect(useToastStore.getState().toasts.some(toast => toast.duration === 0)).toBe(false);
    useToastStore.getState().clearAll();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops polling immediately on receiver removal before the wait expires', async () => {
    await transfer();
    scheduleHandoffVerification('receiver', 'node --test');
    useTerminalStore.setState({ terminals: new Map() });
    useToastStore.getState().clearAll();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(receiverRuns()).toHaveLength(0);
  });

  it('keeps an automatic native cancellation busy until it settles before allowing a manual folder check', async () => {
    await transfer();
    const pending = deferred<RaceCheckResult>();
    native.mockImplementation(name => name === 'run_handoff_check' ? pending.promise : Promise.resolve(true));
    scheduleHandoffVerification('receiver', 'node --test');
    await completeTurn();
    const manual = renderHook(() => useHandoffChecks('source', '/repo'));
    await act(async () => { await manual.result.current.run(); });
    expect(cancellations()).toHaveLength(1);
    expect(manual.result.current.error).toContain('automatic check is stopping');
    expect(native.mock.calls.filter(([name]) => name === 'run_handoff_check')).toHaveLength(2);
    await act(async () => { pending.resolve(resultOf()); await Promise.resolve(); });
    native.mockResolvedValue(resultOf());
    await act(async () => { await manual.result.current.run(); });
    expect(native.mock.calls.filter(([name]) => name === 'run_handoff_check')).toHaveLength(3);
  });

  it.each(['removal', 'folder change'] as const)('keeps the original folder blocked after receiver %s until native cancellation settles', async change => {
    await transfer();
    const pending = deferred<RaceCheckResult>();
    native.mockImplementation(name => name === 'run_handoff_check' ? pending.promise : Promise.resolve(true));
    scheduleHandoffVerification('receiver', 'node --test');
    await completeTurn();
    const manual = renderHook(() => useHandoffChecks('source', '/repo'));
    act(() => {
      if (change === 'removal') useTerminalStore.setState(state => ({
        terminals: new Map([...state.terminals].filter(([id]) => id !== 'receiver')),
      }));
      else receiverPatch({ working_directory: '/other' });
    });
    expect(cancellations()).toHaveLength(1);
    await act(async () => { await manual.result.current.run(); });
    expect(manual.result.current.error).toContain('automatic check is stopping');
    expect(native.mock.calls.filter(([name]) => name === 'run_handoff_check')).toHaveLength(2);
    expect(cancellations()).toHaveLength(1);
    await act(async () => { pending.resolve(resultOf()); await Promise.resolve(); });
    native.mockResolvedValue(resultOf());
    await act(async () => { await manual.result.current.run(); });
    expect(native.mock.calls.filter(([name]) => name === 'run_handoff_check')).toHaveLength(3);
    expect(manual.result.current.latest).toMatchObject({ directory: '/repo', status: 'passed' });
    expect(manual.result.current.error).toBe('');
  });

  it('bounds a dispatched run and discards success after cancellation timeout', async () => {
    await transfer();
    const pending = deferred<RaceCheckResult>();
    native.mockImplementation(name => name === 'run_handoff_check' ? pending.promise : Promise.resolve(true));
    const receiver = renderHook(() => useHandoffChecks('receiver', '/repo'));
    scheduleHandoffVerification('receiver', 'node --test');
    await completeTurn();
    await act(async () => { await vi.advanceTimersByTimeAsync(610_000); });
    expect(cancellations()).toHaveLength(1);
    useToastStore.getState().clearAll();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { pending.resolve(resultOf()); await Promise.resolve(); });
    expect(receiver.result.current.latest).toBeNull();
    expect(receiver.result.current.busy).toBe(false);
    expect(receiverRuns()).toHaveLength(1);
  });

  it('does not retry an uncertain native rejection or publish native error details', async () => {
    await transfer();
    native.mockRejectedValue(new Error('private native detail'));
    const receiver = renderHook(() => useHandoffChecks('receiver', '/repo'));
    scheduleHandoffVerification('receiver', 'node --test');
    await completeTurn();
    expect(receiver.result.current.latest).toBeNull();
    expect(receiver.result.current.previous?.status).toBe('failed');
    expect(JSON.stringify(useToastStore.getState().toasts)).not.toContain('private native detail');
    scheduleHandoffVerification('receiver', 'node --test');
    await completeTurn();
    expect(receiverRuns()).toHaveLength(1);
  });
});
