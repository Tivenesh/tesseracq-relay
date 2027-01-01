import { useEffect, useRef, useState } from 'react';
import { ArrowRightLeft, FileText } from 'lucide-react';
import { allAgentSpecs, type AgentKind } from '../lib/agents';
import { buildHandoffBrief, launchHandoff, loadHandoffBrief, withVerificationEvidence, type HandoffWorktree } from '../lib/handoff';
import { handoffReceiverFor } from '../lib/handoffReceiver';
import { HANDOFF_COMMANDS, useHandoffChecks, type CheckObservation } from '../lib/handoffChecks';
import { initialContinuationTask, useAutoHandoffStore, validateContinuationTask } from '../lib/autoHandoff';
import { readProjectMemory } from '../lib/projectMemory';
import { isMemorySelectionCurrent, type MemoryHit } from '../lib/sharedMemory';
import { sessionDisplayName } from '../lib/sessionContext';
import { reportInvokeFailure } from '../lib/errorReporter';
import { useTerminalStore } from '../store/terminalStore';
import { useAgentRegistryStore } from '../store/agentRegistryStore';
import { useAppStore } from '../store/appStore';
import { toast } from '../store/toastStore';
import { AgentRoute } from './relay/AgentRoute';
import { RelayIsland } from './relay/RelayIsland';
import { RelaySculpture } from './relay/RelaySculpture';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { ProjectMemory } from './ProjectMemory';
import { SharedMemory } from './SharedMemory';
import './HandoffModal.css';

const checkLabels: Record<CheckObservation['status'], string> = {
  passed: 'Passed', failed: 'Failed', cancelled: 'Cancelled', 'timed out': 'Timed out',
};

function CheckResult({ label, result }: { label: 'Current' | 'Previous'; result: CheckObservation }) {
  return (
    <div className="relay-handoff-check-result" role="group" aria-label={`${label} check result`}>
      <div className="relay-handoff-check-result-heading"><span>{label} check</span><strong data-status={result.status}>{checkLabels[result.status]}</strong></div>
      <code>{result.command}</code>
      <p className="relay-handoff-check-directory">{result.directory}</p>
      <p><time dateTime={result.at} title={result.at}>{new Date(result.at).toLocaleString()}</time></p>
      <p>{result.exitCode === null ? 'No exit code' : `Exit ${result.exitCode}`} · {result.durationMs < 1000 ? `${result.durationMs} ms` : `${(result.durationMs / 1000).toFixed(1)} s`}</p>
    </div>
  );
}

