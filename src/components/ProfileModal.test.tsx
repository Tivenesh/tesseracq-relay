import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ProfileModal } from './ProfileModal';
import { useAppStore } from '../store/appStore';
import { useAgentRegistryStore } from '../store/agentRegistryStore';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
vi.mock('../lib/errorReporter', () => ({ reportInvokeFailure: vi.fn() }));

beforeEach(() => {
  invoke.mockReset().mockResolvedValue([]);
  useAppStore.setState({ editingProfileId: null });
  useAgentRegistryStore.setState({ loaded: true, addKeyOpen: false, credentials: [], customAgents: [], builtinBindings: {} });
});
afterEach(cleanup);

it('shows one empty manager and focuses the first unsaved profile without an empty rail', async () => {
  render(<ProfileModal />);
  expect(screen.getByRole('dialog', { name: 'Profiles' })).toBeTruthy();
  await screen.findByText('No profiles yet');
  expect(screen.queryByText('Select a profile or create a new one')).toBeNull();
  expect(document.querySelector('.relay-profiles-list')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'New profile' }));
  expect(screen.getByPlaceholderText('New Profile')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByPlaceholderText('New Profile'));
  expect(document.querySelector('.relay-profiles-list')).toBeNull();
  expect(screen.getByRole('button', { name: 'Save profile' }).closest('.relay-workspace-footer')).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith('save_profile', expect.anything());
});

it('keeps loading distinct from an empty list', async () => {
  let resolve!: (profiles: unknown[]) => void;
  invoke.mockImplementation(() => new Promise(r => { resolve = r; }));
  render(<ProfileModal />);
  expect(screen.getByText('Loading profiles')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'New profile' })).toBeNull();
  await act(async () => resolve([]));
  expect(screen.getByText('No profiles yet')).toBeTruthy();
});

it('offers retry when loading profiles fails', async () => {
  invoke.mockRejectedValueOnce(new Error('Local store unavailable')).mockResolvedValue([]);
  render(<ProfileModal />);
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  await screen.findByText('No profiles yet');
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('keeps the saved list and opens the chosen profile without saving or launching', async () => {
  invoke.mockResolvedValue([{ id: 'one', name: 'Website', description: 'Project setup', working_directory: 'C:\\work', claude_args: [], env_vars: {}, is_default: false, agent: 'codex', agent_args: { codex: [] } }]);
  render(<ProfileModal />);
  fireEvent.click(await screen.findByText('Website'));
  expect(screen.getByDisplayValue('Website')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Codex' }).getAttribute('aria-pressed')).toBe('true');
  expect(document.querySelector('.relay-profiles-list')).toBeTruthy();
  expect(invoke.mock.calls.map(call => call[0])).toEqual(['get_profiles']);
});
