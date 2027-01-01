import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryEditor } from './MemoryEditor';
import { useAppStore } from '../store/appStore';

const { invoke, confirmAction } = vi.hoisted(() => ({ invoke: vi.fn(), confirmAction: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('../lib/confirmDialog', () => ({ confirmAction }));
vi.mock('../lib/errorReporter', () => ({ reportInvokeFailure: vi.fn() }));
const close = vi.fn();
const originalClose = useAppStore.getState().closeMemoryEditor;

beforeEach(() => {
  vi.clearAllMocks();
  invoke.mockImplementation(async (command: string) => command === 'list_claude_md_files'
    ? [{ path: 'C:\\work\\CLAUDE.md', scope: 'project', projectName: 'Workspace' }]
    : command === 'read_memory_file' ? 'Initial instructions' : []);
  useAppStore.setState({ closeMemoryEditor: close });
});
afterEach(() => { cleanup(); useAppStore.setState({ closeMemoryEditor: originalClose }); });

it('routes Escape through the unsaved-document guard and preserves declined edits', async () => {
  confirmAction.mockResolvedValue(false);
  render(<MemoryEditor />);
  expect(screen.getByRole('dialog', { name: 'Memory Editor' })).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: /Workspace/ }));
  fireEvent.change(await screen.findByDisplayValue('Initial instructions'), { target: { value: 'Unsaved instructions' } });
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(confirmAction).toHaveBeenCalledOnce());
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue('Unsaved instructions')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
  expect(screen.getByText('No rule files found')).toBeTruthy();
  expect(document.querySelector('.relay-memory-rail')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'CLAUDE.md' }));
  expect(screen.getByDisplayValue('Unsaved instructions')).toBeTruthy();
});

it('uses the same discard guard for the shared close control', async () => {
  confirmAction.mockResolvedValue(true);
  render(<MemoryEditor />);
  fireEvent.click(await screen.findByRole('button', { name: /Workspace/ }));
  fireEvent.change(await screen.findByDisplayValue('Initial instructions'), { target: { value: 'Changed instructions' } });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(confirmAction).toHaveBeenCalledOnce();
  expect(invoke.mock.calls.some(call => call[0] === 'write_memory_file')).toBe(false);
});

it('uses a single compact empty view only when the active section has no files', async () => {
  invoke.mockResolvedValue([]);
  render(<MemoryEditor />);
  await screen.findByText('No CLAUDE.md files found');
  expect(document.querySelector('.relay-memory-editor--empty')).toBeTruthy();
  expect(document.querySelector('.relay-memory-rail')).toBeNull();
  expect(screen.queryByText('Select a file to edit')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Auto-Memory' }));
  expect(screen.getByText('No memory files found')).toBeTruthy();
  expect(document.querySelector('.relay-memory-rail')).toBeNull();
});
