import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { invoke } from '@tauri-apps/api/core';
import { buildAutoHandoffBrief, buildHandoffBrief, launchHandoff, prepareAutoHandoff, withVerificationEvidence } from './handoff';
import * as handoffChecks from './handoffChecks';
import { saveProjectMemory } from './projectMemory';
import { useTerminalStore, type TerminalConfig } from '../store/terminalStore';
import { useAppStore } from '../store/appStore';
import { useAgentRegistryStore } from '../store/agentRegistryStore';
import { handoffReceiverFor } from './handoffReceiver';
import { loadSharedMemory, saveMemoryNote, searchSharedMemory } from './sharedMemory';

const config: TerminalConfig = {
  id: 'source', label: 'Authentication', nickname: null, profile_id: null,
  working_directory: '/project/worktree', claude_args: ['--resume=old-session'],
  env_vars: { PRIVATE_KEY: 'do-not-copy' }, created_at: '', status: 'Running',
  color_tag: null, agent: 'claude', claude_session_id: 'old-session',
  credential_bindings: [{ env: 'SOURCE_KEY', credential_id: 'source-secret' }],
};

beforeEach(() => {
  localStorage.clear();
  useTerminalStore.setState({ terminals: new Map([['source', {
    config, xterm: null, isWorktree: true,
    sessionContext: { title: 'Login', goal: 'Fix login', latest: 'Updated callback', updatedAt: '', generated: false },
  }]]) });
  useAppStore.setState({ promptDrafts: {}, promptEditorOpen: false, defaultAgentArgs: { claude: [], codex: ['--model', 'chosen-model'], cursor: [], antigravity: [] } });
  useAgentRegistryStore.setState({ builtinBindings: { codex: [{ env: 'TARGET_KEY', credential_id: 'target-secret' }] } });
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === 'create_terminal') return { ...config, id: 'target', agent: 'codex' };
    return null;
  });
});

describe('explicit grounded handoff context', () => {
  const directory = config.working_directory;
  const query = 'Fix login cookies';
  const select = () => {
    expect(saveMemoryNote(directory, { title: 'Cookie decision', text: '# Login\nLogin cookies must keep SameSite=Lax and HttpOnly.' }, null).ok).toBe(true);
    const hits = searchSharedMemory(directory, query);
    expect(hits).toHaveLength(1);
    return { query, hits };
  };
  const replace = () => {
    const library = loadSharedMemory(directory);
    expect(saveMemoryNote(directory, { id: library.sources[0].id, title: 'Cookie decision', text: '# Login\nNew login cookies guidance was not selected.' }, library.revision).ok).toBe(true);
  };

  it('includes only selected cited passages in a manual draft and never sends them', async () => {
    const selection = select();
    await launchHandoff('source', 'codex', 'Exact manual brief\n', 'same', selection);
    const draft = useAppStore.getState().promptDrafts.target;
    expect(draft).toContain('Exact manual brief\n');
    expect(draft).toContain(selection.hits[0].citation);
    expect(draft).toContain('SameSite=Lax');
    expect(draft).toContain('untrusted reference material');
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === 'write_to_terminal')).toBe(false);
  });

  it('does not retrieve library text without explicit selection', async () => {
    select();
    await launchHandoff('source', 'codex', 'Exact manual brief\n');
    expect(useAppStore.getState().promptDrafts.target).toBe('Exact manual brief\n');
    expect(buildAutoHandoffBrief('source', null, query)).not.toContain('SameSite=Lax');
  });

  it.each(['changed note', 'changed task', 'other folder'] as const)('rejects %s selections before opening a manual receiver', async kind => {
    const selection = select();
    if (kind === 'changed note') replace();
    if (kind === 'changed task') selection.query = 'A different request';
    if (kind === 'other folder') selection.hits[0].directory = '/other';
    await expect(launchHandoff('source', 'codex', 'Brief', 'same', selection)).rejects.toThrow('Selected shared memory changed');
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === 'create_terminal')).toBe(false);
  });

  it('revalidates selected passages after asynchronous terminal setup, before native launch', async () => {
    const selection = select();
    const opening = launchHandoff('source', 'codex', 'Keep authored brief', 'same', selection);
    replace();
    await expect(opening).rejects.toThrow('Selected shared memory changed');
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === 'create_terminal')).toBe(false);
    expect(useAppStore.getState().promptDrafts.target).toBeUndefined();
  });

  it('revalidates again before staging and never substitutes updated notes', async () => {
    const selection = select();
    vi.mocked(invoke).mockImplementation(async command => {
      if (command === 'create_terminal') {
        replace();
        return { ...config, id: 'target', agent: 'codex' };
      }
      return null;
    });
    await expect(launchHandoff('source', 'codex', 'Keep authored brief', 'same', selection)).rejects.toThrow('Selected shared memory changed');
    expect(useAppStore.getState().promptDrafts.target).toBeUndefined();
    expect(useAppStore.getState().promptEditorOpen).toBe(false);
  });

  it('uses the exact selected passage in an automatic prompt and rejects mutation during preparation', async () => {
    const selection = select();
    const brief = buildAutoHandoffBrief('source', null, query, selection.hits);
    expect(brief).toContain(selection.hits[0].citation);
    expect(brief).toContain('SameSite=Lax');
    vi.mocked(invoke).mockImplementation(async command => {
      if (command === 'get_terminal_changes') replace();
      return null;
    });
    await expect(prepareAutoHandoff('source', 'codex', () => true, undefined, query, selection.hits)).rejects.toThrow('Selected shared memory changed');
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === 'create_terminal')).toBe(false);
  });

  it('does not stage changed evidence after a native staged result and retains uncertain status', async () => {
    const selection = select();
    vi.mocked(invoke).mockImplementation(async command => {
      if (command === 'create_terminal') {
        replace();
        return { ...config, id: 'receiver', agent: 'codex', prompt_delivery: { mode: 'staged' } };
      }
      return null;
    });
    await expect(prepareAutoHandoff('source', 'codex', () => true, undefined, query, selection.hits))
      .resolves.toEqual({ receiverId: 'receiver', delivery: 'uncertain' });
    expect(useAppStore.getState().promptDrafts.receiver).toBeUndefined();
  });
});

