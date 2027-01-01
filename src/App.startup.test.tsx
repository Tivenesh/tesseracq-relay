// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const fixture = vi.hoisted(() => {
  let finishSettings!: () => void;
  const settingsReady = new Promise<void>(resolve => { finishSettings = resolve; });
  const unlisten = vi.fn();
  const listen = vi.fn(async (_name: string, _handler: unknown) => unlisten);
  return {
    settingsReady, finishSettings,
    settingsLoaded: vi.fn(), profilesLoaded: vi.fn(), sidebarLoaded: vi.fn(), inspectorLoaded: vi.fn(),
    raceCleanup: vi.fn(), orchestratorCleanup: vi.fn(), transferCleanup: vi.fn(), unlisten, listen,
  };
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (name: string) => name === 'check_system_requirements'
    ? { claude_installed: true }
    : ['plaintext_key_profiles_to_prompt', 'prune_task_worktrees'].includes(name) ? 0 : []),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: fixture.listen }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.1.0' }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ clearEffects: async () => {} }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: vi.fn(), getAllWebviewWindows: async () => [{ label: 'drag-preview' }],
}));
vi.mock('./lib/windowMode', () => ({ getWindowMode: () => ({ mode: 'main', label: 'main', initialIds: [] }) }));
vi.mock('./lib/tabTransfer', () => ({
  installTransferReceiver: () => fixture.transferCleanup, requestTransfer: vi.fn(), restoreDetachedWindow: vi.fn(),
}));
vi.mock('./lib/accentTheme', () => ({
  applyAccentColor: vi.fn(), applyThemeMode: vi.fn(), applyDensity: vi.fn(), applyReduceMotion: vi.fn(),
  applyUiFontScale: vi.fn(), applyTabHeight: vi.fn(), applyVibrancy: vi.fn(),
}));
vi.mock('./utils/fileIcons', () => ({ setColorfulFolderIcons: vi.fn() }));
vi.mock('./store/raceStore', () => ({ subscribeRaceTracking: () => fixture.raceCleanup }));
vi.mock('./lib/orchestratorRuntime', () => ({ subscribeOrchestrator: () => fixture.orchestratorCleanup }));
vi.mock('./hooks/useSessionContext', () => ({ useSessionContext: vi.fn() }));
vi.mock('./hooks/useContextUsagePoller', () => ({ useContextUsagePoller: vi.fn() }));
vi.mock('./hooks/useUsageLimits', () => ({ useUsageLimits: vi.fn() }));
vi.mock('./hooks/usePreventWebviewReload', () => ({ usePreventWebviewReload: vi.fn() }));
vi.mock('./hooks/useSessionStateDetection', () => ({ useSessionStateDetection: vi.fn() }));
vi.mock('./hooks/useAttentionInbox', () => ({ useAttentionInbox: vi.fn() }));
vi.mock('./hooks/usePullRequestPoller', () => ({ usePullRequestPoller: vi.fn() }));
vi.mock('./components/TitleBar', () => ({
  TitleBar: ({ onToggleHomeNavigation }: { onToggleHomeNavigation: () => void }) =>
    <button onClick={onToggleHomeNavigation}>Home navigation</button>,
}));
vi.mock('./components/titlebar/WindowControls', () => ({ SidebarWindowHeader: () => null }));
vi.mock('./components/SidebarResizeHandle', () => ({ SidebarResizeHandle: () => null }));
vi.mock('./components/TerminalTabs', () => ({ TerminalTabs: () => <input aria-label="Workspace draft" /> }));
vi.mock('./components/browser/BrowserWorkspace', () => ({
  BrowserWorkspace: ({ children }: { children: ReactNode }) => <section aria-label="Workspace">{children}</section>,
}));
vi.mock('./components/Splash', () => ({ Splash: () => null }));
vi.mock('./components/SetupWizard', () => ({ SetupWizard: () => <div>Setup</div> }));
vi.mock('./components/PreviewPanel', () => ({ PreviewPanel: () => null }));
vi.mock('./components/StatusBar', () => ({ StatusBar: () => null }));
vi.mock('./components/ToastContainer', () => ({ ToastContainer: () => null }));
vi.mock('./components/titlebar/QuitDialog', () => ({ QuitDialog: () => null }));
vi.mock('./components/CloseSessionConfirm', () => ({ CloseSessionConfirm: () => null }));
vi.mock('./components/InputContextMenu', () => ({ InputContextMenu: () => null }));
vi.mock('./components/DragPreview', () => ({ DragPreview: () => null }));
vi.mock('./components/Sidebar', () => {
  fixture.sidebarLoaded();
  return { Sidebar: () => <nav aria-label="Session navigation" /> };
});
vi.mock('./components/Inspector', () => {
  fixture.inspectorLoaded();
  return { Inspector: () => <aside aria-label="Inspector" /> };
});
vi.mock('./components/settings/SettingsWindow', async () => {
  fixture.settingsLoaded();
  await fixture.settingsReady;
  const { Modal } = await import('./components/ui/Modal');
  return {
    SettingsWindow: () => <Modal ariaLabel="Settings" onClose={() => useAppStore.getState().closeSettings()}>
      <input aria-label="Settings draft" />
    </Modal>,
  };
});
vi.mock('./components/ProfileModal', async () => {
  fixture.profilesLoaded();
  const { Modal } = await import('./components/ui/Modal');
  return {
    ProfileModal: () => <Modal ariaLabel="Profiles" onClose={() => useAppStore.getState().closeProfileModal()}>
      <input aria-label="Profile draft" />
    </Modal>,
  };
});

