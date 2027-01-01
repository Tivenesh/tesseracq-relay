import { useEffect, useRef, useState } from 'react';
import { History } from 'lucide-react';
import { useAppStore } from '../store/appStore';
import { useTerminalStore } from '../store/terminalStore';
import { normalizeProjectMemoryDirectory } from '../lib/projectMemory';
import { forgetRecovery, readRecovery, subscribeRecovery, type RecoveryRecord } from '../lib/relayRecovery';
import { Button } from './ui/Button';
import { Modal } from './ui/Modal';
import './RecoveryBanner.css';

const agentName = (agent: 'claude' | 'codex') => agent === 'claude' ? 'Claude Code' : 'Codex';
const sameRecord = (a: RecoveryRecord, b: RecoveryRecord) => JSON.stringify(a) === JSON.stringify(b);

function editorConflict(): boolean {
  const app = useAppStore.getState();
  return app.promptEditorOpen || app.newTaskModalOpen || app.newRaceModalOpen || app.newTerminalModalOpen || app.orchestrateModalOpen;
}

/** Only an idle matching active receiver is suitable for an unsent draft.
 * Never select a session elsewhere or replace any existing draft. */
function matchingSession(record: RecoveryRecord): string | null {
  const state = useTerminalStore.getState();
  const id = state.activeTerminalId;
  const terminal = id ? state.terminals.get(id) : undefined;
  if (!id || !terminal || terminal.isShellTerminal || terminal.scriptParentId || terminal.scriptName
    || terminal.config.agent !== record.to || ['Stopped', 'Error'].includes(terminal.config.status)
    || state.terminalStates.get(id) !== 'idle'
    || normalizeProjectMemoryDirectory(terminal.config.working_directory) !== normalizeProjectMemoryDirectory(record.directory)
    || Object.prototype.hasOwnProperty.call(useAppStore.getState().promptDrafts, id)) return null;
  return id;
}

