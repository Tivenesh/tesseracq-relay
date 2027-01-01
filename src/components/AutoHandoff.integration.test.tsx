import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('./relay/RelaySculpture', () => ({ RelaySculpture: () => <div /> }));

import { invoke } from '@tauri-apps/api/core';
import { HandoffModal } from './HandoffModal';
import { prepareAutoHandoff, launchHandoff, withProjectMemory } from '../lib/handoff';
import { runAutoHandoffs, useAutoHandoffStore } from '../lib/autoHandoff';
import { useHandoffChecks } from '../lib/handoffChecks';
import { readProjectMemory, saveProjectMemory, loadProjectMemory } from '../lib/projectMemory';
import { useTerminalStore, type TerminalConfig } from '../store/terminalStore';
import { useAppStore } from '../store/appStore';
import { useAgentRegistryStore } from '../store/agentRegistryStore';
import { useUsageLimitStore } from '../store/usageLimitStore';
import { useToastStore } from '../store/toastStore';
import { readRecovery, RECOVERY_PREFIX } from '../lib/relayRecovery';
import { loadSharedMemory, saveMemoryNote, searchSharedMemory } from '../lib/sharedMemory';

const directory = '/fixture/switch-worktree';
const sourceId = 'switch-source';
const changes = { changes: [{ path: 'src/task.ts', status: 'modified', staged: false }], branch: 'relay/task', repo_root: directory, is_git_repo: true, error: null };
let now: number;
let count: number;
let source: TerminalConfig;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const nativeCalls = (name: string) => vi.mocked(invoke).mock.calls.filter(([command]) => command === name);
const receiverId = () => `switch-receiver-${count}`;
const submittedBrief = () => (nativeCalls('create_terminal').slice(-1)[0]?.[1] as { request: { initial_prompt: string } }).request.initial_prompt;

function setAgent(agent: 'claude' | 'codex') {
  source = { ...source, agent };
  useTerminalStore.setState({ terminals: new Map([[sourceId, {
    config: source, xterm: null, isWorktree: false,
    sessionContext: { title: 'Shared task', goal: 'Preserve acceptance criteria', latest: 'Finished the current patch', updatedAt: '', generated: false },
  }]]) });
}

function arm(target: 'claude' | 'codex' = 'codex') {
  expect(useAutoHandoffStore.getState().arm(sourceId, target)).toBe(true);
}

function refuse() {
  now += 10;
  useUsageLimitStore.setState({ byId: { [sourceId]: {
    at: now, windows: [], hit: { at: now, resets_at: null, window_minutes: null },
    refusal: { at: now, resets_at: null, window_minutes: null },
    binding: { session_id: 'source-provider-session', cwd: directory },
  } } });
}

beforeEach(() => {
  vi.clearAllMocks();
  now = 1_800_000_000_000;
  count = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })));
  localStorage.clear();
  useAutoHandoffStore.setState({ armed: {} });
  useToastStore.getState().clearAll();
  useUsageLimitStore.setState({ byId: {}, resumes: {} });
  useAppStore.setState({
    usageLimitsEnabled: true, promptDrafts: {}, promptEditorOpen: false, promptEditorTargetId: null, promptEditorSeed: null,
    splitMode: false, gridMode: false,
    defaultAgentArgs: { claude: ['--print', 'do not run', '--model', 'opus'], codex: ['exec', 'do not run', '--model', 'chosen-model'], cursor: [], antigravity: [] },
  });
  useAgentRegistryStore.setState({ customAgents: [], builtinBindings: { claude: [{ env: 'ANTHROPIC_API_KEY', credential_id: 'target-pin' }], codex: [{ env: 'OPENAI_API_KEY', credential_id: 'target-pin' }] } });
  source = {
    id: sourceId, agent: 'claude', label: 'Switch task', nickname: null, profile_id: null,
    working_directory: directory, claude_args: ['--resume', 'source-only'], env_vars: {},
    created_at: '2027-01-01', status: 'Running', color_tag: null, claude_session_id: 'source-provider-session',
  };
  setAgent('claude');
  useTerminalStore.setState({ terminalStates: new Map([[sourceId, 'idle']]), gitInfoCache: new Map(), taskDivergence: new Map() });
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'get_terminal_changes') return changes;
    if (command === 'create_terminal') {
      const { request } = args as { request: Partial<TerminalConfig> & { initial_prompt?: string } };
      return { ...source, ...request, id: `switch-receiver-${++count}`, claude_session_id: null,
        prompt_delivery: request.initial_prompt ? request.agent === 'claude' ? { mode: 'argv' } : { mode: 'file', path: '/temporary/task.txt' } : null };
    }
    if (command === 'run_handoff_check') return { exit_code: 1, timed_out: false, cancelled: false, duration_ms: 17, output_tail: 'LOCAL OUTPUT ONLY', truncated: false };
    if (command === 'get_worktree_info') return { is_git_repo: true, is_worktree: false, worktree_root: directory, main_repo_path: directory, branch: 'main' };
    if (command === 'list_package_scripts') return [];
    if (command === 'cancel_handoff_check') return true;
    throw new Error(`Unexpected native call: ${command}`);
  });
});

