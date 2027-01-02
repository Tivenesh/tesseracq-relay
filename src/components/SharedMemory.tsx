import { invoke } from '@tauri-apps/api/core';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { normalizeProjectMemoryDirectory } from '../lib/projectMemory';
import {
  clearSharedMemory, clearMemoryProvider, importMemorySnapshots, isMemorySelectionCurrent, loadSharedMemory,
  MEMORY_IMPORT_COUNT, MEMORY_PASSAGE_LIMIT, MEMORY_SELECTION_LIMIT, MEMORY_SOURCE_LIMIT,
  removeMemorySource, saveMemoryNote, searchSharedMemory, searchSemanticMemory, syncMemorySnapshots, SHARED_MEMORY_EVENT, sharedMemoryStorageKey,
  type MemoryHit, type MemoryLibrary, type MemorySource, type MemoryProvider, type MemorySnapshot, type SemanticMemoryResult,
} from '../lib/sharedMemory';
import { Button } from './ui/Button';
import './SharedMemory.css';

interface Props {
  directory: string;
  query: string;
  selected: MemoryHit[];
  onChange: (hits: MemoryHit[]) => void;
  disabled?: boolean;
}

export function SharedMemory(props: Props) {
  return <SharedMemoryEditor key={normalizeProjectMemoryDirectory(props.directory) ?? props.directory} {...props} />;
}

function readSnapshot(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Use plain text snapshots.'));
    reader.onerror = () => reject(new Error('A snapshot could not be read. No files were imported.'));
    reader.onabort = () => reject(new Error('Snapshot import was cancelled.'));
    reader.readAsText(file, 'UTF-8');
  });
}