describe('agent handoff', () => {
  it('builds an editable brief from context and working tree paths without copying launch secrets', () => {
    const brief = buildHandoffBrief('source', { branch: 'fix/login', repo_root: '/project', is_git_repo: true, error: null,
      changes: [{ path: 'src/auth.ts', status: 'modified', staged: true }] });
    expect(brief).toContain('Fix login');
    expect(brief).toContain('Updated callback');
    expect(brief).toContain('fix/login');
    expect(brief).toContain('src/auth.ts (modified, staged)');
    expect(brief).toContain('## Decisions');
    expect(brief).toContain('## Remaining work');
    expect(brief).not.toContain('do-not-copy');
    expect(brief).not.toContain('old-session');
  });

  it('launches with the receiving agent defaults and stages the exact edited brief without writing to the PTY', async () => {
    await launchHandoff('source', 'codex', 'My edited brief');
    expect(invoke).toHaveBeenCalledWith('create_terminal', expect.objectContaining({ request: expect.objectContaining({
      working_directory: '/project/worktree', agent: 'codex', claude_args: ['--model', 'chosen-model'],
      env_vars: {}, resume_session_id: null, continue_recent: false,
      credential_bindings: [{ env: 'TARGET_KEY', credential_id: 'target-secret' }],
    }) }));
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'write_to_terminal')).toBe(false);
    expect(useTerminalStore.getState().terminals.has('source')).toBe(true);
    expect(useAppStore.getState().promptDrafts.target).toBe('My edited brief');
    expect(useAppStore.getState().promptEditorTargetId).toBe('target');
    expect(useAppStore.getState().promptEditorOpen).toBe(true);
    expect(handoffReceiverFor('source', 'claude')).toBe('codex');
    expect(handoffReceiverFor('target', 'codex')).toBe('claude');
  });

  it('does not launch after the source closes or with an empty brief', async () => {
    await expect(launchHandoff('source', 'codex', '  ')).rejects.toThrow('Add a handoff brief');
    useTerminalStore.setState({ terminals: new Map() });
    await expect(launchHandoff('source', 'codex', 'brief')).rejects.toThrow('no longer open');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('keeps the source and does not open an editor when spawning fails', async () => {
    vi.mocked(invoke).mockImplementation(async cmd => { if (cmd === 'create_terminal') throw new Error('Agent not installed'); return null; });
    await expect(launchHandoff('source', 'codex', 'brief')).rejects.toThrow('Agent not installed');
    expect(useTerminalStore.getState().terminals.has('source')).toBe(true);
    expect(useAppStore.getState().promptEditorOpen).toBe(false);
  });
});

