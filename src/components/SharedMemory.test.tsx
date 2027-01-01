import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  importMemorySnapshots, loadSharedMemory, MEMORY_SOURCE_LIMIT, saveMemoryNote, searchSharedMemory,
  sharedMemoryStorageKey, type MemoryHit,
} from '../lib/sharedMemory';
import { SharedMemory } from './SharedMemory';

const save = (title: string, text: string, directory = '/repo', id?: string) => saveMemoryNote(directory, { title, text, id }, loadSharedMemory(directory).revision);
const open = () => fireEvent.click(screen.getByText('Shared knowledge'));
const noteTitle = () => screen.getByRole('textbox', { name: 'Knowledge note title' }) as HTMLInputElement;
const noteText = () => screen.getByRole('textbox', { name: 'Knowledge note text' }) as HTMLTextAreaElement;
const input = () => screen.getByLabelText('Import Markdown or text snapshots') as HTMLInputElement;
const startNote = () => fireEvent.click(screen.getByText('Add or paste a titled note'));

function Harness({ directory = '/repo', query = 'cache', disabled = false, initial = [] }: { directory?: string; query?: string; disabled?: boolean; initial?: MemoryHit[] }) {
  const [selected, setSelected] = useState(initial);
  return <><SharedMemory directory={directory} query={query} selected={selected} onChange={setSelected} disabled={disabled} /><span aria-label="Selected passages">{selected.length}</span></>;
}

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('starts compact with privacy disclosure, saves only explicit titled notes and never automatically selects passages', () => {
  const { container } = render(<Harness />);
  expect(container.querySelector('details')?.open).toBe(false);
  open(); startNote();
  expect(screen.getByText(/original vault is never watched/)).toBeTruthy();
  expect(screen.getByText(/receiving provider when sent/)).toBeTruthy();
  expect(screen.getByText(/detection can miss/)).toBeTruthy();
  expect(noteText().maxLength).toBe(MEMORY_SOURCE_LIMIT);
  fireEvent.change(noteTitle(), { target: { value: 'Architecture decisions' } });
  fireEvent.change(noteText(), { target: { value: '# Cache\nUse bounded cache storage.' } });
  expect(loadSharedMemory('/repo').sources).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Save knowledge note' }));
  expect(loadSharedMemory('/repo').sources).toHaveLength(1);
  expect(screen.getByLabelText('Selected passages').textContent).toBe('0');
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  expect(screen.getByLabelText('Source citation').textContent).toMatch(/^\[source:.+:L1-L2\]$/);
  expect(screen.getByText('# Cache Use bounded cache storage.').tagName).toBe('PRE');
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByLabelText('Selected passages').textContent).toBe('1');
});

it('imports multiple explicit snapshots, keeps them after reopen and preserves source titles and line citations', async () => {
  const first = render(<Harness query="cache" />);
  open();
  fireEvent.change(input(), { target: { files: [new File(['# Cache\nQueue cache writes.'], 'Obsidian.md', { type: 'text/markdown' }), new File(['Cache has a fixed size.'], 'Limits.txt', { type: 'text/plain' })] } });
  await waitFor(() => expect(loadSharedMemory('/repo').sources).toHaveLength(2));
  expect(screen.getByRole('status').textContent).toContain('2 snapshots imported');
  expect(screen.getAllByLabelText('Source citation')).toHaveLength(2);
  expect(screen.getByLabelText('Selected passages').textContent).toBe('0');
  first.unmount();
  render(<Harness query="cache" />); open();
  expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  expect(screen.getByLabelText('Selected passages').textContent).toBe('0');
});

