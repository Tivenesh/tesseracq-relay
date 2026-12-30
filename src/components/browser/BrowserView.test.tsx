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
vi.mock('../titlebar/WaitingPill', () => ({ WaitingPill: () => null }));
vi.mock('../ui/ThemeToggle', () => ({ ThemeToggle: () => null }));

import { BrowserView } from './BrowserView';
import { TitleBar } from '../TitleBar';
import { cancelPick, showOnly, startPick } from '../../lib/browser/controller';
import { useBrowserStore } from '../../store/browserStore';
import { useAppStore } from '../../store/appStore';
import { useTerminalStore } from '../../store/terminalStore';
import { emptyHistory } from '../../lib/browser/history';

const pickLabel = 'Pick an element to send to the agent';

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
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
  expect(container.querySelector('[data-browser-overlay]')).toBeNull();

  fireEvent.click(summary);
  await waitFor(() => expect(showOnly).toHaveBeenLastCalledWith(null));
  fireEvent.keyDown(screen.getByRole('button', { name: 'Toggle Grid View' }), { key: 'Escape' });
  await waitFor(() => expect(showOnly).toHaveBeenLastCalledWith('a'));
  expect(summary.closest('details')?.open).toBe(false);
  expect(document.activeElement).toBe(summary);
});
