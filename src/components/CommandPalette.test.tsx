import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CommandPalette } from './CommandPalette';
import { useAppStore } from '../store/appStore';
import { useTerminalStore } from '../store/terminalStore';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue([]) }));

const close = vi.fn();
const openTask = vi.fn();
const originalClose = useAppStore.getState().closeCommandPalette;
const originalOpenTask = useAppStore.getState().openNewTaskModal;
const originalSidebarOpen = useAppStore.getState().sidebarOpen;

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  useAppStore.setState({ closeCommandPalette: close, openNewTaskModal: openTask, paletteUsage: {}, learnEnabled: false, sidebarOpen: true });
  useTerminalStore.setState({ terminals: new Map(), activeTerminalId: null });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ closeCommandPalette: originalClose, openNewTaskModal: originalOpenTask, sidebarOpen: originalSidebarOpen });
});

it('offers an accessible search and closes only once when Escape bubbles', async () => {
  render(<CommandPalette />);
  expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy();
  const search = screen.getByRole('combobox');
  await waitFor(() => expect(search.getAttribute('aria-activedescendant')).toBe('palette-result-action-0'));
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(close).toHaveBeenCalledTimes(1);
});

it('keeps keyboard selection in the visible results after changing source', async () => {
  render(<CommandPalette />);
  const search = screen.getByRole('combobox');
  await waitFor(() => expect(screen.getByRole('option', { name: /New Terminal/ })).toBeTruthy());
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  expect(screen.getByRole('option', { name: /New Task/ }).getAttribute('aria-selected')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Snippets' }));
  expect(screen.getByText('No results found')).toBeTruthy();
  expect(search.hasAttribute('aria-activedescendant')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
  expect(screen.getByRole('option', { name: /New Terminal/ }).getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(openTask).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it('keeps search focused while Ctrl+Shift+Tab changes sources so typing continues', async () => {
  // jsdom has no layout. Expose the visible controls so the shared focus trap
  // follows the same path as the desktop window.
  const visibility = vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get')
    .mockImplementation(function (this: HTMLElement) { return this.parentElement; });
  try {
    const user = userEvent.setup();
    render(<CommandPalette />);
    const search = screen.getByRole('combobox');
    await waitFor(() => expect(document.activeElement).toBe(search));

    await user.keyboard('{Control>}{Shift>}{Tab}{/Shift}{/Control}');

    expect(screen.getByRole('button', { name: 'Snippets' }).getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(search);
    await user.keyboard('review');
    expect(screen.getByDisplayValue('review')).toBe(search);
    expect(document.activeElement).toBe(search);
  } finally {
    visibility.mockRestore();
  }
});

it('toggles visible Home navigation without changing the saved session sidebar', async () => {
  function HomePalette() {
    const [navigationOpen, setNavigationOpen] = useState(false);
    return <>
      <output aria-label="Home navigation">{navigationOpen ? 'Open' : 'Closed'}</output>
      <CommandPalette onToggleSidebar={() => setNavigationOpen(value => !value)} />
    </>;
  }
  render(<HomePalette />);
  fireEvent.click(await screen.findByRole('option', { name: /Toggle Sidebar/ }));
  expect(screen.getByLabelText('Home navigation').textContent).toBe('Open');
  expect(useAppStore.getState().sidebarOpen).toBe(true);
  fireEvent.click(screen.getByRole('option', { name: /Toggle Sidebar/ }));
  expect(screen.getByLabelText('Home navigation').textContent).toBe('Closed');
  expect(useAppStore.getState().sidebarOpen).toBe(true);
  expect(close).toHaveBeenCalledTimes(2);
});

it('keeps the existing session sidebar toggle when no Home override is supplied', async () => {
  render(<CommandPalette />);
  fireEvent.click(await screen.findByRole('option', { name: /Toggle Sidebar/ }));
  expect(useAppStore.getState().sidebarOpen).toBe(false);
  expect(close).toHaveBeenCalledOnce();
});

it('refreshes the memoized sidebar action when the Home override changes or clears', async () => {
  const oldToggle = vi.fn();
  const nextToggle = vi.fn();
  const { rerender } = render(<CommandPalette onToggleSidebar={oldToggle} />);
  await screen.findByRole('option', { name: /Toggle Sidebar/ });
  rerender(<CommandPalette onToggleSidebar={nextToggle} />);
  fireEvent.click(screen.getByRole('option', { name: /Toggle Sidebar/ }));
  expect(oldToggle).not.toHaveBeenCalled();
  expect(nextToggle).toHaveBeenCalledOnce();
  expect(useAppStore.getState().sidebarOpen).toBe(true);
  rerender(<CommandPalette />);
  fireEvent.click(screen.getByRole('option', { name: /Toggle Sidebar/ }));
  expect(nextToggle).toHaveBeenCalledOnce();
  expect(useAppStore.getState().sidebarOpen).toBe(false);
  expect(close).toHaveBeenCalledTimes(2);
});
