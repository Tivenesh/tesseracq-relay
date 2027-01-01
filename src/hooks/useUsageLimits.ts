import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../store/appStore';
import { useTerminalStore } from '../store/terminalStore';
import { useUsageLimitStore } from '../store/usageLimitStore';
import { codexInputEmpty, resumeBlocker, resumeDue, type LimitSession, type SessionLimits } from '../lib/usageLimits';
import { getLastSubmissionAt } from '../lib/terminalActivity';
import { sessionDisplayName } from '../lib/sessionContext';
import { sendPrompt } from '../lib/promptSend';
import { reportInvokeFailure } from '../lib/errorReporter';
import { toast } from '../store/toastStore';
import { useNotification } from './useNotification';
import { autoHandoffInFlight, disarmAllAutoHandoffs, markResumeInFlight, runAutoHandoffs, useAutoHandoffStore } from '../lib/autoHandoff';

export const LIMITS_POLL_MS = 5000;
const CLOCK_MS = 30_000;
export const RESUME_PROMPT = 'continue';

/** Settings are persisted by whichever window changed them. Without this a
 *  torn-off window would keep resuming after the feature was turned off. */
const LIMIT_SETTINGS = ['usageLimitsEnabled', 'claudeQuotaEnabled'] as const;

export function followLimitSettings(e: Pick<StorageEvent, 'key' | 'newValue'>): void {
  if (e.key !== useAppStore.persist.getOptions().name || !e.newValue) return;
  try {
    const saved = JSON.parse(e.newValue)?.state ?? {};
    const current = useAppStore.getState();
    const changed = LIMIT_SETTINGS.filter((k) => typeof saved[k] === 'boolean' && saved[k] !== current[k]);
    if (changed.length) useAppStore.setState(Object.fromEntries(changed.map((k) => [k, saved[k]])));
  } catch {
    // Not our JSON: keep this window's settings.
  }
}

type Notify = (title: string, body: string) => Promise<void>;

/** Send at most one due resume. The next due session goes on the next tick,
 *  so several limited sessions do not all start in the same second. */
export async function runDueResume(notify: Notify, now = Date.now()): Promise<void> {
  if (autoHandoffInFlight()) return;
  const { resumes, cancel } = useUsageLimitStore.getState();
  const { terminals, terminalStates } = useTerminalStore.getState();
  for (const [id, resume] of Object.entries(resumes)) {
    const terminal = terminals.get(id);
    if (!terminal) {
      cancel(id); // closed; a tab moved to another window takes its resume along
      continue;
    }
    if (!resumeDue(resume, now)) continue;
    // Drop it before sending: a resume is attempted once, whatever happens.
    cancel(id);
    const name = sessionDisplayName(terminal);
    const { status } = terminal.config;
    const blocker = resumeBlocker(resume, {
      running: status !== 'Stopped' && status !== 'Error',
      idle: terminalStates.get(id) === 'idle',
      inputEmpty: !!terminal.xterm && codexInputEmpty(terminal.xterm),
      submittedAt: getLastSubmissionAt(id),
    }, now);
    if (blocker) {
      toast.info(`${name} was not resumed`, blocker);
      void notify('Session not resumed', `${name}: ${blocker}`);
    } else {
      try {
        markResumeInFlight(id, true);
        await sendPrompt(id, RESUME_PROMPT);
        toast.success(`${name} resumed`, 'The usage limit has reset.');
      } catch (err) {
        toast.error(`Could not resume ${name}`, 'Open the session and continue it there.');
        reportInvokeFailure('write_to_terminal', err);
      } finally {
        markResumeInFlight(id, false);
      }
    }
    return;
  }
}

/** Polls usage limits for the open sessions and runs scheduled resumes.
 *  Mount once (App). */
export function useUsageLimits(): void {
  const enabled = useAppStore((s) => s.usageLimitsEnabled);
  const { notify } = useNotification();

  useEffect(() => {
    window.addEventListener('storage', followLimitSettings);
    return () => window.removeEventListener('storage', followLimitSettings);
  }, []);

  useEffect(() => {
    if (!enabled) {
      disarmAllAutoHandoffs();
      useUsageLimitStore.setState({ byId: {}, resumes: {} });
      return;
    }
    let cancelled = false;
    let polling = false;
    let resuming = false;
    const poll = () => {
      if (cancelled || polling || document.hidden && Object.keys(useAutoHandoffStore.getState().armed).length === 0) return;
      const requested = new Map([...useTerminalStore.getState().terminals].map(([id, terminal]) => [id, {
        agent: terminal.config.agent, cwd: terminal.config.working_directory,
        createdAt: terminal.config.created_at, sessionId: terminal.config.claude_session_id,
      }]));
      const ids = [...requested.keys()];
      if (ids.length === 0) {
        useUsageLimitStore.getState().replace({});
        return;
      }
      polling = true;
      invoke<Record<string, SessionLimits> | null>('get_usage_limits', { ids })
        .then((res) => {
          const isCurrent = () => !cancelled && useAppStore.getState().usageLimitsEnabled;
          if (!isCurrent()) return;
          const live = useTerminalStore.getState().terminals;
          const current = Object.fromEntries(Object.entries(res ?? {}).filter(([id, limits]) => {
            const expected = requested.get(id);
            const terminal = live.get(id);
            return !!expected && !!terminal && expected.agent === terminal.config.agent
              && expected.cwd === terminal.config.working_directory && expected.createdAt === terminal.config.created_at
              && expected.sessionId === terminal.config.claude_session_id
              && (!limits.binding || limits.binding.cwd === expected.cwd
                && (!expected.sessionId || limits.binding.session_id === expected.sessionId));
          }));
          useUsageLimitStore.getState().replace(current);
          void runAutoHandoffs(isCurrent);
        })
        // Background poller: a failed tick keeps the last reading and the next
        // tick retries; Rust already reports real read failures via report_bg.
        .catch(() => {})
        .finally(() => { polling = false; });
    };
    const tick = () => {
      poll();
      // Resumes run while the window is hidden too: that is when they matter.
      if (resuming) return;
      resuming = true;
      void runDueResume(notify).finally(() => { resuming = false; });
    };
    tick();
    const timer = window.setInterval(tick, LIMITS_POLL_MS);
    document.addEventListener('visibilitychange', poll);
    return () => {
      cancelled = true;
      disarmAllAutoHandoffs();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [enabled, notify]);
}

/** The current limits joined with their sessions, plus a slow clock so a
 *  passed reset disappears without new data. */
export function useLimitSessions(): { sessions: LimitSession[]; now: number } {
  const byId = useUsageLimitStore((s) => s.byId);
  const terminals = useTerminalStore((s) => s.terminals);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [byId]);
  const sessions = useMemo(() => {
    const out: LimitSession[] = [];
    for (const [id, terminal] of terminals) {
      const limits = byId[id];
      if (limits) out.push({ id, agent: terminal.config.agent ?? 'claude', limits });
    }
    return out;
  }, [byId, terminals]);
  return { sessions, now };
}