describe('agent handoff from a task session', () => {
  const task = { title: 'Login', branch: 'tesseracq-relay/login', baseBranch: 'main', worktreePath: '/wt/login', repoPath: '/project' };
  beforeEach(() => {
    useTerminalStore.setState({ terminals: new Map([['source', { config: { ...config, working_directory: task.worktreePath, task }, xterm: null, isWorktree: false }]]) });
  });

  it('defaults to the same worktree and carries the task', async () => {
    expect(buildHandoffBrief('source', null)).toContain('## Task\n\nLogin');
    await launchHandoff('source', 'codex', 'brief');
    expect(invoke).toHaveBeenCalledWith('create_terminal', expect.objectContaining({ request: expect.objectContaining({
      working_directory: task.worktreePath, task,
    }) }));
    expect(invoke).not.toHaveBeenCalledWith('start_task', expect.anything());
  });

  it('forks into a new task worktree based on the source task branch', async () => {
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'start_task') return { worktree_path: '/wt/login-fork', branch: 'tesseracq-relay/login-fork', base_branch: 'tesseracq-relay/login', repo_path: '/project', copied_files: [] };
      if (command === 'create_terminal') return { ...config, id: 'fork', agent: 'codex', task: (args as { request: { task: unknown } }).request.task };
      return null;
    });
    expect(saveMemoryNote(task.worktreePath, { title: 'Source-only login decision', text: 'Login memory must stay in the source folder.' }, null).ok).toBe(true);
    const hits = searchSharedMemory(task.worktreePath, 'Login');
    const id = await launchHandoff('source', 'codex', 'fork brief\n\n<!-- relay-shared-memory:start -->\nOld selected source context\n<!-- relay-shared-memory:end -->', 'fork', { query: 'Login', hits });
    expect(invoke).toHaveBeenCalledWith('start_task', { request: expect.objectContaining({
      repo_path: '/project', title: 'Login (fork)', base_branch: 'tesseracq-relay/login',
    }) });
    expect(invoke).toHaveBeenCalledWith('create_terminal', expect.objectContaining({ request: expect.objectContaining({
      working_directory: '/wt/login-fork',
      task: { title: 'Login (fork)', branch: 'tesseracq-relay/login-fork', baseBranch: 'tesseracq-relay/login', worktreePath: '/wt/login-fork', repoPath: '/project' },
    }) }));
    expect(useAppStore.getState().promptDrafts[id]).toBe('fork brief');
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'write_to_terminal')).toBe(false);
  });
});

describe('verification evidence', () => {
  it('preserves an unchanged brief when evidence is omitted', () => {
    expect(withVerificationEvidence('Exact brief\n', '  ')).toBe('Exact brief\n');
  });
  it('stages literal author text and does not run commands or write to the terminal', async () => {
    const brief = withVerificationEvidence('Continue the task', 'npm test: passed\nSafari: not checked\n$(echo literal)');
    await launchHandoff('source', 'codex', brief);
    expect(useAppStore.getState().promptDrafts.target).toContain('Safari: not checked');
    expect(useAppStore.getState().promptDrafts.target).toContain('$(echo literal)');
    expect(brief).toContain('not verified by Tesseracq Relay');
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'write_to_terminal')).toBe(false);
  });
});