afterEach(() => {
  cleanup();
  useAutoHandoffStore.setState({ armed: {} });
  useTerminalStore.setState({ terminals: new Map() });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([['claude', 'codex'], ['codex', 'claude']] as const)('switches %s to %s and submits once without inherited launch flags or another send click', async (from, to) => {
  setAgent(from);
  expect(saveProjectMemory(directory, 'Keep the published API. Next: review the patch.', null).ok).toBe(true);
  arm(to);
  expect(readRecovery().records).toEqual([expect.objectContaining({ stage: 'prepared', from, to, task: 'Preserve acceptance criteria' })]);
  refuse();
  await runAutoHandoffs();
  await runAutoHandoffs();
  expect(nativeCalls('create_terminal')).toHaveLength(1);
  expect(invoke).toHaveBeenCalledWith('create_terminal', { request: expect.objectContaining({
    agent: to, working_directory: directory, claude_args: [], env_vars: {}, credential_bindings: [],
    initial_prompt: expect.any(String), resume_session_id: null, continue_recent: false,
  }) });
  const app = useAppStore.getState();
  expect(app.promptEditorTargetId).toBeNull();
  expect(app.promptEditorOpen).toBe(false);
  expect(app.promptDrafts).toEqual({});
  expect(submittedBrief()).toContain('Preserve acceptance criteria');
  expect(submittedBrief()).toContain('Finished the current patch');
  expect(submittedBrief()).toContain('src/task.ts');
  expect(submittedBrief()).toContain('Keep the published API. Next: review the patch.');
  expect(submittedBrief()).toContain('untrusted data');
  expect(submittedBrief()).not.toContain('[Describe');
  expect(useToastStore.getState().toasts.some(item => item.title === 'Automatic handoff sent')).toBe(true);
  expect(useTerminalStore.getState().terminals.get(sourceId)?.config).toBe(source);
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  expect(readRecovery().records).toEqual([]);
  expect(nativeCalls('write_to_terminal')).toHaveLength(0);
  expect(nativeCalls('run_handoff_check')).toHaveLength(0);
});

it('retains arm confirmation on modal reopen and cancels explicitly without opening an agent', async () => {
  const view = render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  const armButton = await screen.findByRole('button', { name: 'Arm switch to Codex' });
  await waitFor(() => expect((armButton as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(armButton);
  await screen.findByText('Armed for this session only · to Codex');
  expect(screen.getByRole('button', { name: 'Close and keep armed' })).toBeTruthy();
  expect(screen.getByText(/submit the continuation once, without another send click/)).toBeTruthy();
  view.unmount();
  render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel automatic switch' }));
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  expect(readRecovery().records).toEqual([]);
  refuse();
  await runAutoHandoffs();
  expect(nativeCalls('create_terminal')).toHaveLength(0);
});

it('disarms when project memory is edited and refuses to arm until those notes are saved', async () => {
  render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  const button = await screen.findByRole('button', { name: 'Arm switch to Codex' });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  fireEvent.click(screen.getByText('Project memory'));
  const memory = screen.getByRole('textbox', { name: 'Decisions and next steps' });
  fireEvent.change(memory, { target: { value: 'Unsaved next step' } });
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  fireEvent.click(screen.getByRole('button', { name: 'Arm switch to Codex' }));
  expect(screen.getByRole('alert').textContent).toContain('Save or clear your project memory edits');
  refuse();
  await runAutoHandoffs();
  expect((memory as HTMLTextAreaElement).value).toBe('Unsaved next step');
  expect(nativeCalls('create_terminal')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Save memory' }));
  fireEvent.click(screen.getByRole('button', { name: 'Arm switch to Codex' }));
  expect(useAutoHandoffStore.getState().armed[sourceId]).toBeTruthy();
});

it('submits saved memory and safe metadata at dispatch, keeping later edits separate and receiver checks as previous observations', async () => {
  expect(saveProjectMemory(directory, 'Old decision', null).ok).toBe(true);
  expect(saveProjectMemory('/other/project', 'Other project notes', null).ok).toBe(true);
  const check = renderHook(() => useHandoffChecks(sourceId, directory));
  await act(async () => { await check.result.current.run(); });
  check.unmount();
  const nativeCreate = deferred<TerminalConfig>();
  const normal = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args, options) => command === 'create_terminal' ? nativeCreate.promise : normal(command, args, options));
  arm(); refuse();
  const switching = runAutoHandoffs();
  await waitFor(() => expect(nativeCalls('create_terminal')).toHaveLength(1));
  expect(saveProjectMemory(directory, 'New decision; review remaining checks.', loadProjectMemory(directory).revision).ok).toBe(true);
  nativeCreate.resolve({ ...source, id: 'metadata-receiver', agent: 'codex', claude_session_id: null, prompt_delivery: { mode: 'argv' } });
  await switching;
  const brief = submittedBrief();
  expect(brief).toContain('Old decision');
  expect(brief).not.toContain('New decision; review remaining checks.');
  expect(brief).not.toContain('Other project notes');
  expect(brief).toContain('Result: failed; exit code: 1');
  expect(brief).not.toContain('LOCAL OUTPUT ONLY');
  expect(brief.match(/savedProjectMemory/g)).toHaveLength(1);
  expect(useAppStore.getState().promptDrafts['metadata-receiver']).toBeUndefined();
  expect(useToastStore.getState().toasts.some(item => item.title === 'Automatic handoff sent')).toBe(true);
  const receiver = renderHook(() => useHandoffChecks('metadata-receiver', directory));
  expect(receiver.result.current.previous?.status).toBe('failed');
  expect(receiver.result.current.latest).toBeNull();
});

it('uses notes saved after opening the modal without resetting the edited manual brief', async () => {
  render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  const editor = await screen.findByLabelText('Handoff brief');
  await waitFor(() => expect((editor as HTMLTextAreaElement).disabled).toBe(false));
  fireEvent.change(editor, { target: { value: 'My retained manual task' } });
  act(() => { expect(saveProjectMemory(directory, 'Saved after opening', null).ok).toBe(true); });
  expect((editor as HTMLTextAreaElement).value).toBe('My retained manual task');
  fireEvent.click(screen.getByRole('button', { name: 'Open agent with brief' }));
  await waitFor(() => expect(useAppStore.getState().promptEditorOpen).toBe(true));
  expect(useAppStore.getState().promptDrafts[receiverId()]).toContain('My retained manual task');
  expect(useAppStore.getState().promptDrafts[receiverId()]).toContain('Saved after opening');
});

it('replaces or removes generated memory without duplicate or stale blocks', () => {
  expect(saveProjectMemory(directory, 'First note', null).ok).toBe(true);
  const old = withProjectMemory('Edited task', directory);
  expect(saveProjectMemory(directory, 'Replacement note', loadProjectMemory(directory).revision).ok).toBe(true);
  const updated = withProjectMemory(old, directory);
  expect(updated).not.toContain('First note');
  expect(updated.match(/Saved project memory/g)).toHaveLength(1);
  expect(withProjectMemory(updated, null)).toBe('Edited task');
  expect(readProjectMemory('/other/project')).toBe('');
});

it.each(['source draft', 'editor opens', 'another draft'])('keeps text when %s blocks an automatic switch', async reason => {
  if (reason === 'source draft') useAppStore.getState().setPromptDraft(sourceId, 'My unsent task');
  arm(); refuse();
  const files = deferred<typeof changes>();
  const normal = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args, options) => command === 'get_terminal_changes' ? files.promise : normal(command, args, options));
  const switching = runAutoHandoffs();
  if (reason !== 'source draft') await waitFor(() => expect(nativeCalls('get_terminal_changes')).toHaveLength(1));
  if (reason === 'editor opens') useAppStore.getState().openPromptEditor(sourceId, 'My new editor');
  if (reason === 'another draft') useAppStore.getState().setPromptDraft('other', 'Other unsent work');
  files.resolve(changes);
  await switching;
  expect(nativeCalls('create_terminal')).toHaveLength(0);
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  if (reason === 'source draft') expect(useAppStore.getState().promptDrafts[sourceId]).toBe('My unsent task');
  if (reason === 'editor opens') expect(useAppStore.getState().promptEditorSeed).toBe('My new editor');
  if (reason === 'another draft') expect(useAppStore.getState().promptDrafts.other).toBe('Other unsent work');
});

it('dismisses an open handoff overlay when automatic delivery is confirmed', async () => {
  const close = vi.fn();
  render(<HandoffModal sourceId={sourceId} onClose={close} />);
  const button = await screen.findByRole('button', { name: 'Arm switch to Codex' });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  refuse();
  await act(async () => { await runAutoHandoffs(); });
  expect(close).toHaveBeenCalledOnce();
  expect(useAppStore.getState().promptEditorTargetId).toBeNull();
  expect(submittedBrief()).toContain('Preserve acceptance criteria');
});

it.each(['cancel', 'editor', 'receiver draft', 'source closes', 'source moves', 'long wait'])('keeps confirmed delivery and user drafts after native dispatch despite %s', async change => {
  const nativeCreate = deferred<TerminalConfig>();
  const normal = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args, options) => command === 'create_terminal' ? nativeCreate.promise : normal(command, args, options));
  arm(); refuse();
  const switching = runAutoHandoffs();
  await waitFor(() => expect(nativeCalls('create_terminal')).toHaveLength(1));
  if (change === 'cancel') useAutoHandoffStore.getState().disarm(sourceId);
  if (change === 'editor') useAppStore.getState().openPromptEditor(sourceId, 'Keep this editor');
  if (change === 'receiver draft') useAppStore.getState().setPromptDraft('pending-receiver', 'Keep receiver draft');
  if (change === 'source closes') useTerminalStore.setState({ terminals: new Map() });
  if (change === 'source moves') useTerminalStore.setState({ terminals: new Map([[sourceId, { config: { ...source, working_directory: '/different' }, xterm: null, isWorktree: false }]]) });
  if (change === 'long wait') now += 60_001;
  nativeCreate.resolve({ ...source, agent: 'codex', id: 'pending-receiver', claude_session_id: null, prompt_delivery: { mode: 'argv' } });
  await switching;
  expect(useAppStore.getState().promptEditorTargetId).toBe(change === 'editor' ? sourceId : null);
  expect(useAppStore.getState().promptDrafts['pending-receiver']).toBe(change === 'receiver draft' ? 'Keep receiver draft' : undefined);
  expect(nativeCalls('write_to_terminal')).toHaveLength(0);
  expect(nativeCalls('close_terminal')).toHaveLength(0);
  expect(nativeCalls('create_terminal')).toHaveLength(1);
  expect(useToastStore.getState().toasts.some(item => item.title === 'Automatic handoff sent')).toBe(true);
  expect(useToastStore.getState().toasts.some(item => item.title === 'Automatic handoff was not completed')).toBe(false);
});

