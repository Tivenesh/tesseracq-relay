import { likelySecret, normalizeProjectMemoryDirectory } from './projectMemory';

export const RECOVERY_PREFIX = 'relay-recovery:v1:';
export const RECOVERY_EVENT = 'relay-recovery-changed';
export const RECOVERY_LIMIT = 24;
export const RECOVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MAX_RAW = 70_000;
const CHECKS = ['node --test', 'npm test', 'npm run test:run', 'python -m pytest', 'cargo test'];
// A recovered or copied checkpoint can never acquire dispatch authority. Only
// its original renderer may transition the exact record it synchronously saved.
const preparedHere = new Map<string, string>();

export interface RecoveryInput {
  directory: string;
  task: string;
  from: 'claude' | 'codex';
  to: 'claude' | 'codex';
  check?: string;
}

export interface RecoveryRecord extends RecoveryInput {
  version: 1;
  id: string;
  createdAt: number;
  stage: 'prepared' | 'dispatching';
  dispatchAt?: number;
}

export interface RecoverySnapshot {
  records: RecoveryRecord[];
  error: string;
}

const plain = (text: string) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(text);
function validInput(input: RecoveryInput): boolean {
  return typeof input.directory === 'string' && input.directory.length <= 4096
    && normalizeProjectMemoryDirectory(input.directory) !== null
    && typeof input.task === 'string' && !!input.task.trim() && input.task.length <= 6000
    && plain(input.directory) && plain(input.task) && !likelySecret(input.directory) && !likelySecret(input.task)
    && (input.from === 'claude' || input.from === 'codex') && (input.to === 'claude' || input.to === 'codex')
    && input.from !== input.to && (input.check === undefined || CHECKS.includes(input.check));
}

function parseRecord(raw: string, id: string, now: number): RecoveryRecord | null {
  try {
    if (!ID.test(id) || raw.length > MAX_RAW) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as RecoveryRecord;
    if (Object.keys(record).some(key => !['version', 'id', 'createdAt', 'stage', 'dispatchAt', 'directory', 'task', 'from', 'to', 'check'].includes(key))
      || record.version !== 1 || record.id !== id || !validInput(record)
      || !Number.isSafeInteger(record.createdAt) || record.createdAt <= 0 || record.createdAt > now + 60_000
      || (record.stage !== 'prepared' && record.stage !== 'dispatching')
      || (record.stage === 'prepared' && record.dispatchAt !== undefined)
      || (record.stage === 'dispatching' && (!Number.isSafeInteger(record.dispatchAt)
        || record.dispatchAt! < record.createdAt || record.dispatchAt! > now + 60_000))) return null;
    return record;
  } catch { return null; }
}

function readAll(): RecoverySnapshot {
  const records: RecoveryRecord[] = [];
  const expired: { key: string; raw: string }[] = [];
  let error = '';
  try {
    // An unexpectedly large store is not scanned or rewritten without bounds.
    if (localStorage.length > 4096) throw new Error();
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith(RECOVERY_PREFIX)) keys.push(key);
    }
    if (keys.length > RECOVERY_LIMIT * 2) throw new Error();
    const now = Date.now();
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      const record = parseRecord(raw, key.slice(RECOVERY_PREFIX.length), now);
      if (!record) {
        error = 'Some saved handoffs are unreadable or unsafe. They were not restored.';
      } else if (now - record.createdAt >= RECOVERY_RETENTION_MS) expired.push({ key, raw });
      else records.push(record);
    }
    let cleanupFailed = false;
    for (const entry of expired) {
      try {
        // Only remove the exact validated value. Another window may have
        // replaced it since the scan; leave that value for the next read.
        if (localStorage.getItem(entry.key) !== entry.raw) continue;
        localStorage.removeItem(entry.key);
        if (localStorage.getItem(entry.key) === entry.raw) cleanupFailed = true;
      } catch { cleanupFailed = true; }
    }
    if (cleanupFailed) error = [error, 'Expired saved handoff cleanup could not be confirmed in local storage.'].filter(Boolean).join(' ');
    if (records.length > RECOVERY_LIMIT) {
      return { records: [], error: ['Too many saved handoffs. Recovery is unavailable.', error].filter(Boolean).join(' ') };
    }
    records.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    // Reads also run during rendering and storage notifications. Cleanup must
    // not emit a same-window event that recursively triggers another read.
    return { records, error };
  } catch {
    return { records: [], error: 'Local storage is unavailable. Saved handoffs could not be read.' };
  }
}