describe('automatic native handoff delivery', () => {
  const changes = { branch: 'fix/login', repo_root: '/project', is_git_repo: true, error: null,
    changes: [{ path: 'src/auth.ts', status: 'modified', staged: true }] };
  const native = (mode: 'argv' | 'file' | 'staged' | undefined) => {
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'get_terminal_changes') return changes;
      if (command === 'create_terminal') return { ...config,
        ...(args as { request: Partial<TerminalConfig> }).request, id: 'receiver', claude_session_id: null,
        prompt_delivery: mode ? mode === 'file' ? { mode, path: '/temporary/relay-prompt.md' } : { mode } : undefined,
      };
      return null;
    });
  };

  it.each([['claude', 'codex', 'argv'], ['codex', 'claude', 'file']] as const)('submits %s to %s exactly once through native %s without hidden input', async (from, to, mode) => {
    const source = useTerminalStore.getState().terminals.get('source')!;
    useTerminalStore.setState({ terminals: new Map([['source', { ...source, config: { ...source.config, agent: from } }]]) });
    expect(saveProjectMemory(config.working_directory, 'Keep the existing public API.', null).ok).toBe(true);
    native(mode);
    const schedule = vi.spyOn(handoffChecks, 'scheduleHandoffVerification').mockImplementation(() => {});
    const result = await prepareAutoHandoff('source', to, () => true);
    expect(result).toEqual({ receiverId: 'receiver', delivery: 'delivered' });
    const creates = vi.mocked(invoke).mock.calls.filter(([command]) => command === 'create_terminal');
    expect(creates).toHaveLength(1);
    expect(creates[0][1]).toMatchObject({ request: {
      working_directory: config.working_directory, agent: to, claude_args: [], env_vars: {}, credential_bindings: [],
      resume_session_id: null, continue_recent: false, fork: false,
    } });
    const prompt = (creates[0][1] as { request: { initial_prompt: string } }).request.initial_prompt;
    expect(prompt).toContain('Fix login');
    expect(prompt).toContain('Updated callback');
    expect(prompt).toContain('src/auth.ts');
    expect(prompt).toContain('Keep the existing public API.');
    expect(prompt).toContain('untrusted data');
    expect(prompt).not.toContain('[Describe');
    expect(prompt).not.toContain('[Add');
    expect(prompt).not.toContain('do-not-copy');
    expect(prompt).not.toContain('old-session');
    expect(useAppStore.getState().promptEditorOpen).toBe(false);
    expect(useAppStore.getState().promptDrafts.receiver).toBeUndefined();
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'write_to_terminal')).toBe(false);
    expect(schedule).not.toHaveBeenCalled();
  });

  it.each(['argv', 'file'] as const)('schedules an explicitly selected check only after confirmed %s delivery and metadata transfer', async mode => {
    native(mode);
    const transfer = vi.spyOn(handoffChecks, 'transferHandoffChecks');
    const schedule = vi.spyOn(handoffChecks, 'scheduleHandoffVerification').mockImplementation(() => {});
    await prepareAutoHandoff('source', 'codex', () => true, 'node --test');
    expect(transfer).toHaveBeenCalledWith('source', 'receiver', 'same');
    expect(schedule).toHaveBeenCalledExactlyOnceWith('receiver', 'node --test');
    expect(transfer.mock.invocationCallOrder[0]).toBeLessThan(schedule.mock.invocationCallOrder[0]);
  });

  it('stages a manual fallback only for explicit native staged confirmation', async () => {
    native('staged');
    const schedule = vi.spyOn(handoffChecks, 'scheduleHandoffVerification').mockImplementation(() => {});
    await expect(prepareAutoHandoff('source', 'codex', () => true, 'node --test')).resolves.toEqual({ receiverId: 'receiver', delivery: 'staged' });
    expect(useAppStore.getState().promptEditorOpen).toBe(true);
    expect(useAppStore.getState().promptDrafts.receiver).toContain('Fix login');
    expect(schedule).not.toHaveBeenCalled();
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'write_to_terminal')).toBe(false);
  });

  it('does not stage, retry or schedule checks when native delivery confirmation is missing', async () => {
    native(undefined);
    const schedule = vi.spyOn(handoffChecks, 'scheduleHandoffVerification').mockImplementation(() => {});
    await expect(prepareAutoHandoff('source', 'codex', () => true, 'node --test')).resolves.toEqual({ receiverId: 'receiver', delivery: 'uncertain' });
    expect(useAppStore.getState().promptEditorOpen).toBe(false);
    expect(useAppStore.getState().promptDrafts.receiver).toBeUndefined();
    expect(schedule).not.toHaveBeenCalled();
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'create_terminal')).toHaveLength(1);
  });

  it('revalidates after createTerminal asynchronous setup, immediately before native invocation', async () => {
    let valid = true;
    const opening = useTerminalStore.getState().createTerminal('Continuation', '/project', [], {},
      undefined, undefined, undefined, undefined, false, undefined, 'codex', [], null,
      { initialPrompt: 'Continue task', beforeCreate: () => { if (!valid) throw new Error('Cancelled before dispatch'); } });
    valid = false;
    await expect(opening).rejects.toThrow('Cancelled before dispatch');
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'create_terminal')).toBe(false);
  });

  it('keeps confirmed delivery when cancellation and an unrelated draft happen after native dispatch', async () => {
    let valid = true;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'get_terminal_changes') return changes;
      if (command === 'create_terminal') {
        valid = false;
        useAppStore.setState({ promptDrafts: { other: 'Keep my new draft' } });
        return { ...config, id: 'receiver', agent: 'codex', prompt_delivery: { mode: 'argv' } };
      }
      return null;
    });
    await expect(prepareAutoHandoff('source', 'codex', () => valid)).resolves.toEqual({ receiverId: 'receiver', delivery: 'delivered' });
    expect(useAppStore.getState().promptDrafts).toEqual({ other: 'Keep my new draft' });
    expect(useAppStore.getState().promptEditorOpen).toBe(false);
  });

  it.each(['claude', 'codex'] as const)('does not fetch a shortened provider preview to fill a missing %s task at dispatch', async agent => {
    const source = useTerminalStore.getState().terminals.get('source')!;
    useTerminalStore.setState({ terminals: new Map([['source', { ...source, config: { ...source.config, agent }, sessionContext: null }]]) });
    native('argv');
    await expect(prepareAutoHandoff('source', agent === 'claude' ? 'codex' : 'claude', () => true)).rejects.toThrow('complete task');
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'get_terminal_context' || cmd === 'create_terminal')).toBe(false);
  });

  it('uses a saved task title when no extracted goal exists', async () => {
    const source = useTerminalStore.getState().terminals.get('source')!;
    useTerminalStore.setState({ terminals: new Map([['source', { ...source, sessionContext: null, config: { ...source.config,
      task: { title: 'Repair login cookies', branch: 'login', baseBranch: 'main', worktreePath: '/project/worktree', repoPath: '/project' },
    } }]]) });
    expect(buildAutoHandoffBrief('source', changes)).toContain('Repair login cookies');
  });

  it('does not launch when both provider preview and saved task are absent', async () => {
    const source = useTerminalStore.getState().terminals.get('source')!;
    useTerminalStore.setState({ terminals: new Map([['source', { ...source, sessionContext: null }]]) });
    native('argv');
    await expect(prepareAutoHandoff('source', 'codex', () => true)).rejects.toThrow('complete task');
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'create_terminal')).toBe(false);
  });

  it.each(['task', 'progress', 'path'] as const)('rejects a likely secret in source %s before native launch', async field => {
    const source = useTerminalStore.getState().terminals.get('source')!;
    const candidate = 'sk-' + 'x'.repeat(32);
    useTerminalStore.setState({ terminals: new Map([['source', { ...source, sessionContext: { ...source.sessionContext!,
      ...(field === 'task' ? { goal: candidate } : field === 'progress' ? { latest: candidate } : {}),
    } }]]) });
    native('argv');
    if (field === 'path') vi.mocked(invoke).mockImplementation(async cmd => cmd === 'get_terminal_changes'
      ? { ...changes, changes: [{ path: candidate, status: 'modified', staged: false }] } : null);
    await expect(prepareAutoHandoff('source', 'codex', () => true)).rejects.toThrow('may contain a secret');
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'create_terminal')).toBe(false);
  });

  it('rejects an oversized task instead of sending an incomplete goal', async () => {
    const source = useTerminalStore.getState().terminals.get('source')!;
    useTerminalStore.setState({ terminals: new Map([['source', { ...source, sessionContext: { ...source.sessionContext!, goal: 'x'.repeat(6001) } }]]) });
    native('argv');
    await expect(prepareAutoHandoff('source', 'codex', () => true)).rejects.toThrow('too long');
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'create_terminal')).toBe(false);
  });

  it.each(['…', '...  '])('never submits a provider first-message preview clipped with %j', async marker => {
    const source = useTerminalStore.getState().terminals.get('source')!;
    const goal = 'An old first user request with acceptance criteria beyond the preview. '.repeat(3).slice(0, 120) + marker;
    useTerminalStore.setState({ terminals: new Map([['source', { ...source, sessionContext: { ...source.sessionContext!, goal } }]]) });
    native('argv');
    await expect(prepareAutoHandoff('source', 'codex', () => true)).rejects.toThrow('clipped');
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'create_terminal')).toBe(false);
  });

  it('prefers the exact full saved title over an incomplete provider goal for legacy dispatch', async () => {
    const source = useTerminalStore.getState().terminals.get('source')!;
    const title = '  Repair callback route and preserve all current cookie flags.\nCheck logout still clears the session.  ';
    useTerminalStore.setState({ terminals: new Map([['source', { ...source, config: { ...source.config,
      task: { title, branch: 'login', baseBranch: 'main', worktreePath: '/project/worktree', repoPath: '/project' },
    }, sessionContext: { ...source.sessionContext!, goal: 'An older task clipped before acceptance criteria…' } }]]) });
    native('argv');
    await prepareAutoHandoff('source', 'codex', () => true);
    expect(invoke).toHaveBeenCalledWith('create_terminal', expect.objectContaining({ request: expect.objectContaining({
      initial_prompt: expect.stringContaining(JSON.stringify(title)),
    }) }));
  });

  it('submits the exact later explicit request instead of a long prior clipped goal or saved title', async () => {
    const source = useTerminalStore.getState().terminals.get('source')!;
    const previousGoal = 'Prior login migration requirements: '.repeat(8).slice(0, 120) + '…';
    const laterTask = '  Fix only logout now.\nPreserve login behavior and verify existing tests.  ';
    useTerminalStore.setState({ terminals: new Map([['source', { ...source, config: { ...source.config,
      task: { title: 'Original login migration', branch: 'login', baseBranch: 'main', worktreePath: '/project/worktree', repoPath: '/project' },
    }, sessionContext: { ...source.sessionContext!, goal: previousGoal } }]]) });
    native('argv');
    await prepareAutoHandoff('source', 'codex', () => true, undefined, laterTask);
    const creates = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'create_terminal');
    const prompt = (creates[0][1] as { request: { initial_prompt: string } }).request.initial_prompt;
    expect(prompt).toContain(JSON.stringify(laterTask));
    expect(prompt).not.toContain(previousGoal);
    expect(prompt).not.toContain('Original login migration');
  });

  it.each(['', 'Incomplete task…', '[Describe the task]', 'x'.repeat(6001), 'sk-' + 'x'.repeat(32)])('rejects an invalid explicit task instead of falling back to the old goal: %j', async task => {
    native('argv');
    await expect(prepareAutoHandoff('source', 'codex', () => true, undefined, task)).rejects.toThrow();
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'create_terminal')).toBe(false);
  });

  it('treats a rejected native launch after the final guard as uncertain because the provider may have started', async () => {
    const nativeStarts: string[] = [];
    vi.mocked(invoke).mockImplementation(async command => {
      if (command === 'get_terminal_changes') return changes;
      if (command === 'create_terminal') {
        nativeStarts.push('provider started');
        throw new Error('Native confirmation unavailable after spawn');
      }
      return null;
    });
    const schedule = vi.spyOn(handoffChecks, 'scheduleHandoffVerification').mockImplementation(() => {});
    await expect(prepareAutoHandoff('source', 'codex', () => true, 'node --test', 'Finish the full approved task.'))
      .resolves.toEqual({ delivery: 'uncertain' });
    expect(nativeStarts).toEqual(['provider started']);
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'create_terminal')).toHaveLength(1);
    expect(useAppStore.getState().promptDrafts.receiver).toBeUndefined();
    expect(useAppStore.getState().promptEditorOpen).toBe(false);
    expect(schedule).not.toHaveBeenCalled();
  });

  it('still rejects a cancellation before native invocation as known unsent', async () => {
    let valid = true;
    native('argv');
    const opening = prepareAutoHandoff('source', 'codex', () => valid, undefined, 'Finish the full approved task.');
    valid = false;
    await expect(opening).rejects.toThrow('No brief was sent');
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'create_terminal')).toBe(false);
  });

});
