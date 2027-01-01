import { create } from 'zustand';
import { useAppStore } from '../store/appStore';
import { useTerminalStore } from '../store/terminalStore';
import { useUsageLimitStore } from '../store/usageLimitStore';
import { toast } from '../store/toastStore';
import { getLastSubmissionAt } from './terminalActivity';
import { handoffTaskText } from './sessionNarrative';
import { likelySecret } from './projectMemory';
import { accountReadings, explicitlyRefusedSessions, limitedSessions, type LimitSession } from './usageLimits';
import { forgetRecovery, saveRecovery } from './relayRecovery';
import { isMemorySelectionCurrent, type MemoryHit } from './sharedMemory';

export type AutoHandoffAgent = 'claude' | 'codex';
export const AUTO_HANDOFF_FRESH_MS = 60_000;

export interface ArmedHandoff {
  target: AutoHandoffAgent;
  verifyCommand?: string;
  continuationTask: string;
  sourceAgent: AutoHandoffAgent;
  cwd: string;
  createdAt: string;
  sessionId: string | null;
  armedAt: number;
  submittedAt: number | undefined;
  previousRefusalAt: number;
  claimed: boolean;
  recoveryId: string;
  memoryHits: MemoryHit[];
}

interface AutoHandoffState {
  armed: Record<string, ArmedHandoff>;
  armError: string;
  arm: (sourceId: string, target: AutoHandoffAgent, verifyCommand?: string, continuationTask?: string, memoryHits?: MemoryHit[]) => boolean;
  disarm: (sourceId: string) => void;
}

const resuming = new Set<string>();
let preparing: string | null = null;
const absoluteDirectory = (cwd: string) => /^(?:[a-z]:[\\/]|\/(?!\/))/.test(cwd.toLowerCase()) && !cwd.includes('\0');

/** A continuation task is an explicit request, not a shortened picker preview.
 * Validate without rewriting it: whitespace and all meaningful content survive. */
export function validateContinuationTask(task: string): string {
  if (!task.trim()) return 'Add the complete task before enabling automatic continuation.';
  if (task.length > 6000) return 'The continuation task is too long. Keep it within 6000 characters.';
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(task)) return 'Use plain text for the continuation task.';
  if (task.trimEnd().endsWith('…') || task.trimEnd().endsWith('...')) return 'The task looks clipped. Enter the complete request without a truncation marker.';
  if (/\[(?:describe|add|specify)\b[\s\S]*?\]/i.test(task)
    || /^(?:todo|tbd|untitled|new task|describe (?:the )?task(?: and acceptance criteria)?[.!]?)$/i.test(task.trim())) {
    return 'Replace the placeholder with the complete task before enabling automatic continuation.';
  }
  if (likelySecret(task)) return 'The continuation task may contain a secret. Remove credentials before continuing.';
  return '';
}

/** Prefer the full saved task title, then a complete available user goal.
 * Unknown, clipped or unsafe context stays blank for the user to supply. */
export function initialContinuationTask(sourceId: string): string {
  const source = useTerminalStore.getState().terminals.get(sourceId);
  if (!source) return '';
  return [source.config.task?.title, handoffTaskText(source)]
    .find((task): task is string => typeof task === 'string' && !validateContinuationTask(task)) ?? '';
}

function sessions(): LimitSession[] {
  const { byId } = useUsageLimitStore.getState();
  return [...useTerminalStore.getState().terminals].flatMap(([id, terminal]) =>
    byId[id] ? [{ id, agent: terminal.config.agent, limits: byId[id] }] : []);
}

function sourceMatches(id: string, arm: ArmedHandoff): boolean {
  const source = useTerminalStore.getState().terminals.get(id);
  return !!source && !source.isShellTerminal && !source.scriptParentId && !source.scriptName
    && source.config.status !== 'Stopped' && source.config.status !== 'Error'
    && source.config.agent === arm.sourceAgent && source.config.working_directory === arm.cwd
    && source.config.created_at === arm.createdAt
    && (!source.config.claude_session_id || !arm.sessionId || source.config.claude_session_id === arm.sessionId)
    && (!arm.claimed || getLastSubmissionAt(id) === arm.submittedAt);
}

