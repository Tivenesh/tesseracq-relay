import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const invoke = vi.fn();
const dialogOpen = vi.fn();
const launchTask = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: (...args: unknown[]) => dialogOpen(...args) }));
vi.mock('../lib/tasks', () => ({
  knownRepoPaths: () => [], repoPathForTerminal: () => null,
  launchTask: (...args: unknown[]) => launchTask(...args),
}));
vi.mock('../lib/taskSetup', () => ({ cancelTaskSetup: vi.fn() }));
vi.mock('../lib/errorReporter', () => ({ reportInvokeFailure: vi.fn() }));

import { NewTaskModal } from './NewTaskModal';
import { useAppStore } from '../store/appStore';
import { useAgentRegistryStore } from '../store/agentRegistryStore';
import { useTerminalStore, type TerminalConfig } from '../store/terminalStore';
import { setCustomAgentSpecs } from '../lib/agents';
import { handoffReceiverFor } from '../lib/handoffReceiver';

const profile = { id: 'p1', name: 'Default', working_directory: 'C:/default', agent: 'cursor', is_default: true, claude_args: [], env_vars: {} };

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => command === 'get_profiles' ? [profile] : { current: 'main', branches: ['main'] });
  dialogOpen.mockReset();
  launchTask.mockReset();
  launchTask.mockResolvedValue(undefined);
  setCustomAgentSpecs([]);
  useAgentRegistryStore.setState({ customAgents: [] });
  useTerminalStore.setState({ activeTerminalId: null, terminals: new Map() });
  useAppStore.setState({ newTaskModalOpen: true, newTaskRepoPath: null, newTaskDraft: null, newRaceModalOpen: false, newRacePrompt: null });
});
afterEach(() => { cleanup(); setCustomAgentSpecs([]); });

