import { useEffect, useId, useRef, useState } from 'react';
import {
  clearProjectMemory, loadProjectMemory, normalizeProjectMemoryDirectory,
  PROJECT_MEMORY_EVENT, PROJECT_MEMORY_LIMIT, saveProjectMemory,
} from '../lib/projectMemory';
import { Button } from './ui/Button';
import './ProjectMemory.css';

export function ProjectMemory({ directory, disabled = false }: { directory: string; disabled?: boolean }) {
  return <ProjectMemoryEditor key={normalizeProjectMemoryDirectory(directory) ?? directory} directory={directory} disabled={disabled} />;
}

function ProjectMemoryEditor({ directory, disabled }: { directory: string; disabled: boolean }) {
  const [record, setRecord] = useState(() => loadProjectMemory(directory));
  const [draft, setDraft] = useState(record.text);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(record.error);
  const [conflict, setConflict] = useState(false);
  const current = useRef({ record, draft });
  current.current = { record, draft };
  const helpId = useId();
  const dirty = draft !== record.text;

  useEffect(() => {
    const normalized = normalizeProjectMemoryDirectory(directory);
    const refresh = (event: Event) => {
      if (event instanceof CustomEvent && event.detail !== normalized) return;
      if (event instanceof StorageEvent && event.key !== null
          && event.key !== `relay-project-memory:v1:${encodeURIComponent(normalized ?? '')}`) return;
      const next = loadProjectMemory(directory);
      const previous = current.current;
      if (next.revision === previous.record.revision && next.available === previous.record.available && next.error === previous.record.error) return;
      if (previous.draft !== previous.record.text) {
        setConflict(true);
        setError('Saved notes changed elsewhere. Reload saved notes before editing again.');
        setMessage('');
        return;
      }
      setRecord(next);
      setDraft(next.text);
      setError(next.error);
      setMessage('');
      setConflict(false);
    };
    window.addEventListener('storage', refresh);
    window.addEventListener(PROJECT_MEMORY_EVENT, refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener(PROJECT_MEMORY_EVENT, refresh);
    };
  }, [directory]);

  const reload = () => {
    if (disabled) return;
    const next = loadProjectMemory(directory);
    setRecord(next);
    setDraft(next.text);
    setError(next.error);
    setConflict(false);
    setMessage(next.error ? '' : 'Saved notes reloaded.');
  };
  const update = (clear: boolean) => {
    if (disabled || !record.available) return;
    const result = clear ? clearProjectMemory(directory, record.revision) : saveProjectMemory(directory, draft, record.revision);
    if (!result.ok) {
      setError(result.error);
      setMessage('');
      if (loadProjectMemory(directory).revision !== record.revision) setConflict(true);
      return;
    }
    setRecord(result.record);
    setDraft(result.record.text);
    setError('');
    setConflict(false);
    setMessage(clear || !result.record.text ? 'Project memory cleared.' : 'Project memory saved.');
  };

  return (
    <details className="relay-project-memory">
      <summary><span>Project memory</span><span className="relay-project-memory-status" aria-live="polite">{error ? 'Needs attention' : dirty ? 'Unsaved changes' : message || (record.text ? 'Saved on this device' : 'Optional notes')}</span></summary>
      <div className="relay-project-memory-body">
        <p id={helpId}>Save decisions and next steps for this folder. Saved only on this device, included in same-folder handoffs, and may reach the receiving provider when you send the brief. Keep secrets out; detection can miss them.</p>
        <fieldset disabled={disabled}>
          <label>Decisions and next steps
            <textarea value={draft} onChange={event => { setDraft(event.target.value); setMessage(''); if (!conflict) setError(record.error); }}
              disabled={!record.available} aria-describedby={helpId} rows={4} maxLength={PROJECT_MEMORY_LIMIT}
              placeholder="Decisions to keep, and what to do next. Save only notes you want shared in a handoff." />
          </label>
          <div className="relay-project-memory-actions">
            <Button size="sm" disabled={!record.available || conflict || (!dirty && !record.error)} onClick={() => update(false)}>Save memory</Button>
            <Button size="sm" variant="ghost" disabled={!record.available || conflict || (!draft && record.revision === null)} onClick={() => update(true)}>Clear memory</Button>
            {(error || conflict) && <Button size="sm" variant="ghost" onClick={reload}>Reload saved notes</Button>}
            <span>{draft.length}/{PROJECT_MEMORY_LIMIT}</span>
          </div>
        </fieldset>
        {error && <p className="relay-project-memory-error" role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
      </div>
    </details>
  );
}
