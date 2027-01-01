import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const invoke = vi.fn();
const dialogOpen = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: (...args: unknown[]) => dialogOpen(...args) }));
vi.mock('../lib/tasks', () => ({ knownRepoPaths: () => [] }));
vi.mock('../lib/errorReporter', () => ({ reportInvokeFailure: vi.fn() }));
vi.mock('./relay/RelaySculpture', () => ({ RelaySculpture: () => null }));

import { WelcomeScreen } from './WelcomeScreen';
import { useAppStore } from '../store/appStore';
import { useAgentRegistryStore } from '../store/agentRegistryStore';
import { setCustomAgentSpecs } from '../lib/agents';

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue([]);
  dialogOpen.mockReset();
  dialogOpen.mockResolvedValue(null);
  setCustomAgentSpecs([]);
  useAgentRegistryStore.setState({ customAgents: [] });
  useAppStore.setState({
    newTaskModalOpen: false, newTaskRepoPath: null, newTaskDraft: null,
    newTerminalModalOpen: false, newTerminalPreselectedAgent: null,
    sessionHistoryOpen: false, profileModalOpen: false,
  });
});
afterEach(() => { cleanup(); setCustomAgentSpecs([]); });

describe('WelcomeScreen task composer', () => {
  it('starts with an empty task and no invented projects', async () => {
    render(<WelcomeScreen />);
    expect(screen.getByRole('heading', { name: 'What are you working on?' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Review task' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('heading', { name: 'Project folders' })).toBeNull();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('get_profiles'));
    expect(screen.getAllByRole('combobox')).toHaveLength(2);
    fireEvent.click(screen.getByRole('combobox', { name: /From agent/ }));
    expect(screen.getAllByRole('option')).toHaveLength(4);
  });

  it('carries folder, title and any custom agent into review without starting a CLI', async () => {
    setCustomAgentSpecs([{
      kind: 'custom:local', displayName: 'Local Agent', binary: 'local', installUrl: '', installHint: '',
      defaultArgsHint: '', color: '#678abc', monogram: 'LA',
    }]);
    dialogOpen.mockResolvedValue('C:/repos/relay');
    render(<WelcomeScreen />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Describe your task' }), { target: { value: '  Fix task review  ' } });
    fireEvent.click(screen.getByRole('combobox', { name: /From agent/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Local Agent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose a project folder' }));
    await screen.findByRole('button', { name: 'Project folder: C:/repos/relay' });
    fireEvent.click(screen.getByRole('button', { name: 'Review task' }));
    expect(useAppStore.getState()).toMatchObject({
      newTaskModalOpen: true, newTaskRepoPath: 'C:/repos/relay',
      newTaskDraft: { title: 'Fix task review', agent: 'custom:local', nextAgent: 'codex' }, newTerminalModalOpen: false,
    });
    expect(invoke.mock.calls.every(([command]) => command === 'get_profiles')).toBe(true);
  });

  it('keeps a direct session and other shortcuts separate from task prefill', async () => {
    render(<WelcomeScreen />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Describe your task' }), { target: { value: 'Task stays here' } });
    fireEvent.click(screen.getByRole('combobox', { name: /From agent/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Codex' }));
    fireEvent.click(screen.getByRole('button', { name: 'New session' }));
    expect(useAppStore.getState()).toMatchObject({
      newTerminalModalOpen: true, newTerminalPreselectedAgent: 'codex', newTaskModalOpen: false, newTaskDraft: null,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Session history' }));
    expect(useAppStore.getState().sessionHistoryOpen).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }));
    expect(useAppStore.getState().profileModalOpen).toBe(true);
    await act(async () => {});
  });

  it('does not let a late folder picker overwrite a newer saved project choice', async () => {
    invoke.mockResolvedValue([{ id: 'core', name: 'Core', working_directory: 'C:/repos/core', agent: 'cursor' }]);
    let finishPicker!: (path: string) => void;
    dialogOpen.mockReturnValue(new Promise<string>((resolve) => { finishPicker = resolve; }));
    render(<WelcomeScreen />);
    fireEvent.click(screen.getByRole('tab', { name: 'Projects' }));
    const project = await screen.findByRole('button', { name: 'Use folder Core' });
    fireEvent.click(screen.getByRole('button', { name: 'Choose a project folder' }));
    fireEvent.click(project);
    await act(async () => { finishPicker('C:/repos/old'); });
    expect(screen.getByRole('button', { name: 'Project folder: C:/repos/core' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'From agent: Cursor' })).toBeTruthy();
  });

  it('preserves the task and allows retry when the native picker fails', async () => {
    dialogOpen.mockRejectedValue(new Error('picker unavailable'));
    render(<WelcomeScreen />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Describe your task' }), { target: { value: 'Keep my task' } });
    fireEvent.click(screen.getByRole('button', { name: 'Choose a project folder' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Describe your task' }) as HTMLTextAreaElement).value).toBe('Keep my task');
    expect((screen.getByRole('button', { name: 'Choose a project folder' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('refreshes added, edited and removed project folders after Profiles closes without replacing the draft', async () => {
    invoke.mockResolvedValueOnce([
      { id: 'edit', name: 'Before', working_directory: 'C:/repos/before', agent: 'cursor' },
      { id: 'remove', name: 'Removed', working_directory: 'C:/repos/remove', agent: 'claude' },
    ]);
    render(<WelcomeScreen />);
    fireEvent.click(screen.getByRole('tab', { name: 'Projects' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use folder Before' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Describe your task' }), { target: { value: 'Keep my draft' } });
    fireEvent.click(screen.getByRole('combobox', { name: /From agent/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Codex' }));
    invoke.mockResolvedValueOnce([
      { id: 'edit', name: 'After', working_directory: 'C:/repos/after', agent: 'antigravity' },
      { id: 'add', name: 'Added', working_directory: 'C:/repos/added', agent: 'claude' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }));
    expect(invoke).toHaveBeenCalledTimes(1);
    await act(async () => { useAppStore.getState().closeProfileModal(); });
    await screen.findByRole('button', { name: 'Use folder After' });
    expect(screen.getByRole('button', { name: 'Use folder Added' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use folder Before' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use folder Removed' })).toBeNull();
    expect((screen.getByRole('textbox', { name: 'Describe your task' }) as HTMLTextAreaElement).value).toBe('Keep my draft');
    expect(screen.getByRole('button', { name: 'Project folder: C:/repos/before' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'From agent: Codex' })).toBeTruthy();
  });

  it('ignores stale profile responses without invalidating an in-flight folder picker', async () => {
    let finishOldProfiles!: (profiles: unknown[]) => void;
    let finishPicker!: (path: string) => void;
    invoke.mockReturnValueOnce(new Promise<unknown[]>((resolve) => { finishOldProfiles = resolve; }));
    dialogOpen.mockReturnValue(new Promise<string>((resolve) => { finishPicker = resolve; }));
    render(<WelcomeScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose a project folder' }));
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }));
    invoke.mockResolvedValueOnce([{ id: 'new', name: 'Current', working_directory: 'C:/repos/current', agent: 'cursor' }]);
    await act(async () => { useAppStore.getState().closeProfileModal(); });
    fireEvent.click(screen.getByRole('tab', { name: 'Projects' }));
    await screen.findByRole('button', { name: 'Use folder Current' });
    await act(async () => {
      finishOldProfiles([{ id: 'old', name: 'Stale', working_directory: 'C:/repos/stale', agent: 'claude' }]);
    });
    expect(screen.queryByRole('button', { name: 'Use folder Stale' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Use folder Current' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Choose a project folder' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { finishPicker('C:/repos/chosen'); });
    expect(screen.getByRole('button', { name: 'Project folder: C:/repos/chosen' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Project folder: C:/repos/chosen' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
