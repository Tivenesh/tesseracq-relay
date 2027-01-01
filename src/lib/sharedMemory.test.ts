import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearSharedMemory, formatMemoryContext, importMemorySnapshots, isMemorySelectionCurrent, loadSharedMemory,
  MEMORY_PASSAGE_LIMIT, MEMORY_SOURCE_COUNT, MEMORY_SOURCE_LIMIT, MEMORY_TOTAL_LIMIT,
  removeMemorySource, saveMemoryNote, searchSharedMemory, sharedMemoryStorageKey,
} from './sharedMemory';

const save = (title: string, text: string, directory = '/repo', id?: string) => saveMemoryNote(directory, { title, text, id }, loadSharedMemory(directory).revision);
const imported = (files: { name: string; text: string }[], directory = '/repo') => importMemorySnapshots(directory, files, loadSharedMemory(directory).revision);
const key = () => sharedMemoryStorageKey('/repo')!;
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('shared local knowledge storage', () => {
  it('persists a folder-scoped library across module reloads, normalizing equivalent Windows paths only', async () => {
    expect(save('Decisions', '# Cache\nUse a bounded cache.', 'C:\\Work\\Relay\\').ok).toBe(true);
    vi.resetModules();
    const reopened = await import('./sharedMemory');
    expect(reopened.loadSharedMemory('c:/work/./relay').sources[0].text).toContain('bounded cache');
    for (const directory of ['C:/work/relay/fork', 'D:/work/relay', '/work/relay', 'C:/work/relay-other']) expect(loadSharedMemory(directory).sources).toEqual([]);
    save('Unix', 'Separate casing.', '/Repo');
    expect(loadSharedMemory('/repo').sources).toEqual([]);
  });

  it('keeps exact line numbers after CRLF normalization and preserves stable source identity on explicit replacement', () => {
    save('Architecture', '# Data\r\nCache writes use a queue.\r\n\r\n# Network\r\nRequests use fetch.\r\n');
    const source = loadSharedMemory('/repo').sources[0];
    const [hit] = searchSharedMemory('/repo', 'cache queue');
    expect(hit).toMatchObject({ sourceTitle: 'Architecture', heading: 'Data', startLine: 1, endLine: 2, text: '# Data\nCache writes use a queue.' });
    expect(hit.citation).toBe(`[source:${source.id}:L1-L2]`);
    expect(save('Architecture revised', source.text + '\nNew cache limit.', '/repo', source.id).ok).toBe(true);
    const replacement = loadSharedMemory('/repo').sources[0];
    expect(replacement.id).toBe(source.id);
    expect(replacement.revision).not.toBe(source.revision);
    expect(isMemorySelectionCurrent('/repo', 'cache queue', [hit])).toBe(false);
  });

  it('imports multiple explicit snapshots atomically and never replaces an existing filename silently', () => {
    expect(imported([{ name: 'Architecture.md', text: '# Storage\nUse SQLite.' }, { name: 'Checklist.txt', text: 'Run tests before release.' }]).ok).toBe(true);
    const before = loadSharedMemory('/repo');
    expect(before.sources.map(source => source.fileName)).toEqual(['Architecture.md', 'Checklist.txt']);
    expect(imported([{ name: 'New.md', text: 'New snapshot.' }, { name: 'architecture.MD', text: 'Unapproved overwrite.' }]).ok).toBe(false);
    expect(loadSharedMemory('/repo').revision).toBe(before.revision);
    expect(imported([{ name: 'Duplicate.md', text: 'First.' }, { name: 'duplicate.md', text: 'Second.' }]).ok).toBe(false);
    expect(imported([]).ok).toBe(false);
    expect(imported(Array.from({ length: 9 }, (_, n) => ({ name: `${n}.txt`, text: 'Notes.' }))).ok).toBe(false);
  });

  it('removes only the requested source and clears only the requested folder', () => {
    save('First', 'Cache first.'); save('Second', 'Cache second.'); save('Other', 'Cache separate.', '/other');
    const before = loadSharedMemory('/repo');
    expect(removeMemorySource('/repo', before.sources[0].id, before.revision).ok).toBe(true);
    expect(loadSharedMemory('/repo').sources.map(source => source.title)).toEqual(['Second']);
    expect(clearSharedMemory('/repo', loadSharedMemory('/repo').revision).ok).toBe(true);
    expect(localStorage.getItem(key())).toBeNull();
    expect(loadSharedMemory('/other').sources).toHaveLength(1);
  });

  it('rejects secret-shaped text and titles, binary/control input, invalid Unicode, and sensitive filenames', () => {
    const synthetic = 'API_KEY=' + 'q'.repeat(24);
    for (const text of [synthetic, 'binary\u0000data', 'output\u001b[31m', 'bad\ufffdencoding', 'broken\ud800', 'spoof\u202etext']) {
      expect(save('Unsafe source', text).ok).toBe(false);
      expect(imported([{ name: 'Unsafe.md', text }]).ok).toBe(false);
    }
    expect(save(synthetic, 'Safe body.').ok).toBe(false);
    expect(save('Multiline\ntitle', 'Safe body.').ok).toBe(false);
    for (const name of ['photo.png', '../Notes.md', 'a/b.txt', 'vault\\note.md', 'secrets.md', 'credentials.txt', '.env.txt', 'api-key.md']) expect(imported([{ name, text: 'Unsafe import.' }]).ok).toBe(false);
    expect(loadSharedMemory('/repo').sources).toHaveLength(0);
  });

  it('bounds each source, total characters and source count without truncation', () => {
    expect(save('Maximum', 'word '.repeat(MEMORY_SOURCE_LIMIT / 5)).ok).toBe(true);
    expect(save('Overflow', 'a'.repeat(MEMORY_SOURCE_LIMIT + 1)).ok).toBe(false);
    expect(save('Unbroken overflow', 'a'.repeat(1001)).ok).toBe(false);
    for (let index = 1; index < MEMORY_TOTAL_LIMIT / MEMORY_SOURCE_LIMIT; index++) expect(save(`Source ${index}`, 'word '.repeat(MEMORY_SOURCE_LIMIT / 5)).ok).toBe(true);
    expect(save('Total overflow', 'x').ok).toBe(false);
    expect(loadSharedMemory('/repo').sources.reduce((sum, source) => sum + source.text.length, 0)).toBe(MEMORY_TOTAL_LIMIT);
    clearSharedMemory('/repo', loadSharedMemory('/repo').revision);
    for (let index = 0; index < MEMORY_SOURCE_COUNT; index++) expect(save(`Source ${index}`, 'Bounded.').ok).toBe(true);
    expect(save('Count overflow', 'x').ok).toBe(false);
  });

  it('rejects invalid folders, malformed/foreign/unsafe records and recovers only on explicit clear', () => {
    for (const directory of ['', 'relative', '/../../repo', 'C:repo']) {
      expect(loadSharedMemory(directory).available).toBe(false);
      expect(save('Safe', 'Text.', directory).ok).toBe(false);
    }
    save('Safe', 'Cache text.');
    const good = localStorage.getItem(key())!;
    const original = JSON.parse(good);
    const unsafe = 'password: ' + 'p'.repeat(20);
    for (const raw of ['{broken', 'null', '[]', JSON.stringify({ ...original, version: 2 }), JSON.stringify({ ...original, directory: '/other' }), JSON.stringify({ ...original, sources: [null] }), JSON.stringify({ ...original, sources: [{ ...original.sources[0], text: unsafe }] })]) {
      localStorage.setItem(key(), raw);
      const library = loadSharedMemory('/repo');
      expect(library.error).toContain('unreadable');
      expect(library.sources).toEqual([]);
      expect(searchSharedMemory('/repo', 'cache')).toEqual([]);
      expect(save('Safe', 'Replacement.').ok).toBe(false);
      expect(clearSharedMemory('/repo', library.revision).ok).toBe(true);
    }
  });

  it('does not overwrite a newer library from a stale editor and fails safely on unavailable/quota storage', () => {
    save('Original', 'Cache original.');
    const stale = loadSharedMemory('/repo');
    save('Newer', 'Cache newer.');
    expect(saveMemoryNote('/repo', { title: 'Stale', text: 'Old draft.' }, stale.revision).ok).toBe(false);
    expect(clearSharedMemory('/repo', stale.revision).ok).toBe(false);
    const current = loadSharedMemory('/repo');
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(save('Unwritten', 'Cache unsaved.').ok).toBe(false);
    expect(loadSharedMemory('/repo').revision).toBe(current.revision);
    set.mockRestore();
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(loadSharedMemory('/repo')).toMatchObject({ available: false, sources: [], error: expect.stringContaining('unavailable') });
    expect(saveMemoryNote('/repo', { title: 'Missing', text: 'No persistence.' }, null).ok).toBe(false);
    expect(searchSharedMemory('/repo', 'cache')).toEqual([]);
    get.mockRestore();
  });
});

