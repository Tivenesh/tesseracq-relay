import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RelayIsland } from './RelayIsland';

afterEach(cleanup);
const tabs = [{ label: 'Start' }, { label: 'Projects', content: <button>Use my project</button> },
  { label: 'History', content: <button>Open my history</button> }];

it('slides between contextual trays with keyboard and returns focus on Escape', () => {
  const { container } = render(<RelayIsland tabs={tabs} />);
  const start = screen.getByRole('tab', { name: 'Start' });
  start.focus();
  fireEvent.keyDown(start, { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: 'Projects' })).toBe(document.activeElement);
  expect(screen.getByRole('button', { name: 'Use my project' })).toBeTruthy();
  expect(container.querySelector<HTMLElement>('.relay-island-tray')?.inert).toBe(false);
  fireEvent.keyDown(document.activeElement!, { key: 'End' });
  expect(screen.getByRole('button', { name: 'Open my history' })).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(start).toBe(document.activeElement);
  expect(screen.queryByRole('button', { name: 'Open my history' })).toBeNull();
  expect(container.querySelector<HTMLElement>('.relay-island-tray')?.inert).toBe(true);
});

it('collapses inactive controls out of focus order and can reopen', () => {
  const { container } = render(<RelayIsland tabs={tabs} />);
  fireEvent.click(screen.getByRole('button', { name: 'Collapse Tesseracq Relay navigation' }));
  const nav = container.querySelector<HTMLElement>('.relay-island-tabs')!;
  expect(nav.inert).toBe(true);
  expect(Array.from(nav.querySelectorAll('button')).every(button => button.tabIndex === -1)).toBe(true);
  expect(screen.queryByRole('tab')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Expand Tesseracq Relay navigation' }));
  expect(nav.inert).toBe(false);
  expect(screen.getByRole('tab', { name: 'Start' }).tabIndex).toBe(0);
});

it('closes an open tray on outside interaction without changing the draft action', () => {
  const { container } = render(<RelayIsland tabs={tabs} />);
  fireEvent.click(screen.getByRole('tab', { name: 'Projects' }));
  fireEvent.pointerDown(document.body);
  expect(screen.getByRole('tab', { name: 'Start' }).getAttribute('aria-selected')).toBe('true');
  expect(container.querySelector<HTMLElement>('.relay-island-tray')?.inert).toBe(true);
});

it('shows indeterminate preparation and makes navigation inert while busy', () => {
  const { container, rerender } = render(<RelayIsland tabs={tabs} busy from="cursor" to="claude" />);
  expect(screen.getByRole('status').textContent).toBe('Preparing handoff');
  expect(container.querySelector<HTMLElement>('.relay-island-cap')?.inert).toBe(true);
  expect(screen.queryByRole('tab')).toBeNull();
  expect(container.querySelector('[role="progressbar"]')).toBeNull();
  rerender(<RelayIsland tabs={tabs} />);
  expect(screen.queryByRole('status')).toBeNull();
  expect(container.querySelector<HTMLElement>('.relay-island-cap')?.inert).toBe(false);
});
