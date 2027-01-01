import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadProjectMemory, PROJECT_MEMORY_LIMIT, readProjectMemory, saveProjectMemory } from '../lib/projectMemory';
import { ProjectMemory } from './ProjectMemory';

const save = (directory: string, text: string) => saveProjectMemory(directory, text, loadProjectMemory(directory).revision);
const open = () => fireEvent.click(screen.getByText('Project memory'));
const input = () => screen.getByRole('textbox', { name: 'Decisions and next steps' }) as HTMLTextAreaElement;
beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('starts compact, explains handoff privacy, and saves only explicit user edits', () => {
  const { container } = render(<ProjectMemory directory="/repo" />);
  expect(container.querySelector('details')?.open).toBe(false);
  open();
  expect(screen.getByText(/receiving provider when you send/)).toBeTruthy();
  expect(screen.getByText(/detection can miss/)).toBeTruthy();
  expect(input().maxLength).toBe(PROJECT_MEMORY_LIMIT);
  fireEvent.change(input(), { target: { value: 'Decision: use local notes.\nNext: test the handoff.' } });
  expect(readProjectMemory('/repo')).toBe('');
  expect(screen.getByText('Unsaved changes')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save memory' }));
  expect(readProjectMemory('/repo')).toBe('Decision: use local notes.\nNext: test the handoff.');
  expect(screen.getByRole('status').textContent).toBe('Project memory saved.');
  expect((screen.getByRole('button', { name: 'Save memory' }) as HTMLButtonElement).disabled).toBe(true);
});

it('reopens saved memory and clears the selected folder without clearing other worktrees', () => {
  save('/repo', 'Saved decision.');
  save('/repo/feature', 'Keep worktree notes.');
  const first = render(<ProjectMemory directory="/repo" />);
  open();
  expect(input().value).toBe('Saved decision.');
  first.unmount();
  render(<ProjectMemory directory="/repo" />);
  open();
  expect(input().value).toBe('Saved decision.');
  fireEvent.click(screen.getByRole('button', { name: 'Clear memory' }));
  expect(input().value).toBe('');
  expect(readProjectMemory('/repo')).toBe('');
  expect(readProjectMemory('/repo/feature')).toBe('Keep worktree notes.');
  expect(screen.getByRole('status').textContent).toBe('Project memory cleared.');
});

it('does not carry saved or unsaved notes into a different project or worktree', () => {
  save('/repo', 'First folder.');
  save('/repo/feature', 'Separate worktree.');
  const view = render(<ProjectMemory directory="/repo" />);
  open();
  fireEvent.change(input(), { target: { value: 'Unsaved private draft.' } });
  view.rerender(<ProjectMemory directory="/repo/feature" />);
  open();
  expect(input().value).toBe('Separate worktree.');
  view.rerender(<ProjectMemory directory="/other" />);
  open();
  expect(input().value).toBe('');
  expect(readProjectMemory('/repo')).toBe('First folder.');
});

it('disables all editing actions while the parent is busy', () => {
  save('/repo', 'Existing notes.');
  render(<ProjectMemory directory="/repo" disabled />);
  open();
  expect(input().matches(':disabled')).toBe(true);
  for (const button of screen.getAllByRole('button')) expect(button.matches(':disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Clear memory' }));
  expect(readProjectMemory('/repo')).toBe('Existing notes.');
});

it('rejects synthetic credential-shaped text without losing the editable draft', () => {
  render(<ProjectMemory directory="/repo" />);
  open();
  const synthetic = 'API_KEY=' + 'z'.repeat(24);
  fireEvent.change(input(), { target: { value: synthetic } });
  fireEvent.click(screen.getByRole('button', { name: 'Save memory' }));
  expect(screen.getByRole('alert').textContent).toContain('looks like it contains a secret');
  expect(input().value).toBe(synthetic);
  expect(readProjectMemory('/repo')).toBe('');
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.change(input(), { target: { value: 'Use the OS manager for credentials.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save memory' }));
  expect(readProjectMemory('/repo')).toBe('Use the OS manager for credentials.');
});