export function readRecovery(): RecoverySnapshot { return readAll(); }

function changed(): void { window.dispatchEvent(new Event(RECOVERY_EVENT)); }

/** A checkpoint must be durable before the automatic handoff can be armed. */
export function saveRecovery(input: RecoveryInput): string | null {
  if (!input || !validInput(input)) return null;
  try {
    const snapshot = readAll();
    if (snapshot.error || snapshot.records.length >= RECOVERY_LIMIT) return null;
    const id = crypto.randomUUID();
    if (!ID.test(id) || localStorage.getItem(RECOVERY_PREFIX + id) !== null) return null;
    const record: RecoveryRecord = {
      version: 1, id, directory: input.directory, task: input.task, from: input.from, to: input.to,
      ...(input.check === undefined ? {} : { check: input.check }), createdAt: Date.now(), stage: 'prepared',
    };
    const raw = JSON.stringify(record);
    localStorage.setItem(RECOVERY_PREFIX + id, raw);
    if (localStorage.getItem(RECOVERY_PREFIX + id) !== raw) return null;
    // Per-record keys preserve other windows' writes. A concurrent save that
    // reaches capacity loses only its own record, never an older handoff.
    const after = readAll();
    if (after.error || !after.records.some(entry => entry.id === id)) {
      if (localStorage.getItem(RECOVERY_PREFIX + id) === raw) localStorage.removeItem(RECOVERY_PREFIX + id);
      return null;
    }
    preparedHere.set(id, raw);
    changed();
    return id;
  } catch { return null; }
}

/** Write ahead of native invocation. Missing, stale and previously claimed
 * records fail closed; the caller must not send when this returns false. */
export function markDispatching(id: string): boolean {
  if (!ID.test(id)) return false;
  const expected = preparedHere.get(id);
  preparedHere.delete(id);
  if (!expected) return false;
  try {
    const raw = localStorage.getItem(RECOVERY_PREFIX + id);
    if (raw !== expected) return false;
    const now = Date.now();
    const record = parseRecord(raw, id, now);
    if (!record || record.stage !== 'prepared' || now < record.createdAt || now - record.createdAt >= RECOVERY_RETENTION_MS) return false;
    const next = JSON.stringify({ ...record, stage: 'dispatching', dispatchAt: now });
    localStorage.setItem(RECOVERY_PREFIX + id, next);
    if (localStorage.getItem(RECOVERY_PREFIX + id) !== next) return false;
    changed();
    return true;
  } catch { return false; }
}

/** Only call for an explicit discard, a known-unsent cancellation, or confirmed
 * delivery. An uncertain or staged send must retain its recovery checkpoint. */
export function forgetRecovery(id: string): void {
  if (!ID.test(id)) return;
  preparedHere.delete(id);
  try {
    localStorage.removeItem(RECOVERY_PREFIX + id);
    changed();
  } catch { /* Keep the checkpoint visible when local storage cannot be changed. */ }
}

export function subscribeRecovery(listener: () => void): () => void {
  const storageChanged = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(RECOVERY_PREFIX)) listener();
  };
  window.addEventListener(RECOVERY_EVENT, listener);
  window.addEventListener('storage', storageChanged);
  window.addEventListener('focus', listener);
  return () => {
    window.removeEventListener(RECOVERY_EVENT, listener);
    window.removeEventListener('storage', storageChanged);
    window.removeEventListener('focus', listener);
  };
}
