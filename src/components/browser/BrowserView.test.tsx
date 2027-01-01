import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

vi.mock('../../lib/browser/controller', () => ({
  cancelPick: vi.fn(),
  closeTab: vi.fn(),
  goBack: vi.fn(),
  goForward: vi.fn(),
  navigateTab: vi.fn(),
  placeTab: vi.fn(),
  reloadTab: vi.fn(),
  setPageSlot: vi.fn(),
  showOnly: vi.fn(),
  startPick: vi.fn(),
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ startDragging: vi.fn() }) }));
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  invoke: vi.fn(),
}));
vi.mock('../titlebar/WaitingPill', () => ({ WaitingPill: () => null }));
vi.mock('../ui/ThemeToggle', () => ({ ThemeToggle: () => null }));

import { BrowserView } from './BrowserView';
import { invoke } from '@tauri-apps/api/core';
import { TitleBar } from '../TitleBar';
import { cancelPick, goBack, navigateTab, reloadTab, setPageSlot, showOnly, startPick } from '../../lib/browser/controller';
import { useBrowserStore } from '../../store/browserStore';
import { useAppStore } from '../../store/appStore';
import { useTerminalStore } from '../../store/terminalStore';
import { emptyHistory } from '../../lib/browser/history';

const pickLabel = 'Pick an element to send to the agent';

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue(undefined);
  useAppStore.setState({ changesOpen: false, hintsOpen: false, workspacesOpen: false, learnOpen: false });
  useTerminalStore.setState({ terminals: new Map(), activeTerminalId: null, gitInfoCache: new Map() });
  useBrowserStore.setState({
    open: true,
    tabs: [{ id: 'a', url: 'https://example.com/', title: 'Example', loading: false, error: null, notice: null, hasWebview: true, history: emptyHistory }],
    activeTabId: 'a',
    pickingTabId: null,
    bookmarks: [],
  });
});

