import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { loadSharedMemory, saveMemoryNote, syncMemorySnapshots, type MemoryHit } from '../lib/sharedMemory';
import { SharedMemory } from './SharedMemory';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const save = (title: string, text: string, directory = '/repo') => saveMemoryNote(directory, { title, text }, loadSharedMemory(directory).revision);
const linked = () => syncMemorySnapshots('/repo', 'obsidian', '/notes', [{ name: 'Linked.md', text: 'cache old linked snapshot.' }], loadSharedMemory('/repo').revision);
function Harness({ directory = '/repo', query = 'cache', disabled = false }: { directory?: string; query?: string; disabled?: boolean }) {
  const [selected, setSelected] = useState<MemoryHit[]>([]);
  return <><SharedMemory directory={directory} query={query} selected={selected} onChange={setSelected} disabled={disabled} /><span aria-label="Selected passages">{selected.length}</span></>;
}
const open = () => fireEvent.click(screen.getByText('Shared knowledge'));
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const deferred = () => { let resolve!: (value: unknown) => void; const promise = new Promise<unknown>(finish => { resolve = finish; }); return { promise, resolve }; };
beforeEach(() => { localStorage.clear(); ipc.mockReset(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('performs no native reads, indexing or semantic search while opening or editing the query', () => {
  save('Keyword', 'cache still works offline.');
  const view = render(<Harness />); open();
  expect(screen.getByRole('checkbox')).toBeTruthy();
  expect(screen.getByText(/Snapshots update only when requested/)).toBeTruthy();
  view.rerender(<Harness query="cache changed" />);
  expect(ipc).not.toHaveBeenCalled();
});

it('links and refreshes explicitly, removes obsolete snapshots, preserves manual notes and clears consent', async () => {
  save('Manual', 'cache manual note.'); linked();
  render(<Harness />); open();
  fireEvent.click(screen.getAllByRole('checkbox')[0]);
  ipc.mockResolvedValueOnce({ root: '/notes', items: [{ name: 'New.md', text: 'cache new linked file.' }], skipped: 2 });
  click('Link Obsidian folder');
  await waitFor(() => expect(loadSharedMemory('/repo').sources.some(source => source.title === 'New.md')).toBe(true));
  expect(ipc).toHaveBeenCalledWith('relay_read_sources', { directory: '/repo', query: 'cache', kind: 'obsidian', choose: true });
  expect(loadSharedMemory('/repo').sources.map(source => source.title)).toEqual(['Manual', 'New.md']);
  expect(screen.getByLabelText('Selected passages').textContent).toBe('0');
  expect(screen.getByRole('status').textContent).toContain('2 skipped');
  ipc.mockResolvedValueOnce({ root: '/notes', items: [], skipped: 0 });
  click('Refresh Obsidian');
  await waitFor(() => expect(loadSharedMemory('/repo').sources).toHaveLength(1));
  expect(ipc).toHaveBeenLastCalledWith('relay_read_sources', expect.objectContaining({ choose: false }));
});

it('reads only explicit Graphify snapshots for the current query and preserves the other provider', async () => {
  linked();
  render(<Harness />); open();
  ipc.mockResolvedValueOnce({ root: '/repo/graphify-out', items: [{ name: 'Graphify.md', text: 'cacheSymbol calls storage at src/cache.ts:4.' }], skipped: 0 });
  click('Refresh Graphify');
  await waitFor(() => expect(loadSharedMemory('/repo').sources).toHaveLength(2));
  expect(ipc).toHaveBeenCalledWith('relay_read_sources', { directory: '/repo', query: 'cache', kind: 'graphify', choose: false });
  expect(loadSharedMemory('/repo').sources.filter(source => source.provider === 'obsidian')).toHaveLength(1);
});

it('disconnects folder access and removes only linked Obsidian snapshots', async () => {
  save('Manual', 'cache manual.'); linked();
  render(<Harness />); open();
  ipc.mockResolvedValueOnce(null);
  click('Disconnect Obsidian');
  await waitFor(() => expect(loadSharedMemory('/repo').sources).toHaveLength(1));
  expect(ipc).toHaveBeenCalledWith('relay_disconnect_sources', { directory: '/repo', kind: 'obsidian' });
  expect(loadSharedMemory('/repo').sources[0].title).toBe('Manual');
  expect(screen.getByRole('status').textContent).toContain('disconnected');
});

it.each(['Link Obsidian folder', 'Refresh Obsidian', 'Refresh Graphify', 'Disconnect Obsidian'])('keeps saved sources on native error: %s', async label => {
  linked();
  const before = loadSharedMemory('/repo').revision;
  render(<Harness />); open();
  ipc.mockRejectedValueOnce(new Error('Local read cancelled or unavailable.'));
  click(label);
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('cancelled or unavailable'));
  expect(loadSharedMemory('/repo').revision).toBe(before);
});

it('shows zero-keyword semantic matches only after explicit local search and allows exact selection', async () => {
  save('Transport', 'Automobiles need petrol to travel.');
  render(<Harness query="vehicle fuel" />); open();
  expect(screen.queryByRole('checkbox')).toBeNull();
  ipc.mockResolvedValueOnce({ matches: [{ index: 0, score: 0.83 }], cached: 1 });
  click('Search by meaning locally');
  await waitFor(() => expect(screen.getByRole('checkbox')).toBeTruthy());
  expect(screen.getByRole('status').textContent).toContain('1 cached');
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByLabelText('Selected passages').textContent).toBe('1');
});

it('shows a local-model error and leaves keyword search and selection usable', async () => {
  save('Keyword', 'cache works without the model.');
  render(<Harness />); open();
  ipc.mockRejectedValueOnce(new Error('Model is not installed.'));
  click('Search by meaning locally');
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Keyword search still works'));
  expect(screen.getByRole('alert').textContent).toContain('not installed');
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByLabelText('Selected passages').textContent).toBe('1');
});

