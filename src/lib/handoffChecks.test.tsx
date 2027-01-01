import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { useTerminalStore, type TerminalConfig } from '../store/terminalStore';
import { HANDOFF_COMMANDS, useHandoffChecks } from './handoffChecks';
import type { RaceCheckResult } from './races';

const native = vi.mocked(invoke);
const resultOf = (overrides: Partial<RaceCheckResult> = {}): RaceCheckResult => ({
  exit_code: 0, timed_out: false, cancelled: false, duration_ms: 24, output_tail: 'local output only', truncated: false, ...overrides,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function sessions(entries: Record<string, string> = {}) {
  useTerminalStore.setState({ terminals: new Map(Object.entries(entries).map(([id, directory]) => [id, {
    config: { id, agent: 'claude', label: id, working_directory: directory } as TerminalConfig,
    xterm: null, isWorktree: false,
  }])) });
}

function runCalls() { return native.mock.calls.filter(([command]) => command === 'run_handoff_check'); }
function cancelCalls() { return native.mock.calls.filter(([command]) => command === 'cancel_handoff_check'); }

beforeEach(() => {
  native.mockReset();
  sessions();
  sessions({ source: '/repo', receiver: '/repo', other: '/other' });
  native.mockResolvedValue(resultOf());
});

afterEach(() => { cleanup(); sessions(); });

describe('handoff checks', () => {
  it('offers only the exact native allowlist and never runs on mount or selection', () => {
    expect(HANDOFF_COMMANDS).toEqual(['node --test', 'npm test', 'npm run test:run', 'python -m pytest', 'cargo test']);
    const { result } = renderHook(() => useHandoffChecks('source', '/repo'));
    act(() => result.current.setCommand('npm run test:run'));
    expect(result.current.command).toBe('npm run test:run');
    expect(result.current.latest).toBeNull();
    expect(result.current.appendTo('manual notes\n')).toBe('manual notes\n');
    expect(native).not.toHaveBeenCalled();
  });

  it('invokes the exact boundary and appends dated metadata without changing notes or copying output', async () => {
    const { result } = renderHook(() => useHandoffChecks('source', '/repo'));
    act(() => result.current.setCommand('npm test'));
    await act(async () => { await result.current.run(); });
    expect(native).toHaveBeenCalledExactlyOnceWith('run_handoff_check', {
      id: 'source', runId: expect.any(String), command: 'npm test', expectedDirectory: '/repo',
    });
    expect(result.current.latest).toEqual({
      command: 'npm test', directory: '/repo', status: 'passed', exitCode: 0, durationMs: 24, at: expect.any(String),
    });
    expect(new Date(result.current.latest!.at).toISOString()).toBe(result.current.latest!.at);
    expect(result.current.busy).toBe(false);
    expect(result.current.error).toBe('');
    expect(result.current.output).toBe('local output only');
    const notes = 'Keep these exact notes.\n\nAuthor says Safari was checked.  \n';
    const brief = result.current.appendTo(notes);
    expect(brief.startsWith(notes)).toBe(true);
    expect(brief).toContain('source folder at run time only');
    expect(brief).toContain('Command: "npm test"');
    expect(brief).toContain('Result: passed; exit code: 0');
    expect(brief).toContain(`Observed at: ${result.current.latest!.at}`);
    expect(brief).not.toContain('local output only');
    expect(brief.slice(notes.length)).not.toContain('Safari');
  });

  it.each([
    [{ exit_code: 0 }, 'passed'],
    [{ exit_code: 1 }, 'failed'],
    [{ exit_code: null }, 'failed'],
    [{ exit_code: 0, timed_out: true }, 'timed out'],
    [{ exit_code: 0, cancelled: true }, 'cancelled'],
    [{ exit_code: 0, timed_out: true, cancelled: true }, 'cancelled'],
  ] as const)('reports native result %j as %s', async (overrides, status) => {
    native.mockResolvedValue(resultOf(overrides));
    const { result } = renderHook(() => useHandoffChecks('source', '/repo'));
    await act(async () => { await result.current.run(); });
    expect(result.current.latest?.status).toBe(status);
    expect(result.current.latest?.exitCode).toBe(overrides.exit_code);
  });

  it('clears the earlier result while repeating and blocks duplicate overlapping runs', async () => {
    const pending = deferred<RaceCheckResult>();
    native.mockResolvedValueOnce(resultOf({ exit_code: 1 })).mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() => useHandoffChecks('source', '/repo'));
    await act(async () => { await result.current.run(); });
    expect(result.current.latest?.status).toBe('failed');
    let run!: Promise<void>;
    act(() => { run = result.current.run(); });
    expect(result.current.busy).toBe(true);
    expect(result.current.latest).toBeNull();
    expect(result.current.output).toBe('');
    expect(result.current.appendTo('unchanged')).toBe('unchanged');
    await act(async () => { await result.current.run(); });
    expect(runCalls()).toHaveLength(2);
    expect(runCalls()[0][1]).not.toEqual(runCalls()[1][1]);
    await act(async () => { pending.resolve(resultOf()); await run; });
    expect(result.current.latest?.status).toBe('passed');
    expect(result.current.busy).toBe(false);
  });

  it('transfers a previous failure and command for an explicit same-folder rerun to pass', async () => {
    native.mockResolvedValueOnce(resultOf({ exit_code: 1 }));
    const source = renderHook(() => useHandoffChecks('source', '/repo'));
    act(() => source.result.current.setCommand('npm run test:run'));
    await act(async () => { await source.result.current.run(); });
    const failed = source.result.current.latest;
    act(() => source.result.current.transfer('receiver', 'same'));
    const receiver = renderHook(() => useHandoffChecks('receiver', '/repo'));
    expect(receiver.result.current.command).toBe('npm run test:run');
    expect(receiver.result.current.previous).toEqual(failed);
    expect(receiver.result.current.latest).toBeNull();
    expect(receiver.result.current.output).toBe('');
    expect(runCalls()).toHaveLength(1);
    expect(receiver.result.current.appendTo('brief')).toContain('Current session: not run.');
    await act(async () => { await receiver.result.current.run(); });
    expect(receiver.result.current.latest?.status).toBe('passed');
    expect(receiver.result.current.previous).toEqual(failed);
    expect(receiver.result.current.appendTo('brief')).toContain('Previous handoff observation:');
    expect(receiver.result.current.appendTo('brief')).toContain('Current source-session observation:');
    expect(source.result.current.latest).toEqual(failed);
  });

  it.each([['receiver', 'fork', '/repo'], ['other', 'same', '/other']] as const)(
    'does not transfer verification to %s via %s', async (id, worktree, directory) => {
      const source = renderHook(() => useHandoffChecks('source', '/repo'));
      act(() => source.result.current.setCommand('cargo test'));
      await act(async () => { await source.result.current.run(); });
      act(() => source.result.current.transfer(id, worktree));
      const receiver = renderHook(() => useHandoffChecks(id, directory));
      expect(receiver.result.current.previous).toBeNull();
      expect(receiver.result.current.latest).toBeNull();
      expect(receiver.result.current.command).toBe(HANDOFF_COMMANDS[0]);
      expect(receiver.result.current.appendTo('brief')).toBe('brief');
    },
  );

  it('copies command but no synthetic result when no check was run, and ignores missing receivers', () => {
    const source = renderHook(() => useHandoffChecks('source', '/repo'));
    act(() => {
      source.result.current.setCommand('python -m pytest');
      source.result.current.transfer('receiver', 'same');
      source.result.current.transfer('missing', 'same');
    });
    const receiver = renderHook(() => useHandoffChecks('receiver', '/repo'));
    expect(receiver.result.current.command).toBe('python -m pytest');
    expect(receiver.result.current.previous).toBeNull();
    expect(native).not.toHaveBeenCalled();
    act(() => sessions({ source: '/repo', receiver: '/repo', missing: '/repo' }));
    const late = renderHook(() => useHandoffChecks('missing', '/repo'));
    expect(late.result.current.command).toBe(HANDOFF_COMMANDS[0]);
  });

  it('bounds output to a transient local tail while keeping only metadata across remounts', async () => {
    native.mockResolvedValue(resultOf({ output_tail: `${'x'.repeat(20000)}last line` }));
    const first = renderHook(() => useHandoffChecks('source', '/repo'));
    await act(async () => { await first.result.current.run(); });
    expect(first.result.current.output).toHaveLength(16 * 1024);
    expect(first.result.current.output.endsWith('last line')).toBe(true);
    expect(first.result.current.appendTo('notes')).not.toContain('last line');
    const observation = first.result.current.latest;
    first.unmount();
    const reopened = renderHook(() => useHandoffChecks('source', '/repo'));
    expect(reopened.result.current.latest).toEqual(observation);
    expect(reopened.result.current.output).toBe('');
    expect(cancelCalls()).toHaveLength(0);
    act(() => reopened.result.current.clear());
    expect(reopened.result.current.latest).toBeNull();
    expect(reopened.result.current.previous).toBeNull();
    expect(reopened.result.current.appendTo('notes\n')).toBe('notes\n');
  });

  it('cancels a run once, waits for completion, and never turns a cancellation race into a pass', async () => {
    const pending = deferred<RaceCheckResult>();
    native.mockImplementation(command => command === 'run_handoff_check' ? pending.promise : Promise.resolve(true));
    const { result } = renderHook(() => useHandoffChecks('source', '/repo'));
    let run!: Promise<void>;
    act(() => { run = result.current.run(); });
    const runId = (runCalls()[0][1] as { runId: string }).runId;
    await act(async () => { await result.current.cancel(); await result.current.cancel(); });
    expect(cancelCalls()).toEqual([['cancel_handoff_check', { runId }]]);
    expect(result.current.busy).toBe(true);
    expect(result.current.latest).toBeNull();
    expect(result.current.appendTo('notes')).toBe('notes');
    await act(async () => { pending.resolve(resultOf()); await run; });
    expect(result.current.latest?.status).toBe('cancelled');
    expect(result.current.busy).toBe(false);
  });

  it('records cancellation when the pending run rejects without copying error details', async () => {
    const pending = deferred<RaceCheckResult>();
    native.mockImplementation(command => command === 'run_handoff_check' ? pending.promise : Promise.resolve(true));
    const { result } = renderHook(() => useHandoffChecks('source', '/repo'));
    let run!: Promise<void>;
    act(() => { run = result.current.run(); });
    await act(async () => { await result.current.cancel(); });
    await act(async () => { pending.reject(new Error('private native details')); await run; });
    expect(result.current.latest).toMatchObject({ status: 'cancelled', exitCode: null });
    expect(result.current.output).toBe('');
    expect(result.current.error).not.toContain('private native details');
    expect(result.current.appendTo('notes')).not.toContain('private native details');
  });

  it('keeps the run busy after a failed cancellation request until its result arrives', async () => {
    const pending = deferred<RaceCheckResult>();
    native.mockImplementation(command => command === 'run_handoff_check' ? pending.promise : Promise.reject(new Error('private cancel details')));
    const { result } = renderHook(() => useHandoffChecks('source', '/repo'));
    let run!: Promise<void>;
    act(() => { run = result.current.run(); });
    await act(async () => { await result.current.cancel(); });
    expect(result.current.busy).toBe(true);
    expect(result.current.error).toBe('Could not stop the check. Wait for it to finish.');
    await act(async () => { await result.current.run(); });
    expect(runCalls()).toHaveLength(1);
    await act(async () => { pending.resolve(resultOf()); await run; });
    expect(result.current.latest?.status).toBe('cancelled');
    expect(result.current.busy).toBe(false);
  });

  it.each(['command', 'clear'] as const)('discards a pending result after %s changes', async change => {
    const pending = deferred<RaceCheckResult>();
    native.mockImplementation(command => command === 'run_handoff_check' ? pending.promise : Promise.resolve(true));
    const { result } = renderHook(() => useHandoffChecks('source', '/repo'));
    let run!: Promise<void>;
    act(() => { run = result.current.run(); });
    act(() => change === 'command' ? result.current.setCommand('npm test') : result.current.clear());
    expect(cancelCalls()).toHaveLength(1);
    await act(async () => { await result.current.run(); });
    expect(runCalls()).toHaveLength(1);
    await act(async () => { pending.resolve(resultOf()); await run; });
    expect(result.current.latest).toBeNull();
    expect(result.current.output).toBe('');
    expect(result.current.busy).toBe(false);
    expect(result.current.appendTo('notes')).toBe('notes');
    native.mockResolvedValue(resultOf());
    await act(async () => { await result.current.run(); });
    expect(result.current.latest?.command).toBe(change === 'command' ? 'npm test' : HANDOFF_COMMANDS[0]);
  });

  it('cancels and ignores an old source result even when a new source completes first', async () => {
    const old = deferred<RaceCheckResult>();
    native.mockImplementation(command => command === 'run_handoff_check' ? old.promise : Promise.resolve(true));
    const { result, rerender } = renderHook(({ id }) => useHandoffChecks(id, '/repo'), { initialProps: { id: 'source' } });
    const staleRun = result.current.run;
    let run!: Promise<void>;
    act(() => { run = result.current.run(); });
    rerender({ id: 'receiver' });
    expect(cancelCalls()).toHaveLength(1);
    expect(result.current.latest).toBeNull();
    await act(async () => { await staleRun(); });
    expect(runCalls()).toHaveLength(1);
    native.mockResolvedValue(resultOf({ exit_code: 1, output_tail: 'new source output' }));
    await act(async () => { await result.current.run(); });
    await act(async () => { old.resolve(resultOf()); await run; });
    expect(result.current.latest?.status).toBe('failed');
    expect(result.current.output).toBe('new source output');
    expect(result.current.busy).toBe(false);
  });

  it('invalidates cached and in-flight results when the live working directory changes', async () => {
    const pending = deferred<RaceCheckResult>();
    const { result, rerender } = renderHook(({ directory }) => useHandoffChecks('source', directory), { initialProps: { directory: '/repo' } });
    await act(async () => { await result.current.run(); });
    native.mockImplementation(command => command === 'run_handoff_check' ? pending.promise : Promise.resolve(true));
    let run!: Promise<void>;
    act(() => { run = result.current.run(); });
    act(() => sessions({ source: '/changed', receiver: '/repo' }));
    rerender({ directory: '/changed' });
    expect(cancelCalls()).toHaveLength(1);
    await act(async () => { pending.resolve(resultOf()); await run; });
    expect(result.current.latest).toBeNull();
    expect(result.current.previous).toBeNull();
    expect(result.current.output).toBe('');
    expect(result.current.appendTo('notes')).toBe('notes');
    native.mockResolvedValue(resultOf());
    await act(async () => { await result.current.run(); });
    expect(runCalls()[runCalls().length - 1][1]).toMatchObject({ expectedDirectory: '/changed' });
    expect(result.current.latest?.directory).toBe('/changed');
  });

  it('drops a closed session cache and rejects checks and transfers after it closes', async () => {
    const source = renderHook(() => useHandoffChecks('source', '/repo'));
    await act(async () => { await source.result.current.run(); });
    act(() => sessions({ receiver: '/repo' }));
    await act(async () => { await source.result.current.run(); });
    act(() => source.result.current.transfer('receiver', 'same'));
    expect(runCalls()).toHaveLength(1);
    expect(source.result.current.error).toBe('The source session or working directory is no longer available.');
    expect(source.result.current.latest).toBeNull();
    expect(source.result.current.appendTo('notes')).toBe('notes');
    const receiver = renderHook(() => useHandoffChecks('receiver', '/repo'));
    expect(receiver.result.current.previous).toBeNull();
    act(() => sessions({ source: '/repo', receiver: '/repo' }));
    expect(source.result.current.latest).toBeNull();
  });

  it('cancels on unmount and cannot cache or display a result arriving afterward', async () => {
    const pending = deferred<RaceCheckResult>();
    native.mockImplementation(command => command === 'run_handoff_check' ? pending.promise : Promise.resolve(true));
    const first = renderHook(() => useHandoffChecks('source', '/repo'));
    let run!: Promise<void>;
    act(() => { run = first.result.current.run(); });
    const runId = (runCalls()[0][1] as { runId: string }).runId;
    first.unmount();
    expect(cancelCalls()).toEqual([['cancel_handoff_check', { runId }]]);
    await act(async () => { pending.resolve(resultOf()); await run; });
    const reopened = renderHook(() => useHandoffChecks('source', '/repo'));
    expect(reopened.result.current.latest).toBeNull();
    expect(reopened.result.current.output).toBe('');
    expect(reopened.result.current.busy).toBe(false);
  });

  it('ignores a stale cancel callback instead of cancelling a new source check', async () => {
    const pending = deferred<RaceCheckResult>();
    native.mockImplementation(command => command === 'run_handoff_check' ? pending.promise : Promise.resolve(true));
    const { result, rerender } = renderHook(({ id }) => useHandoffChecks(id, '/repo'), { initialProps: { id: 'source' } });
    const staleCancel = result.current.cancel;
    rerender({ id: 'receiver' });
    let run!: Promise<void>;
    act(() => { run = result.current.run(); });
    await act(async () => { await staleCancel(); });
    expect(cancelCalls()).toHaveLength(0);
    await act(async () => { pending.resolve(resultOf()); await run; });
    expect(result.current.latest?.status).toBe('passed');
  });

  it('ignores a stale transfer callback instead of deleting another session observation', async () => {
    const source = renderHook(({ id, directory }) => useHandoffChecks(id, directory), { initialProps: { id: 'source', directory: '/repo' } });
    const staleTransfer = source.result.current.transfer;
    const receiver = renderHook(() => useHandoffChecks('receiver', '/repo'));
    act(() => receiver.result.current.setCommand('npm test'));
    await act(async () => { await receiver.result.current.run(); });
    const observation = receiver.result.current.latest;
    receiver.unmount();
    source.rerender({ id: 'other', directory: '/other' });
    act(() => staleTransfer('receiver', 'fork'));
    const reopened = renderHook(() => useHandoffChecks('receiver', '/repo'));
    expect(reopened.result.current.latest).toEqual(observation);
    expect(reopened.result.current.command).toBe('npm test');
  });

  it.each(['npm test; echo extra', 'npm test\n', ' npm test', 'node --test --watch', ''])('rejects non-allowlisted command %j', async command => {
    const { result } = renderHook(() => useHandoffChecks('source', '/repo'));
    act(() => result.current.setCommand(command));
    await act(async () => { await result.current.run(); });
    expect(result.current.error).toBe('Choose an allowed check command.');
    expect(result.current.latest).toBeNull();
    expect(native).not.toHaveBeenCalled();
  });

  it('clears previous evidence on command change and never displays native failure text', async () => {
    const source = renderHook(() => useHandoffChecks('source', '/repo'));
    await act(async () => { await source.result.current.run(); });
    act(() => source.result.current.transfer('receiver', 'same'));
    const receiver = renderHook(() => useHandoffChecks('receiver', '/repo'));
    expect(receiver.result.current.previous).not.toBeNull();
    act(() => receiver.result.current.setCommand('npm test'));
    expect(receiver.result.current.previous).toBeNull();
    expect(receiver.result.current.appendTo('notes')).toBe('notes');
    native.mockRejectedValue(new Error('private native failure text'));
    await act(async () => { await receiver.result.current.run(); });
    expect(receiver.result.current.latest).toBeNull();
    expect(receiver.result.current.output).toBe('');
    expect(receiver.result.current.busy).toBe(false);
    expect(receiver.result.current.error).toBe('Could not run the check. Confirm the session and folder are available, then retry.');
    expect(receiver.result.current.appendTo('notes')).toBe('notes');
  });
});
