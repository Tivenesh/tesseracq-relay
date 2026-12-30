import { useEffect, useRef, useState } from 'react';
import { ArrowRightLeft, FileText } from 'lucide-react';
import { allAgentSpecs, type AgentKind } from '../lib/agents';
import { buildHandoffBrief, launchHandoff, loadHandoffBrief, withVerificationEvidence, type HandoffWorktree } from '../lib/handoff';
import { reportInvokeFailure } from '../lib/errorReporter';
import { useTerminalStore } from '../store/terminalStore';
import { toast } from '../store/toastStore';
import { AgentPicker } from './AgentPicker';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';

export function HandoffModal({ sourceId, onClose }: { sourceId: string; onClose: () => void }) {
  const sourceAgent = useTerminalStore.getState().terminals.get(sourceId)?.config.agent;
  const sourceTask = useTerminalStore.getState().terminals.get(sourceId)?.config.task ?? null;
  const [worktree, setWorktree] = useState<HandoffWorktree>('same');
  const [agent, setAgent] = useState<AgentKind>(() => allAgentSpecs().find(s => s.kind !== sourceAgent)?.kind ?? 'claude');
  const [brief, setBrief] = useState('');
  const [evidence, setEvidence] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const launching = useRef(false);
  const [error, setError] = useState('');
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
    if (launching.current) return;
    launching.current = true;
    setBusy(true);
    setError('');
    try {
      await launchHandoff(sourceId, agent, withVerificationEvidence(brief, evidence), worktree);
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
    <Modal title="Continue with another agent" icon={<ArrowRightLeft size={16} className="text-text-secondary" />} showHeader onClose={() => { if (!busy) onClose(); }} panelClassName="w-full max-w-[760px] max-h-[calc(100vh-48px)] flex flex-col">
      <div className="p-6 flex flex-col gap-5 overflow-y-auto min-h-0">
        <p className="text-[13px] leading-relaxed text-text-secondary">Review the brief, add decisions and next steps, then open the receiving agent. The brief will be ready in its prompt editor.</p>
        {sourceTask ? (
          <fieldset disabled={busy} className="flex flex-col gap-2 text-[13px] text-text-primary">
            <legend className="text-[12px] font-medium text-text-secondary mb-2">Worktree</legend>
            <label className="flex items-center gap-2.5 rounded-lg border border-seam bg-elevation-2 p-3 break-all">
              <input type="radio" className="shrink-0 accent-[var(--accent-label)]" name="handoff-worktree" checked={worktree === 'same'} onChange={() => setWorktree('same')} />
              <span>Same worktree ({sourceTask.branch})</span>
            </label>
            <label className="flex items-center gap-2.5 rounded-lg border border-seam bg-elevation-2 p-3 break-all">
              <input type="radio" className="shrink-0 accent-[var(--accent-label)]" name="handoff-worktree" checked={worktree === 'fork'} onChange={() => setWorktree('fork')} />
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
        <fieldset disabled={busy}><legend className="text-[12px] font-medium text-text-secondary mb-2">Receiving agent</legend><AgentPicker value={agent} onChange={setAgent} /></fieldset>
        <label className="text-[13px] font-medium text-text-primary">Handoff brief
          <textarea aria-label="Handoff brief" value={brief} disabled={loading || busy} onChange={e => setBrief(e.target.value)} rows={10}
            className="mt-2 w-full p-3.5 rounded-xl bg-elevation-0 border border-seam-strong text-text-primary font-mono text-[12px] leading-relaxed font-normal resize-y" />
        </label>
        <label className="rounded-xl border border-seam bg-elevation-2 p-4 text-[13px] font-medium text-text-primary">
          <span className="flex items-center gap-2"><FileText size={14} aria-hidden="true" className="text-text-secondary" />Verification evidence (optional)</span>
          <textarea aria-label="Verification evidence (optional)" value={evidence} disabled={busy}
            onChange={e => setEvidence(e.target.value)} rows={4}
            placeholder="Checks you actually ran, their results, and any checks still needed. Do not include secrets."
            className="mt-3 w-full p-3 rounded-lg bg-elevation-0 border border-seam-strong text-text-primary font-mono text-[12px] leading-relaxed font-normal placeholder:text-text-tertiary resize-y" />
          <span className="mt-2 block text-[12px] leading-relaxed font-normal text-text-secondary">Added as your reported evidence. Relay does not run these commands or verify these results. Review the staged brief before sending.</span>
        </label>
        {loading && <p role="status" className="text-sm text-text-secondary">Preparing brief...</p>}
        {error && <p role="alert" className="text-sm text-error">{error}</p>}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-seam px-6 py-4">
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={loading || !brief.trim()} loading={busy} onClick={launch}>{busy ? 'Opening...' : 'Open agent with brief'}</Button>
      </div>
    </Modal>
  );
}