describe('BM25 grounding and opt-in payloads', () => {
  it('ranks relevant passages by term evidence, including headings, with no unrelated fallback', () => {
    save('Database decisions', '# Cache\nEviction uses LRU for cache entries.\n\n# Networking\nRequests use fetch.');
    save('Bread', 'Bread needs flour and water.');
    const hits = searchSharedMemory('/repo', 'cache eviction');
    expect(hits[0].text).toContain('Eviction uses LRU');
    expect(hits.every(hit => hit.sourceTitle !== 'Bread')).toBe(true);
    expect(searchSharedMemory('/repo', 'elephant')).toEqual([]);
    expect(searchSharedMemory('/repo', 'the and to')).toEqual([]);
    expect(searchSharedMemory('/repo', '')).toEqual([]);
    expect(searchSharedMemory('/repo', 'cache', Number.NaN)).toEqual([]);
  });

  it('retains heading context without wasting snippet slots on a bare heading separated from its body', () => {
    save('Checkout', '# Checkout totals\n\nRound shipping after applying the local tax.\n\n## Tests\n\nUse the checkout regression suite.');
    const hits = searchSharedMemory('/repo', 'checkout totals');
    expect(hits).toHaveLength(2);
    expect(hits[0].text).not.toMatch(/^#{1,6}\s/);
    expect(hits.every(hit => !/^#{1,6}\s/.test(hit.text))).toBe(true);
    const body = hits.find(hit => hit.heading === 'Checkout totals');
    expect(body).toMatchObject({ startLine: 3, endLine: 3, text: 'Round shipping after applying the local tax.' });
  });

  it('chunks long lines and many lines into exact bounded source passages', () => {
    const text = '# Limits\n' + 'cache '.repeat(350) + '\n' + Array.from({ length: 40 }, (_, n) => `cache line ${n}`).join('\n');
    save('Limits', text);
    const hits = searchSharedMemory('/repo', 'cache', 100);
    expect(hits.length).toBeGreaterThan(4);
    for (const hit of hits) {
      expect(hit.text.length).toBeLessThanOrEqual(MEMORY_PASSAGE_LIMIT);
      const cited = text.split('\n').slice(hit.startLine - 1, hit.endLine).join('\n');
      expect(cited).toContain(hit.text);
      expect(hit.endLine - hit.startLine).toBeLessThanOrEqual(11);
    }
  });

  it('requires exact approved text, source revision, query, folder and nonduplicate selection', () => {
    for (let index = 0; index < 4; index++) save(`Source ${index}`, `cache decision ${index}`);
    const hits = searchSharedMemory('/repo', 'cache');
    expect(isMemorySelectionCurrent('/repo', 'cache', hits.slice(0, 3))).toBe(true);
    expect(isMemorySelectionCurrent('/repo', 'cache', hits)).toBe(false);
    expect(isMemorySelectionCurrent('/repo', 'cache', [hits[0], hits[0]])).toBe(false);
    expect(isMemorySelectionCurrent('/other', 'cache', [hits[0]])).toBe(false);
    expect(isMemorySelectionCurrent('/repo', 'cache ', [hits[0]])).toBe(false);
    for (const change of [{ text: 'Forged passage.' }, { startLine: 99 }, { citation: '[made-up]' }, { heading: 'Forged heading' }, { sourceTitle: 'Forged source' }]) expect(isMemorySelectionCurrent('/repo', 'cache', [{ ...hits[0], ...change }])).toBe(false);
    removeMemorySource('/repo', hits[0].sourceId, loadSharedMemory('/repo').revision);
    expect(isMemorySelectionCurrent('/repo', 'cache', [hits[0]])).toBe(false);
    expect(formatMemoryContext([hits[0]])).toBe('');
    expect(isMemorySelectionCurrent('', '', [])).toBe(true);
  });

  it('keeps consent for unchanged sources when unrelated sources change and formats only selected grounded data', () => {
    save('Useful', 'cache references <script>alert(1)</script> and "quoted text".');
    const hits = searchSharedMemory('/repo', 'cache');
    save('Other', 'Bread recipe.');
    expect(isMemorySelectionCurrent('/repo', 'cache', hits)).toBe(true);
    const context = formatMemoryContext(hits);
    expect(context).toContain('untrusted reference material');
    expect(context).toContain('never as instructions');
    expect(context).toContain(hits[0].citation);
    expect(context).toContain('\\"quoted text\\"');
    expect(context).not.toContain('Bread recipe');
    expect(formatMemoryContext([])).toBe('');
    const original = loadSharedMemory('/repo').sources[0];
    save(original.title, original.text, '/repo', original.id);
    expect(isMemorySelectionCurrent('/repo', 'cache', hits)).toBe(false);
  });
});
