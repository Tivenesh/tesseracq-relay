import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ startDragging: vi.fn() }),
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

const gridButton = () => screen.getByRole('button', { name: 'Toggle Grid View' });
const openViewOptions = () => {
  render(<TitleBar />);
  fireEvent.click(screen.getByText('View'));
};

beforeEach(() => {
  useAppStore.setState({ gridMode: false, gridTerminalIds: [] });
});
afterEach(cleanup);

describe('title bar grid toggle', () => {
  it('keeps idle panel controls under the labelled View disclosure', () => {
    render(<TitleBar />);
    expect(screen.getByText('View').closest('details')?.open).toBe(false);
    fireEvent.click(screen.getByText('View'));
    expect(screen.getByText('View').closest('details')?.open).toBe(true);
    const track = screen.getByRole('group', { name: 'Panels' });
    const buttons = Array.from(track.querySelectorAll('button'));
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Open browser', 'Toggle Grid View', 'Open Inspector']);
    expect(buttons.map((b) => b.textContent)).toEqual(['Browser', 'Grid', 'Inspector']);
    expect(gridButton().getAttribute('aria-keyshortcuts')).toBe('Control+G');
  });

  it('labels Commands with the actual Ctrl+P shortcut', () => {
    render(<TitleBar />);
    const commands = screen.getByRole('button', { name: 'Search commands' });
    expect(commands.getAttribute('aria-keyshortcuts')).toBe('Control+P');
    expect(commands.querySelector('kbd')?.textContent).toBe('Ctrl P');
  });

  it('reflects and toggles grid mode', () => {
    const toggleGridMode = vi.fn(() => useAppStore.setState({ gridMode: !useAppStore.getState().gridMode }));
    useAppStore.setState({ toggleGridMode });
    openViewOptions();
    expect(gridButton().getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(gridButton());
    expect(toggleGridMode).toHaveBeenCalledTimes(1);
    expect(gridButton().getAttribute('aria-pressed')).toBe('true');
  });

  it('shows how many terminals are in the grid', () => {
    useAppStore.setState({ gridTerminalIds: ['a', 'b'] });
    openViewOptions();
    expect(gridButton().querySelector('.toolbar-toggle-count')?.textContent).toBe('2');
  });

  it('keeps idle menu words readable at narrow widths with the names and count', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640);
    onTestFinished(() => { width.mockRestore(); vi.unstubAllGlobals(); });
    useAppStore.setState({ gridTerminalIds: ['a', 'b'] });
    openViewOptions();
    const buttons = Array.from(screen.getByRole('group', { name: 'Panels' }).querySelectorAll('button'));
    expect(buttons.map((b) => b.textContent)).toEqual(['Browser', 'Grid2', 'Inspector']);
    expect(buttons.every((b) => b.querySelector('svg'))).toBe(true);
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Open browser', 'Toggle Grid View', 'Open Inspector']);
  });

  it('shows no count chip when the grid is empty', () => {
    openViewOptions();
    expect(gridButton().querySelector('.toolbar-toggle-count')).toBeNull();
  });
});