import App from './App';
import { useAppStore } from './store/appStore';
import { useTerminalStore } from './store/terminalStore';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('defers unopened surfaces without hiding the workspace, losing drafts, or skipping dialog exits', async () => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
  }));
  useAppStore.setState({
    sidebarOpen: true, sidebarCollapsed: false, changesOpen: false, workspacesOpen: false,
    hintsOpen: false, learnOpen: false, settingsOpen: false, profileModalOpen: false,
    uiReduceMotion: true, uiReduceMotionUserSet: true, restoreSession: false, lastSeenVersion: '0.1.0',
  });
  useTerminalStore.setState({ terminals: new Map(), activeTerminalId: null });
  const view = render(<App />);
  const workspace = await screen.findByRole('region', { name: 'Workspace' });
  const workspaceDraft = screen.getByRole('textbox', { name: 'Workspace draft' });
  fireEvent.change(workspaceDraft, { target: { value: 'Keep my terminal workspace' } });
  expect(fixture.settingsLoaded).not.toHaveBeenCalled();
  expect(fixture.profilesLoaded).not.toHaveBeenCalled();
  expect(fixture.sidebarLoaded).not.toHaveBeenCalled();
  expect(fixture.inspectorLoaded).not.toHaveBeenCalled();
  const listenerCount = fixture.listen.mock.calls.length;
  expect(fixture.listen.mock.calls.map(([name]) => name)).toEqual(expect.arrayContaining([
    'terminal-output', 'terminal-metrics', 'terminal-finished', 'terminal-session-bound', 'learn-cards-updated',
  ]));

  const trigger = screen.getByRole('button', { name: 'Home navigation' });
  trigger.focus();
  fireEvent.keyDown(window, { key: ',', ctrlKey: true });
  await waitFor(() => expect(fixture.settingsLoaded).toHaveBeenCalledOnce());
  expect(screen.getByRole('region', { name: 'Workspace' })).toBe(workspace);
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();

  act(() => useAppStore.setState({ profileModalOpen: true }));
  const profileDialog = await screen.findByRole('dialog', { name: 'Profiles' });
  const profileDraft = screen.getByRole('textbox', { name: 'Profile draft' });
  fireEvent.change(profileDraft, { target: { value: 'Unsaved profile' } });
  expect(fixture.profilesLoaded).toHaveBeenCalledOnce();
  expect(workspace.style.display).not.toBe('none');
  expect(screen.getByRole('textbox', { name: 'Workspace draft' })).toBe(workspaceDraft);

  // Closing a requested surface before its import finishes must not resurrect it
  // or suspend an independently open dialog when the module becomes available.
  act(() => useAppStore.getState().closeSettings());
  await act(async () => { fixture.finishSettings(); await fixture.settingsReady; });
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  expect(screen.getByRole('dialog', { name: 'Profiles' })).toBe(profileDialog);
  expect((profileDraft as HTMLInputElement).value).toBe('Unsaved profile');
  expect((workspaceDraft as HTMLInputElement).value).toBe('Keep my terminal workspace');
  expect(fixture.listen).toHaveBeenCalledTimes(listenerCount);

  fireEvent.keyDown(document, { key: 'Escape' });
  expect(useAppStore.getState().profileModalOpen).toBe(false);
  expect(screen.getByRole('dialog', { name: 'Profiles' })).toBe(profileDialog);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Profiles' })).toBeNull());
  expect(document.activeElement).toBe(trigger);

  fireEvent.keyDown(window, { key: ',', ctrlKey: true });
  const settingsDialog = await screen.findByRole('dialog', { name: 'Settings' });
  expect(fixture.settingsLoaded).toHaveBeenCalledOnce();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(useAppStore.getState().settingsOpen).toBe(false);
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBe(settingsDialog);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull());
  expect(document.activeElement).toBe(trigger);

  fireEvent.keyDown(window, { key: 'b', code: 'KeyB', ctrlKey: true });
  await screen.findByRole('navigation', { name: 'Session navigation' });
  expect(fixture.sidebarLoaded).toHaveBeenCalledOnce();
  fireEvent.keyDown(window, { key: 'b', code: 'KeyB', ctrlKey: true });
  await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Session navigation' })).toBeNull());
  expect(useAppStore.getState().sidebarOpen).toBe(true);
  expect(screen.getByRole('region', { name: 'Workspace' })).toBe(workspace);
  view.unmount();
  expect(fixture.raceCleanup).toHaveBeenCalledOnce();
  expect(fixture.orchestratorCleanup).toHaveBeenCalledOnce();
  expect(fixture.transferCleanup).toHaveBeenCalledOnce();
  expect(fixture.unlisten).toHaveBeenCalledTimes(listenerCount);
});