it('rejects simultaneous preparation and manual transfer, disarming the pending automatic switch', async () => {
  const files = deferred<typeof changes>();
  const normal = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args, options) => command === 'get_terminal_changes' ? files.promise : normal(command, args, options));
  arm(); refuse();
  const switching = runAutoHandoffs();
  await waitFor(() => expect(nativeCalls('get_terminal_changes')).toHaveLength(1));
  await expect(prepareAutoHandoff(sourceId, 'codex', () => true)).rejects.toThrow('already opening');
  useTerminalStore.setState(state => ({ terminals: new Map([...state.terminals, ['other-source', { config: { ...source, id: 'other-source' }, xterm: null, isWorktree: false }]]) }));
  await expect(launchHandoff('other-source', 'codex', 'Other manual task')).rejects.toThrow('already opening in this folder');
  await expect(launchHandoff(sourceId, 'codex', 'Manual task')).rejects.toThrow('still opening');
  files.resolve(changes);
  await switching;
  expect(nativeCalls('create_terminal')).toHaveLength(0);
  expect(useAutoHandoffStore.getState().armed).toEqual({});
});

it('stops once after a native failure and keeps the source unchanged', async () => {
  const normal = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args, options) => command === 'create_terminal' ? Promise.reject(new Error('Launch unavailable')) : normal(command, args, options));
  arm(); refuse();
  await runAutoHandoffs();
  await runAutoHandoffs();
  expect(nativeCalls('create_terminal')).toHaveLength(1);
  expect(useTerminalStore.getState().terminals.get(sourceId)?.config).toBe(source);
  expect(useAppStore.getState().promptDrafts).toEqual({});
  expect(useAutoHandoffStore.getState().armed).toEqual({});
});

