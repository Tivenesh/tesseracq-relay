import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

let resizeWorkspace: (width: number, height: number) => void;

vi.mock('./BrowserView', () => ({ BrowserView: ({ resizing }: { resizing: boolean }) => <div data-testid="browser-view" data-resizing={resizing} /> }));

import { BrowserWorkspace } from './BrowserWorkspace';
import { useBrowserStore } from '../../store/browserStore';
import { useAppStore, type GridLayout } from '../../store/appStore';

function renderWorkspace() {
  render(
    <BrowserWorkspace>
      <div data-testid="terminals" />
    </BrowserWorkspace>,
  );
  return screen.getByTestId('terminals').parentElement as HTMLElement;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) {
      resizeWorkspace = (width, height) => act(() => callback([{ contentRect: { width, height } } as ResizeObserverEntry], this as unknown as ResizeObserver));
    }
    observe() {}
    disconnect() {}
  });
  useBrowserStore.setState({ open: false, layout: 'split', splitPx: 480, tabs: [], activeTabId: null, bookmarks: [], pickingTabId: null });
  useAppStore.setState({ gridMode: false, gridLayout: '2x2', gridTerminalIds: [] });
});

describe('BrowserWorkspace', () => {
  it('shows only the terminals while the browser is closed', () => {
    const terminals = renderWorkspace();
    expect(terminals.className).toContain('flex-1');
    expect(screen.queryByTestId('browser-view')).toBeNull();
    expect(screen.queryByTestId('browser-split-handle')).toBeNull();
  });

  it('puts terminals and browser side by side in split layout', () => {
    useBrowserStore.setState({ open: true });
    const terminals = renderWorkspace();
    expect(terminals.style.width).toBe('480px');
    expect(screen.getByTestId('browser-split-handle')).toBeTruthy();
    expect(screen.getByTestId('browser-view')).toBeTruthy();
    expect(terminals.inert).toBe(false);
  });

  it('covers the terminals without re-laying them out in full layout', () => {
    useBrowserStore.setState({ open: true, layout: 'full' });
    const terminals = renderWorkspace();
    // Same box as with the browser closed, so the PTY is never resized.
    expect(terminals.className).toContain('flex-1');
    expect(terminals.style.width).toBe('');
    expect(terminals.inert).toBe(true);
    expect(terminals.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByTestId('browser-split-handle')).toBeNull();
  });

  it('stacks a narrow split and resizes it with vertical keys without changing saved width', () => {
    useBrowserStore.setState({ open: true });
    const terminals = renderWorkspace();
    const content = screen.getByTestId('terminals');
    resizeWorkspace(300, 520);

    const handle = screen.getByRole('separator', { name: 'Resize terminal and browser' });
    expect(handle.getAttribute('aria-orientation')).toBe('horizontal');
    expect(terminals.style.width).toBe('100%');
    expect(terminals.style.height).toBe('231px');
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(terminals.style.height).toBe('255px');
    expect(useBrowserStore.getState().splitPx).toBe(480);

    resizeWorkspace(1000, 520);
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(terminals.style.width).toBe('480px');
    expect(terminals.style.height).toBe('100%');
    expect(screen.getByTestId('terminals')).toBe(content);
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(useBrowserStore.getState().splitPx).toBe(504);
  });

  it('keeps both stacked panes visible at the resize limits and ignores horizontal keys', () => {
    useBrowserStore.setState({ open: true });
    const terminals = renderWorkspace();
    resizeWorkspace(300, 520);
    const handle = screen.getByTestId('browser-split-handle');
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(terminals.style.height).toBe('231px');
    for (let i = 0; i < 10; i++) fireEvent.keyDown(handle, { key: 'ArrowDown', shiftKey: true });
    expect(terminals.style.height).toBe('337px');
    for (let i = 0; i < 10; i++) fireEvent.keyDown(handle, { key: 'ArrowUp', shiftKey: true });
    expect(terminals.style.height).toBe('132px');
    expect(useBrowserStore.getState().splitPx).toBe(480);
  });

  it('retains full-width coverage and terminal identity when a narrow split becomes full', () => {
    useBrowserStore.setState({ open: true });
    const terminals = renderWorkspace();
    const content = screen.getByTestId('terminals');
    resizeWorkspace(300, 520);
    act(() => useBrowserStore.getState().setLayout('full'));
    expect(terminals.style.width).toBe('');
    expect(terminals.style.height).toBe('');
    expect(terminals.inert).toBe(true);
    expect(screen.getByTestId('terminals')).toBe(content);
    expect(screen.queryByTestId('browser-split-handle')).toBeNull();
    expect(useBrowserStore.getState().splitPx).toBe(480);
  });

  it('drags on the active axis and ends native-page suppression on release or cancellation', () => {
    useBrowserStore.setState({ open: true });
    const terminals = renderWorkspace();
    resizeWorkspace(1000, 520);
    const handle = screen.getByTestId('browser-split-handle');
    handle.setPointerCapture = vi.fn();
    fireEvent.pointerDown(handle, { clientX: 480 });
    expect(screen.getByTestId('browser-view').getAttribute('data-resizing')).toBe('true');
    fireEvent.pointerMove(handle, { clientX: 528 });
    expect(useBrowserStore.getState().splitPx).toBe(528);
    fireEvent.pointerUp(handle);
    expect(screen.getByTestId('browser-view').getAttribute('data-resizing')).toBe('false');
    resizeWorkspace(300, 520);
    fireEvent.pointerDown(handle, { clientY: 231 });
    fireEvent.pointerMove(handle, { clientY: 261 });
    expect(terminals.style.height).toBe('261px');
    expect(useBrowserStore.getState().splitPx).toBe(528);
    fireEvent.pointerCancel(handle);
    expect(screen.getByTestId('browser-view').getAttribute('data-resizing')).toBe('false');
  });

  it.each<[GridLayout, number]>([['1x1', 194], ['2x2', 296], ['3x2', 398], ['4x2', 500]])(
    'reserves toolbar, padding and usable rows for %s at the lower resize bound', (gridLayout, minimum) => {
      useBrowserStore.setState({ open: true });
      useAppStore.setState({ gridMode: true, gridLayout });
      const terminals = renderWorkspace();
      resizeWorkspace(300, 900);
      const handle = screen.getByTestId('browser-split-handle');
      for (let i = 0; i < 20; i++) fireEvent.keyDown(handle, { key: 'ArrowUp', shiftKey: true });
      expect(terminals.style.height).toBe(`${minimum}px`);
      expect(handle.getAttribute('aria-valuemin')).toBe(String(minimum));
      expect(handle.getAttribute('aria-valuenow')).toBe(String(minimum));
      expect(handle.getAttribute('aria-valuetext')).toBe(`${minimum} pixels high`);
      expect(useBrowserStore.getState().splitPx).toBe(480);
    },
  );

  it('keeps two grid rows usable in a short stack and clamps pointer resizing to the same limits', () => {
    useBrowserStore.setState({ open: true });
    useAppStore.setState({ gridMode: true });
    const terminals = renderWorkspace();
    resizeWorkspace(298, 524);
    const handle = screen.getByTestId('browser-split-handle');
    expect(terminals.style.height).toBe('296px');
    expect(handle.getAttribute('aria-valuemin')).toBe('296');
    expect(handle.getAttribute('aria-valuemax')).toBe('341');
    handle.setPointerCapture = vi.fn();
    fireEvent.pointerDown(handle, { clientY: 296 });
    fireEvent.pointerMove(handle, { clientY: -1000 });
    expect(terminals.style.height).toBe('296px');
    fireEvent.pointerMove(handle, { clientY: 1000 });
    expect(terminals.style.height).toBe('341px');
    fireEvent.pointerUp(handle);
    expect(useBrowserStore.getState().splitPx).toBe(480);
  });

  it('bounds taller or overfilled grids while reserving the compact browser toolbar and bookmarks', () => {
    useBrowserStore.setState({ open: true });
    useAppStore.setState({ gridMode: true, gridLayout: '4x2' });
    const terminals = renderWorkspace();
    resizeWorkspace(298, 524);
    const handle = screen.getByTestId('browser-split-handle');
    expect(terminals.style.height).toBe('310px');
    fireEvent.keyDown(handle, { key: 'ArrowDown', shiftKey: true });
    expect(terminals.style.height).toBe('341px');
    act(() => useAppStore.setState({ gridLayout: '1x1', gridTerminalIds: Array.from({ length: 8 }, (_, i) => String(i)) }));
    fireEvent.keyDown(handle, { key: 'ArrowUp', shiftKey: true });
    expect(terminals.style.height).toBe('310px');
    resizeWorkspace(260, 524);
    expect(handle.getAttribute('aria-valuemax')).toBe('310');
    act(() => useBrowserStore.setState({ bookmarks: [{ url: 'https://example.com', title: 'Example' }] }));
    expect(handle.getAttribute('aria-valuemax')).toBe('280');
    expect(terminals.style.height).toBe('280px');
    expect(useBrowserStore.getState().splitPx).toBe(480);
  });
});