it('replaces and removes saved sources explicitly, clearing stale selection after each edit', () => {
  save('Decisions', 'cache uses LRU.');
  render(<Harness />); open();
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByLabelText('Selected passages').textContent).toBe('1');
  const before = loadSharedMemory('/repo').sources[0];
  fireEvent.click(screen.getByRole('button', { name: 'Replace Decisions' }));
  expect(noteText().value).toBe(before.text);
  fireEvent.change(noteText(), { target: { value: 'cache uses FIFO.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Replace note' }));
  expect(loadSharedMemory('/repo').sources[0]).toMatchObject({ id: before.id, text: 'cache uses FIFO.' });
  expect(screen.getByLabelText('Selected passages').textContent).toBe('0');
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Remove Decisions' }));
  expect(loadSharedMemory('/repo').sources).toHaveLength(0);
  expect(screen.getByLabelText('Selected passages').textContent).toBe('0');
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('caps opt-in at three and supports explicit deselection', () => {
  for (let n = 0; n < 4; n++) save(`Source ${n}`, `cache decision ${n}`);
  render(<Harness />); open();
  const checks = screen.getAllByRole('checkbox') as HTMLInputElement[];
  for (const checkbox of checks.slice(0, 3)) fireEvent.click(checkbox);
  expect(screen.getByLabelText('Selected passages').textContent).toBe('3');
  expect(checks[3].disabled).toBe(true);
  fireEvent.click(checks[0]);
  expect(screen.getByLabelText('Selected passages').textContent).toBe('2');
  expect(checks[3].disabled).toBe(false);
});

it('clears selections after task or project changes and does not carry unsaved drafts between folders', () => {
  save('First', 'cache original.'); save('Other', 'cache separate.', '/other');
  const view = render(<Harness />); open();
  fireEvent.click(screen.getByRole('checkbox'));
  view.rerender(<Harness query="cache changed" />);
  expect(screen.getByLabelText('Selected passages').textContent).toBe('0');
  fireEvent.click(screen.getByRole('checkbox'));
  startNote();
  fireEvent.change(noteTitle(), { target: { value: 'Unsaved private title' } });
  fireEvent.change(noteText(), { target: { value: 'Unsaved private draft' } });
  view.rerender(<Harness directory="/other" query="cache changed" />); open(); startNote();
  expect(screen.getByLabelText('Selected passages').textContent).toBe('0');
  expect(noteTitle().value).toBe('');
  expect(noteText().value).toBe('');
  expect(screen.queryByText('First')).toBeNull();
  expect(screen.getByRole('checkbox').getAttribute('aria-label')).toContain('Other');
});

it('renders imported HTML as literal text with no executable elements', () => {
  importMemorySnapshots('/repo', [{ name: 'Markup.md', text: 'cache <img src=x onerror="bad()"><script>bad()</script>' }], null);
  const { container } = render(<Harness />); open();
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('script')).toBeNull();
  expect(screen.getByText(/cache <img src=x/).tagName).toBe('PRE');
});

it('reports no unrelated matches and asks for a task when empty', () => {
  save('Bread', 'Use flour and water.');
  const view = render(<Harness />); open();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.getByText(/No matching passages/)).toBeTruthy();
  view.rerender(<Harness query="" />);
  expect(screen.getByText(/Enter the handoff task/)).toBeTruthy();
});

it('rejects unsafe notes and keeps drafts for correction', () => {
  render(<Harness />); open(); startNote();
  fireEvent.change(noteTitle(), { target: { value: 'Unsafe source' } });
  const synthetic = 'API_KEY=' + 'x'.repeat(24);
  fireEvent.change(noteText(), { target: { value: synthetic } });
  fireEvent.click(screen.getByRole('button', { name: 'Save knowledge note' }));
  expect(screen.getByRole('alert').textContent).toContain('secret');
  expect(noteText().value).toBe(synthetic);
  expect(loadSharedMemory('/repo').sources).toEqual([]);
});

it('rejects extension, MIME, oversized, binary and sensitive imports without partially writing other files', async () => {
  render(<Harness />); open();
  for (const file of [new File(['cache'], 'image.png'), new File(['cache'], 'binary.md', { type: 'application/octet-stream' }), new File(['x'.repeat(MEMORY_SOURCE_LIMIT * 3 + 1)], 'Large.md')]) {
    fireEvent.change(input(), { target: { files: [file] } });
    expect(screen.getByRole('alert').textContent).toContain('plain .md or .txt');
    expect(loadSharedMemory('/repo').sources).toEqual([]);
  }
  for (const file of [new File(['cache\u0000bad'], 'Binary.md'), new File(['cache safe text'], 'secrets.md')]) {
    fireEvent.change(input(), { target: { files: [new File(['cache valid'], 'Good.md'), file] } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/binary|secret/));
    expect(loadSharedMemory('/repo').sources).toEqual([]);
  }
});

