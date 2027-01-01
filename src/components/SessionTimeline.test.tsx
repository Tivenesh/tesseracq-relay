import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SessionTimeline } from './SessionTimeline';
import { useAppStore } from '../store/appStore';
import { useTerminalStore } from '../store/terminalStore';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
const close = vi.fn();
const create = vi.fn();
const originalClose = useAppStore.getState().closeSessionTimeline;
const originalCreate = useTerminalStore.getState().createTerminal;
beforeEach(() => {
  vi.clearAllMocks();
  invoke.mockResolvedValue([]);
  create.mockResolvedValue('resumed');
  useAppStore.setState({ closeSessionTimeline: close });
  useTerminalStore.setState({ terminals: new Map(), createTerminal: create });
});
afterEach(() => { cleanup(); useAppStore.setState({ closeSessionTimeline: originalClose }); useTerminalStore.setState({ createTerminal: originalCreate }); });

it('names the shared dialog and supports Escape without resuming', async () => {
  render(<SessionTimeline />);
  expect(screen.getByRole('dialog', { name: 'Session Timeline' })).toBeTruthy();
  await screen.findByText('No session history yet');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
  expect(create).not.toHaveBeenCalled();
});

it('preserves explicit conversation resume and the original working directory', async () => {
  invoke.mockResolvedValue([{ id: 1, terminal_id: 'old', label: 'Website', started_at: '2026-12-29T10:00:00Z', ended_at: '2026-12-29T10:10:00Z', log_path: null, working_directory: 'C:\\work', claude_session_id: 'conversation-one' }]);
  render(<SessionTimeline />);
  fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledWith('Website (resumed)', 'C:\\work', [], {}, 'bg-red-500', undefined, undefined, 'conversation-one');
});
