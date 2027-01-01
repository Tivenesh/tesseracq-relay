import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(null) }));
vi.mock('./handoff', () => ({ prepareAutoHandoff: vi.fn() }));

import { prepareAutoHandoff, type AutoHandoffResult } from './handoff';
import { useAppStore } from '../store/appStore';
import { useTerminalStore, type TerminalConfig } from '../store/terminalStore';
import { useUsageLimitStore } from '../store/usageLimitStore';
import { toast, useToastStore } from '../store/toastStore';
import { clearTerminalActivity, markTerminalSubmission } from './terminalActivity';
import { AUTO_HANDOFF_FRESH_MS, autoHandoffInFlight, disarmAllAutoHandoffs, markResumeInFlight, runAutoHandoffs, useAutoHandoffStore, initialContinuationTask, validateContinuationTask } from './autoHandoff';
import type { SessionLimits } from './usageLimits';
import { readRecovery } from './relayRecovery';

const NOW = Date.parse('2027-01-01T10:00:00Z');
const prepare = vi.mocked(prepareAutoHandoff);
const delivered: AutoHandoffResult = { receiverId: 'receiver', delivery: 'delivered' };
const defaultTask = 'Continue the complete source task.';

function addSession(id: string, agent: 'claude' | 'codex' = 'claude', cwd = '/repo', bound = true) {
  useTerminalStore.setState((state) => ({
    terminals: new Map(state.terminals).set(id, {
      config: { id, agent, label: id, nickname: null, working_directory: cwd, created_at: 'synthetic', status: 'Running',
        claude_session_id: bound ? `provider-${id}` : null } as TerminalConfig,
      xterm: null, isWorktree: false,
      sessionContext: { title: 'Source task', goal: defaultTask, latest: '', updatedAt: '', generated: false },
    }),
    terminalStates: new Map(state.terminalStates).set(id, 'idle'),
  }));
}

function reading(id = 'source', overrides: Partial<SessionLimits> = {}) {
  const cwd = useTerminalStore.getState().terminals.get(id)!.config.working_directory;
  useUsageLimitStore.setState((state) => ({ byId: { ...state.byId, [id]: {
    at: Date.now(), windows: [], hit: null, refusal: null, binding: { session_id: `provider-${id}`, cwd }, ...overrides,
  } } }));
}

function refuse(id = 'source', at = Date.now()) {
  const hit = { at, resets_at: Math.round(NOW / 1000) + 3600, window_minutes: 300 };
  reading(id, { hit, refusal: hit });
}

function arm(target: 'claude' | 'codex' = 'codex') {
  expect(useAutoHandoffStore.getState().arm('source', target)).toBe(true);
  vi.setSystemTime(NOW + 1000);
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  disarmAllAutoHandoffs();
  markResumeInFlight('resume', false);
  useTerminalStore.setState({ terminals: new Map(), terminalStates: new Map() });
  useUsageLimitStore.setState({ byId: {}, resumes: {} });
  useAppStore.setState({ usageLimitsEnabled: true, promptDrafts: {}, promptEditorOpen: false });
  useToastStore.getState().clearAll();
  clearTerminalActivity('source');
  prepare.mockReset();
  prepare.mockResolvedValue(delivered);
  addSession('source');
});

afterEach(() => {
  disarmAllAutoHandoffs();
  useToastStore.getState().clearAll();
  vi.useRealTimers();
});

