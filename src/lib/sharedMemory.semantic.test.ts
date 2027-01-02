import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  clearMemoryProvider, formatMemoryContext, fuseMemoryMatches, importMemorySnapshots,
  isMemorySelectionCurrent, loadSharedMemory, saveMemoryNote, searchSemanticMemory,
  searchSharedMemory, syncMemorySnapshots,
} from './sharedMemory';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const library = () => loadSharedMemory('/repo');
const save = (title: string, text: string) => saveMemoryNote('/repo', { title, text }, library().revision);
const sync = (provider: 'obsidian' | 'graphify', items: { name: string; text: string }[], root = '/notes') => syncMemorySnapshots('/repo', provider, root, items, library().revision);
beforeEach(() => { localStorage.clear(); ipc.mockReset(); });
afterEach(() => vi.restoreAllMocks());

describe('linked provider snapshots', () => {
  it('reports silent storage failures without claiming a provider refresh or removal succeeded', () => {
    sync('obsidian', [{ name: 'Original.md', text: 'Keep original.' }]);
    const before = library().revision;
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {});
    expect(sync('obsidian', [{ name: 'Changed.md', text: 'Unsaved replacement.' }]).ok).toBe(false);
    expect(library().revision).toBe(before);
    write.mockRestore();
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {});
    expect(clearMemoryProvider('/repo', 'obsidian', library().revision).ok).toBe(false);
    expect(library().revision).toBe(before);
  });

  it('refreshes only the requested provider, preserves manual sources and removes obsolete linked files', () => {
    save('Manual', 'Manually approved notes.');
    importMemorySnapshots('/repo', [{ name: 'Decision.md', text: 'Imported copy.' }], library().revision);
    expect(sync('obsidian', [{ name: 'Decision.md', text: 'Old cache rule.' }, { name: 'Gone.md', text: 'Old removed content.' }]).ok).toBe(true);
    expect(sync('graphify', [{ name: 'Graphify.md', text: 'symbol A calls B.' }], '/repo/graphify-out').ok).toBe(true);
    const previous = library();
    const old = previous.sources.find(source => source.provider === 'obsidian' && source.fileName === 'Decision.md')!;
    expect(sync('obsidian', [{ name: 'Decision.md', text: 'New cache rule.' }]).ok).toBe(true);
    expect(library().sources).toHaveLength(4);
    expect(library().sources.find(source => source.id === old.id)).toMatchObject({ text: 'New cache rule.', provider: 'obsidian', root: '/notes' });
    expect(library().sources.find(source => source.id === old.id)?.revision).not.toBe(old.revision);
    expect(library().sources.filter(source => !source.provider)).toEqual(previous.sources.filter(source => !source.provider));
    expect(library().sources.find(source => source.provider === 'graphify')).toEqual(previous.sources.find(source => source.provider === 'graphify'));
    expect(library().sources.some(source => source.title === 'Gone.md')).toBe(false);
  });

  it('keeps unchanged snapshot identity and invalidates selection when content or root changes', () => {
    sync('obsidian', [{ name: 'Decision.md', text: 'cache uses bounded storage.' }]);
    const [hit] = searchSharedMemory('/repo', 'cache');
    expect(sync('obsidian', [{ name: 'Decision.md', text: 'cache uses bounded storage.' }]).ok).toBe(true);
    expect(isMemorySelectionCurrent('/repo', 'cache', [hit])).toBe(true);
    sync('obsidian', [{ name: 'Decision.md', text: 'cache uses bounded storage.' }], '/different-notes');
    expect(isMemorySelectionCurrent('/repo', 'cache', [hit])).toBe(false);
    const source = library().sources[0];
    expect(saveMemoryNote('/repo', { id: source.id, title: 'Changed', text: 'Manual edit.' }, library().revision).ok).toBe(false);
  });

  it('accepts empty refreshes and disconnect removes only linked provider sources', () => {
    save('Manual', 'Keep this note.');
    sync('obsidian', [{ name: 'Notes.md', text: 'Copied notes.' }]);
    sync('graphify', [{ name: 'Graphify.md', text: 'Symbols.' }]);
    expect(sync('graphify', []).ok).toBe(true);
    expect(library().sources.map(source => source.title)).toEqual(['Manual', 'Notes.md']);
    expect(clearMemoryProvider('/repo', 'obsidian', library().revision).ok).toBe(true);
    expect(library().sources.map(source => source.title)).toEqual(['Manual']);
    expect(loadSharedMemory('/other').sources).toEqual([]);
  });

  it('rejects invalid, duplicate, unsafe, over-limit and stale refreshes atomically', () => {
    sync('obsidian', [{ name: 'Original.md', text: 'Keep original.' }]);
    const before = library();
    for (const snapshots of [
      [{ name: 'secrets.md', text: 'unsafe' }],
      [{ name: 'A.md', text: 'First.' }, { name: 'a.md', text: 'Duplicate.' }],
      [{ name: 'Long.md', text: 'word '.repeat(4801) }],
      Array.from({ length: 9 }, (_, index) => ({ name: `${index}.md`, text: 'Too many.' })),
    ]) {
      expect(sync('obsidian', snapshots).ok).toBe(false);
      expect(library().revision).toBe(before.revision);
    }
    expect(sync('obsidian', [], 'relative').ok).toBe(false);
    save('New note', 'Another editor wrote.');
    const current = library().revision;
    expect(syncMemorySnapshots('/repo', 'obsidian', '/notes', [], before.revision).ok).toBe(false);
    expect(library().revision).toBe(current);
  });
});

