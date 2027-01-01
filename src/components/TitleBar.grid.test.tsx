import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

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
vi.mock('../lib/browser/controller', () => ({
  cancelPick: vi.fn(), closeTab: vi.fn(), goBack: vi.fn(), goForward: vi.fn(),
  navigateTab: vi.fn(), placeTab: vi.fn(), reloadTab: vi.fn(), setPageSlot: vi.fn(),
  showOnly: vi.fn(), startPick: vi.fn(),
}));
vi.mock('../store/terminalStore', () => {
  const state = { terminals: new Map(), gitInfoCache: new Map(), activeTerminalId: null };
  return { useTerminalStore: Object.assign(() => state, { getState: () => state }) };
});

import { TitleBar } from './TitleBar';
import { useAppStore } from '../store/appStore';
import { useBrowserStore } from '../store/browserStore';
import { BrowserView } from './browser/BrowserView';
import { navigateTab } from '../lib/browser/controller';
import { RelayMotion } from './ui/RelayMotion';

let systemReduced = false;
const mediaListeners = new Set<() => void>();
const motionMedia = {
  get matches() { return systemReduced; },
  addEventListener: (_event: string, listener: () => void) => mediaListeners.add(listener),
  removeEventListener: (_event: string, listener: () => void) => mediaListeners.delete(listener),
  addListener: vi.fn(), removeListener: vi.fn(),
};

const gridButton = () => screen.getByRole('button', { name: 'Toggle Grid View' });
const openViewOptions = () => {
  render(<TitleBar />);
  fireEvent.click(screen.getByText('View'));
};