describe('BrowserView load failures', () => {
  const verificationUrl = 'https://www.google.com/sorry/index?continue=https%3A%2F%2Funtrusted.invalid%2F&q=synthetic';

  function failPage(url: string) {
    useBrowserStore.getState().applyEvent({ kind: 'loadFailed', id: 'a', url, error: "The page couldn't be loaded." });
  }

  it('keeps a finished verification page visible when native does not report a transport failure', async () => {
    useBrowserStore.getState().applyEvent({ kind: 'loadStarted', id: 'a', url: verificationUrl });
    useBrowserStore.getState().applyEvent({ kind: 'loadFinished', id: 'a', url: verificationUrl });
    render(<BrowserView resizing={false} />);
    await waitFor(() => expect(showOnly).toHaveBeenLastCalledWith('a'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('explains failed Google verification and opens only the Google homepage after an explicit click', async () => {
    failPage(verificationUrl);
    render(<BrowserView resizing={false} />);
    expect(screen.getByRole('heading', { name: 'Google needs verification' })).toBeTruthy();
    expect(screen.getByText(/Google redirected this search to a verification page/)).toBeTruthy();
    expect(screen.getByText(/The page couldn't be loaded/)).toBeTruthy();
    expect(showOnly).toHaveBeenLastCalledWith(null);
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open Google in default browser' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith('open_external_url', { url: 'https://www.google.com/' }));
    expect(navigateTab).not.toHaveBeenCalled();
  });

  it('retains Retry and Go back on the verification error card', () => {
    failPage(verificationUrl);
    useBrowserStore.getState().patchTab('a', { history: { entries: ['https://www.google.com/', verificationUrl], index: 1, pending: null } });
    render(<BrowserView resizing={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(reloadTab).toHaveBeenCalledWith('a');
    expect(goBack).toHaveBeenCalledWith('a');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('opens an ordinary failed HTTP page only after the user clicks', async () => {
    failPage('http://localhost:3000/preview');
    render(<BrowserView resizing={false} />);
    expect(screen.getByRole('heading', { name: "This page couldn't load" })).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open in default browser' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith('open_external_url', { url: 'http://localhost:3000/preview' }));
  });

  it('surfaces external launch errors and enables another explicit attempt', async () => {
    failPage(verificationUrl);
    vi.mocked(invoke).mockRejectedValueOnce('Default browser unavailable.');
    render(<BrowserView resizing={false} />);
    const button = screen.getByRole('button', { name: 'Open Google in default browser' });
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Could not open the default browser. Default browser unavailable.'));
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,hello',
    'file:///C:/Windows/win.ini',
    'tauri://localhost/',
    'not a URL',
    'https://person:synthetic@example.com/',
  ])('offers no external action for an unsafe or invalid address: %s', (url) => {
    failPage(url);
    render(<BrowserView resizing={false} />);
    expect(screen.queryByRole('button', { name: /default browser/ })).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('does not mistake a lookalike host for Google verification', () => {
    failPage('https://www.google.com.untrusted.invalid/sorry/index');
    render(<BrowserView resizing={false} />);
    expect(screen.queryByRole('heading', { name: 'Google needs verification' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open in default browser' })).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('BrowserView element picker', () => {
  it('arms the picker from the toolbar', () => {
    render(<BrowserView resizing={false} />);
    const btn = screen.getByRole('button', { name: pickLabel });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(btn);
    expect(startPick).toHaveBeenCalledWith('a');
  });

  it('shows the armed state and cancels on a second click or Esc', () => {
    useBrowserStore.setState({ pickingTabId: 'a' });
    render(<BrowserView resizing={false} />);
    const btn = screen.getByRole('button', { name: pickLabel });
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Click an element on the page. Esc cancels.')).toBeTruthy();
    fireEvent.click(btn);
    expect(cancelPick).toHaveBeenCalledWith('a');
    vi.mocked(cancelPick).mockClear();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(cancelPick).toHaveBeenCalledWith('a');
  });

  it('is disabled before the tab has a page', () => {
    useBrowserStore.setState({
      tabs: [{ id: 'a', url: '', title: '', loading: false, error: null, notice: null, hasWebview: false, history: emptyHistory }],
    });
    render(<BrowserView resizing={false} />);
    expect((screen.getByRole('button', { name: pickLabel }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('Click an element on the page. Esc cancels.')).toBeNull();
  });
});

describe('BrowserView pane chrome', () => {
  it('focuses the real address field from the empty page without starting navigation', () => {
    useBrowserStore.setState({ tabs: [{ id: 'a', url: '', title: '', loading: false, error: null, notice: null, hasWebview: false, history: emptyHistory }] });
    render(<BrowserView resizing={false} />);
    const address = screen.getByRole('textbox', { name: 'Address' });
    address.blur();
    fireEvent.click(screen.getByRole('button', { name: 'Enter address' }));
    expect(document.activeElement).toBe(address);
    expect(navigateTab).not.toHaveBeenCalled();
    fireEvent.change(address, { target: { value: 'http://localhost:3000' } });
    fireEvent.keyDown(address, { key: 'Enter' });
    expect(navigateTab).toHaveBeenCalledWith('a', 'http://localhost:3000');
  });

  it('keeps the native slot mounted and hides its page throughout a split resize', async () => {
    const { rerender, unmount } = render(<BrowserView resizing={false} />);
    const slot = screen.getByTestId('browser-page-slot');
    await waitFor(() => expect(showOnly).toHaveBeenLastCalledWith('a'));
    rerender(<BrowserView resizing />);
    await waitFor(() => expect(showOnly).toHaveBeenLastCalledWith(null));
    expect(screen.getByTestId('browser-page-slot')).toBe(slot);
    rerender(<BrowserView resizing={false} />);
    await waitFor(() => expect(showOnly).toHaveBeenLastCalledWith('a'));
    expect(screen.getByTestId('browser-page-slot')).toBe(slot);
    unmount();
    expect(setPageSlot).toHaveBeenLastCalledWith(null);
    expect(showOnly).toHaveBeenLastCalledWith(null);
  });
});

it('hides a loaded native page behind the idle View menu and restores it after outside click or Escape', async () => {
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset.testid === 'browser-page-slot') return new DOMRect(0, 52, 1000, 700);
    if (this.hasAttribute('data-browser-overlay')) return new DOMRect(760, 50, 200, 160);
    return originalRect.call(this);
  });
  onTestFinished(() => rect.mockRestore());
  const { container } = render(<><TitleBar /><BrowserView resizing={false} /></>);
  await waitFor(() => expect(showOnly).toHaveBeenLastCalledWith('a'));

  const summary = screen.getByText('View').closest('summary')!;
  fireEvent.click(summary);
  await waitFor(() => expect(showOnly).toHaveBeenLastCalledWith(null));
  expect(container.querySelector('[data-browser-overlay]')).not.toBeNull();
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Toggle Grid View' }));
  expect(summary.closest('details')?.open).toBe(true);

  fireEvent.pointerDown(document.body);
  await waitFor(() => expect(showOnly).toHaveBeenLastCalledWith('a'));
  await waitFor(() => expect(container.querySelector('[data-browser-overlay]')).toBeNull());

  fireEvent.click(summary);
  await waitFor(() => expect(showOnly).toHaveBeenLastCalledWith(null));
  vi.mocked(showOnly).mockClear();
  fireEvent.keyDown(screen.getByRole('button', { name: 'Toggle Grid View' }), { key: 'Escape' });
  await waitFor(() => expect(showOnly).toHaveBeenLastCalledWith('a'));
  await waitFor(() => expect(summary.closest('details')?.open).toBe(false));
  expect(document.activeElement).toBe(summary);
});