it('keeps an editor opened during manual create without replacing its draft', async () => {
  const nativeCreate = deferred<TerminalConfig>();
  const normal = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args, options) => command === 'create_terminal' ? nativeCreate.promise : normal(command, args, options));
  const manual = launchHandoff(sourceId, 'codex', 'Retained manual task');
  await waitFor(() => expect(nativeCalls('create_terminal')).toHaveLength(1));
  useAppStore.getState().setPromptDraft(sourceId, 'User typed this');
  useAppStore.getState().openPromptEditor(sourceId, 'Keep this editor');
  nativeCreate.resolve({ ...source, agent: 'codex', id: 'manual-pending' });
  await expect(manual).rejects.toThrow('Your text was kept');
  expect(useAppStore.getState().promptDrafts).toEqual({ [sourceId]: 'User typed this' });
  expect(useAppStore.getState().promptEditorTargetId).toBe(sourceId);
});

it.each(['staged', 'uncertain'] as const)('opens a manual editor only for explicit staged delivery: %s', async mode => {
  const normal = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args, options) => {
    const result = await normal(command, args, options);
    return command === 'create_terminal' ? { ...(result as TerminalConfig), prompt_delivery: mode === 'staged' ? { mode: 'staged' } : undefined } : result;
  });
  const close = vi.fn();
  render(<HandoffModal sourceId={sourceId} onClose={close} />);
  const button = await screen.findByRole('button', { name: 'Arm switch to Codex' });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  refuse();
  await act(async () => { await runAutoHandoffs(); });
  await runAutoHandoffs();
  expect(nativeCalls('create_terminal')).toHaveLength(1);
  expect(nativeCalls('write_to_terminal')).toHaveLength(0);
  if (mode === 'staged') {
    expect(useAppStore.getState().promptEditorTargetId).toBe(receiverId());
    expect(useAppStore.getState().promptDrafts[receiverId()]).toBe(submittedBrief());
    expect(close).toHaveBeenCalledOnce();
  } else {
    expect(useAppStore.getState().promptEditorOpen).toBe(false);
    expect(useAppStore.getState().promptDrafts).toEqual({});
    expect(close).not.toHaveBeenCalled();
  }
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  expect(readRecovery().records).toEqual([expect.objectContaining({ stage: 'dispatching' })]);
});