describe('NewTaskModal home draft review', () => {
  it('preserves an exact multiline recovery task while reviewing, editing and staging it', async () => {
    const original = '  Finish checkout.\n\n```ts\nconst total = amount + fee;\n```\n\tKeep existing work.\n';
    useAppStore.getState().openNewTaskModal('C:/chosen', { title: original, agent: 'codex', nextAgent: 'claude' });
    render(<NewTaskModal />);
    const field = screen.getByRole('textbox', { name: 'Task title' }) as HTMLTextAreaElement;
    expect(field.tagName).toBe('TEXTAREA');
    expect(field.value).toBe(original);
    expect(launchTask).not.toHaveBeenCalled();
    const edited = original + '\nRun relevant checks.\n';
    fireEvent.change(field, { target: { value: edited } });
    expect(field.value).toBe(edited);
    fireEvent.click(screen.getByRole('button', { name: 'Start task' }));
    await waitFor(() => expect(launchTask).toHaveBeenCalledWith(expect.objectContaining({
      repoPath: 'C:/chosen', title: edited, promptText: edited, titleAsPrompt: true, agent: 'codex',
    })));
  });

  it('keeps the planned receiver through task review without opening or sending to it', async () => {
    useAppStore.getState().openNewTaskModal('C:/chosen', { title: 'Review routing', agent: 'codex', nextAgent: 'antigravity' });
    launchTask.mockImplementation(async () => {
      useTerminalStore.setState({ terminals: new Map([['created', { config: { id: 'created', agent: 'codex' } as TerminalConfig, xterm: null, isWorktree: false }]]) });
      return 'created';
    });
    render(<NewTaskModal />);
    expect(screen.getByRole('combobox', { name: 'From agent: Codex' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'To agent: Antigravity' })).toBeTruthy();
    expect(launchTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Start task' }));
    await waitFor(() => expect(handoffReceiverFor('created', 'codex')).toBe('antigravity'));
    expect(launchTask).toHaveBeenCalledOnce();
    expect(launchTask).toHaveBeenCalledWith(expect.objectContaining({ agent: 'codex', titleAsPrompt: true }));
  });

  it('keeps start and receiver distinct when choosing a profile with the receiver agent', async () => {
    useAppStore.getState().openNewTaskModal('C:/chosen', { title: 'Review routing', agent: 'codex', nextAgent: 'cursor' });
    render(<NewTaskModal />);
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Profile' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('radio', { name: 'Profile' }));
    expect(screen.getByRole('combobox', { name: 'From agent: Cursor' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'To agent: Claude Code' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Repository' })).toBeNull();
  });

  it('blocks a removed receiver until a real replacement is selected', async () => {
    setCustomAgentSpecs([{ kind: 'custom:local', displayName: 'Local Agent', binary: 'local', installUrl: '', installHint: '', defaultArgsHint: '' }]);
    useAppStore.getState().openNewTaskModal('C:/chosen', { title: 'Review routing', agent: 'codex', nextAgent: 'custom:local' });
    render(<NewTaskModal />);
    act(() => { setCustomAgentSpecs([]); useAgentRegistryStore.setState({ customAgents: [] }); });
    expect(screen.getByRole('alert').textContent).toContain('An agent was removed');
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('combobox', { name: /To agent/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Cursor' }));
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {});
  });

  it('preserves explicit home input when saved profiles finish loading', async () => {
    useAppStore.getState().openNewTaskModal('C:/chosen', { title: 'Review my task', agent: 'codex' });
    render(<NewTaskModal />);
    await screen.findByRole('radio', { name: 'Profile' });
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Profile' }) as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByRole('textbox', { name: 'Task title' }) as HTMLInputElement).value).toBe('Review my task');
    expect((screen.getByRole('combobox', { name: 'Repository' }) as HTMLInputElement).value).toBe('C:/chosen');
    expect(screen.getByRole('combobox', { name: 'From agent: Codex' })).toBeTruthy();
    expect(launchTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Start task' }));
    await waitFor(() => expect(launchTask).toHaveBeenCalledWith(expect.objectContaining({
      repoPath: 'C:/chosen', title: 'Review my task', agent: 'codex', profile: null, titleAsPrompt: true,
    })));
  });

  it('leaves folder review explicit even when the home draft has no folder', async () => {
    useAppStore.getState().openNewTaskModal(null, { title: 'Choose a folder next', agent: 'antigravity' });
    render(<NewTaskModal />);
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Profile' }) as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByRole('combobox', { name: 'Repository' }) as HTMLInputElement).value).toBe('');
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true);
    expect(launchTask).not.toHaveBeenCalled();
  });

  it('retains custom agents and can hand the reviewed task to the existing race flow', async () => {
    setCustomAgentSpecs([{
      kind: 'custom:local', displayName: 'Local Agent', binary: 'local', installUrl: '', installHint: '',
      defaultArgsHint: '', color: '#678abc', monogram: 'LA',
    }]);
    useAppStore.getState().openNewTaskModal('C:/chosen', { title: 'Compare results', agent: 'custom:local' });
    render(<NewTaskModal />);
    expect(screen.getByRole('combobox', { name: 'From agent: Local Agent' })).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Race' }));
    expect(useAppStore.getState()).toMatchObject({
      newTaskModalOpen: false, newTaskDraft: null, newRaceModalOpen: true,
      newRaceRepoPath: 'C:/chosen', newRacePrompt: 'Compare results',
    });
    expect(launchTask).not.toHaveBeenCalled();
    await act(async () => {});
  });

  it('ignores a folder picker result after the repository was edited', async () => {
    useAppStore.getState().openNewTaskModal('C:/original');
    let finishPicker!: (path: string) => void;
    dialogOpen.mockReturnValue(new Promise<string>((resolve) => { finishPicker = resolve; }));
    render(<NewTaskModal />);
    fireEvent.click(screen.getByRole('button', { name: 'Browse for repository' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Repository' }), { target: { value: 'C:/newer' } });
    await act(async () => { finishPicker('C:/stale'); });
    expect((screen.getByRole('combobox', { name: 'Repository' }) as HTMLInputElement).value).toBe('C:/newer');
  });

  it('does not accept stale branch results after changing the repository', async () => {
    useAppStore.getState().openNewTaskModal('C:/first');
    let finishFirst!: (result: { current: string; branches: string[] }) => void;
    invoke.mockImplementation(async (command: string, args?: { repoPath?: string }) => {
      if (command === 'get_profiles') return [];
      if (args?.repoPath === 'C:/first') return new Promise((resolve) => { finishFirst = resolve; });
      return { current: 'new-main', branches: ['new-main', 'new-feature'] };
    });
    render(<NewTaskModal />);
    await waitFor(() => expect(finishFirst).toBeDefined());
    fireEvent.change(screen.getByRole('combobox', { name: 'Repository' }), { target: { value: 'C:/second' } });
    await screen.findByRole('option', { name: 'Current branch (new-main)' });
    await act(async () => { finishFirst({ current: 'old-main', branches: ['old-feature'] }); });
    expect(screen.queryByRole('option', { name: 'old-feature' })).toBeNull();
    expect(screen.getByRole('option', { name: 'new-feature' })).toBeTruthy();
  });
});