it('rejects malformed provider snapshots without losing previous saved content', async () => {
  linked(); const before = loadSharedMemory('/repo').revision;
  render(<Harness />); open();
  ipc.mockResolvedValueOnce({ root: '/notes', items: [{ name: 'Unsafe.md', text: 'word '.repeat(4801) }], skipped: 0 });
  click('Refresh Obsidian');
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('within 24000'));
  expect(loadSharedMemory('/repo').revision).toBe(before);
});

it.each(['query', 'project', 'revision', 'busy'])('discards pending semantic results after %s changes', async change => {
  save('Transport', 'Automobiles need petrol.');
  const result = deferred(); ipc.mockReturnValueOnce(result.promise);
  const view = render(<Harness query="vehicle fuel" />); open();
  click('Search by meaning locally');
  if (change === 'query') view.rerender(<Harness query="different topic" />);
  if (change === 'project') { view.rerender(<Harness directory="/other" query="vehicle fuel" />); open(); }
  if (change === 'revision') act(() => { save('Added', 'Additional unrelated note.'); });
  if (change === 'busy') view.rerender(<Harness query="vehicle fuel" disabled />);
  await act(async () => { result.resolve({ matches: [{ index: 0, score: 0.8 }], cached: 0 }); });
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByText(/search complete/)).toBeNull();
  expect(screen.getByLabelText('Selected passages').textContent).toBe('0');
});

it.each(['query', 'project', 'revision', 'busy'])('discards pending provider imports after %s changes', async change => {
  const result = deferred(); ipc.mockReturnValueOnce(result.promise);
  const view = render(<Harness />); open(); click('Refresh Obsidian');
  if (change === 'query') view.rerender(<Harness query="different" />);
  if (change === 'project') view.rerender(<Harness directory="/other" />);
  if (change === 'revision') act(() => { save('Current', 'Keep this edit.'); });
  if (change === 'busy') view.rerender(<Harness disabled />);
  await act(async () => { result.resolve({ root: '/notes', items: [{ name: 'Late.md', text: 'cache stale snapshot.' }], skipped: 0 }); });
  expect(loadSharedMemory('/repo').sources.some(source => source.provider)).toBe(false);
  expect(loadSharedMemory('/other').sources).toEqual([]);
});

it.each(['query', 'busy'])('invalidates pending search even if %s returns to its original value', async change => {
  save('Transport', 'Automobiles need petrol.');
  const result = deferred(); ipc.mockReturnValueOnce(result.promise);
  const view = render(<Harness query="vehicle fuel" />); open(); click('Search by meaning locally');
  view.rerender(<Harness query={change === 'query' ? 'different' : 'vehicle fuel'} disabled={change === 'busy'} />);
  view.rerender(<Harness query="vehicle fuel" />);
  await act(async () => { result.resolve({ matches: [{ index: 0, score: 0.8 }], cached: 0 }); });
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByText(/search complete/)).toBeNull();
});

it('finishes disconnect cleanup in the original folder after switching projects', async () => {
  save('Manual', 'cache manual.'); linked();
  save('Other', 'cache other project.', '/other');
  const result = deferred(); ipc.mockReturnValueOnce(result.promise);
  const view = render(<Harness />); open(); click('Disconnect Obsidian');
  view.rerender(<Harness directory="/other" />);
  await act(async () => { result.resolve(null); });
  expect(loadSharedMemory('/repo').sources.map(source => source.title)).toEqual(['Manual']);
  expect(loadSharedMemory('/other').sources.map(source => source.title)).toEqual(['Other']);
});

it('removes prior semantic completion evidence when the current task changes', async () => {
  save('Transport', 'Automobiles need petrol.');
  ipc.mockResolvedValueOnce({ matches: [{ index: 0, score: 0.8 }], cached: 1 });
  const view = render(<Harness query="vehicle fuel" />); open(); click('Search by meaning locally');
  await waitFor(() => expect(screen.getByText(/search complete/)).toBeTruthy());
  view.rerender(<Harness query="different topic" />);
  expect(screen.queryByText(/search complete/)).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
});
