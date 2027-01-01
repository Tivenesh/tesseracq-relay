import { useState, useEffect } from 'react';
import { Github } from 'lucide-react';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../store/appStore';
import { ProgressStripe } from './ui/ProgressStripe';
import { LimitStatus } from './LimitStatus';
import { reportInvokeFailure } from '../lib/errorReporter';
import { toast } from '../store/toastStore';
import { useInboxSummary } from '../hooks/useInboxSummary';
import { useTerminalStore } from '../store/terminalStore';
import { useSessionAttentionStore } from '../store/sessionAttentionStore';
import './RelayPanes.css';

const GITHUB_URL = 'https://github.com/Tivenesh/tesseracq-relay';

export function StatusBar() {
  const globalBusy = useAppStore((s) => s.globalBusy);
  const [appVersion, setAppVersion] = useState('0.1.0');

  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => {});
  }, []);

  return (
    <div className="flex flex-col shrink-0">
      {globalBusy && (
        <div title={globalBusy}>
          <ProgressStripe />
        </div>
      )}
      <div className="relay-statusbar h-[var(--h-status)] flex items-center justify-end gap-1 px-2 text-[11px] select-none">
        <InboxCounts />
        <LimitStatus />
        <button
          type="button"
          onClick={() => {
            invoke('open_external_url', { url: GITHUB_URL }).catch((err) => {
              toast.error('Could not open GitHub', String(err));
              reportInvokeFailure('open_external_url', err);
            });
          }}
          aria-label="Open the Tesseracq Relay GitHub repository"
          title="Tesseracq Relay on GitHub"
          className="relay-status-link inline-flex items-center gap-1 h-5 px-1.5 rounded text-text-tertiary hover:text-text-primary hover:bg-fill-hover transition-colors duration-100"
        >
          <Github size={12} />
          <span>GitHub</span>
        </button>
        {appVersion && (
          <span className="relay-status-version text-text-tertiary font-mono ml-1">v{appVersion}</span>
        )}
      </div>
    </div>
  );
}

/**
 * Switchboard counts at the left of the status bar: how many sessions need
 * you, are working, or finished a turn you have not opened. "Need you" jumps
 * to the first waiting session that is not already in front of you.
 */
export function InboxCounts() {
  const { needs, working, review } = useInboxSummary();
  const activeTerminalId = useTerminalStore((s) => s.activeTerminalId);
  if (needs.length === 0 && working === 0 && review === 0) return null;
  const next = needs.find((id) => id !== activeTerminalId) ?? needs[0];

  return (
    <div className="mr-auto flex items-center gap-3 px-1 tabular-nums text-text-tertiary" aria-label="Sessions">
      {needs.length > 0 && (
        <button
          type="button"
          onClick={() => {
            if (!next) return;
            useSessionAttentionStore.getState().acknowledge(next);
            useTerminalStore.getState().setActiveTerminal(next);
          }}
          title="Go to the next session waiting on you"
          className="h-5 px-1.5 -mx-1.5 rounded font-medium inbox-strip-title hover:bg-fill-hover transition-colors duration-100"
        >
          {needs.length} need{needs.length === 1 ? 's' : ''} you
        </button>
      )}
      {working > 0 && <span>{working} working</span>}
      {review > 0 && <span>{review} to review</span>}
    </div>
  );
}