beforeEach(() => {
  systemReduced = false;
  mediaListeners.clear();
  vi.stubGlobal('matchMedia', vi.fn(() => motionMedia));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  useAppStore.setState({ gridMode: false, gridTerminalIds: [] });
  useBrowserStore.setState({ open: false, tabs: [], activeTabId: null, bookmarks: [], pickingTabId: null });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('title bar grid toggle', () => {
  it('closes View after Browser focuses its URL without resetting the draft or changing panels', async () => {
    function Workspace() {
      const browserOpen = useBrowserStore(s => s.open);
      return <><TitleBar />{browserOpen && <BrowserView resizing={false} />}</>;
    }
    const backgroundEscape = vi.fn();
    window.addEventListener('keydown', backgroundEscape);
    onTestFinished(() => window.removeEventListener('keydown', backgroundEscape));
    render(<Workspace />);
    const disclosure = screen.getByLabelText('View options');
    fireEvent.click(disclosure);
    fireEvent.click(screen.getByRole('button', { name: 'Open browser' }));
    const address = screen.getByRole('textbox', { name: 'Address' });
    expect(document.activeElement).toBe(address);
    fireEvent.change(address, { target: { value: 'http://localhost:3000' } });
    fireEvent.keyDown(address, { key: 'Escape' });
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(disclosure.closest('details')?.open).toBe(false));
    expect(document.activeElement).toBe(address);
    expect((address as HTMLInputElement).value).toBe('http://localhost:3000');
    expect(useBrowserStore.getState().open).toBe(true);
    expect(useBrowserStore.getState().tabs).toHaveLength(1);
    expect(useAppStore.getState().gridMode).toBe(false);
    expect(navigateTab).not.toHaveBeenCalled();
    expect(backgroundEscape).not.toHaveBeenCalled();
    // Once View closes, ordinary browser Escape behavior resumes.
    address.focus();
    fireEvent.keyDown(address, { key: 'Escape' });
    expect((address as HTMLInputElement).value).toBe('');
    expect(backgroundEscape).toHaveBeenCalledOnce();
  });

  it('leaves Escape inside a dialog to that dialog while View is open', () => {
    const dialogEscape = vi.fn();
    render(<><TitleBar /><div role="dialog"><input aria-label="Dialog draft" onKeyDown={dialogEscape} /></div></>);
    const disclosure = screen.getByLabelText('View options');
    fireEvent.click(disclosure);
    const draft = screen.getByRole('textbox', { name: 'Dialog draft' });
    draft.focus();
    fireEvent.keyDown(draft, { key: 'Escape' });
    expect(dialogEscape).toHaveBeenCalledOnce();
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(draft);
  });

  it('keeps reduced-motion entry and exit stationary', async () => {
    render(<RelayMotion reduceMotion><TitleBar /></RelayMotion>);
    const disclosure = screen.getByLabelText('View options');
    fireEvent.click(disclosure);
    const menu = document.getElementById('relay-workspace-views')!;
    expect(menu.style.transform).toBe('none');
    fireEvent.keyDown(disclosure, { key: 'Escape' });
    expect(menu.style.transform).toBe('none');
    await waitFor(() => expect(disclosure.closest('details')?.open).toBe(false));
    expect(menu.style.transform).toBe('none');
  });

  it.each(['app', 'OS'] as const)('applies a live %s reduction to the mounted menu before exit', async source => {
    const { rerender } = render(<RelayMotion reduceMotion={false}><TitleBar /></RelayMotion>);
    const disclosure = screen.getByLabelText('View options');
    fireEvent.click(disclosure);
    const menu = document.getElementById('relay-workspace-views')!;
    await waitFor(() => expect(menu.style.transform).toBe('none'));
    if (source === 'app') rerender(<RelayMotion reduceMotion><TitleBar /></RelayMotion>);
    else act(() => { systemReduced = true; mediaListeners.forEach(listener => listener()); });
    expect(document.getElementById('relay-workspace-views')).toBe(menu);
    expect(screen.getByLabelText('View options')).toBe(disclosure);
    fireEvent.keyDown(disclosure, { key: 'Escape' });
    expect(menu.style.transform).toBe('none');
    await waitFor(() => expect(disclosure.closest('details')?.open).toBe(false));
    expect(menu.style.transform).toBe('none');
  });

  it.each(['app', 'OS'] as const)('resumes a short animated exit when %s reduction is disabled without remounting', async source => {
    if (source === 'OS') systemReduced = true;
    const { rerender } = render(<RelayMotion reduceMotion={source === 'app'}><TitleBar /></RelayMotion>);
    const disclosure = screen.getByLabelText('View options');
    fireEvent.click(disclosure);
    const menu = document.getElementById('relay-workspace-views')!;
    expect(menu.style.transform).toBe('none');
    if (source === 'app') rerender(<RelayMotion reduceMotion={false}><TitleBar /></RelayMotion>);
    else act(() => { systemReduced = false; mediaListeners.forEach(listener => listener()); });
    expect(document.getElementById('relay-workspace-views')).toBe(menu);
    const positions: number[] = [];
    const observer = new MutationObserver(() => {
      const translate = menu.style.transform.match(/translateY\((-?[\d.]+)px\)/);
      if (translate) positions.push(Number(translate[1]));
    });
    observer.observe(menu, { attributes: true, attributeFilter: ['style'] });
    try {
      fireEvent.keyDown(disclosure, { key: 'Escape' });
      await waitFor(() => expect(disclosure.closest('details')?.open).toBe(false));
      expect(positions.some(y => y < 0 && y > -4)).toBe(true);
    } finally { observer.disconnect(); }
  });

  it('dismisses the View menu on Escape and outside press after its short exit', async () => {
    render(<TitleBar />);
    const disclosure = screen.getByLabelText('View options');
    fireEvent.click(disclosure);
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Workspace views')).toBeTruthy();
    expect(screen.getByText('Theme')).toBeTruthy();
    fireEvent.keyDown(disclosure, { key: 'Escape' });
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(disclosure.closest('details')?.open).toBe(false));
    expect(document.activeElement).toBe(disclosure);
    fireEvent.click(disclosure);
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(disclosure.closest('details')?.open).toBe(false));
  });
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