function conflict(id: string, arm: ArmedHandoff, now: number): string | null {
  if (resuming.size) return 'A scheduled resume is being sent.';
  const { terminals, terminalStates } = useTerminalStore.getState();
  const { resumes } = useUsageLimitStore.getState();
  for (const [otherId, terminal] of terminals) {
    if (terminal.config.working_directory !== arm.cwd) continue;
    if (resumes[otherId]) return 'A session in this folder has a scheduled resume.';
    if (otherId !== id && ['busy', 'waiting'].includes(terminalStates.get(otherId) ?? '')) {
      return 'Another session in this folder is busy or waiting for an answer.';
    }
  }
  const current = sessions();
  if (limitedSessions(current, now).some((s) => s.agent === arm.target)
    || accountReadings(current, now).some((r) => r.agent === arm.target && r.windows.some((w) => w.used_percent >= 100))) {
    return 'The selected agent also has a known usage limit.';
  }
  return null;
}

export const useAutoHandoffStore = create<AutoHandoffState>((set, get) => ({
  armed: {},
  armError: '',
  arm: (sourceId, target, verifyCommand, continuationTask, memoryHits = []) => {
    set({ armError: '' });
    const source = useTerminalStore.getState().terminals.get(sourceId);
    if (!useAppStore.getState().usageLimitsEnabled || !source || preparing !== null
      || (target !== 'claude' && target !== 'codex')
      || !['claude', 'codex'].includes(source.config.agent) || target === source.config.agent
      || !absoluteDirectory(source.config.working_directory)) return false;
    if (Object.entries(get().armed).some(([id, arm]) => id !== sourceId && arm.cwd === source.config.working_directory)) return false;
    const task = continuationTask ?? initialContinuationTask(sourceId);
    if (validateContinuationTask(task)) return false;
    if (!isMemorySelectionCurrent(source.config.working_directory, task, memoryHits)) {
      set({ armError: 'Selected shared memory changed. Review and select passages again before arming.' });
      return false;
    }
    const reading = useUsageLimitStore.getState().byId[sourceId];
    const binding = reading?.binding;
    const arm: ArmedHandoff = {
      target, continuationTask: task, ...(verifyCommand !== undefined ? { verifyCommand } : {}), sourceAgent: source.config.agent as AutoHandoffAgent, cwd: source.config.working_directory,
      createdAt: source.config.created_at, sessionId: source.config.claude_session_id
        || (binding?.cwd === source.config.working_directory ? binding.session_id : null),
      armedAt: Date.now(), submittedAt: getLastSubmissionAt(sourceId),
      previousRefusalAt: reading?.refusal?.at ?? 0, claimed: false, recoveryId: '',
      memoryHits: memoryHits.map(hit => ({ ...hit })),
    };
    if (!sourceMatches(sourceId, arm) || conflict(sourceId, arm, arm.armedAt)) return false;
    const recoveryId = saveRecovery({ directory: arm.cwd, task, from: arm.sourceAgent, to: target,
      ...(verifyCommand !== undefined ? { check: verifyCommand } : {}) });
    if (!recoveryId) {
      set({ armError: 'Could not save the local recovery task. The switch is off. Check local storage, remove secrets or shorten the task, then try again.' });
      return false;
    }
    arm.recoveryId = recoveryId;
    const previous = get().armed[sourceId];
    if (previous && !previous.claimed) forgetRecovery(previous.recoveryId);
    set({ armed: { ...get().armed, [sourceId]: arm } });
    return true;
  },
  disarm: (sourceId) => set((state) => {
    if (!(sourceId in state.armed)) return state;
    if (!state.armed[sourceId].claimed) forgetRecovery(state.armed[sourceId].recoveryId);
    const { [sourceId]: _removed, ...armed } = state.armed;
    return { armed };
  }),
}));

export function disarmAllAutoHandoffs(): void {
  for (const id of Object.keys(useAutoHandoffStore.getState().armed)) useAutoHandoffStore.getState().disarm(id);
}

/** Shared synchronous guard with the resume poller. */
export function autoHandoffInFlight(): boolean { return preparing !== null; }
export function markResumeInFlight(id: string, active: boolean): void {
  if (active) resuming.add(id); else resuming.delete(id);
}

/** Called only after a current, live-bound native limit poll. One arm is
 * claimed synchronously before the first await. The receiver is never armed. */
