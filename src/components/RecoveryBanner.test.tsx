import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { RecoveryBanner } from './RecoveryBanner';
import { useAppStore } from '../store/appStore';
import { useTerminalStore, type TerminalConfig, type TerminalInstance } from '../store/terminalStore';
import { markDispatching, readRecovery, RECOVERY_PREFIX, saveRecovery, type RecoveryInput } from '../lib/relayRecovery';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(null) }));

const exactTask = '  Finish checkout.\n\n```ts\nconst total = amount + fee;\n```\n\tKeep existing work.\n';
const saved = (overrides: Partial<RecoveryInput> = {}) => saveRecovery({ directory: '/repo', task: exactTask, from: 'claude', to: 'codex', check: 'node --test', ...overrides })!;
const terminal = (overrides: Partial<TerminalConfig> = {}, extras: Partial<TerminalInstance> = {}): TerminalInstance => ({
  config: { id: 'receiver', label: 'Receiver', working_directory: '/repo', agent: 'codex', status: 'Running', created_at: 'now', ...overrides } as TerminalConfig,
  xterm: null, isWorktree: false, ...extras,
});
const active = (value = terminal(), state: 'busy' | 'waiting' | 'idle' | 'stopped' = 'idle') => {
  useTerminalStore.setState({ activeTerminalId: value.config.id, terminals: new Map([[value.config.id, value]]), terminalStates: new Map([[value.config.id, state]]) });
};
const review = () => fireEvent.click(screen.getByRole('button', { name: 'Review saved handoffs' }));

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }));
  useAppStore.setState({
    promptEditorOpen: false, promptEditorTargetId: null, promptEditorSeed: null, promptDrafts: {},
    newTaskModalOpen: false, newTaskRepoPath: null, newTaskDraft: null, newRaceModalOpen: false,
    newTerminalModalOpen: false, orchestrateModalOpen: false, gridMode: false, splitMode: false,
  });
  useTerminalStore.setState({ terminals: new Map(), activeTerminalId: null, terminalStates: new Map() });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('saved handoff review', () => {
  it('does not show live arms created after this launch mounted', () => {
    render(<RecoveryBanner />);
    expect(screen.queryByRole('region', { name: 'Saved handoffs' })).toBeNull();
    act(() => { saved(); });
    expect(screen.queryByRole('region', { name: 'Saved handoffs' })).toBeNull();
    expect(readRecovery().records).toHaveLength(1);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('shows original folder, exact multiline text, route and prior check without launching, sending or rerunning checks', () => {
    saved();
    render(<RecoveryBanner />);
    review();
    expect(screen.getByRole('dialog', { name: 'Review saved handoff' })).toBeTruthy();
    const text = screen.getByLabelText('Exact saved task') as HTMLTextAreaElement;
    expect(text.value).toBe(exactTask);
    expect(text.readOnly).toBe(true);
    expect(screen.getByText('/repo')).toBeTruthy();
    expect(screen.getByText('Claude Code → Codex')).toBeTruthy();
    expect(screen.getByText('node --test — not run during recovery')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('Nothing is sent, started, rearmed or tested automatically');
    expect(useAppStore.getState().newTaskModalOpen).toBe(false);
    expect(useAppStore.getState().promptEditorOpen).toBe(false);
    expect(useTerminalStore.getState().terminals.size).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('warns that an unconfirmed send may already have reached its receiver and never resends it', () => {
    const id = saved();
    markDispatching(id);
    render(<RecoveryBanner />);
    review();
    expect(screen.getByRole('note').textContent).toContain('receiving agent may already have started');
    expect(readRecovery().records[0].stage).toBe('dispatching');
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    ['claude', 'codex'], ['codex', 'claude'],
  ] as const)('opens only an exact unsent draft in the idle active %s to %s receiving session', (from, to) => {
    const id = saved({ from, to, directory: 'C:\\Work\\Repo\\' });
    active(terminal({ agent: to, working_directory: 'c:/work/repo' }));
    render(<RecoveryBanner />);
    review();
    fireEvent.click(screen.getByRole('button', { name: 'Open unsent draft' }));
    const app = useAppStore.getState();
    expect(app.promptDrafts.receiver).toBe(exactTask);
    expect(app.promptEditorSeed).toBe(exactTask);
    expect(app.promptEditorTargetId).toBe('receiver');
    expect(app.promptEditorOpen).toBe(true);
    expect(app.newTaskModalOpen).toBe(false);
    expect(readRecovery().records[0].id).toBe(id);
    expect(screen.getByRole('status').textContent).toContain('unsent draft');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('offers existing task review with a clear separate-worktree warning when no safe matching session is open', () => {
    saved();
    render(<RecoveryBanner />);
    review();
    expect(screen.getByText(/Starting that task creates a separate branch and worktree/).textContent).toContain('does not continue inside the original folder');
    fireEvent.click(screen.getByRole('button', { name: 'Review as a new task' }));
    expect(useAppStore.getState()).toMatchObject({ newTaskModalOpen: true, newTaskRepoPath: '/repo',
      newTaskDraft: { title: exactTask, agent: 'codex', nextAgent: 'claude' }, promptEditorOpen: false });
    expect(readRecovery().records).toHaveLength(1);
    expect(useTerminalStore.getState().terminals.size).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    ['different project', () => active(terminal({ working_directory: '/other' }))],
    ['different worktree', () => active(terminal({ working_directory: '/repo/worktree' }))],
    ['wrong receiver', () => active(terminal({ agent: 'claude' }))],
    ['busy session', () => active(terminal(), 'busy')],
    ['waiting session', () => active(terminal(), 'waiting')],
    ['stopped session', () => active(terminal({ status: 'Stopped' }))],
    ['failed session', () => active(terminal({ status: 'Error' }))],
    ['plain shell', () => active(terminal({}, { isShellTerminal: true }))],
    ['script child', () => active(terminal({}, { scriptParentId: 'parent' }))],
    ['unknown state', () => { active(); useTerminalStore.setState({ terminalStates: new Map() }); }],
  ] as const)('does not write a draft to a %s', (_name, setup) => {
    saved();
    setup();
    render(<RecoveryBanner />);
    review();
    expect(screen.queryByRole('button', { name: 'Open unsent draft' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review as a new task' }));
    expect(useAppStore.getState().promptDrafts).toEqual({});
    expect(useAppStore.getState().newTaskModalOpen).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('does not select an inactive matching session behind the user', () => {
    saved();
    active(terminal({ id: 'other', working_directory: '/other' }));
    useTerminalStore.setState(state => ({ terminals: new Map([...state.terminals, ['receiver', terminal()]]), terminalStates: new Map([['receiver', 'idle'], ['other', 'idle']]) }));
    render(<RecoveryBanner />);
    review();
    fireEvent.click(screen.getByRole('button', { name: 'Review as a new task' }));
    expect(useTerminalStore.getState().activeTerminalId).toBe('other');
    expect(useAppStore.getState().promptDrafts).toEqual({});
  });

  it('preserves every existing draft including an intentionally empty draft', () => {
    saved();
    active();
    useAppStore.setState({ promptDrafts: { receiver: '', unrelated: 'Keep this.' } });
    render(<RecoveryBanner />);
    review();
    fireEvent.click(screen.getByRole('button', { name: 'Review as a new task' }));
    expect(useAppStore.getState().promptDrafts).toEqual({ receiver: '', unrelated: 'Keep this.' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(['promptEditorOpen', 'newTaskModalOpen', 'newRaceModalOpen', 'newTerminalModalOpen', 'orchestrateModalOpen'] as const)('does not clobber an already open %s', field => {
    saved();
    active();
    useAppStore.setState({ [field]: true, newTaskDraft: { title: 'Keep existing task', agent: 'claude' }, promptEditorSeed: 'Keep editor' });
    render(<RecoveryBanner />);
    review();
    expect((screen.getByRole('button', { name: 'Open unsent draft' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Close the open task or prompt editor before opening this draft/)).toBeTruthy();
    expect(useAppStore.getState().newTaskDraft?.title).toBe('Keep existing task');
    expect(useAppStore.getState().promptEditorSeed).toBe('Keep editor');
    expect(useAppStore.getState().promptDrafts).toEqual({});
  });

  it('requires an explicit discard confirmation and removes only the selected checkpoint', () => {
    const first = saved();
    const second = saved({ directory: '/other' });
    render(<RecoveryBanner />);
    review();
    fireEvent.change(screen.getByLabelText('Saved handoff'), { target: { value: first } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard saved handoff' }));
    expect(readRecovery().records).toHaveLength(2);
    expect(screen.getByRole('alert').textContent).toContain('does not cancel a receiving agent');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm discard' }));
    expect(readRecovery().records.map(record => record.id)).toEqual([second]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('reports denied storage instead of pretending discard succeeded', () => {
    const id = saved();
    render(<RecoveryBanner />);
    review();
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied'); });
    fireEvent.click(screen.getByRole('button', { name: 'Discard saved handoff' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm discard' }));
    expect(screen.getAllByRole('status').some(element => element.textContent?.includes('could not be discarded'))).toBe(true);
    expect(readRecovery().records[0].id).toBe(id);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('revalidates stale review text against current storage before restoring anything', () => {
    const id = saved();
    active();
    render(<RecoveryBanner />);
    review();
    localStorage.setItem(RECOVERY_PREFIX + id, JSON.stringify({ ...readRecovery().records[0], task: 'Changed elsewhere.' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open unsent draft' }));
    expect(screen.getAllByRole('status').some(element => element.textContent?.includes('changed or was discarded'))).toBe(true);
    expect(useAppStore.getState().promptDrafts).toEqual({});
    expect(useAppStore.getState().newTaskModalOpen).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('does not restore or delete a review discarded in another window', () => {
    const id = saved();
    render(<RecoveryBanner />);
    review();
    act(() => {
      localStorage.removeItem(RECOVERY_PREFIX + id);
      window.dispatchEvent(new StorageEvent('storage', { key: RECOVERY_PREFIX + id }));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Review as a new task' }));
    expect(useAppStore.getState().newTaskModalOpen).toBe(false);
    expect(screen.getAllByRole('status').some(element => element.textContent?.includes('changed or was discarded'))).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('keeps unsafe stored text out of the recovery review and exposes its failed validation', () => {
    const id = saved();
    localStorage.setItem(RECOVERY_PREFIX + id, '{broken');
    render(<RecoveryBanner />);
    expect(screen.getByRole('alert').textContent).toContain('unreadable or unsafe');
    expect(screen.queryByRole('button', { name: 'Review saved handoffs' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
});
