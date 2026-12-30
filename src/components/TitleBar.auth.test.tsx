import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const { startDragging } = vi.hoisted(() => ({ startDragging: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ startDragging }),
}));
vi.mock('../lib/auth', () => ({
  startOAuthLogin: vi.fn().mockResolvedValue(undefined),
  markAuthPromptSeen: vi.fn().mockResolvedValue(undefined),
  logout: vi.fn().mockResolvedValue(undefined),
  signupCredentials: vi.fn().mockResolvedValue(undefined),
  signinCredentials: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../lib/sync', () => ({
  setSyncEnabled: vi.fn().mockResolvedValue(undefined),
  syncNow: vi.fn(),
  subscribeToSyncEvents: vi.fn().mockResolvedValue(() => {}),
  getSyncEnabled: vi.fn().mockResolvedValue(true),
}));
vi.mock('../lib/errorReporter', () => ({ reportInvokeFailure: vi.fn() }));
vi.mock('./UpdatePill', () => ({ UpdatePill: () => null }));
vi.mock('./titlebar/WaitingPill', () => ({ WaitingPill: () => null }));
vi.mock('./ui/ThemeToggle', () => ({ ThemeToggle: () => null }));
vi.mock('../store/terminalStore', () => {
  const state = { terminals: new Map(), gitInfoCache: new Map(), activeTerminalId: null };
  return { useTerminalStore: Object.assign(() => state, { getState: () => state }) };
});

import { TitleBar } from './TitleBar';
import { useAppStore } from '../store/appStore';
beforeEach(() => { vi.clearAllMocks(); useAppStore.setState({ sidebarOpen: false }); });
afterEach(cleanup);
describe('local title bar', () => {
  it('shows the Relay identity without app-account or cloud-sync controls', () => {
    render(<TitleBar />);
    expect(screen.getByText('Tesseracq Relay')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /sign in|account|sync/i })).toBeNull();
  });
  it('drags its toolbar without opening a service prompt', () => {
    const { container } = render(<StrictMode><TitleBar /></StrictMode>);
    fireEvent.mouseDown(container.querySelector('[data-toolbar]')!, { buttons: 1 });
    expect(startDragging).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