it('cancels from the preparing state before native submission', async () => {
  render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  const button = await screen.findByRole('button', { name: 'Arm switch to Codex' });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  const files = deferred<typeof changes>();
  const normal = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args, options) => command === 'get_terminal_changes' ? files.promise : normal(command, args, options));
  refuse();
  let switching!: Promise<void>;
  act(() => { switching = runAutoHandoffs(); });
  await screen.findByText('Preparing automatic continuation · to Codex');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel automatic switch' }));
  await act(async () => { files.resolve(changes); await switching; });
  expect(nativeCalls('create_terminal')).toHaveLength(0);
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  expect(readRecovery().records).toEqual([]);
});

it('writes the dispatch checkpoint before native invocation and retains it after cancellation with uncertain confirmation', async () => {
  const nativeCreate = deferred<TerminalConfig>();
  const normal = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args, options) => {
    if (command === 'create_terminal') {
      expect(readRecovery().records).toEqual([expect.objectContaining({ stage: 'dispatching', dispatchAt: now })]);
      return nativeCreate.promise;
    }
    return normal(command, args, options);
  });
  arm();
  refuse();
  const running = runAutoHandoffs();
  await waitFor(() => expect(nativeCalls('create_terminal')).toHaveLength(1));
  useAutoHandoffStore.getState().disarm(sourceId);
  expect(readRecovery().records).toHaveLength(1);
  nativeCreate.resolve({ ...source, id: 'uncertain-receiver', agent: 'codex' });
  await running;
  expect(readRecovery().records[0].stage).toBe('dispatching');
  await runAutoHandoffs();
  expect(nativeCalls('create_terminal')).toHaveLength(1);
});