describe('explicit local semantic retrieval', () => {
  it.each([898, 899, 900])('keeps whole Unicode across the passage limit after %i ASCII characters without losing text or citations', async prefixLength => {
    const emoji = String.fromCodePoint(0x1f680);
    const text = 'a'.repeat(prefixLength) + emoji + ' cache tail.';
    expect(save('Boundary', text).ok).toBe(true);
    ipc.mockResolvedValueOnce({ matches: [{ index: 0, score: 0.8 }, { index: 1, score: 0.7 }], cached: 0 });
    const result = await searchSemanticMemory('/repo', 'meaning search');
    const payload = ipc.mock.calls[0][1] as { passages: string[] };
    expect(payload.passages).toHaveLength(2);
    for (const passage of payload.passages) expect(() => encodeURIComponent(passage)).not.toThrow();
    expect(result.hits).toHaveLength(2);
    expect(result.hits.map(hit => hit.text).join('')).toBe(text);
    expect(result.hits[0].text.length).toBe(prefixLength === 899 ? 899 : 900);
    expect(result.hits.every(hit => hit.text.length <= 900)).toBe(true);
    expect(result.hits.map(hit => hit.text).join('').split(emoji)).toHaveLength(2);
    for (const hit of result.hits) {
      expect(hit).toMatchObject({ startLine: 1, endLine: 1 });
      expect(hit.citation).toBe(`[source:${hit.sourceId}:L1-L1]`);
      expect(() => encodeURIComponent(hit.text)).not.toThrow();
    }
    expect(isMemorySelectionCurrent('/repo', 'meaning search', result.hits)).toBe(true);
    expect(formatMemoryContext(result.hits)).toContain(emoji);
    expect(library().sources[0].text).toBe(text);
  });

  it.each([98, 99, 100])('keeps whole Unicode at the heading limit after %i ASCII characters and retains the full cited source text', async prefixLength => {
    const emoji = String.fromCodePoint(0x1f680);
    const heading = 'h'.repeat(prefixLength) + emoji + ' remaining heading';
    const text = `# ${heading}\ncache body under heading.`;
    const expectedHeading = prefixLength === 98 ? 'h'.repeat(98) + emoji : 'h'.repeat(prefixLength);
    expect(save('Boundary', text).ok).toBe(true);
    ipc.mockResolvedValueOnce({ matches: [{ index: 0, score: 0.8 }], cached: 0 });
    const result = await searchSemanticMemory('/repo', 'meaning search');
    const payload = ipc.mock.calls[0][1] as { passages: string[] };
    expect(payload.passages).toEqual([`Boundary\n${expectedHeading}\n${text}`]);
    expect(() => encodeURIComponent(payload.passages[0])).not.toThrow();
    expect(result.hits).toHaveLength(1);
    const hit = result.hits[0];
    expect(hit).toMatchObject({ heading: expectedHeading, text, startLine: 1, endLine: 2 });
    expect(hit.heading.length).toBeLessThanOrEqual(100);
    expect(hit.citation).toBe(`[source:${hit.sourceId}:L1-L2]`);
    expect(isMemorySelectionCurrent('/repo', 'meaning search', result.hits)).toBe(true);
    expect(formatMemoryContext(result.hits)).toContain(emoji);
    expect(library().sources[0].text).toBe(text);
  });

  it('does no IPC for normal keyword search and preserves zero-overlap semantic hits through exact selection and formatting', async () => {
    save('Transport', 'Automobiles need petrol to travel.');
    expect(searchSharedMemory('/repo', 'vehicle fuel')).toEqual([]);
    expect(ipc).not.toHaveBeenCalled();
    ipc.mockResolvedValueOnce({ matches: [{ index: 0, score: 0.83 }], cached: 0 });
    const result = await searchSemanticMemory('/repo', 'vehicle fuel');
    expect(ipc).toHaveBeenCalledWith('relay_semantic_search', { directory: '/repo', query: 'vehicle fuel', passages: ['Transport\n\nAutomobiles need petrol to travel.'] });
    expect(result.hits).toHaveLength(1);
    expect(isMemorySelectionCurrent('/repo', 'vehicle fuel', result.hits)).toBe(true);
    const context = formatMemoryContext(result.hits);
    expect(context).toContain('Automobiles need petrol');
    expect(context).toContain(result.hits[0].citation);
    expect(isMemorySelectionCurrent('/repo', 'vehicle fuel ', result.hits)).toBe(false);
    expect(isMemorySelectionCurrent('/other', 'vehicle fuel', result.hits)).toBe(false);
    expect(isMemorySelectionCurrent('/repo', 'vehicle fuel', [{ ...result.hits[0], text: 'Forged.' }])).toBe(false);
  });

  it('excludes low-scoring semantic-only matches while keeping lexical matches and empty results honest', async () => {
    save('Transport', 'Automobiles need petrol.');
    save('Cache', 'cache uses bounded storage.');
    ipc.mockResolvedValueOnce({ matches: [{ index: 0, score: 0.249 }, { index: 1, score: -0.005 }], cached: 0 });
    expect((await searchSemanticMemory('/repo', 'vehicle fuel')).hits).toEqual([]);
    ipc.mockResolvedValueOnce({ matches: [{ index: 0, score: 0.214 }, { index: 1, score: 0.1 }], cached: 2 });
    expect((await searchSemanticMemory('/repo', 'cache')).hits.map(hit => hit.sourceTitle)).toEqual(['Cache']);
    ipc.mockResolvedValueOnce({ matches: [{ index: 0, score: 0.25 }], cached: 2 });
    expect((await searchSemanticMemory('/repo', 'vehicle fuel')).hits.map(hit => hit.sourceTitle)).toEqual(['Transport']);
  });

  it('fuses ranks deterministically, rewarding results supported by both methods', () => {
    save('First', 'cache first.'); save('Second', 'cache second.'); save('Third', 'cache third.');
    const hits = searchSharedMemory('/repo', 'cache');
    const fused = fuseMemoryMatches([hits[0], hits[1]], [hits[2], hits[1]]);
    expect(fused.map(hit => hit.id)).toEqual([hits[1].id, hits[2].id, hits[0].id]);
  });

  it('caps input deterministically and reports passage and query limits', async () => {
    save('Many', Array.from({ length: 300 }, (_, index) => `Sentence ${index}.`).join('\n\n'));
    const query = 'question '.repeat(900);
    ipc.mockResolvedValue({ matches: [{ index: 255, score: 0.5 }], cached: 256 });
    const result = await searchSemanticMemory('/repo', query);
    const payload = ipc.mock.calls[0][1] as { query: string; passages: string[] };
    expect(payload.query).toHaveLength(6000);
    expect(payload.passages).toHaveLength(256);
    expect(payload.passages.every(text => text.length <= 1150)).toBe(true);
    expect(payload.passages[255]).toContain('Sentence 255.');
    expect(result).toMatchObject({ indexed: 256, total: 300, cached: 256, queryLimited: true });
    expect(isMemorySelectionCurrent('/repo', query, result.hits)).toBe(true);
  });

  it('handles an empty library through explicit empty IPC and rejects invalid tasks without IPC', async () => {
    ipc.mockResolvedValue({ matches: [], cached: 0 });
    expect(await searchSemanticMemory('/repo', 'vehicle')).toMatchObject({ hits: [], indexed: 0, total: 0 });
    expect(ipc.mock.calls[0][1]).toMatchObject({ passages: [] });
    ipc.mockClear();
    for (const [directory, query] of [['relative', 'task'], ['/repo', ''], ['/repo', 'x'.repeat(32001)]]) await expect(searchSemanticMemory(directory, query)).rejects.toThrow();
    expect(ipc).not.toHaveBeenCalled();
  });

  it.each([
    null, {}, { matches: [], cached: -1 }, { matches: [], cached: 2 },
    { matches: [{ index: 1, score: 0.5 }], cached: 0 },
    { matches: [{ index: 0, score: Number.NaN }], cached: 0 },
    { matches: [{ index: 0, score: 2 }], cached: 0 },
    { matches: [{ index: 0, score: 0.5 }, { index: 0, score: 0.6 }], cached: 0 },
  ])('rejects malformed native responses without affecting keyword search: %j', async response => {
    save('Cache', 'cache decisions.');
    ipc.mockResolvedValueOnce(response);
    await expect(searchSemanticMemory('/repo', 'cache')).rejects.toThrow('Invalid local semantic');
    expect(searchSharedMemory('/repo', 'cache')).toHaveLength(1);
  });

  it('rejects changed-library responses and propagates local-worker failure without mutating sources', async () => {
    save('Transport', 'Automobiles need petrol.');
    let finish!: (value: unknown) => void;
    ipc.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const pending = searchSemanticMemory('/repo', 'vehicle fuel');
    save('New note', 'Keep current revision.');
    finish({ matches: [{ index: 0, score: 0.8 }], cached: 0 });
    await expect(pending).rejects.toThrow('changed during search');
    const before = library().revision;
    ipc.mockRejectedValueOnce(new Error('Model is not installed.'));
    await expect(searchSemanticMemory('/repo', 'vehicle fuel')).rejects.toThrow('not installed');
    expect(library().revision).toBe(before);
  });
});