export function RecoveryBanner() {
  const [snapshot, setSnapshot] = useState(readRecovery);
  // Records created during this launch belong to live controls, not restart
  // recovery. Storage events refresh only the records present on mounting.
  const priorIds = useRef(new Set(snapshot.records.map(record => record.id)));
  const [selected, setSelected] = useState<RecoveryRecord | null>(null);
  const [message, setMessage] = useState('');
  const [discarding, setDiscarding] = useState(false);
  // With no review open these selectors return constants. Terminal output
  // cannot rerender an empty banner or the slim notification.
  useAppStore(state => selected !== null && (state.promptEditorOpen || state.newTaskModalOpen
    || state.newRaceModalOpen || state.newTerminalModalOpen || state.orchestrateModalOpen));
  useAppStore(state => selected !== null && Object.prototype.hasOwnProperty.call(state.promptDrafts,
    useTerminalStore.getState().activeTerminalId ?? ''));
  useTerminalStore(() => selected ? matchingSession(selected) : null);

  const refresh = () => {
    const current = readRecovery();
    setSnapshot({ ...current, records: current.records.filter(record => priorIds.current.has(record.id)) });
  };
  useEffect(() => subscribeRecovery(() => {
    const current = readRecovery();
    setSnapshot({ ...current, records: current.records.filter(record => priorIds.current.has(record.id)) });
  }), []);

  const stillCurrent = (record: RecoveryRecord): boolean => {
    const current = readRecovery();
    if (current.error || !current.records.some(candidate => sameRecord(candidate, record))) {
      setMessage('This saved handoff changed or was discarded in another window. Close this review and check the current list.');
      refresh();
      return false;
    }
    return true;
  };

  const reviewDraft = () => {
    if (!selected || !stillCurrent(selected)) return;
    if (editorConflict()) {
      setMessage('Close the open task or prompt editor first. Your current text was kept.');
      return;
    }
    const app = useAppStore.getState();
    const target = matchingSession(selected);
    if (target) {
      app.setPromptDraft(target, selected.task);
      app.setSplitMode(false);
      if (app.gridMode) app.toggleGridMode();
      app.openPromptEditor(target, selected.task);
      setMessage('Exact task opened as an unsent draft. Saved recovery is kept until you discard it.');
    } else {
      app.openNewTaskModal(selected.directory, { title: selected.task, agent: selected.to, nextAgent: selected.from });
      setMessage('Task opened for review. Starting it creates a separate branch and worktree. Saved recovery is kept until you discard it.');
    }
    setSelected(null);
    setDiscarding(false);
  };

  const discard = () => {
    if (!selected || !stillCurrent(selected)) return;
    forgetRecovery(selected.id);
    const current = readRecovery();
    if (current.error || current.records.some(record => record.id === selected.id)) {
      setMessage('The saved handoff could not be discarded. Local storage was not updated.');
      refresh();
      return;
    }
    setSelected(null);
    setDiscarding(false);
    setMessage('Saved handoff discarded. No session or file was changed.');
    refresh();
  };

  if (!snapshot.records.length && !snapshot.error && !selected) return null;
  const target = selected ? matchingSession(selected) : null;
  return <>
    <section className="relay-recovery-banner" aria-label="Saved handoffs">
      <History size={14} aria-hidden="true" />
      <div className="relay-recovery-summary">
        <p>{snapshot.records.length} saved handoff{snapshot.records.length === 1 ? '' : 's'} from a previous launch</p>
        {snapshot.error && <p role="alert">{snapshot.error}</p>}
        {message && <p role="status">{message}</p>}
      </div>
      {snapshot.records.length > 0 && <Button size="sm" onClick={() => { setSelected(snapshot.records[0]); setDiscarding(false); setMessage(''); }}>Review saved handoffs</Button>}
    </section>
    {selected && <Modal title="Review saved handoff" showHeader onClose={() => { setSelected(null); setDiscarding(false); }} panelClassName="relay-recovery-panel w-full max-w-[640px]">
      <div className="relay-recovery-content">
        {snapshot.records.length > 1 && <label>Saved handoff
          <select aria-label="Saved handoff" value={selected.id} onChange={event => {
            setSelected(snapshot.records.find(record => record.id === event.target.value) ?? null);
            setDiscarding(false); setMessage('');
          }}>
            {snapshot.records.map(record => <option key={record.id} value={record.id}>{agentName(record.from)} → {agentName(record.to)} · {record.directory}</option>)}
          </select>
        </label>}
        <p className="relay-recovery-route">{agentName(selected.from)} → {agentName(selected.to)}</p>
        <dl><dt>Original folder</dt><dd>{selected.directory}</dd>
          <dt>Previous check</dt><dd>{selected.check ?? 'None selected'} — not run during recovery</dd></dl>
        <p className="relay-recovery-warning" role="note">{selected.stage === 'dispatching'
          ? 'The last send was not confirmed. The receiving agent may already have started. Check its session and current files before creating or sending work again.'
          : 'No delivery was recorded. Check current sessions and files for completed work before continuing.'} Nothing is sent, started, rearmed or tested automatically.</p>
        <label>Exact saved task<textarea aria-label="Exact saved task" readOnly value={selected.task} spellCheck={false} rows={7} /></label>
        <p>{target ? 'Review opens an unsent draft in the idle active receiving session in this original folder.'
          : 'No safe matching active receiving session is available. Review as a new task opens an editable draft. Starting that task creates a separate branch and worktree; it does not continue inside the original folder.'}</p>
        {message && <p role="status">{message}</p>}
        {editorConflict() && <p role="note">Close the open task or prompt editor before opening this draft. Existing text will be kept.</p>}
        {discarding && <p role="alert">Discard this saved recovery text? This does not cancel a receiving agent or undo work it may have done.</p>}
        <div className="relay-recovery-actions">
          {discarding ? <><Button variant="danger" size="sm" onClick={discard}>Confirm discard</Button><Button variant="ghost" size="sm" onClick={() => setDiscarding(false)}>Keep saved handoff</Button></>
            : <Button variant="ghost" size="sm" onClick={() => setDiscarding(true)}>Discard saved handoff</Button>}
          <Button variant="primary" size="sm" disabled={editorConflict() || discarding} onClick={reviewDraft}>{target ? 'Open unsent draft' : 'Review as a new task'}</Button>
        </div>
        <p className="relay-recovery-retention">Saved only on this device. After 30 days, recovery is removed the next time Relay starts or reads recovery. Review does not remove recovery; discard it when no longer needed.</p>
      </div>
    </Modal>}
  </>;
}