export async function runAutoHandoffs(isCurrent: () => boolean = () => true, now = Date.now()): Promise<void> {
  if (!isCurrent() || !useAppStore.getState().usageLimitsEnabled || preparing !== null) return;
  for (const [id, original] of Object.entries(useAutoHandoffStore.getState().armed)) {
    if (!sourceMatches(id, original)) { useAutoHandoffStore.getState().disarm(id); continue; }
    const reading = useUsageLimitStore.getState().byId[id];
    const refusal = reading?.refusal;
    if (!refusal || !Number.isFinite(refusal.at) || refusal.at <= original.armedAt
      || refusal.at <= original.previousRefusalAt || refusal.at > now || now - refusal.at > AUTO_HANDOFF_FRESH_MS) continue;
    const submittedAt = getLastSubmissionAt(id);
    if (submittedAt !== undefined && submittedAt > refusal.at) {
      useAutoHandoffStore.getState().disarm(id);
      continue;
    }
    const binding = reading.binding;
    const currentSource = useTerminalStore.getState().terminals.get(id)!;
    const validBinding = !!binding?.session_id && binding.cwd === original.cwd
      && (!original.sessionId || binding.session_id === original.sessionId)
      && (!currentSource.config.claude_session_id || binding.session_id === currentSource.config.claude_session_id);
    if (!validBinding || !explicitlyRefusedSessions(sessions(), now).some((s) => s.id === id)) continue;
    const blocked = conflict(id, original, now);
    if (blocked) {
      useAutoHandoffStore.getState().disarm(id);
      toast.info('Automatic handoff cancelled', blocked);
      continue;
    }
    const claimed: ArmedHandoff = { ...original, sessionId: binding!.session_id, submittedAt, claimed: true };
    preparing = id;
    useAutoHandoffStore.setState((state) => ({ armed: { ...state.armed, [id]: claimed } }));
    const stillValid = () => {
      const latest = useUsageLimitStore.getState().byId[id];
      return isCurrent() && useAppStore.getState().usageLimitsEnabled
        && useAutoHandoffStore.getState().armed[id] === claimed && sourceMatches(id, claimed)
        && latest?.binding?.session_id === claimed.sessionId && latest.binding.cwd === claimed.cwd
        && latest.refusal?.at === refusal.at && Date.now() - refusal.at <= AUTO_HANDOFF_FRESH_MS
        && explicitlyRefusedSessions(sessions(), Date.now()).some((s) => s.id === id)
        && !conflict(id, claimed, Date.now());
    };
    let outcome: 'pending' | 'delivered' | 'staged' | 'uncertain' = 'pending';
    try {
      const { prepareAutoHandoff } = await import('./handoff');
      if (!stillValid()) throw new Error('The session or automatic handoff changed.');
      const result = await prepareAutoHandoff(id, claimed.target, stillValid, claimed.verifyCommand, claimed.continuationTask, claimed.memoryHits, claimed.recoveryId);
      outcome = result.delivery;
      const agent = claimed.target === 'claude' ? 'Claude Code' : 'Codex';
      if (result.delivery === 'delivered') {
        forgetRecovery(claimed.recoveryId);
        toast.success('Automatic handoff sent', `The task was submitted once to ${agent}. Check its session for progress or any login or permission request.`);
      } else if (result.delivery === 'staged') {
        toast.info('Automatic handoff needs manual send', `${agent} could not accept the task at launch. Review the staged brief and send it when ready.`);
      } else {
        toast.info('Handoff submission could not be confirmed', `Check the receiving ${agent} session before resending anything. The provider may already be running. Automatic retry is off.`);
      }
    } catch (error) {
      // prepareAutoHandoff never throws after crossing the native dispatch boundary.
      // UI/notification failures after a result cannot erase unresolved recovery.
      if (outcome !== 'pending') return;
      forgetRecovery(claimed.recoveryId);
      toast.info('Automatic handoff was not completed', error instanceof Error && /recovery task|shared memory/.test(error.message)
        ? `${error.message} The one-time switch is off. Review the task before trying again.`
        : 'The one-time switch is off. Check the source session and hand off manually.');
    } finally {
      if (useAutoHandoffStore.getState().armed[id] === claimed) {
        useAutoHandoffStore.setState(state => {
          const { [id]: _removed, ...armed } = state.armed;
          return { armed };
        });
      }
      preparing = null;
    }
    return;
  }
}

useTerminalStore.subscribe(() => {
  for (const [id, arm] of Object.entries(useAutoHandoffStore.getState().armed)) {
    if (!sourceMatches(id, arm)) useAutoHandoffStore.getState().disarm(id);
  }
});
useAppStore.subscribe((state) => { if (!state.usageLimitsEnabled) disarmAllAutoHandoffs(); });