function SharedMemoryEditor({ directory, query, selected, onChange, disabled = false }: Props) {
  const [library, setLibrary] = useState(() => loadSharedMemory(directory));
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<string | undefined>();
  const [error, setError] = useState(library.error);
  const [message, setMessage] = useState('');
  const [conflict, setConflict] = useState(false);
  const [reading, setReading] = useState(false);
  const [searching, setSearching] = useState(false);
  const [semantic, setSemantic] = useState<{ query: string; revision: string | null; result: SemanticMemoryResult } | null>(null);
  const alive = useRef(true);
  const requestEpoch = useRef(0);
  const current = useRef({ library, title, text, editing, selected, query, onChange, disabled });
  current.current = { library, title, text, editing, selected, query, onChange, disabled };
  const help = useId();
  const dirty = !!title || !!text;
  const selectionCurrent = isMemorySelectionCurrent(directory, query, selected);
  const keywordMatches = useMemo(() => searchSharedMemory(directory, query), [directory, query, library.revision]);
  const semanticCurrent = semantic?.query === query && semantic.revision === library.revision ? semantic.result : null;
  const matches = semanticCurrent?.hits ?? keywordMatches;
  const visible = [...(selectionCurrent ? selected : []), ...matches].filter((hit, index, all) => all.findIndex(item => item.id === hit.id) === index);
  const locked = disabled || reading || searching || !library.available;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    requestEpoch.current += 1;
    setSemantic(null);
  }, [query, disabled, library.revision]);

  useEffect(() => {
    if (selected.length && !selectionCurrent) {
      onChange([]);
      setMessage('Source, folder or task changed. Review and select passages again.');
    }
  }, [selectionCurrent, selected, onChange]);

  useEffect(() => {
    const refresh = (event: Event) => {
      if (event instanceof CustomEvent && event.detail !== normalizeProjectMemoryDirectory(directory)) return;
      if (event instanceof StorageEvent && event.key !== null && event.key !== sharedMemoryStorageKey(directory)) return;
      const next = loadSharedMemory(directory);
      const previous = current.current;
      if (next.revision === previous.library.revision && next.error === previous.library.error && next.available === previous.library.available) return;
      setLibrary(next);
      setMessage('');
      if (previous.title || previous.text) {
        setConflict(true);
        setError('Shared knowledge changed elsewhere. Your draft is kept; reload before saving.');
      } else setError(next.error);
      if (previous.selected.length && !isMemorySelectionCurrent(directory, previous.query, previous.selected)) previous.onChange([]);
    };
    window.addEventListener('storage', refresh);
    window.addEventListener(SHARED_MEMORY_EVENT, refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener(SHARED_MEMORY_EVENT, refresh);
    };
  }, [directory]);

  const accepted = (result: { ok: true; library: MemoryLibrary } | { ok: false; error: string }, success: string) => {
    if (!result.ok) {
      setError(result.error);
      setMessage('');
      if (loadSharedMemory(directory).revision !== library.revision) setConflict(true);
      return false;
    }
    setLibrary(result.library);
    setError('');
    setMessage(success);
    setConflict(false);
    return true;
  };

  const save = () => {
    if (locked || conflict) return;
    if (accepted(saveMemoryNote(directory, { title, text, id: editing }, library.revision), editing ? 'Source replaced. Review matches before selecting again.' : 'Note saved. Select a matching passage to include it.')) {
      setTitle(''); setText(''); setEditing(undefined);
    }
  };
  const replace = (source: MemorySource) => {
    if (locked || conflict) return;
    setTitle(source.title); setText(source.text); setEditing(source.id); setMessage('');
  };
  const reload = () => {
    if (disabled || reading) return;
    const next = loadSharedMemory(directory);
    setLibrary(next); setError(next.error); setConflict(false); setMessage('Library reloaded. Draft kept.');
    if (editing && !next.sources.some(source => source.id === editing)) setEditing(undefined);
  };

  const importFiles = async (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (locked || conflict || !files.length) return;
    if (files.length > MEMORY_IMPORT_COUNT || files.some(file => file.size > MEMORY_SOURCE_LIMIT * 3
      || !/\.(md|txt)$/i.test(file.name) || (file.type && !['text/plain', 'text/markdown', 'text/x-markdown'].includes(file.type)))) {
      setError(`Choose up to ${MEMORY_IMPORT_COUNT} plain .md or .txt snapshots, at most ${MEMORY_SOURCE_LIMIT * 3} bytes each.`);
      setMessage(''); return;
    }
    const revision = library.revision;
    setReading(true); setError(''); setMessage('');
    try {
      const snapshots = await Promise.all(files.map(async file => ({ name: file.name, text: await readSnapshot(file) })));
      if (!alive.current) return;
      if (current.current.disabled) { setMessage('Import cancelled while handoff is busy. Choose the files again.'); return; }
      accepted(importMemorySnapshots(directory, snapshots, revision), `${snapshots.length} snapshot${snapshots.length === 1 ? '' : 's'} imported. Select matches to include them.`);
    } catch (failure) {
      if (alive.current) setError(failure instanceof Error ? failure.message : 'Snapshots could not be imported.');
    } finally { if (alive.current) setReading(false); }
  };

  const stillCurrent = (revision: string | null, requestedQuery: string, epoch: number) => alive.current && requestEpoch.current === epoch && !current.current.disabled
    && current.current.query === requestedQuery && loadSharedMemory(directory).revision === revision;

  const semanticSearch = async () => {
    if (locked || conflict || library.error || !query.trim()) return;
    const revision = library.revision;
    const requestedQuery = query;
    const epoch = requestEpoch.current;
    setSearching(true); setError(''); setMessage('');
    try {
      const result = await searchSemanticMemory(directory, requestedQuery);
      if (stillCurrent(revision, requestedQuery, epoch)) {
        setSemantic({ query: requestedQuery, revision, result });
      }
    } catch (failure) {
      if (stillCurrent(revision, requestedQuery, epoch)) {
        setSemantic(null);
        setError(`Local semantic search unavailable. Keyword search still works. ${String(failure instanceof Error ? failure.message : failure)}`);
      }
    } finally { if (alive.current) setSearching(false); }
  };

  const refreshProvider = async (kind: MemoryProvider, choose = false) => {
    if (locked || conflict || dirty || library.error) return;
    const revision = library.revision;
    const requestedQuery = query;
    const epoch = requestEpoch.current;
    setReading(true); setError(''); setMessage('');
    try {
      const response = await invoke<{ root: string; items: MemorySnapshot[]; skipped: number }>('relay_read_sources', { directory, query: Array.from(query).slice(0, 6000).join(''), kind, choose });
      if (!stillCurrent(revision, requestedQuery, epoch)) return;
      if (!response || typeof response.root !== 'string' || !Array.isArray(response.items) || !Number.isInteger(response.skipped) || response.skipped < 0) throw new Error('Invalid linked snapshot response. Saved sources were kept.');
      if (accepted(syncMemorySnapshots(directory, kind, response.root, response.items, revision), `${kind === 'obsidian' ? 'Obsidian' : 'Graphify'} snapshots refreshed: ${response.items.length} sources; ${response.skipped} skipped. Obsolete linked snapshots removed; manual notes kept. Review passages again.`)) onChange([]);
    } catch (failure) {
      if (stillCurrent(revision, requestedQuery, epoch)) setError(String(failure instanceof Error ? failure.message : failure));
    } finally { if (alive.current) setReading(false); }
  };

  const disconnectObsidian = async () => {
    if (locked || conflict || dirty || library.error) return;
    const revision = library.revision;
    setReading(true); setError(''); setMessage('');
    try {
      await invoke('relay_disconnect_sources', { directory, kind: 'obsidian' });
      // Revocation must also clear the snapshots, even if the task changed while native IPC was pending.
      const result = clearMemoryProvider(directory, 'obsidian', revision);
      if (!alive.current) return;
      accepted(result, 'Obsidian disconnected. Its linked snapshots were removed; manual notes kept.');
      if (result.ok) current.current.onChange([]);
      else setError(`Obsidian folder access was disconnected. Saved snapshots could not be removed: ${result.error} Remove linked snapshots explicitly.`);
    } catch (failure) {
      if (alive.current) setError(String(failure instanceof Error ? failure.message : failure));
    } finally { if (alive.current) setReading(false); }
  };

  return (
    <details className="relay-shared-memory">
      <summary><span>Shared knowledge</span><span className="relay-shared-memory-status">{selected.length && selectionCurrent ? `${selected.length}/${MEMORY_SELECTION_LIMIT} selected` : `${library.sources.length} local sources`}</span></summary>
      <div className="relay-shared-memory-body">
        <p id={help}>Notes stay local to this exact folder; the original vault is never watched. Only selected passages enter a draft or same-folder handoff and may reach the receiving provider when sent. Keep secrets out; detection can miss them.</p>
        <fieldset disabled={locked} aria-describedby={help}>
          <div className="relay-shared-memory-heading"><strong>Library</strong><span>{library.sources.length}/20 sources</span></div>
          <div className="relay-shared-memory-actions relay-shared-memory-connectors">
            <Button size="sm" variant="ghost" disabled={conflict || dirty || !!library.error} onClick={() => { void refreshProvider('obsidian', true); }}>Link Obsidian folder</Button>
            <Button size="sm" variant="ghost" disabled={conflict || dirty || !!library.error} onClick={() => { void refreshProvider('obsidian'); }}>Refresh Obsidian</Button>
            <Button size="sm" variant="ghost" disabled={conflict || dirty || !!library.error} onClick={() => { void disconnectObsidian(); }}>Disconnect Obsidian</Button>
            <Button size="sm" variant="ghost" disabled={conflict || dirty || !!library.error || !query.trim()} onClick={() => { void refreshProvider('graphify'); }}>Refresh Graphify</Button>
          </div>
          <p>Snapshots update only when requested. Obsidian reads up to 8 direct Markdown files from your chosen folder. Graphify copies matching symbols and relationships using the first 6000 task characters. Refresh removes obsolete linked snapshots and keeps manual notes. Limits: 24000 characters/source, 120000 total. No background indexing.</p>
          <label className="relay-shared-memory-import">Import Markdown or text snapshots
            <input type="file" accept=".md,.txt,text/plain,text/markdown" multiple disabled={conflict || !!library.error} onChange={event => { void importFiles(event.currentTarget); }} />
          </label>
          {reading && <p role="status">Reading snapshots…</p>}
          {!!library.sources.length && <ul className="relay-shared-memory-sources" aria-label="Saved knowledge sources">
            {library.sources.map(source => <li key={source.id}>
              <span><strong>{source.title}</strong><small>{source.provider ? `${source.provider === 'obsidian' ? 'Obsidian' : 'Graphify'} linked snapshot` : source.fileName ? 'Imported snapshot' : 'Pasted note'} · {source.text.length} characters</small></span>
              {source.provider && <small title={source.root} className="relay-shared-memory-origin">{source.root}</small>}
              {!source.provider && <Button size="sm" variant="ghost" disabled={conflict || dirty} aria-label={`Replace ${source.title}`} onClick={() => replace(source)}>Replace</Button>}
              <Button size="sm" variant="ghost" disabled={conflict || dirty} aria-label={`Remove ${source.title}`} onClick={() => { if (!locked) accepted(removeMemorySource(directory, source.id, library.revision), 'Source removed.'); }}>Remove</Button>
            </li>)}
          </ul>}
          <details className="relay-shared-memory-note" open={editing ? true : undefined}>
            <summary>{editing ? 'Replace saved source' : 'Add or paste a titled note'}</summary>
            <label>Knowledge note title<input value={title} maxLength={100} disabled={!!library.error} onChange={event => { setTitle(event.target.value); setMessage(''); }} placeholder="Architecture decisions" /></label>
            <label>Knowledge note text<textarea value={text} maxLength={MEMORY_SOURCE_LIMIT} rows={4} disabled={!!library.error} onChange={event => { setText(event.target.value); setMessage(''); }} placeholder="Paste a decision, reference or Markdown snapshot…" /></label>
            <div className="relay-shared-memory-actions">
              <Button size="sm" disabled={conflict || !!library.error || !title.trim() || !text.trim()} onClick={save}>{editing ? 'Replace note' : 'Save knowledge note'}</Button>
              {dirty && <Button size="sm" variant="ghost" onClick={() => { setTitle(''); setText(''); setEditing(undefined); }}>Discard draft</Button>}
              <span>{text.length}/{MEMORY_SOURCE_LIMIT}</span>
            </div>
          </details>
          <div className="relay-shared-memory-heading"><strong>Matches for current task</strong><span>Choose up to {MEMORY_SELECTION_LIMIT}</span></div>
          <div className="relay-shared-memory-actions">
            <Button size="sm" variant="ghost" disabled={conflict || !!library.error || !query.trim()} onClick={() => { void semanticSearch(); }}>Search by meaning locally</Button>
          </div>
          <p className="relay-shared-memory-hint">{semanticCurrent ? 'Local semantic + keyword ranking' : 'Offline keyword search'} · Local MiniLM + Qdrant needs one-time setup. On click: first 256 passages, 6000 query characters; semantic scores below 0.25 excluded. No cloud request or automatic send.</p>
          {searching && <p role="status">Searching locally…</p>}
          {semanticCurrent && <p role="status">Local semantic + keyword search complete. {semanticCurrent.indexed}/{semanticCurrent.total} passages searched; {semanticCurrent.cached} cached.{semanticCurrent.queryLimited && ' Only the first 6000 query characters were used.'}{semanticCurrent.indexed < semanticCurrent.total && ' Passage limit reached: later passages remain available in keyword search.'}</p>}
          <p className="relay-shared-memory-hint">Review up to {MEMORY_SELECTION_LIMIT} passages of {MEMORY_PASSAGE_LIMIT} characters. Nothing selected automatically.</p>
          {!visible.length && <p className="relay-shared-memory-empty">{query.trim() ? 'No matching passages. Add a relevant source or update the task.' : 'Enter the handoff task to find matching passages.'}</p>}
          <div className="relay-shared-memory-matches">
            {visible.map(hit => {
              const checked = selectionCurrent && selected.some(item => item.id === hit.id);
              return <article className="relay-shared-memory-hit" key={hit.id} data-selected={checked || undefined}>
                <label><input type="checkbox" checked={checked} disabled={(!checked && selected.length >= MEMORY_SELECTION_LIMIT) || !!library.error} aria-label={`Include ${hit.sourceTitle}, lines ${hit.startLine} to ${hit.endLine}`} onChange={() => {
                  if (locked || !isMemorySelectionCurrent(directory, query, [hit])) return;
                  const next = checked ? selected.filter(item => item.id !== hit.id) : [...(selectionCurrent ? selected : []), hit];
                  if (next.length <= MEMORY_SELECTION_LIMIT) onChange(next);
                }} /><span>{hit.sourceTitle}{hit.heading && <small>{hit.heading}</small>}</span></label>
                <code aria-label="Source citation">{hit.citation}</code>
                <pre>{hit.text}</pre>
              </article>;
            })}
          </div>
        </fieldset>
        {error && <p className="relay-shared-memory-error" role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        {(error || conflict) && <div className="relay-shared-memory-actions">
          <Button size="sm" variant="ghost" disabled={disabled || reading} onClick={reload}>Reload knowledge library</Button>
          {!!library.error && library.available && <Button size="sm" variant="ghost" disabled={disabled || reading || conflict} onClick={() => accepted(clearSharedMemory(directory, library.revision), 'Saved library removed. Add safe sources to start again.')}>Remove saved library</Button>}
        </div>}
      </div>
    </details>
  );
}