describe('one-time automatic handoff', () => {
  it.each([['claude', 'codex'], ['codex', 'claude']] as const)('prepares %s to %s once without arming the receiver', async (source, target) => {
    addSession('source', source);
    arm(target);
    refuse();
    await runAutoHandoffs();
    await runAutoHandoffs();
    expect(prepare).toHaveBeenCalledExactlyOnceWith('source', target, expect.any(Function), undefined, defaultTask, [], expect.any(String));
    expect(useAutoHandoffStore.getState().armed).toEqual({});
    expect(useToastStore.getState().toasts.some((t) => t.type === 'success')).toBe(true);
  });

  it('allows opt-in before the first reading or frontend provider binding', async () => {
    addSession('source', 'claude', '/repo', false);
    arm();
    refuse();
    await runAutoHandoffs();
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('does not arm disabled, stopped, same-agent, relative-path or shell sessions', () => {
    expect(useAutoHandoffStore.getState().arm('source', 'claude')).toBe(false);
    useAppStore.setState({ usageLimitsEnabled: false });
    expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(false);
    useAppStore.setState({ usageLimitsEnabled: true });
    addSession('source', 'claude', 'relative');
    expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(false);
    addSession('source');
    useTerminalStore.setState((s) => ({ terminals: new Map(s.terminals).set('source', { ...s.terminals.get('source')!, isShellTerminal: true }) }));
    expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(false);
    addSession('source');
    const stopped = useTerminalStore.getState().terminals.get('source')!;
    useTerminalStore.setState({ terminals: new Map([['source', { ...stopped, config: { ...stopped.config, status: 'Stopped' } }]]) });
    expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(false);
  });

  it('does not infer a provider refusal from a full quota or display hit', async () => {
    arm();
    const hit = { at: Date.now(), resets_at: NOW / 1000 + 3600, window_minutes: 300 };
    reading('source', { hit, windows: [{ used_percent: 100, window_minutes: 300, resets_at: hit.resets_at }] });
    await runAutoHandoffs();
    expect(prepare).not.toHaveBeenCalled();
  });

  it.each(['pre-arm', 'same-time', 'stale', 'future', 'invalid', 'retained'] as const)('ignores %s refusals', async (kind) => {
    if (kind === 'retained') refuse('source', NOW + 2000);
    arm();
    const at = kind === 'pre-arm' ? NOW - 1 : kind === 'same-time' ? NOW : kind === 'future' ? NOW + 2000
      : kind === 'invalid' ? Number.NaN : NOW + 1000;
    if (kind !== 'retained') refuse('source', at);
    if (kind === 'stale') vi.setSystemTime(NOW + 1001 + AUTO_HANDOFF_FRESH_MS);
    await runAutoHandoffs();
    expect(prepare).not.toHaveBeenCalled();
  });

  it.each(['missing', 'cwd', 'session'] as const)('rejects %s native binding', async (kind) => {
    arm();
    refuse();
    const current = useUsageLimitStore.getState().byId.source;
    reading('source', { ...current, binding: kind === 'missing' ? null : { session_id: kind === 'session' ? 'another' : 'provider-source', cwd: kind === 'cwd' ? '/other' : '/repo' } });
    await runAutoHandoffs();
    expect(prepare).not.toHaveBeenCalled();
  });

  it('ignores a refusal lifted by newer account quota from the same provider', async () => {
    arm();
    refuse();
    addSession('peer');
    reading('peer', { at: Date.now() + 1, windows: [{ used_percent: 1, window_minutes: 300, resets_at: NOW / 1000 + 3600 }] });
    await runAutoHandoffs();
    expect(prepare).not.toHaveBeenCalled();
  });

  it.each(['target limit', 'busy', 'scheduled', 'active resume'] as const)('cancels once for %s conflicts', async (kind) => {
    arm();
    refuse();
    if (kind === 'active resume') markResumeInFlight('resume', true);
    else if (kind === 'scheduled') useUsageLimitStore.getState().schedule('source', { resetsAt: NOW / 1000 + 3600, submittedAt: undefined });
    else {
      addSession('target', 'codex');
      if (kind === 'busy') useTerminalStore.setState({ terminalStates: new Map([['target', 'busy']]) });
      else reading('target', { windows: [{ used_percent: 100, window_minutes: 300, resets_at: NOW / 1000 + 3600 }] });
    }
    await runAutoHandoffs();
    expect(prepare).not.toHaveBeenCalled();
    expect(useAutoHandoffStore.getState().armed).toEqual({});
    markResumeInFlight('resume', false);
  });

  it('disarms immediately on close, source transfer, or disabled setting', () => {
    arm();
    useTerminalStore.setState({ terminals: new Map() });
    expect(useAutoHandoffStore.getState().armed).toEqual({});
    addSession('source');
    expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(true);
    addSession('source', 'claude', '/other');
    expect(useAutoHandoffStore.getState().armed).toEqual({});
    expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(true);
    useAppStore.setState({ usageLimitsEnabled: false });
    expect(useAutoHandoffStore.getState().armed).toEqual({});
  });

  it('does not run after a later prompt submission', async () => {
    arm();
    refuse();
    vi.setSystemTime(NOW + 2000);
    markTerminalSubmission('source');
    await runAutoHandoffs();
    expect(prepare).not.toHaveBeenCalled();
    expect(useAutoHandoffStore.getState().armed).toEqual({});
  });

  it('allows an armed next request that is subsequently refused', async () => {
    arm();
    markTerminalSubmission('source');
    vi.setSystemTime(NOW + 2000);
    refuse();
    await runAutoHandoffs();
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('claims before await, exposes cancellation mid-flight, and never retries failure', async () => {
    arm();
    refuse();
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    let valid!: () => boolean;
    prepare.mockImplementation(async (_id, _target, stillValid) => {
      valid = stillValid;
      await waiting;
      if (!stillValid()) throw new Error('Cancelled');
      return delivered;
    });
    const first = runAutoHandoffs();
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    expect(autoHandoffInFlight()).toBe(true);
    expect(valid()).toBe(true);
    await runAutoHandoffs();
    useAutoHandoffStore.getState().disarm('source');
    expect(valid()).toBe(false);
    release();
    await first;
    await runAutoHandoffs();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(autoHandoffInFlight()).toBe(false);
    expect(useToastStore.getState().toasts.some((t) => t.type === 'success')).toBe(false);
  });

  it('disarms a failed automatic preparation and reports it', async () => {
    arm();
    refuse();
    prepare.mockRejectedValue(new Error('Synthetic failure'));
    await runAutoHandoffs();
    await runAutoHandoffs();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(useAutoHandoffStore.getState().armed).toEqual({});
    expect(useToastStore.getState().toasts.some((t) => /not completed/.test(t.title))).toBe(true);
  });

  it('invalidates a claimed flow when another request is submitted', async () => {
    arm();
    refuse();
    let release!: () => void;
    let valid!: () => boolean;
    prepare.mockImplementation(async (_source, _target, stillValid) => {
      valid = stillValid;
      await new Promise<void>((resolve) => { release = resolve; });
      if (!stillValid()) throw new Error('Cancelled before dispatch');
      return delivered;
    });
    const running = runAutoHandoffs();
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    expect(valid()).toBe(true);
    vi.setSystemTime(NOW + 2000);
    markTerminalSubmission('source');
    expect(valid()).toBe(false);
    release();
    await running;
    expect(useAutoHandoffStore.getState().armed).toEqual({});
    expect(useToastStore.getState().toasts.some((t) => t.type === 'success')).toBe(false);
  });

  it('rejects parallel arms in one folder and serializes independent folders', async () => {
    arm();
    addSession('same');
    expect(useAutoHandoffStore.getState().arm('same', 'codex')).toBe(false);
    addSession('other', 'claude', '/other');
    expect(useAutoHandoffStore.getState().arm('other', 'codex')).toBe(true);
    vi.setSystemTime(NOW + 2000);
    refuse();
    refuse('other');
    let release!: () => void;
    prepare.mockImplementationOnce(() => new Promise<AutoHandoffResult>((resolve) => { release = () => resolve(delivered); }));
    const first = runAutoHandoffs();
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    await runAutoHandoffs();
    expect(prepare).toHaveBeenCalledTimes(1);
    release();
    await first;
    await runAutoHandoffs();
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it('rechecks the poll lifecycle callback before importing or preparing', async () => {
    arm();
    refuse();
    await runAutoHandoffs(() => false);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('carries only the explicitly chosen verification command through dispatch', async () => {
    expect(useAutoHandoffStore.getState().arm('source', 'codex', 'node --test')).toBe(true);
    expect(useAutoHandoffStore.getState().armed.source.verifyCommand).toBe('node --test');
    vi.setSystemTime(NOW + 1000);
    refuse();
    await runAutoHandoffs();
    expect(prepare).toHaveBeenCalledExactlyOnceWith('source', 'codex', expect.any(Function), 'node --test', defaultTask, [], expect.any(String));
  });

  it.each(['staged', 'uncertain'] as const)('reports %s without claiming delivery or retrying', async delivery => {
    arm();
    refuse();
    prepare.mockResolvedValue({ receiverId: 'receiver', delivery });
    await runAutoHandoffs();
    await runAutoHandoffs();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toasts.some(t => t.type === 'success')).toBe(false);
    expect(useToastStore.getState().toasts.some(t => delivery === 'staged' ? /manual send/.test(t.title) : /could not be confirmed/.test(t.title))).toBe(true);
    if (delivery === 'uncertain') {
      const notice = useToastStore.getState().toasts.find(t => /could not be confirmed/.test(t.title));
      expect(notice?.message).toContain('Check the receiving Codex session before resending anything');
      expect(notice?.message).toContain('Automatic retry is off');
      expect(useToastStore.getState().toasts.some(t => /not completed/.test(t.title))).toBe(false);
    }
  });

  it('does not report failure when state changes after native confirmed delivery', async () => {
    arm();
    refuse();
    prepare.mockImplementation(async () => {
      useAutoHandoffStore.getState().disarm('source');
      useTerminalStore.setState({ terminals: new Map() });
      return delivered;
    });
    await runAutoHandoffs();
    expect(useToastStore.getState().toasts.some(t => t.title === 'Automatic handoff sent')).toBe(true);
    expect(useToastStore.getState().toasts.some(t => /not completed/.test(t.title))).toBe(false);
  });


  it('prefills the full saved task title before a clipped or older provider goal, preserving exact text', () => {
    const source = useTerminalStore.getState().terminals.get('source')!;
    const title = '  Repair login and preserve cookie flags.\nKeep existing callbacks unchanged.  ';
    useTerminalStore.setState({ terminals: new Map([['source', { ...source, config: { ...source.config,
      task: { title, repoPath: '/repo', worktreePath: '/repo', baseBranch: 'main', branch: 'login' },
    }, sessionContext: { ...source.sessionContext!, goal: 'Prior first message'.repeat(10) + '…' } }]]) });
    expect(initialContinuationTask('source')).toBe(title);
    expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(true);
    expect(useAutoHandoffStore.getState().armed.source.continuationTask).toBe(title);
  });

  it('uses a complete long goal without shortening or rewriting it', () => {
    const source = useTerminalStore.getState().terminals.get('source')!;
    const goal = '  Fix login. '.repeat(25) + 'Preserve all current acceptance criteria.  ';
    useTerminalStore.setState({ terminals: new Map([['source', { ...source, sessionContext: { ...source.sessionContext!, goal } }]]) });
    expect(initialContinuationTask('source')).toBe(goal);
    expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(true);
    expect(useAutoHandoffStore.getState().armed.source.continuationTask).toBe(goal);
  });

  it.each(['', 'Old request'.repeat(12) + '…', 'Old request'.repeat(12) + '...  '])('requires an explicit complete task when available context is unknown or clipped: %j', goal => {
    const source = useTerminalStore.getState().terminals.get('source')!;
    useTerminalStore.setState({ terminals: new Map([['source', { ...source, sessionContext: { ...source.sessionContext!, goal } }]]) });
    expect(initialContinuationTask('source')).toBe('');
    expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(false);
    expect(useAutoHandoffStore.getState().armed).toEqual({});
    expect(useAutoHandoffStore.getState().arm('source', 'codex', undefined, 'Finish the later user request completely.')).toBe(true);
  });

  it('pins a later explicit request while the old preview changes before the refusal', async () => {
    const laterRequest = '  Fix logout instead.\nKeep login behavior and existing tests unchanged.  ';
    expect(useAutoHandoffStore.getState().arm('source', 'codex', 'node --test', laterRequest)).toBe(true);
    const source = useTerminalStore.getState().terminals.get('source')!;
    useTerminalStore.setState({ terminals: new Map([['source', { ...source,
      sessionContext: { ...source.sessionContext!, goal: 'Older provider first-message preview…' },
    }]]) });
    vi.setSystemTime(NOW + 1000);
    refuse();
    await runAutoHandoffs();
    expect(prepare).toHaveBeenCalledExactlyOnceWith('source', 'codex', expect.any(Function), 'node --test', laterRequest, [], expect.any(String));
  });

  it.each([
    ['blank', '  '], ['clipped Unicode', 'Continue the task…'], ['clipped ASCII', 'Continue the task...\n'],
    ['placeholder', '[Describe the task and acceptance criteria.]'], ['placeholder label', 'TODO'],
    ['oversized', 'x'.repeat(6001)], ['control', 'Fix login' + String.fromCharCode(0) + 'now'],
    ['secret', 'sk-' + 'x'.repeat(32)],
  ])('rejects an invalid %s continuation task without arming', (_label, task) => {
    expect(validateContinuationTask(task)).not.toBe('');
    expect(useAutoHandoffStore.getState().arm('source', 'codex', undefined, task)).toBe(false);
  });

  it('accepts interior spread syntax and preserves exact complete code task text', () => {
    const task = '  Use const list = [...items] and retain the existing order.\nVerify with node --test.  ';
    expect(validateContinuationTask(task)).toBe('');
    expect(useAutoHandoffStore.getState().arm('source', 'codex', undefined, task)).toBe(true);
    expect(useAutoHandoffStore.getState().armed.source.continuationTask).toBe(task);
  });

});

describe('durable automatic handoff consent', () => {
  it('saves the exact task and opt-in check synchronously before arming, then removes on explicit cancellation', () => {
    const task = '  Fix the later request.\nPreserve every criterion.  ';
    expect(useAutoHandoffStore.getState().arm('source', 'codex', 'node --test', task)).toBe(true);
    expect(readRecovery().records).toEqual([expect.objectContaining({ task, directory: '/repo', from: 'claude', to: 'codex', check: 'node --test', stage: 'prepared' })]);
    useAutoHandoffStore.getState().disarm('source');
    expect(readRecovery().records).toEqual([]);
  });

  it('refuses to arm and explains when the checkpoint cannot be written', () => {
    const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage unavailable'); });
    expect(useAutoHandoffStore.getState().arm('source', 'codex')).toBe(false);
    expect(useAutoHandoffStore.getState().armed).toEqual({});
    expect(useAutoHandoffStore.getState().armError).toContain('Could not save the local recovery task');
    storage.mockRestore();
    expect(readRecovery().records).toEqual([]);
  });

  it.each(['staged', 'uncertain'] as const)('keeps the checkpoint after %s, including normal cleanup', async delivery => {
    arm();
    const recoveryId = useAutoHandoffStore.getState().armed.source.recoveryId;
    refuse();
    prepare.mockResolvedValue({ receiverId: 'receiver', delivery });
    await runAutoHandoffs();
    disarmAllAutoHandoffs();
    expect(useAutoHandoffStore.getState().armed).toEqual({});
    expect(readRecovery().records.map(record => record.id)).toEqual([recoveryId]);
  });

  it('retains uncertain recovery even if its notification fails', async () => {
    arm();
    refuse();
    prepare.mockResolvedValue({ delivery: 'uncertain' });
    const notice = vi.spyOn(toast, 'info').mockImplementation(() => { throw new Error('Notification unavailable'); });
    await runAutoHandoffs();
    expect(readRecovery().records).toHaveLength(1);
    expect(useAutoHandoffStore.getState().armed).toEqual({});
    notice.mockRestore();
  });

  it('removes the checkpoint after confirmed delivery or a known pre-dispatch failure', async () => {
    arm();
    refuse();
    await runAutoHandoffs();
    expect(readRecovery().records).toEqual([]);
    vi.setSystemTime(NOW + 2000);
    arm();
    vi.setSystemTime(NOW + 3000);
    refuse();
    prepare.mockRejectedValue(new Error('Cancelled before dispatch'));
    await runAutoHandoffs();
    expect(readRecovery().records).toEqual([]);
  });
});
