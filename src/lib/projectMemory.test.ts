import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearProjectMemory, loadProjectMemory, normalizeProjectMemoryDirectory,
  PROJECT_MEMORY_LIMIT, readProjectMemory, saveProjectMemory,
} from './projectMemory';

const key = (directory: string) => `relay-project-memory:v1:${encodeURIComponent(directory)}`;
const save = (directory: string, text: string) => saveProjectMemory(directory, text, loadProjectMemory(directory).revision);
const stored = (text: unknown, extra = {}) => JSON.stringify({ version: 1, directory: '/repo', text, ...extra });
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('project memory', () => {
  it('normalizes absolute Windows spellings without merging other project folders', () => {
    expect(save('C:\\Work\\Relay\\', 'Use the existing test runner.').ok).toBe(true);
    expect(readProjectMemory('c:/work/./relay')).toBe('Use the existing test runner.');
    expect(readProjectMemory('C:/work/other/../relay/')).toBe('Use the existing test runner.');
    for (const folder of ['C:/work/relay-fork', 'C:/work/relay/worktree', 'D:/work/relay', '/work/relay']) {
      expect(readProjectMemory(folder)).toBe('');
    }
  });

  it('keeps worktrees, projects, literal percent escapes and POSIX case distinct', () => {
    for (const folder of ['/repo', '/repo/feature', '/Repo', '/repo%2Ffeature', '/other']) expect(save(folder, folder).ok).toBe(true);
    for (const folder of ['/repo', '/repo/feature', '/Repo', '/repo%2Ffeature', '/other']) expect(readProjectMemory(folder)).toBe(folder);
    expect(save('/repo/feature/../', 'New root decisions.').ok).toBe(true);
    expect(readProjectMemory('/repo')).toBe('New root decisions.');
    expect(readProjectMemory('/repo/feature')).toBe('/repo/feature');
  });

  it('normalizes UNC shares and preserves distinct share boundaries', () => {
    expect(save('\\\\Server\\Share\\Project\\', 'Check accessibility next.').ok).toBe(true);
    expect(readProjectMemory('//server/share/project')).toBe('Check accessibility next.');
    expect(readProjectMemory('//server/other/project')).toBe('');
    expect(normalizeProjectMemoryDirectory('//server/share/..')).toBeNull();
  });

  it.each(['', 'repo', './repo', '../repo', '~/repo', 'C:repo', 'file:///repo', '/../../repo', 'C:/../../repo', '\\\\?\\C:\\repo', 'C:/repo.', 'C:/repo ', '/repo\u0000x', '/repo\ud800'])('rejects invalid or ambiguous directory %j without storage access', directory => {
    const get = vi.spyOn(Storage.prototype, 'getItem');
    expect(normalizeProjectMemoryDirectory(directory)).toBeNull();
    expect(readProjectMemory(directory)).toBe('');
    expect(saveProjectMemory(directory, 'Notes.', null).ok).toBe(false);
    expect(get).not.toHaveBeenCalled();
  });

  it('persists plain text across a new module instance and reads the current record every time', async () => {
    expect(save('/repo', '  Decision: keep local storage.\nNext: check Safari.  ').ok).toBe(true);
    vi.resetModules();
    const reopened = await import('./projectMemory');
    expect(reopened.readProjectMemory('/repo')).toBe('Decision: keep local storage.\nNext: check Safari.');
    localStorage.setItem(key('/repo'), stored('Updated externally.'));
    expect(reopened.readProjectMemory('/repo')).toBe('Updated externally.');
    localStorage.removeItem(key('/repo'));
    expect(reopened.readProjectMemory('/repo')).toBe('');
  });

  it('bounds text without truncation and clears only the selected folder', () => {
    expect(save('/repo', 'x'.repeat(PROJECT_MEMORY_LIMIT)).ok).toBe(true);
    expect(save('/repo', 'x'.repeat(PROJECT_MEMORY_LIMIT + 1)).ok).toBe(false);
    expect(readProjectMemory('/repo')).toHaveLength(PROJECT_MEMORY_LIMIT);
    save('/other', 'Keep this.');
    expect(clearProjectMemory('/repo', loadProjectMemory('/repo').revision).ok).toBe(true);
    expect(readProjectMemory('/repo')).toBe('');
    expect(localStorage.getItem(key('/repo'))).toBeNull();
    expect(readProjectMemory('/other')).toBe('Keep this.');
    expect(save('/other', '  \n  ').ok).toBe(true);
    expect(readProjectMemory('/other')).toBe('');
  });

  it('rejects generated credential-shaped text before persistence and rechecks stored data', () => {
    const synthetic = [
      'sk-' + 'a'.repeat(24),
      'ghp_' + 'b'.repeat(36),
      'API_KEY=' + 'c'.repeat(24),
      'password: ' + 'd'.repeat(16),
      'Authorization: Bearer ' + 'e'.repeat(24),
      'https://example:' + 'f'.repeat(12) + '@example.invalid',
      ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' '),
      'eyJ' + 'g'.repeat(12) + '.' + 'h'.repeat(12) + '.' + 'i'.repeat(12),
    ];
    save('/repo', 'Safe decision.');
    const set = vi.spyOn(Storage.prototype, 'setItem');
    for (const value of synthetic) {
      const result = save('/repo', value);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('secret');
      expect(readProjectMemory('/repo')).toBe('Safe decision.');
    }
    expect(set).not.toHaveBeenCalled();
    set.mockRestore();
    localStorage.setItem(key('/repo'), stored(synthetic[0]));
    expect(readProjectMemory('/repo')).toBe('');
    expect(loadProjectMemory('/repo').error).toContain('unsafe');
  });

  it('rejects control characters while allowing useful plain text and code identifiers', () => {
    expect(save('/repo', 'Decisions:\n\tUse apiKey from the OS manager.\nNext: validate input.').ok).toBe(true);
    expect(save('/repo', 'terminal\u001b[31moutput').ok).toBe(false);
    expect(readProjectMemory('/repo')).toContain('Use apiKey');
  });

  it.each([
    '{broken', 'null', '[]', '42', stored(12), stored('wrong folder', { directory: '/other' }),
    stored('future schema', { version: 2 }), stored('x'.repeat(PROJECT_MEMORY_LIMIT + 1)),
  ])('keeps malformed or foreign records out of handoffs and permits explicit replacement %#', raw => {
    localStorage.setItem(key('/repo'), raw);
    expect(readProjectMemory('/repo')).toBe('');
    const loaded = loadProjectMemory('/repo');
    expect(loaded.error).toContain('unreadable');
    expect(saveProjectMemory('/repo', 'Replacement decision.', loaded.revision).ok).toBe(true);
    expect(readProjectMemory('/repo')).toBe('Replacement decision.');
  });

  it('does not overwrite or clear newer saved notes from a stale editor', () => {
    save('/repo', 'Original.');
    const stale = loadProjectMemory('/repo').revision;
    save('/repo', 'Newer notes.');
    expect(saveProjectMemory('/repo', 'Old draft.', stale).ok).toBe(false);
    expect(clearProjectMemory('/repo', stale).ok).toBe(false);
    expect(readProjectMemory('/repo')).toBe('Newer notes.');
  });

  it('returns empty and exposes an honest status when local storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(readProjectMemory('/repo')).toBe('');
    expect(loadProjectMemory('/repo')).toMatchObject({ available: false, text: '', error: expect.stringContaining('unavailable') });
    expect(saveProjectMemory('/repo', 'Unsaved notes.', null).ok).toBe(false);
  });

  it('does not report success when save or clear is blocked', () => {
    save('/repo', 'Retained notes.');
    const revision = loadProjectMemory('/repo').revision;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(saveProjectMemory('/repo', 'Unsaved changes.', revision).ok).toBe(false);
    expect(readProjectMemory('/repo')).toBe('Retained notes.');
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(clearProjectMemory('/repo', revision).ok).toBe(false);
    expect(readProjectMemory('/repo')).toBe('Retained notes.');
  });
});
