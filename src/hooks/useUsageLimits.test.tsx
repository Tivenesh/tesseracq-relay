import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../lib/handoff', () => ({ prepareAutoHandoff: vi.fn() }));
vi.mock('../lib/promptSend', () => ({ sendPrompt: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { prepareAutoHandoff } from '../lib/handoff';
import { sendPrompt } from '../lib/promptSend';
import { useTerminalStore, type TerminalConfig, type TerminalInstance } from '../store/terminalStore';
import { useUsageLimitStore } from '../store/usageLimitStore';
import { useAppStore } from '../store/appStore';
import { useToastStore } from '../store/toastStore';
import { clearTerminalActivity } from '../lib/terminalActivity';
import { disarmAllAutoHandoffs, runAutoHandoffs, useAutoHandoffStore } from '../lib/autoHandoff';
import { runDueResume, useUsageLimits } from './useUsageLimits';
import type { SessionLimits } from '../lib/usageLimits';
import type { Terminal } from '@xterm/xterm';

const native = vi.mocked(invoke);
const prepare = vi.mocked(prepareAutoHandoff);
const send = vi.mocked(sendPrompt);
const continuationTask = 'Continue the source task and run its tests.';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}

function session(id: string, agent: 'claude' | 'codex', cwd = '/repo') {
  return [id, {
    config: { id, label: id, nickname: null, working_directory: cwd, agent, created_at: 'synthetic', status: 'Running', claude_session_id: `provider-${id}` } as TerminalConfig,
    xterm: null, isWorktree: false,
    sessionContext: { title: id, goal: continuationTask, latest: 'Work remains', updatedAt: '', generated: false },
  }] as const;
}

function refusal(id = 'source', cwd = '/repo'): SessionLimits {
  const hit = { at: Date.now() + 1, resets_at: Date.now() / 1000 + 3600, window_minutes: 300 };
  return { at: hit.at, windows: [], hit, refusal: hit, binding: { session_id: `provider-${id}`, cwd } };
}

async function settleRefusal<T>(pending: { resolve: (value: T) => void }, value: T) {
  await new Promise((resolve) => setTimeout(resolve, 3));
  await act(async () => { pending.resolve(value); });
}

beforeEach(() => {
  native.mockReset();
  prepare.mockReset();
  prepare.mockResolvedValue({ receiverId: 'receiver', delivery: 'delivered' });
  send.mockReset();
  send.mockResolvedValue(undefined);
  disarmAllAutoHandoffs();
  clearTerminalActivity('source');
  useUsageLimitStore.setState({ byId: {}, resumes: {} });
  useTerminalStore.setState({ terminals: new Map([session('source', 'claude')]), terminalStates: new Map([['source', 'idle']]) });
  useAppStore.setState({ usageLimitsEnabled: true });
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});

afterEach(() => { cleanup(); disarmAllAutoHandoffs(); useToastStore.getState().clearAll(); vi.restoreAllMocks(); });

it.each([['claude', 'codex'], ['codex', 'claude']] as const)('polls %s fresh refusal into one %s automatic delivery without PTY typing', async (from, to) => {
  useTerminalStore.setState({ terminals: new Map([session('source', from)]) });
  const pending = deferred<Record<string, SessionLimits>>();
  native.mockImplementation((command) => command === 'get_usage_limits' ? pending.promise : Promise.resolve(null));
  renderHook(useUsageLimits);
  expect(useAutoHandoffStore.getState().arm('source', to)).toBe(true);
  const recoveryId = useAutoHandoffStore.getState().armed.source.recoveryId;
  expect(recoveryId).toBeTruthy();
  const limits = refusal();
  await settleRefusal(pending, { source: limits });
  await waitFor(() => expect(prepare).toHaveBeenCalledExactlyOnceWith('source', to, expect.any(Function), undefined, continuationTask, [], recoveryId));
  expect(useUsageLimitStore.getState().byId.source).toEqual(limits);
  expect(send).not.toHaveBeenCalled();
});

it.each(['unmount', 'disable', 'source changed'] as const)('rejects an in-flight poll after %s', async (change) => {
  const pending = deferred<Record<string, SessionLimits>>();
  native.mockImplementation((command) => command === 'get_usage_limits' ? pending.promise : Promise.resolve(null));
  const { unmount } = renderHook(useUsageLimits);
  expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(true);
  const limits = refusal();
  if (change === 'unmount') unmount();
  else if (change === 'disable') act(() => useAppStore.setState({ usageLimitsEnabled: false }));
  else act(() => useTerminalStore.setState({ terminals: new Map([session('source', 'claude', '/other')]) }));
  await settleRefusal(pending, { source: limits });
  expect(prepare).not.toHaveBeenCalled();
  expect(useUsageLimitStore.getState().byId).toEqual({});
  expect(useAutoHandoffStore.getState().armed).toEqual({});
});

it('invalidates the in-flight automatic callback when its poller unmounts', async () => {
  const pending = deferred<Record<string, SessionLimits>>();
  const finishing = deferred<void>();
  let stillValid!: () => boolean;
  prepare.mockImplementation(async (_source, _target, valid) => { stillValid = valid; await finishing.promise; if (!valid()) throw new Error('Cancelled before dispatch'); return { receiverId: 'receiver', delivery: 'delivered' }; });
  native.mockImplementation((command) => command === 'get_usage_limits' ? pending.promise : Promise.resolve(null));
  const { unmount } = renderHook(useUsageLimits);
  expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(true);
  await settleRefusal(pending, { source: refusal() });
  await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
  expect(stillValid()).toBe(true);
  unmount();
  expect(stillValid()).toBe(false);
  await act(async () => { finishing.resolve(); });
  expect(useToastStore.getState().toasts.some((t) => t.type === 'success')).toBe(false);
});

it('keeps a due resume scheduled while automatic preparation is active', async () => {
  const finishing = deferred<void>();
  prepare.mockImplementation(async () => { await finishing.promise; return { receiverId: 'receiver', delivery: 'delivered' }; });
  expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(true);
  const limits = refusal();
  await new Promise((resolve) => setTimeout(resolve, 3));
  useUsageLimitStore.getState().replace({ source: limits });
  const running = runAutoHandoffs();
  await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
  useUsageLimitStore.getState().schedule('source', { resetsAt: Date.now() / 1000 - 120, submittedAt: undefined });
  await runDueResume(vi.fn().mockResolvedValue(undefined));
  expect(send).not.toHaveBeenCalled();
  expect(useUsageLimitStore.getState().resumes.source).toBeDefined();
  finishing.resolve();
  await running;
});

it('continues polling during preparation and invalidates a newer lifted refusal', async () => {
  const pending = deferred<Record<string, SessionLimits>>();
  const finishing = deferred<void>();
  let stillValid!: () => boolean;
  let first = true;
  prepare.mockImplementation(async (_source, _target, valid) => { stillValid = valid; await finishing.promise; if (!valid()) throw new Error('Cancelled before dispatch'); return { receiverId: 'receiver', delivery: 'delivered' }; });
  native.mockImplementation((command) => {
    if (command !== 'get_usage_limits') return Promise.resolve(null);
    if (first) { first = false; return pending.promise; }
    return Promise.resolve({ source: { at: Date.now(), windows: [], hit: null, refusal: null, binding: { session_id: 'provider-source', cwd: '/repo' } } });
  });
  renderHook(useUsageLimits);
  expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(true);
  await settleRefusal(pending, { source: refusal() });
  await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
  expect(stillValid()).toBe(true);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  await waitFor(() => expect(useUsageLimitStore.getState().byId.source.refusal).toBeNull());
  expect(stillValid()).toBe(false);
  await act(async () => { finishing.resolve(); });
  expect(useToastStore.getState().toasts.some((t) => t.type === 'success')).toBe(false);
});

it('does not start automatic preparation during an active resume send', async () => {
  const finishing = deferred<void>();
  send.mockReturnValue(finishing.promise);
  const resume = session('resume', 'codex', '/different');
  const xterm = { rows: 1, buffer: { active: { baseY: 0, cursorX: 2, cursorY: 0, getLine: (y: number) => y === 0
    ? { translateToString: () => '›', getCell: () => undefined } : undefined } } } as unknown as Terminal;
  useTerminalStore.setState({ terminals: new Map<string, TerminalInstance>([session('source', 'claude'), ['resume', { ...resume[1], xterm }]]), terminalStates: new Map([['resume', 'idle']]) });
  expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(true);
  const limits = refusal();
  await new Promise((resolve) => setTimeout(resolve, 3));
  useUsageLimitStore.getState().replace({ source: limits });
  useUsageLimitStore.getState().schedule('resume', { resetsAt: Date.now() / 1000 - 120, submittedAt: undefined });
  const running = runDueResume(vi.fn().mockResolvedValue(undefined));
  expect(send).toHaveBeenCalledTimes(1);
  await runAutoHandoffs();
  expect(prepare).not.toHaveBeenCalled();
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  finishing.resolve();
  await running;
});

it('polls a hidden window only while automatic continuation is armed', async () => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const pending = deferred<Record<string, SessionLimits>>();
  native.mockImplementation(command => command === 'get_usage_limits' ? pending.promise : Promise.resolve(null));
  renderHook(useUsageLimits);
  expect(native).not.toHaveBeenCalled();
  act(() => { expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(true); });
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(native).toHaveBeenCalledExactlyOnceWith('get_usage_limits', { ids: ['source'] });
  await settleRefusal(pending, { source: refusal() });
  await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(native).toHaveBeenCalledTimes(1);
});
