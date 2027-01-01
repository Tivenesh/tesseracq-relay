export const PROJECT_MEMORY_LIMIT = 4000;
export const PROJECT_MEMORY_EVENT = 'relay-project-memory-changed';
const PREFIX = 'relay-project-memory:v1:';

export interface ProjectMemoryRecord {
  text: string;
  revision: string | null;
  available: boolean;
  error: string;
}

type MemoryResult = { ok: true; record: ProjectMemoryRecord } | { ok: false; error: string };

/** Lexical absolute paths only; never resolve a project to its parent repository. */
export function normalizeProjectMemoryDirectory(directory: string): string | null {
  if (!directory || /[\u0000-\u001f\u007f]/.test(directory)) return null;
  try { encodeURIComponent(directory); } catch { return null; }
  const windows = /^[a-z]:[\\/]/i.test(directory) || /^(?:\\\\|\/\/)/.test(directory);
  const path = windows ? directory.replace(/\\/g, '/') : directory;
  let root: string;
  let tail: string;
  if (/^[a-z]:\//i.test(path)) {
    root = path.slice(0, 2).toLowerCase() + '/';
    tail = path.slice(3);
  } else if (windows && path.startsWith('//')) {
    const parts = path.slice(2).split('/').filter(Boolean);
    if (parts.length < 2 || parts.slice(0, 2).some(part => /[<>:"|?*]/.test(part) || /[. ]$/.test(part))) return null;
    root = `//${parts[0].toLowerCase()}/${parts[1].toLowerCase()}/`;
    tail = parts.slice(2).join('/');
  } else if (path.startsWith('/') && !windows) {
    root = '/';
    tail = path.slice(1);
  } else return null;
  const parts: string[] = [];
  for (const part of tail.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      if (windows && (/[<>:"|?*]/.test(part) || /[. ]$/.test(part))) return null;
      parts.push(windows ? part.toLowerCase() : part);
    }
  }
  return root + parts.join('/');
}

export function likelySecret(text: string): boolean {
  return /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/i.test(text)
    || /\b(?:sk-(?:ant-|proj-)?[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[a-z0-9-]{16,})\b/i.test(text)
    || /\b(?:Bearer|Basic)\s+[a-z0-9+/_=.-]{12,}/i.test(text)
    || /\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b/i.test(text)
    || /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/i.test(text)
    || /\b[a-z0-9_]*(?:api[_ -]?key|access[_ -]?token|auth[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password|passwd|secret|token)[a-z0-9_]*["']?\s*[:=]\s*["']?[^\s"'`,;]{6,}/i.test(text);
}

function textError(text: string): string {
  if (text.length > PROJECT_MEMORY_LIMIT) return `Keep project memory within ${PROJECT_MEMORY_LIMIT} characters.`;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return 'Use plain text for project memory.';
  if (likelySecret(text)) return 'This looks like it contains a secret. Remove credentials before saving.';
  return '';
}

function storageKey(directory: string): string {
  return PREFIX + encodeURIComponent(directory);
}

export function loadProjectMemory(directory: string): ProjectMemoryRecord {
  const normalized = normalizeProjectMemoryDirectory(directory);
  if (!normalized) return { text: '', revision: null, available: false, error: 'Choose an absolute project folder to save memory.' };
  let raw: string | null;
  try { raw = localStorage.getItem(storageKey(normalized)); }
  catch { return { text: '', revision: null, available: false, error: 'Local storage is unavailable. Project memory was not loaded.' }; }
  if (raw === null) return { text: '', revision: null, available: true, error: '' };
  try {
    if (raw.length > PROJECT_MEMORY_LIMIT * 6 + normalized.length * 6 + 2048) throw new Error();
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const record = value as Record<string, unknown>;
    if (record.version !== 1 || record.directory !== normalized || typeof record.text !== 'string' || textError(record.text)) throw new Error();
    return { text: record.text.trim(), revision: raw, available: true, error: '' };
  } catch {
    return { text: '', revision: raw, available: true, error: 'Saved project memory is unreadable or unsafe. Clear it or replace it.' };
  }
}

/** Fresh validated saved text only: unavailable, unsafe and malformed data is empty. */
export function readProjectMemory(directory: string): string {
  return loadProjectMemory(directory).text;
}

function writeProjectMemory(directory: string, text: string, expectedRevision: string | null): MemoryResult {
  const normalized = normalizeProjectMemoryDirectory(directory);
  if (!normalized) return { ok: false, error: 'Choose an absolute project folder to save memory.' };
  const error = textError(text);
  if (error) return { ok: false, error };
  const key = storageKey(normalized);
  try {
    if (localStorage.getItem(key) !== expectedRevision) return { ok: false, error: 'Saved notes changed elsewhere. Reload saved notes before editing again.' };
    const trimmed = text.trim();
    const revision = trimmed ? JSON.stringify({ version: 1, directory: normalized, text: trimmed }) : null;
    if (revision === null) localStorage.removeItem(key);
    else localStorage.setItem(key, revision);
    window.dispatchEvent(new CustomEvent(PROJECT_MEMORY_EVENT, { detail: normalized }));
    return { ok: true, record: { text: trimmed, revision, available: true, error: '' } };
  } catch {
    return { ok: false, error: 'Local storage could not be updated. Your changes were not saved.' };
  }
}

export function saveProjectMemory(directory: string, text: string, expectedRevision: string | null): MemoryResult {
  return writeProjectMemory(directory, text, expectedRevision);
}

export function clearProjectMemory(directory: string, expectedRevision: string | null): MemoryResult {
  return writeProjectMemory(directory, '', expectedRevision);
}
