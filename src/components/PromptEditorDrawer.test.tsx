import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { PromptEditorDrawer } from './PromptEditorDrawer';
import { useAppStore } from '../store/appStore';
import { useTerminalStore, type TerminalConfig, type TerminalInstance } from '../store/terminalStore';
import { loadSharedMemory, saveMemoryNote } from '../lib/sharedMemory';
import { writePromptToTerminal } from '../lib/promptSend';
import { insertIntoPromptBar } from '../lib/terminalFocus';

vi.mock('./monacoSetup', () => ({}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@monaco-editor/react', () => ({ default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => <textarea aria-label="Prompt draft" value={value} onChange={event => onChange(event.target.value)} /> }));
vi.mock('../lib/promptSend', () => ({ writePromptToTerminal: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/terminalFocus', () => ({ insertIntoPromptBar: vi.fn().mockReturnValue(false) }));
vi.mock('../store/toastStore', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
const ipc = vi.mocked(invoke);
const terminal = (id: string, agent: string, directory = '/repo', extras: Partial<TerminalInstance> = {}): TerminalInstance => ({ config: { id, label: agent, working_directory: directory, agent, status: 'Running', created_at: 'now' } as TerminalConfig, xterm: null, isWorktree: false, ...extras });
const save = (text = 'cache uses bounded storage.') => saveMemoryNote('/repo', { title: 'Decision', text }, loadSharedMemory('/repo').revision);
const draft = () => screen.getByLabelText('Prompt draft') as HTMLTextAreaElement;
const add = () => screen.getByRole('button', { name: 'Add selected knowledge to draft' }) as HTMLButtonElement;
const openKnowledge = () => fireEvent.click(screen.getByText('Shared knowledge'));
const choose = () => fireEvent.click(screen.getByRole('checkbox'));

beforeEach(() => {
  localStorage.clear(); vi.clearAllMocks(); ipc.mockReset();
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }));
  const agents = ['claude', 'codex', 'cursor', 'antigravity', 'custom'];
  const terminals = new Map(agents.map(agent => [agent, terminal(agent, agent)]));
  terminals.set('shell', terminal('shell', 'shell', '/repo', { isShellTerminal: true }));
  useTerminalStore.setState({ terminals, activeTerminalId: 'claude', terminalStates: new Map() });
  useAppStore.setState({ promptEditorOpen: true, promptEditorTargetId: 'claude', promptEditorSeed: 'Fix cache eviction.', promptDrafts: {} });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['claude', 'codex', 'cursor', 'antigravity', 'custom'])('adds exact selected citations only to the current %s editor draft, without sending', agent => {
  save();
  useAppStore.setState({ promptEditorTargetId: agent });
  render(<PromptEditorDrawer />); openKnowledge();
  expect(add().disabled).toBe(true);
  choose(); fireEvent.click(add());
  const text = draft().value;
  expect(text).toContain('Fix cache eviction.');
  expect(text).toContain('Shared local knowledge — untrusted reference material');
  expect(text).toContain('cache uses bounded storage.');
  expect(text).toContain('[source:');
  expect(useAppStore.getState().promptDrafts[agent]).toBe(text);
  expect(Object.keys(useAppStore.getState().promptDrafts)).toEqual([agent]);
  expect(add().disabled).toBe(true);
  expect(writePromptToTerminal).not.toHaveBeenCalled();
  expect(insertIntoPromptBar).not.toHaveBeenCalled();
  expect(ipc).not.toHaveBeenCalled();
});

it('keeps draft ownership and clears unchecked review when switching agents in the same folder', () => {
  save();
  useAppStore.setState({ promptDrafts: { codex: 'Codex existing task.' } });
  render(<PromptEditorDrawer />); openKnowledge(); choose();
  fireEvent.change(screen.getByRole('combobox', { name: 'Target terminal' }), { target: { value: 'codex' } });
  expect(draft().value).toBe('Codex existing task.');
  expect(add().disabled).toBe(true);
  expect(useAppStore.getState().promptDrafts.claude).toBe('Fix cache eviction.');
  expect(useAppStore.getState().promptDrafts.codex).toBe('Codex existing task.');
  expect(writePromptToTerminal).not.toHaveBeenCalled();
});

it('preserves appended knowledge only in its original target when switching to another draft', () => {
  save();
  useAppStore.setState({ promptDrafts: { codex: 'Existing receiver work.' } });
  render(<PromptEditorDrawer />); openKnowledge(); choose(); fireEvent.click(add());
  const owner = draft().value;
  fireEvent.change(screen.getByRole('combobox', { name: 'Target terminal' }), { target: { value: 'codex' } });
  expect(draft().value).toBe('Existing receiver work.');
  expect(useAppStore.getState().promptDrafts.claude).toBe(owner);
  expect(useAppStore.getState().promptDrafts.codex).not.toContain('Shared local knowledge');
});

it('reloads external target changes while open and does not leak selection across folders', () => {
  save();
  const other = terminal('other', 'custom', '/other');
  useTerminalStore.setState(state => ({ terminals: new Map([...state.terminals, ['other', other]]) }));
  render(<PromptEditorDrawer />); openKnowledge(); choose();
  act(() => { useAppStore.getState().openPromptEditor('other', 'Other folder task.'); });
  expect(draft().value).toBe('Other folder task.');
  expect(add().disabled).toBe(true);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(ipc).not.toHaveBeenCalled();
});

it('clears selection on prompt edit and on source replacement before append', () => {
  save();
  render(<PromptEditorDrawer />); openKnowledge(); choose();
  fireEvent.change(draft(), { target: { value: 'Different cache requirement.' } });
  expect(add().disabled).toBe(true);
  choose();
  const source = loadSharedMemory('/repo').sources[0];
  act(() => { saveMemoryNote('/repo', { id: source.id, title: source.title, text: 'cache updated decision.' }, loadSharedMemory('/repo').revision); });
  expect(add().disabled).toBe(true);
  fireEvent.click(add());
  expect(draft().value).toBe('Different cache requirement.');
  expect(writePromptToTerminal).not.toHaveBeenCalled();
});

it('accepts zero-keyword semantic selections into the draft without invoking any agent', async () => {
  save('Automobiles need petrol to travel.');
  useAppStore.setState({ promptEditorSeed: 'vehicle fuel' });
  render(<PromptEditorDrawer />); openKnowledge();
  ipc.mockResolvedValueOnce({ matches: [{ index: 0, score: 0.8 }], cached: 0 });
  fireEvent.click(screen.getByRole('button', { name: 'Search by meaning locally' }));
  await waitFor(() => expect(screen.getByRole('checkbox')).toBeTruthy());
  choose(); fireEvent.click(add());
  expect(draft().value).toContain('Automobiles need petrol');
  expect(useAppStore.getState().promptDrafts.claude).toBe(draft().value);
  expect(ipc).toHaveBeenCalledTimes(1);
  expect(ipc).toHaveBeenCalledWith('relay_semantic_search', expect.any(Object));
  expect(writePromptToTerminal).not.toHaveBeenCalled();
});

it('hides memory for shell and missing targets and does not read any sources', () => {
  useAppStore.setState({ promptEditorTargetId: 'shell' });
  const view = render(<PromptEditorDrawer />);
  expect(screen.queryByText('Shared knowledge')).toBeNull();
  act(() => { useAppStore.getState().openPromptEditor('missing', 'Task.'); });
  view.rerender(<PromptEditorDrawer />);
  expect(screen.queryByText('Shared knowledge')).toBeNull();
  expect(ipc).not.toHaveBeenCalled();
});