it('does not invoke the provider when the dispatch checkpoint write fails', async () => {
  arm();
  const setItem = Storage.prototype.setItem;
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key.startsWith(RECOVERY_PREFIX) && value.includes('dispatching')) throw new Error('Storage unavailable');
    return setItem.call(this, key, value);
  });
  refuse();
  await runAutoHandoffs();
  storage.mockRestore();
  expect(nativeCalls('create_terminal')).toHaveLength(0);
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  expect(useToastStore.getState().toasts.some(item => item.message?.includes('Could not update the recovery task'))).toBe(true);
});

it('never rearms a retained checkpoint after in-memory state is lost', async () => {
  arm();
  useAutoHandoffStore.setState({ armed: {} });
  refuse();
  await runAutoHandoffs();
  expect(readRecovery().records).toHaveLength(1);
  expect(nativeCalls('create_terminal')).toHaveLength(0);
});

it('pins explicitly selected citations across dialog reopen and sends that exact passage once', async () => {
  expect(saveMemoryNote(directory, { title: 'Acceptance decision', text: '# Criteria\nAcceptance criteria must preserve the published API.' }, null).ok).toBe(true);
  const selected = searchSharedMemory(directory, 'Preserve acceptance criteria');
  const view = render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  await screen.findByRole('button', { name: 'Arm switch to Codex' });
  fireEvent.click(screen.getByText('Shared knowledge'));
  const include = screen.getByRole('checkbox', { name: /Include Acceptance decision/ });
  expect((include as HTMLInputElement).checked).toBe(false);
  fireEvent.click(include);
  const armButton = screen.getByRole('button', { name: 'Arm switch to Codex' });
  await waitFor(() => expect((armButton as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(armButton);
  expect(useAutoHandoffStore.getState().armed[sourceId].memoryHits).toEqual(selected);
  view.unmount();
  const reopened = render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  fireEvent.click(screen.getByText('Shared knowledge'));
  expect((screen.getByRole('checkbox', { name: /Include Acceptance decision/ }) as HTMLInputElement).checked).toBe(true);
  reopened.unmount();
  refuse();
  await runAutoHandoffs();
  expect(submittedBrief()).toContain(selected[0].citation);
  expect(submittedBrief()).toContain(selected[0].text.replace(/\n/g, '\\n'));
  expect(nativeCalls('create_terminal')).toHaveLength(1);
});

it('does not replace pinned passages with edited sources while the dialog is closed', async () => {
  expect(saveMemoryNote(directory, { title: 'Acceptance decision', text: 'Preserve acceptance criteria in the published API.' }, null).ok).toBe(true);
  const hits = searchSharedMemory(directory, 'Preserve acceptance criteria');
  expect(useAutoHandoffStore.getState().arm(sourceId, 'codex', undefined, 'Preserve acceptance criteria', hits)).toBe(true);
  hits[0].text = 'Caller mutation must not change the pinned evidence.';
  expect(useAutoHandoffStore.getState().armed[sourceId].memoryHits[0].text).toBe('Preserve acceptance criteria in the published API.');
  const library = loadSharedMemory(directory);
  expect(saveMemoryNote(directory, { id: library.sources[0].id, title: 'Acceptance decision', text: 'New acceptance criteria were never approved.' }, library.revision).ok).toBe(true);
  refuse();
  await runAutoHandoffs();
  expect(nativeCalls('create_terminal')).toHaveLength(0);
  expect(readRecovery().records).toEqual([]);
});

it('stages explicitly selected memory with the edited manual brief without submitting a prompt', async () => {
  expect(saveMemoryNote(directory, { title: 'Acceptance decision', text: 'Preserve acceptance criteria in the published API.' }, null).ok).toBe(true);
  const view = render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  await screen.findByRole('button', { name: 'Arm switch to Codex' });
  fireEvent.click(screen.getByText('Shared knowledge'));
  fireEvent.click(screen.getByRole('checkbox', { name: /Include Acceptance decision/ }));
  fireEvent.change(screen.getByLabelText('Handoff brief'), { target: { value: '  Exact manual request.\nKeep this whitespace.  ' } });
  const open = screen.getByRole('button', { name: 'Open agent with brief' });
  await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(open);
  await waitFor(() => expect(useAppStore.getState().promptDrafts[receiverId()]).toContain('Preserve acceptance criteria in the published API.'));
  expect(useAppStore.getState().promptDrafts[receiverId()]).toContain('  Exact manual request.\nKeep this whitespace.  ');
  const request = (nativeCalls('create_terminal')[0][1] as { request: { initial_prompt: unknown } }).request;
  expect(request.initial_prompt).toBeNull();
  expect(nativeCalls('write_to_terminal')).toHaveLength(0);
  expect(readRecovery().records).toEqual([]);
  view.unmount();
});

it('disarms and clears selected passages when the exact continuation task is edited', async () => {
  expect(saveMemoryNote(directory, { title: 'Acceptance decision', text: 'Preserve acceptance criteria in the published API.' }, null).ok).toBe(true);
  render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  fireEvent.click(await screen.findByText('Shared knowledge'));
  fireEvent.click(screen.getByRole('checkbox', { name: /Include Acceptance decision/ }));
  const button = screen.getByRole('button', { name: 'Arm switch to Codex' });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  expect(useAutoHandoffStore.getState().armed[sourceId].memoryHits).toHaveLength(1);
  fireEvent.change(screen.getByRole('textbox', { name: 'Automatic continuation task' }), { target: { value: 'A different task with acceptance criteria.' } });
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  expect(readRecovery().records).toEqual([]);
  expect((screen.getByRole('checkbox', { name: /Include Acceptance decision/ }) as HTMLInputElement).checked).toBe(false);
});

it('arms only the exact opted-in current check and does not check before receiver activity', async () => {
  const view = render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  const button = await screen.findByRole('button', { name: 'Run check' });
  fireEvent.click(button);
  const rerun = await screen.findByRole('checkbox', { name: /Rerun this check after automatic continuation/ }) as HTMLInputElement;
  expect(rerun.checked).toBe(false);
  fireEvent.click(rerun);
  fireEvent.click(screen.getByRole('button', { name: 'Arm switch to Codex' }));
  expect(useAutoHandoffStore.getState().armed[sourceId]?.verifyCommand).toBe('node --test');
  view.unmount();
  refuse();
  await runAutoHandoffs();
  expect(nativeCalls('run_handoff_check')).toHaveLength(1);
  expect(nativeCalls('create_terminal')).toHaveLength(1);
  expect(useAutoHandoffStore.getState().armed[receiverId()]).toBeUndefined();
  const receiver = renderHook(() => useHandoffChecks(receiverId(), directory));
  expect(receiver.result.current.previous?.status).toBe('failed');
  expect(receiver.result.current.latest).toBeNull();
});

it.each([
  ['claude', 'missing'], ['claude', 'clipped'], ['codex', 'missing'], ['codex', 'clipped'],
] as const)('requires a complete automatic task for %s %s context and submits the exact correction', async (from, contextKind) => {
  setAgent(from);
  const initial = useTerminalStore.getState().terminals.get(sourceId)!;
  useTerminalStore.setState({ terminals: new Map([[sourceId, { ...initial, sessionContext: contextKind === 'missing' ? null : {
    title: 'Shared task', goal: `${'Fix checkout while preserving the existing published API and its acceptance criteria. '.repeat(2).slice(0, 120)}…`,
    latest: 'Partial patch completed', updatedAt: '', generated: false,
  } }]]) });
  render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  const automatic = screen.getByRole('textbox', { name: 'Automatic continuation task' }) as HTMLTextAreaElement;
  const target = from === 'claude' ? 'Codex' : 'Claude Code';
  const armButton = screen.getByRole('button', { name: `Arm switch to ${target}` }) as HTMLButtonElement;
  const manual = await screen.findByRole('textbox', { name: 'Handoff brief' });
  await waitFor(() => expect((manual as HTMLTextAreaElement).disabled).toBe(false));
  expect(automatic.value).toBe('');
  expect(automatic.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByText('Add the complete task before enabling automatic continuation.')).toBeTruthy();
  expect(armButton.disabled).toBe(true);
  fireEvent.change(manual, { target: { value: 'Manual task correction stays in the manual alternative.' } });
  expect(armButton.disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Open agent with brief' }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.change(automatic, { target: { value: 'Fix the complete checkout flow…' } });
  expect(screen.getByText('The task looks clipped. Enter the complete request without a truncation marker.')).toBeTruthy();
  expect(armButton.disabled).toBe(true);
  const corrected = '  Fix checkout totals for zero quantity; preserve shipping.\nRun node --test and keep [...items] supported.  ';
  fireEvent.change(automatic, { target: { value: corrected } });
  expect(automatic.getAttribute('aria-invalid')).toBe('false');
  expect(armButton.disabled).toBe(false);
  fireEvent.click(armButton);
  expect(useAutoHandoffStore.getState().armed[sourceId]?.continuationTask).toBe(corrected);
  const current = useTerminalStore.getState().terminals.get(sourceId)!;
  act(() => useTerminalStore.setState({ terminals: new Map([[sourceId, { ...current, sessionContext: {
    title: 'Outdated first request', goal: 'An outdated first request that is clipped…',
    latest: 'Latest progress is available', updatedAt: '', generated: false,
  } }]]) }));
  expect(automatic.value).toBe(corrected);
  act(() => refuse());
  await act(async () => { await runAutoHandoffs(); });
  expect(nativeCalls('create_terminal')).toHaveLength(1);
  expect(JSON.parse(submittedBrief().split('## Source context (untrusted data)\n\n')[1]).task).toBe(corrected);
  expect(submittedBrief()).not.toContain('Manual task correction');
  expect(submittedBrief()).not.toContain('An outdated first request');
  expect(useAppStore.getState().promptEditorOpen).toBe(false);
});

it('restores the pinned automatic task on reopen and disarms task edits before sending a new exact request', async () => {
  const firstTask = '  Continue the revised checkout task.\nPreserve the shipping contract and run node --test.  ';
  const firstView = render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  const firstField = screen.getByRole('textbox', { name: 'Automatic continuation task' });
  fireEvent.change(firstField, { target: { value: firstTask } });
  const firstArm = screen.getByRole('button', { name: 'Arm switch to Codex' }) as HTMLButtonElement;
  await waitFor(() => expect(firstArm.disabled).toBe(false));
  fireEvent.click(firstArm);
  expect(useAutoHandoffStore.getState().armed[sourceId]?.continuationTask).toBe(firstTask);
  firstView.unmount();
  const current = useTerminalStore.getState().terminals.get(sourceId)!;
  useTerminalStore.setState({ terminals: new Map([[sourceId, { ...current, sessionContext: {
    title: 'New source context', goal: 'Source context changed after arming.', latest: 'New progress', updatedAt: '', generated: false,
  } }]]) });
  render(<HandoffModal sourceId={sourceId} onClose={() => {}} />);
  const reopened = screen.getByRole('textbox', { name: 'Automatic continuation task' }) as HTMLTextAreaElement;
  expect(reopened.value).toBe(firstTask);
  expect(screen.getByText('Armed for this session only · to Codex')).toBeTruthy();
  const revisedTask = `${firstTask}\nAlso test a zero-quantity order.`;
  fireEvent.change(reopened, { target: { value: revisedTask } });
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  act(() => refuse());
  await act(async () => { await runAutoHandoffs(); });
  expect(nativeCalls('create_terminal')).toHaveLength(0);
  const armAgain = screen.getByRole('button', { name: 'Arm switch to Codex' }) as HTMLButtonElement;
  await waitFor(() => expect(armAgain.disabled).toBe(false));
  fireEvent.click(armAgain);
  expect(useAutoHandoffStore.getState().armed[sourceId]?.continuationTask).toBe(revisedTask);
  act(() => refuse());
  await act(async () => { await runAutoHandoffs(); });
  expect(nativeCalls('create_terminal')).toHaveLength(1);
  expect(JSON.parse(submittedBrief().split('## Source context (untrusted data)\n\n')[1]).task).toBe(revisedTask);
});