it('keeps the saved value and draft on storage quota failure and permits retry', () => {
  save('/repo', 'Original.');
  render(<ProjectMemory directory="/repo" />);
  open();
  const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  fireEvent.change(input(), { target: { value: 'Unsaved change.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save memory' }));
  expect(screen.getByRole('alert').textContent).toContain('not saved');
  expect(input().value).toBe('Unsaved change.');
  expect(readProjectMemory('/repo')).toBe('Original.');
  set.mockRestore();
  fireEvent.click(screen.getByRole('button', { name: 'Save memory' }));
  expect(readProjectMemory('/repo')).toBe('Unsaved change.');
});

it('makes unavailable storage visible and allows an explicit reload when it recovers', () => {
  const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  render(<ProjectMemory directory="/repo" />);
  open();
  expect(input().disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain('unavailable');
  get.mockRestore();
  fireEvent.click(screen.getByRole('button', { name: 'Reload saved notes' }));
  expect(input().disabled).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('lets the user clear malformed saved data explicitly', () => {
  localStorage.setItem('relay-project-memory:v1:%2Frepo', '{broken');
  render(<ProjectMemory directory="/repo" />);
  open();
  expect(input().value).toBe('');
  expect(screen.getByRole('alert').textContent).toContain('unreadable');
  fireEvent.click(screen.getByRole('button', { name: 'Clear memory' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(readProjectMemory('/repo')).toBe('');
  expect(localStorage.getItem('relay-project-memory:v1:%2Frepo')).toBeNull();
});

it('refreshes clean saved notes from other editors while ignoring other projects', () => {
  save('/repo', 'Original.');
  render(<ProjectMemory directory="/repo" />);
  open();
  act(() => { save('/other', 'Other project.'); });
  expect(input().value).toBe('Original.');
  act(() => { save('/repo', 'New current notes.'); });
  expect(input().value).toBe('New current notes.');
  localStorage.setItem('relay-project-memory:v1:%2Frepo', JSON.stringify({ version: 1, directory: '/repo', text: 'Another window.' }));
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'relay-project-memory:v1:%2Frepo' })); });
  expect(input().value).toBe('Another window.');
});

it('preserves dirty drafts and blocks stale overwrite until the user reloads saved notes', () => {
  save('/repo', 'Original.');
  render(<ProjectMemory directory="/repo" />);
  open();
  fireEvent.change(input(), { target: { value: 'Local draft.' } });
  act(() => { save('/repo', 'Newer elsewhere.'); });
  expect(input().value).toBe('Local draft.');
  expect(screen.getByRole('alert').textContent).toContain('changed elsewhere');
  fireEvent.change(input(), { target: { value: 'Still editing local draft.' } });
  expect(screen.getByRole('alert').textContent).toContain('changed elsewhere');
  expect((screen.getByRole('button', { name: 'Save memory' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Reload saved notes' }));
  expect(input().value).toBe('Newer elsewhere.');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(input(), { target: { value: 'Reviewed update.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save memory' }));
  expect(readProjectMemory('/repo')).toBe('Reviewed update.');
});

it('also blocks stale writes when no storage event arrived', () => {
  save('/repo', 'Original.');
  render(<ProjectMemory directory="/repo" />);
  open();
  fireEvent.change(input(), { target: { value: 'Local draft.' } });
  localStorage.setItem('relay-project-memory:v1:%2Frepo', JSON.stringify({ version: 1, directory: '/repo', text: 'External update.' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save memory' }));
  expect(screen.getByRole('alert').textContent).toContain('changed elsewhere');
  expect(readProjectMemory('/repo')).toBe('External update.');
  expect(input().value).toBe('Local draft.');
});

it('does not save when the current folder is missing or relative', () => {
  render(<ProjectMemory directory="relative-project" />);
  open();
  expect(screen.getByRole('alert').textContent).toContain('absolute project folder');
  expect(input().disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Save memory' }) as HTMLButtonElement).disabled).toBe(true);
});