export function HandoffModal({ sourceId, onClose }: { sourceId: string; onClose: () => void }) {
  useAgentRegistryStore(s => s.customAgents);
  const armed = useAutoHandoffStore(s => s.armed[sourceId]);
  const usageLimitsEnabled = useAppStore(s => s.usageLimitsEnabled);
  const disarm = () => useAutoHandoffStore.getState().disarm(sourceId);
  const source = useTerminalStore(s => s.terminals.get(sourceId));
  const initialSource = useRef(source);
  const origin = source ?? initialSource.current;
  const sourceAgent = origin?.config.agent ?? 'claude';
  const sourceTask = source?.config.task ?? null;
  const [worktree, setWorktree] = useState<HandoffWorktree>('same');
  const [agent, setAgent] = useState<AgentKind>(() => armed?.target ?? handoffReceiverFor(sourceId, sourceAgent));
  const [continuationTask, setContinuationTask] = useState(() => armed?.continuationTask ?? initialContinuationTask(sourceId));
  const [memoryHits, setMemoryHits] = useState<MemoryHit[]>(() => armed?.memoryHits.map(hit => ({ ...hit })) ?? []);
  const continuationTaskError = validateContinuationTask(continuationTask);
  const [brief, setBrief] = useState('');
  const [evidence, setEvidence] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const launching = useRef(false);
  const projectMemory = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [wideReview, setWideReview] = useState(false);
  const directory = source?.config.working_directory ?? '';
  const checks = useHandoffChecks(sourceId, directory);
  const verificationAvailable = worktree === 'same' && !checks.busy && checks.latest
    && (checks.latest.status === 'passed' || checks.latest.status === 'failed')
    && checks.latest.command === checks.command && checks.latest.directory === directory;
  const verificationKey = verificationAvailable ? JSON.stringify([sourceId, directory, checks.command, checks.latest?.at]) : '';
  const [verificationChoice, setVerificationChoice] = useState(() => armed?.verifyCommand === checks.command ? verificationKey : '');
  const verifyAfterContinuation = !!verificationKey && verificationChoice === verificationKey;
  const checkStatus = checks.busy ? 'running' : checks.latest?.status ?? (checks.previous ? 'previous' : 'none');
  const comparable = checks.latest && checks.previous
    && checks.latest.command === checks.previous.command && checks.latest.directory === checks.previous.directory;
  const agentAvailable = allAgentSpecs().some(s => s.kind === agent);
  const canSwitch = worktree === 'same' && ((sourceAgent === 'claude' && agent === 'codex') || (sourceAgent === 'codex' && agent === 'claude'));
  const receiverName = (armed?.target ?? agent) === 'claude' ? 'Claude Code' : 'Codex';
  useEffect(() => {
    if (verificationChoice && verificationChoice !== verificationKey) {
      setVerificationChoice('');
      useAutoHandoffStore.getState().disarm(sourceId);
    }
  }, [sourceId, verificationChoice, verificationKey]);
  useEffect(() => useAppStore.subscribe((state, previous) => {
    if (state.promptEditorOpen && state.promptEditorTargetId !== previous.promptEditorTargetId
      && state.promptEditorTargetId !== sourceId && useAutoHandoffStore.getState().armed[sourceId]?.claimed) onClose();
  }), [sourceId, onClose]);
  useEffect(() => useTerminalStore.subscribe((state, previous) => {
    const pending = useAutoHandoffStore.getState().armed[sourceId];
    const receiver = state.activeTerminalId ? state.terminals.get(state.activeTerminalId) : undefined;
    if (!pending?.claimed || !receiver || previous.terminals.has(receiver.config.id)
      || receiver.config.agent !== pending.target || receiver.config.working_directory !== pending.cwd) return;
    if (receiver.config.prompt_delivery?.mode === 'argv' || receiver.config.prompt_delivery?.mode === 'file') onClose();
  }), [sourceId, onClose]);
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1120px) and (min-height: 760px)');
    const update = () => setWideReview(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    let cancelled = false;
    loadHandoffBrief(sourceId).then(text => {
      if (!cancelled) setBrief(text);
    }).catch(err => {
      if (cancelled) return;
      reportInvokeFailure('get_terminal_changes', err);
      setError('Could not load changed files. You can complete the brief manually.');
      try { setBrief(buildHandoffBrief(sourceId, null)); }
      catch { setError('The source session is no longer open.'); }
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [sourceId]);

  const launch = async () => {
    if (launching.current || checks.busy) return;
    launching.current = true;
    disarm();
    setBusy(true);
    setError('');
    try {
      if (worktree === 'same' && !isMemorySelectionCurrent(directory, continuationTask, memoryHits)) {
        throw new Error('Selected shared memory changed. Review and select passages again before opening the agent.');
      }
      const text = checks.appendTo(withVerificationEvidence(brief, evidence));
      const id = memoryHits.length && worktree === 'same'
        ? await launchHandoff(sourceId, agent, text, worktree, { query: continuationTask, hits: memoryHits })
        : await launchHandoff(sourceId, agent, text, worktree);
      checks.transfer(id, worktree);
      onClose();
      toast.info('Handoff prepared', 'Send the brief from the prompt editor when the new agent is ready.');
    } catch (err) {
      setError(String(err));
    } finally {
      launching.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal title="Continue with another agent" icon={<ArrowRightLeft size={16} className="text-text-secondary" />} showHeader onClose={() => { if (!busy) onClose(); }} panelClassName="relay-handoff-panel w-full max-h-[calc(100vh-48px)] flex flex-col">
      <div className="relay-handoff-body p-6 flex flex-col gap-5 overflow-y-auto min-h-0">
        <div className="relay-handoff-island-slot" data-check-status={checkStatus}>
          <RelayIsland from={sourceAgent} to={agent} busy={busy} tabs={[
            { label: 'Handoff' },
            { label: 'Workspace', content: <div className="relay-handoff-workspace"><strong>{sourceTask?.title ?? (source ? sessionDisplayName(source) : 'Source session closed')}</strong><p>{source?.config.working_directory ?? 'This session is no longer open.'}</p>{sourceTask && <p>Branch: {sourceTask.branch}</p>}</div> },
            { label: 'Evidence', content: <div className="relay-handoff-workspace"><strong>{checks.busy ? 'Local check running' : checks.latest ? `Local check: ${checkLabels[checks.latest.status]}` : checks.previous ? 'Previous result · rerun needed' : 'No local check run'}</strong>{checks.latest && <p>{checks.latest.command} · {checks.latest.directory}</p>}{worktree === 'fork' && <p>Results cover the source folder only. The fork needs its own check.</p>}<strong>Author-reported notes</strong><p>{evidence.trim() || 'No notes added.'}</p><p>Notes are reported by you, not verified by Relay.</p></div> },
          ]} />
        </div>
        <div className={`relay-handoff-content${wideReview ? ' relay-handoff-content-wide' : ''}`}>
        <div className="relay-handoff-review">
        <div className="relay-handoff-intro">
          <span className="relay-handoff-eyebrow">Review before continuing</span>
          <h3>{sourceTask?.title ?? (source ? sessionDisplayName(source) : 'Source session closed')}</h3>
          <p>Choose the receiving agent, then arm automatic continuation or prepare a manual brief.</p>
        </div>
        <div className="relay-handoff-route">
          {origin && <AgentRoute from={sourceAgent} to={agent} lockedFrom disabled={busy} onChange={(_from, to) => { disarm(); setAgent(to); }} />}
          <p>{source ? 'The "Open agent with brief" button stages an editable brief for you to send manually.' : 'This source session has closed. Keep a copy of the brief before leaving.'}</p>
        </div>
        {(canSwitch || armed) && <section id={`handoff-auto-${sourceId}`} className="relay-handoff-auto" aria-label="Automatic agent switch">
          <h4>Switch once on a usage limit</h4>
          <p id={`handoff-auto-consent-${sourceId}`}>By arming, you allow Relay to open {receiverName} in this folder and submit the continuation once, without another send click, after a fresh usage refusal.</p>
          <p>It sends the task below, progress, changed file paths, saved project memory and check metadata. The manual brief and author notes are not included. It uses a fresh conversation and saved sign-in; launch flags are not copied. Windows may use a local prompt file.</p>
          <p>Arming saves this exact task, folder, agent pair and selected check name locally for restart recovery. Recovery only restores a draft; it never sends or rearms automatically. Only explicitly selected shared memory passages are included in the handoff.</p>
          <p>{usageLimitsEnabled ? 'Usage-limit monitoring is on. This applies only to this source session; the receiving session is not armed.' : 'Usage-limit monitoring is off. Enable usage limits in Settings before arming.'} You can cancel before submission. Submitted work cannot be recalled.</p>
          <div className="relay-handoff-auto-task">
            <label htmlFor={`handoff-auto-task-${sourceId}`}>Automatic continuation task</label>
            <textarea id={`handoff-auto-task-${sourceId}`} value={continuationTask} disabled={busy} rows={4}
              aria-invalid={!!continuationTaskError} aria-describedby={`handoff-auto-task-help-${sourceId}${continuationTaskError ? ` handoff-auto-task-error-${sourceId}` : ''}`}
              placeholder="Write the full task and acceptance criteria. Do not include secrets."
              onChange={event => { disarm(); setMemoryHits([]); setContinuationTask(event.target.value); }} />
            <small id={`handoff-auto-task-help-${sourceId}`}>Review the full task and acceptance criteria before arming. Relay pins this exact text. The manual brief below is separate.</small>
            {continuationTaskError && <p id={`handoff-auto-task-error-${sourceId}`} className="relay-handoff-auto-task-error" aria-live="polite">{continuationTaskError}</p>}
          </div>
          {verificationAvailable && <label className="relay-handoff-auto-verification" htmlFor={`handoff-auto-verify-${sourceId}`}>
            <input id={`handoff-auto-verify-${sourceId}`} type="checkbox" checked={verifyAfterContinuation} disabled={busy || !!armed?.claimed}
              onChange={event => { disarm(); setVerificationChoice(event.target.checked ? verificationKey : ''); }} />
            <span>Rerun this check after automatic continuation<small><code>{checks.command}</code> · in this folder, after the receiver finishes. Runs project code once; you can cancel before or during the check.</small></span>
          </label>}
          {armed ? <div className="relay-handoff-auto-actions"><p role="status">{armed.claimed ? `Preparing automatic continuation · to ${receiverName}` : `Armed for this session only · to ${receiverName}`}</p><Button id={`handoff-auto-cancel-${sourceId}`} size="sm" variant="ghost" onClick={disarm}>Cancel automatic switch</Button></div>
            : <Button id={`handoff-auto-arm-${sourceId}`} size="sm" aria-describedby={`handoff-auto-consent-${sourceId}`} disabled={busy || loading || checks.busy || !source || !canSwitch || !usageLimitsEnabled || !!continuationTaskError} onClick={() => {
              if (agent !== 'claude' && agent !== 'codex') return;
              const memoryDraft = projectMemory.current?.querySelector('textarea')?.value;
              if (memoryDraft !== undefined && memoryDraft.trim() !== readProjectMemory(directory)) {
                setError('Save or clear your project memory edits before arming the switch.');
                return;
              }
              if (useAutoHandoffStore.getState().arm(sourceId, agent, verifyAfterContinuation ? checks.command : undefined, continuationTask, memoryHits)) {
                setError('');
                toast.info('Automatic switch armed', `A fresh usage refusal will open ${receiverName} and submit the continuation once. Reopen this handoff to cancel before submission.`);
              } else setError(useAutoHandoffStore.getState().armError || 'Could not arm the switch. Enable usage limits, wait for a bound session reading, and clear drafts, active sessions or scheduled resumes in this folder.');
            }}>Arm switch to {receiverName}</Button>}
        </section>}
        {directory && <div ref={projectMemory} onChangeCapture={event => { if ((event.target as HTMLElement).tagName === 'TEXTAREA') disarm(); }}><ProjectMemory key={directory} directory={directory} disabled={busy} /></div>}
        {directory && worktree === 'same' && <SharedMemory key={directory} directory={directory} query={continuationTask} selected={memoryHits}
          onChange={hits => { disarm(); setMemoryHits(hits); }} disabled={busy || !!armed?.claimed} />}
        {sourceTask ? (
          <fieldset disabled={busy} className="flex flex-col gap-2 text-[13px] text-text-primary">
            <legend className="text-[12px] font-medium text-text-secondary mb-2">Worktree</legend>
            <label className="flex items-center gap-2.5 rounded-lg border border-seam bg-elevation-2 p-3 break-all">
              <input type="radio" className="shrink-0 accent-[var(--accent-label)]" name="handoff-worktree" checked={worktree === 'same'} onChange={() => { disarm(); setWorktree('same'); }} />
              <span>Same worktree ({sourceTask.branch})</span>
            </label>
            <label className="flex items-center gap-2.5 rounded-lg border border-seam bg-elevation-2 p-3 break-all">
              <input type="radio" className="shrink-0 accent-[var(--accent-label)]" name="handoff-worktree" checked={worktree === 'fork'} onChange={() => { disarm(); setMemoryHits([]); setWorktree('fork'); }} />
              <span>Fork into a new task worktree from {sourceTask.branch}</span>
            </label>
            <p className="text-xs text-text-secondary">
              {worktree === 'same'
                ? 'Both sessions share the task worktree. Let the source agent finish before sending the brief.'
                : 'The fork starts from the last commit on the task branch. Uncommitted changes stay in the source worktree.'}
            </p>
          </fieldset>
        ) : (
          <p className="text-xs text-text-secondary">Both sessions use the same working directory. Let the source agent finish before sending the brief.</p>
        )}
        <label className="text-[13px] font-medium text-text-primary">Handoff brief
          <textarea aria-label="Handoff brief" value={brief} disabled={loading || busy} onChange={e => { disarm(); setBrief(e.target.value); }} rows={7}
            className="mt-2 w-full p-3.5 rounded-xl bg-elevation-0 border border-seam-strong text-text-primary font-mono text-[12px] leading-relaxed font-normal resize-y" />
        </label>
        <section className="relay-handoff-evidence" aria-label="Handoff evidence">
          <div className="relay-handoff-check-heading"><h4>Local verification</h4>{(checks.latest || checks.previous || checks.output || checks.error) && <Button size="sm" variant="ghost" disabled={busy || checks.busy} onClick={() => { disarm(); checks.clear(); }}>Clear check results</Button>}</div>
          <p className="relay-handoff-check-note">Run the selected check in the source folder. This runs project code on your computer.</p>
          <p className="relay-handoff-check-directory"><span>Source folder</span><code>{directory || 'Source session closed'}</code></p>
          {worktree === 'fork' && <p className="relay-handoff-check-scope">Source-folder result only. The fork starts from the last commit and needs its own check; uncommitted changes are not included.</p>}
          <div className="relay-handoff-check-controls">
            <label>Check command<select aria-label="Verification command" value={checks.command} disabled={busy || checks.busy || !source} onChange={event => { disarm(); checks.setCommand(event.target.value); }}>{HANDOFF_COMMANDS.map(command => <option key={command} value={command}>{command}</option>)}</select></label>
            {checks.busy ? <Button size="sm" disabled={busy} onClick={() => { disarm(); void checks.cancel(); }}>Cancel check</Button> : <Button size="sm" disabled={busy || !source} onClick={() => { if (!launching.current) { disarm(); void checks.run(); } }}>{checks.latest || checks.previous ? 'Rerun check' : 'Run check'}</Button>}
          </div>
          <div className="relay-handoff-check-status" role="status" aria-live="polite">
            {checks.busy ? 'Check running. Wait or cancel before opening an agent.' : !checks.latest && (checks.previous ? 'Previous result is from an earlier check. Rerun here to observe the current result.' : 'No check run. You can hand off without a result.')}
          </div>
          {(checks.previous || checks.latest) && <div className="relay-handoff-check-results">{checks.previous && <CheckResult label="Previous" result={checks.previous} />}{checks.latest && <CheckResult label="Current" result={checks.latest} />}</div>}
          {checks.previous && checks.latest && <p className="relay-handoff-check-note" aria-label="Check comparison">{comparable ? `Previous check ${checks.previous.status}; current check ${checks.latest.status}. Same command and folder.` : 'These results use different commands or folders and cannot be compared.'}</p>}
          {checks.error && <p role="alert" className="text-sm text-error">{checks.error}</p>}
          {checks.output && <details className="relay-handoff-check-output" key={`${checks.command}:${checks.latest?.at ?? ''}`}><summary>View local output</summary><p>Bounded local output. It is not added to the handoff brief. Review before copying or sharing.</p><pre tabIndex={0} aria-label="Local check output">{checks.output}</pre></details>}
          <label className="relay-handoff-author-notes">
          <span className="flex items-center gap-2"><FileText size={14} aria-hidden="true" className="text-text-secondary" />Author-reported notes (optional)</span>
          <textarea aria-label="Verification evidence (optional)" value={evidence} disabled={busy}
            onChange={e => { disarm(); setEvidence(e.target.value); }} rows={3}
            placeholder="Checks you actually ran, their results, and any checks still needed. Do not include secrets."
            className="mt-3 w-full p-3 rounded-lg bg-elevation-0 border border-seam-strong text-text-primary font-mono text-[12px] leading-relaxed font-normal placeholder:text-text-tertiary resize-y" />
          <span className="mt-2 block text-[12px] leading-relaxed font-normal text-text-secondary">Your reported evidence. Relay does not verify these notes.</span>
          </label>
        </section>
        {loading && <p role="status" className="text-sm text-text-secondary">Preparing brief...</p>}
        {!source && <p role="alert" className="text-sm text-error">The source session is no longer open. Keep a copy of your brief before closing.</p>}
        {!agentAvailable && <p role="alert" className="text-sm text-error">The receiving agent was removed. Choose an available agent to continue.</p>}
        {error && <p role="alert" className="text-sm text-error">{error}</p>}
        </div>
        {wideReview && origin && <aside className="relay-handoff-visual" aria-label="Handoff route sculpture">
          <div className="relay-handoff-sculpture"><RelaySculpture from={sourceAgent} to={agent} busy={busy} /></div>
        </aside>}
        </div>
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-seam px-6 py-4">
        <Button variant="ghost" disabled={busy} onClick={onClose}>{armed ? 'Close and keep armed' : 'Cancel'}</Button>
        <Button variant="primary" disabled={loading || checks.busy || !brief.trim() || !source || !agentAvailable} loading={busy} onClick={launch}>{busy ? 'Opening...' : 'Open agent with brief'}</Button>
      </div>
    </Modal>
  );
}
