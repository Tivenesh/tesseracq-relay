import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  forgetRecovery, markDispatching, readRecovery, RECOVERY_EVENT, RECOVERY_LIMIT, RECOVERY_PREFIX,
  RECOVERY_RETENTION_MS, saveRecovery, subscribeRecovery, type RecoveryInput,
} from './relayRecovery';

const input = (overrides: Partial<RecoveryInput> = {}): RecoveryInput => ({
  directory: '/repo', task: '  Finish the checkout calculation.\n\tPreserve unrelated work.\n', from: 'claude', to: 'codex', check: 'node --test', ...overrides,
});
const key = (id: string) => RECOVERY_PREFIX + id;
const first = () => readRecovery().records[0];
beforeEach(() => localStorage.clear());
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('restart checkpoints', () => {
  it('persists exact text, folder spelling, route and check across a fresh renderer without dispatch authority', async () => {
    const saved = input({ directory: 'C:\\Work\\Checkout\\' });
    const id = saveRecovery(saved)!;
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    vi.resetModules();
    const reopened = await import('./relayRecovery');
    expect(reopened.readRecovery()).toEqual({ records: [expect.objectContaining({ ...saved, id, version: 1, stage: 'prepared' })], error: '' });
    expect(reopened.markDispatching(id)).toBe(false);
    expect(first().stage).toBe('prepared');
  });

  it('gives each handoff a unique independent durable record', () => {
    const a = saveRecovery(input())!;
    const b = saveRecovery(input({ directory: '/other', from: 'codex', to: 'claude', check: undefined }))!;
    expect(a).not.toBe(b);
    expect(readRecovery().records.map(record => record.id).sort()).toEqual([a, b].sort());
    expect(localStorage.getItem(key(a))).toContain('checkout');
    forgetRecovery(a);
    expect(readRecovery().records.map(record => record.id)).toEqual([b]);
  });

  it('writes an irreversible ambiguous checkpoint before dispatch and never grants a second claim', async () => {
    const id = saveRecovery(input())!;
    expect(markDispatching(id)).toBe(true);
    expect(first()).toMatchObject({ id, stage: 'dispatching', dispatchAt: expect.any(Number) });
    expect(markDispatching(id)).toBe(false);
    vi.resetModules();
    const reopened = await import('./relayRecovery');
    expect(reopened.readRecovery().records[0].stage).toBe('dispatching');
    expect(reopened.markDispatching(id)).toBe(false);
  });

  it('cannot dispatch a checkpoint discarded in another window', () => {
    const id = saveRecovery(input())!;
    localStorage.removeItem(key(id));
    expect(markDispatching(id)).toBe(false);
    expect(readRecovery().records).toEqual([]);
  });

  it('cannot dispatch changed or copied records even if their edited text is safe', () => {
    const id = saveRecovery(input())!;
    localStorage.setItem(key(id), JSON.stringify({ ...first(), task: 'Changed elsewhere.' }));
    expect(markDispatching(id)).toBe(false);
    expect(first().task).toBe('Changed elsewhere.');
  });

  it('retains other records when read or write access fails', () => {
    const id = saveRecovery(input())!;
    const raw = localStorage.getItem(key(id));
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(saveRecovery(input({ directory: '/other' }))).toBeNull();
    expect(markDispatching(id)).toBe(false);
    expect(localStorage.getItem(key(id))).toBe(raw);
    expect(markDispatching(id)).toBe(false);
    set.mockRestore();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(readRecovery()).toMatchObject({ records: [], error: expect.stringContaining('unavailable') });
    expect(saveRecovery(input())).toBeNull();
  });

  it('does not claim a durable write that was silently lost or externally replaced', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {});
    expect(saveRecovery(input())).toBeNull();
    expect(readRecovery().records).toEqual([]);
  });

  it('does not report removal when storage denies the explicit discard', () => {
    const id = saveRecovery(input())!;
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied'); });
    expect(() => forgetRecovery(id)).not.toThrow();
    expect(first().id).toBe(id);
    expect(markDispatching(id)).toBe(false);
  });

  it.each(['prepared', 'dispatching'] as const)('removes expired %s checkpoints on the first restart read without another save', async stage => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
    const id = saveRecovery(input())!;
    if (stage === 'dispatching') expect(markDispatching(id)).toBe(true);
    vi.advanceTimersByTime(RECOVERY_RETENTION_MS + 1);
    vi.resetModules();
    const reopened = await import('./relayRecovery');
    expect(reopened.readRecovery()).toEqual({ records: [], error: '' });
    expect(localStorage.getItem(key(id))).toBeNull();
    expect(markDispatching(id)).toBe(false);
  });

  it('keeps a record before 30 days and removes it at the exact retention boundary', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
    const id = saveRecovery(input())!;
    const raw = localStorage.getItem(key(id));
    vi.advanceTimersByTime(RECOVERY_RETENTION_MS - 1);
    expect(first().id).toBe(id);
    expect(localStorage.getItem(key(id))).toBe(raw);
    vi.advanceTimersByTime(1);
    expect(markDispatching(id)).toBe(false);
    expect(readRecovery()).toEqual({ records: [], error: '' });
    expect(localStorage.getItem(key(id))).toBeNull();
  });

  it('removes only validated expired records while preserving current, malformed and foreign data', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
    const expired = saveRecovery(input())!;
    const oldRecord = first();
    vi.advanceTimersByTime(RECOVERY_RETENTION_MS - 1);
    const fresh = saveRecovery(input({ directory: '/fresh' }))!;
    const freshRaw = localStorage.getItem(key(fresh));
    const malformedId = crypto.randomUUID();
    const malformed = JSON.stringify({ ...oldRecord, id: malformedId, stage: 'sent' });
    localStorage.setItem(key(malformedId), malformed);
    localStorage.setItem('unrelated', JSON.stringify(oldRecord));
    vi.advanceTimersByTime(1);
    const snapshot = readRecovery();
    expect(snapshot.records.map(record => record.id)).toEqual([fresh]);
    expect(snapshot.error).toContain('unreadable');
    expect(localStorage.getItem(key(expired))).toBeNull();
    expect(localStorage.getItem(key(fresh))).toBe(freshRaw);
    expect(localStorage.getItem(key(malformedId))).toBe(malformed);
    expect(localStorage.getItem('unrelated')).toBe(JSON.stringify(oldRecord));
  });

  it.each(['current', 'malformed'])('preserves a %s replacement made between expiry validation and deletion', replacementKind => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
    const id = saveRecovery(input())!;
    const record = first();
    vi.advanceTimersByTime(RECOVERY_RETENTION_MS);
    const replacement = JSON.stringify(replacementKind === 'current'
      ? { ...record, createdAt: Date.now(), task: 'Updated in another window.' }
      : { ...record, stage: 'sent' });
    const get = Storage.prototype.getItem;
    let reads = 0;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, storedKey: string) {
      if (storedKey === key(id) && ++reads === 2) localStorage.setItem(storedKey, replacement);
      return get.call(this, storedKey);
    });
    const remove = vi.spyOn(Storage.prototype, 'removeItem');
    expect(readRecovery()).toEqual({ records: [], error: '' });
    expect(remove).not.toHaveBeenCalled();
    expect(localStorage.getItem(key(id))).toBe(replacement);
    if (replacementKind === 'current') expect(first()).toMatchObject({ id, task: 'Updated in another window.' });
    else expect(readRecovery().error).toContain('unreadable');
    expect(localStorage.getItem(key(id))).toBe(replacement);
  });

  it.each(['throws', 'silently fails'])('reports cleanup that %s, keeps current records and retries on the next read', failure => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
    const expired = saveRecovery(input())!;
    const raw = localStorage.getItem(key(expired));
    vi.advanceTimersByTime(RECOVERY_RETENTION_MS - 1);
    const fresh = saveRecovery(input({ directory: '/fresh' }))!;
    vi.advanceTimersByTime(1);
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      if (failure === 'throws') throw new Error('denied');
    });
    expect(readRecovery()).toEqual({
      records: [expect.objectContaining({ id: fresh })],
      error: expect.stringContaining('cleanup could not be confirmed'),
    });
    expect(localStorage.getItem(key(expired))).toBe(raw);
    expect(saveRecovery(input({ directory: '/other' }))).toBeNull();
    remove.mockRestore();
    expect(readRecovery()).toEqual({ records: [expect.objectContaining({ id: fresh })], error: '' });
    expect(localStorage.getItem(key(expired))).toBeNull();
  });

  it.each([2, 3])('reports cleanup read failure %i without hiding current records', failedRead => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
    const expired = saveRecovery(input())!;
    const raw = localStorage.getItem(key(expired));
    vi.advanceTimersByTime(RECOVERY_RETENTION_MS - 1);
    const fresh = saveRecovery(input({ directory: '/fresh' }))!;
    vi.advanceTimersByTime(1);
    const get = Storage.prototype.getItem;
    let reads = 0;
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, storedKey: string) {
      if (storedKey === key(expired) && ++reads === failedRead) throw new Error('denied');
      return get.call(this, storedKey);
    });
    expect(readRecovery()).toEqual({
      records: [expect.objectContaining({ id: fresh })],
      error: expect.stringContaining('cleanup could not be confirmed'),
    });
    expect(localStorage.getItem(key(expired))).toBe(failedRead === 2 ? raw : null);
    spy.mockRestore();
    expect(readRecovery()).toEqual({ records: [expect.objectContaining({ id: fresh })], error: '' });
    expect(localStorage.getItem(key(expired))).toBeNull();
  });

  it('cleans up during reads without same-window notifications or background timers', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
    const id = saveRecovery(input())!;
    vi.advanceTimersByTime(RECOVERY_RETENTION_MS);
    const listener = vi.fn(() => readRecovery());
    const unsubscribe = subscribeRecovery(listener);
    expect(vi.getTimerCount()).toBe(0);
    expect(readRecovery()).toEqual({ records: [], error: '' });
    expect(localStorage.getItem(key(id))).toBeNull();
    expect(listener).not.toHaveBeenCalled();
    // jsdom queues one storage-event timer for removeItem, even without other windows.
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(0);
    expect(listener).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    window.dispatchEvent(new Event('focus'));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    unsubscribe();
  });

  it('refuses a backwards clock transition instead of persisting an invalid dispatch timestamp', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
    const id = saveRecovery(input())!;
    vi.setSystemTime(new Date('2027-01-01T11:59:59Z'));
    expect(markDispatching(id)).toBe(false);
    expect(first().stage).toBe('prepared');
  });

  it('bounds pending records without evicting an earlier uncertain handoff', () => {
    const uncertain = saveRecovery(input())!;
    markDispatching(uncertain);
    for (let index = 1; index < RECOVERY_LIMIT; index++) expect(saveRecovery(input({ directory: `/repo-${index}` }))).toBeTruthy();
    expect(saveRecovery(input({ directory: '/overflow' }))).toBeNull();
    expect(readRecovery().records).toHaveLength(RECOVERY_LIMIT);
    expect(readRecovery().records.find(record => record.id === uncertain)?.stage).toBe('dispatching');
  });

  it.each(['', 'relative', 'C:repo', 'C:/repo.', '/../../repo', '/bad\u0000path'])('rejects invalid folder %j before touching storage', directory => {
    const set = vi.spyOn(Storage.prototype, 'setItem');
    expect(saveRecovery(input({ directory }))).toBeNull();
    expect(set).not.toHaveBeenCalled();
  });

  it('rejects unsafe, empty or oversized input without writing it', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem');
    const fakeSecret = 'sk-' + 'x'.repeat(28);
    for (const value of [input({ task: '' }), input({ task: '   ' }), input({ task: 'x'.repeat(6001) }), input({ task: 'bad\u001btext' }),
      input({ task: fakeSecret }), input({ directory: '/' + fakeSecret }), input({ from: 'codex' }), input({ check: 'node --test && something' }),
      input({ check: fakeSecret }), input({ task: '\u202ehidden' })]) expect(saveRecovery(value)).toBeNull();
    expect(set).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it.each(['node --test', 'npm test', 'npm run test:run', 'python -m pytest', 'cargo test'])('stores only the selected fixed check name %s', check => {
    expect(saveRecovery(input({ check }))).toBeTruthy();
    expect(first().check).toBe(check);
  });

  it.each([
    '{broken', 'null', '[]', '42', '"text"',
    { version: 2 }, { id: 'mismatch' }, { stage: 'sent' }, { createdAt: 0 }, { createdAt: '2027-01-01' },
    { task: 'bad\u0000text' }, { task: 'x'.repeat(6001) }, { from: 'other' }, { to: 'claude' },
    { check: 'echo unsafe' }, { dispatchAt: 1 }, { stage: 'dispatching' }, { extra: 'unvalidated' },
  ])('rejects malformed stored record %# on every read and never dispatches it', replacement => {
    const id = saveRecovery(input())!;
    const raw = typeof replacement === 'string' ? replacement : JSON.stringify({ ...first(), ...replacement });
    localStorage.setItem(key(id), raw);
    expect(readRecovery()).toMatchObject({ records: [], error: expect.stringContaining('unreadable') });
    expect(markDispatching(id)).toBe(false);
    expect(saveRecovery(input({ directory: '/other' }))).toBeNull();
    expect(localStorage.getItem(key(id))).toBe(raw);
  });

  it('checks secret patterns again on read and preserves safe records for review', () => {
    const safe = saveRecovery(input())!;
    const unsafe = saveRecovery(input({ directory: '/other' }))!;
    const record = readRecovery().records.find(candidate => candidate.id === unsafe)!;
    localStorage.setItem(key(unsafe), JSON.stringify({ ...record, task: 'Bearer ' + 'x'.repeat(24) }));
    expect(readRecovery().records.map(candidate => candidate.id)).toEqual([safe]);
    expect(readRecovery().error).toContain('unsafe');
    expect(markDispatching(unsafe)).toBe(false);
  });

  it('filters foreign namespaces and handles this window, other windows and listener cleanup', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeRecovery(listener);
    localStorage.setItem('unrelated', '{broken');
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }));
    expect(listener).not.toHaveBeenCalled();
    const id = saveRecovery(input())!;
    expect(listener).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new StorageEvent('storage', { key: key(id) }));
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    window.dispatchEvent(new Event('focus'));
    expect(listener).toHaveBeenCalledTimes(4);
    unsubscribe();
    window.dispatchEvent(new Event(RECOVERY_EVENT));
    window.dispatchEvent(new StorageEvent('storage', { key: key(id) }));
    expect(listener).toHaveBeenCalledTimes(4);
  });
});