it('keeps a draft and saved data when storage rejects a write', () => {
  render(<Harness />); open(); startNote();
  fireEvent.change(noteTitle(), { target: { value: 'Draft' } });
  fireEvent.change(noteText(), { target: { value: 'cache unsaved' } });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  fireEvent.click(screen.getByRole('button', { name: 'Save knowledge note' }));
  expect(screen.getByRole('alert').textContent).toContain('not saved');
  expect(noteText().value).toBe('cache unsaved');
  expect(loadSharedMemory('/repo').sources).toEqual([]);
});

it('reflects other-window edits, clears stale consent and blocks dirty editor writes until reload', () => {
  save('Original', 'cache original');
  render(<Harness />); open();
  fireEvent.click(screen.getByRole('checkbox'));
  startNote();
  fireEvent.change(noteTitle(), { target: { value: 'Draft' } });
  fireEvent.change(noteText(), { target: { value: 'cache unsaved draft' } });
  const source = loadSharedMemory('/repo').sources[0];
  const record = JSON.parse(localStorage.getItem(sharedMemoryStorageKey('/repo')!)!);
  record.sources[0] = { ...source, text: 'cache external update', revision: crypto.randomUUID() };
  localStorage.setItem(sharedMemoryStorageKey('/repo')!, JSON.stringify(record));
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: sharedMemoryStorageKey('/repo') })); });
  expect(screen.getByLabelText('Selected passages').textContent).toBe('0');
  expect(screen.getByRole('alert').textContent).toContain('changed elsewhere');
  expect(noteText().value).toBe('cache unsaved draft');
  expect((screen.getByRole('button', { name: 'Save knowledge note' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Reload knowledge library' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(noteText().value).toBe('cache unsaved draft');
});

it('shows storage failure and permits explicit recovery from corrupt records', () => {
  localStorage.setItem(sharedMemoryStorageKey('/repo')!, '{broken');
  render(<Harness />); open();
  expect(screen.getByRole('alert').textContent).toContain('unreadable');
  expect(input().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Remove saved library' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(localStorage.getItem(sharedMemoryStorageKey('/repo')!)).toBeNull();
});

it('disables editing, import and selection while the parent is busy', () => {
  save('Existing', 'cache notes');
  const initial = searchSharedMemory('/repo', 'cache');
  render(<Harness initial={initial} disabled />); open(); startNote();
  expect(input().matches(':disabled')).toBe(true);
  expect(noteText().matches(':disabled')).toBe(true);
  for (const button of screen.getAllByRole('button')) expect(button.matches(':disabled')).toBe(true);
  expect(screen.getByRole('checkbox').matches(':disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Remove Existing' }));
  expect(loadSharedMemory('/repo').sources).toHaveLength(1);
});

it('discards a pending snapshot read after project change without writing to either project', async () => {
  let finish: (() => void) | undefined;
  vi.spyOn(FileReader.prototype, 'readAsText').mockImplementation(function (this: FileReader) {
    finish = () => { Object.defineProperty(this, 'result', { value: 'cache delayed import', configurable: true }); this.onload?.call(this, new ProgressEvent('load') as ProgressEvent<FileReader>); };
  });
  const view = render(<Harness />); open();
  fireEvent.change(input(), { target: { files: [new File(['cache delayed import'], 'Delayed.md')] } });
  expect(screen.getByRole('status').textContent).toContain('Reading');
  view.rerender(<Harness directory="/other" />);
  await act(async () => { finish?.(); });
  expect(loadSharedMemory('/repo').sources).toEqual([]);
  expect(loadSharedMemory('/other').sources).toEqual([]);
});
