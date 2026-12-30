import { useEffect, useState } from 'react';
import { toast } from '../../../store/toastStore';
import { reportInvokeFailure } from '../../../lib/errorReporter';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../../../store/appStore';
import { PageHeader, PageSection, SettingRow, Toggle } from '../SettingRow';
import { registerSetting } from '../index';

const cat = { group: 'privacy-about', page: 'privacy' } as const;
['external-summaries', 'session-logs'].forEach((id) =>
  registerSetting({ category: cat, id, label: id.replace(/-/g, ' '), keywords: ['privacy', 'analytics', 'crash'] })
);

export default function PrivacyPage() {
  const [summaryEnabled, setSummaryEnabled] = useState(false);
  useEffect(() => {
    invoke<boolean>('get_summary_enabled').then(setSummaryEnabled).catch(() => {
      // Fail closed: the backend also checks consent on every request.
    });
  }, []);
  const recordSessionLogs = useAppStore((s) => s.recordSessionLogs);
  const { setRecordSessionLogs } = useAppStore.getState();

  return (
    <div>
      <PageHeader title="Privacy" />

      <PageSection title="Local session logs">
        <SettingRow
          label="Record terminal output"
          description="Save terminal output on this device so you can review session history and summaries. Logs are limited to 32 MiB per session and files older than 30 days are pruned when a new session starts. Turning this off affects new sessions."
        >
          <Toggle label="Record terminal output" value={recordSessionLogs} onChange={setRecordSessionLogs} />
        </SettingRow>
      </PageSection>

      <PageSection title="Session summaries">
        <SettingRow label="External AI summaries" description="Off by default. When enabled, sends up to the last 16 KiB of terminal output to the model service configured in your Claude CLI. Known secrets are scrubbed, but source code and other sensitive text may remain. Leave off to keep session logs local.">
          <Toggle label="External AI summaries" value={summaryEnabled} onChange={(enabled) => {
            invoke('set_summary_enabled', { enabled }).then(() => setSummaryEnabled(enabled)).catch((err) => {
              toast.error('Could not change summary preference');
              reportInvokeFailure('set_summary_enabled', err);
            });
          }} />
        </SettingRow>
      </PageSection>
      <PageSection title="Local workspace" description="Profiles, workspaces, and app settings stay on this device. Tesseracq Relay has no cloud account, cloud sync, usage analytics, or remote crash reporting.">
        <p className="text-text-tertiary text-xs">Coding agents use their own providers and CLI sign-in. Use the OS credential manager for API keys. Never include secrets in a handoff brief.</p>
      </PageSection>
    </div>
  );
}
