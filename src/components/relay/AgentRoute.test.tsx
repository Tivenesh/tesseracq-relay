import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { AgentRoute } from './AgentRoute';
import { type AgentKind, setCustomAgentSpecs } from '../../lib/agents';
import { useAgentRegistryStore } from '../../store/agentRegistryStore';
import { useAppStore } from '../../store/appStore';

beforeEach(() => { setCustomAgentSpecs([]); useAgentRegistryStore.setState({ customAgents: [] }); });
afterEach(() => { cleanup(); setCustomAgentSpecs([]); });

function Route({ lockedFrom = false, disabled = false }: { lockedFrom?: boolean; disabled?: boolean }) {
  const [pair, setPair] = useState<[AgentKind, AgentKind]>(['claude', 'codex']);
  return <AgentRoute from={pair[0]} to={pair[1]} lockedFrom={lockedFrom} disabled={disabled} onChange={(from, to) => setPair([from, to])} />;
}

it('offers all registered agents and updates either endpoint without repeating an editable pair', () => {
  setCustomAgentSpecs([{ kind: 'custom:local', displayName: 'Local Agent', binary: 'local', installUrl: '', installHint: '', defaultArgsHint: '' }]);
  render(<Route />);
  fireEvent.click(screen.getByRole('combobox', { name: 'From agent: Claude Code' }));
  expect(screen.getAllByRole('option')).toHaveLength(5);
  fireEvent.click(screen.getByRole('option', { name: 'Local Agent' }));
  expect(screen.getByRole('combobox', { name: 'From agent: Local Agent' })).toBeTruthy();
  fireEvent.click(screen.getByRole('combobox', { name: 'To agent: Codex' }));
  fireEvent.click(screen.getByRole('option', { name: 'Local Agent' }));
  expect(screen.getByRole('combobox', { name: 'From agent: Codex' })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'To agent: Local Agent' })).toBeTruthy();
});

it('swaps direction and closes a selector without leaving a stale menu', () => {
  render(<Route />);
  fireEvent.click(screen.getByRole('combobox', { name: /From agent/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Swap from and to agents' }));
  expect(screen.getByRole('combobox', { name: 'From agent: Codex' })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'To agent: Claude Code' })).toBeTruthy();
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('supports keyboard selection, focus, Escape and outside dismissal', () => {
  const escape = vi.fn();
  render(<div onKeyDown={escape}><Route /></div>);
  const from = screen.getByRole('combobox', { name: /From agent/ });
  from.focus();
  fireEvent.keyDown(from, { key: 'ArrowDown' });
  fireEvent.keyDown(from, { key: 'End' });
  fireEvent.keyDown(from, { key: 'Enter' });
  expect(screen.getByRole('combobox', { name: 'From agent: Antigravity' })).toBe(document.activeElement);
  fireEvent.click(from);
  escape.mockClear();
  fireEvent.keyDown(from, { key: 'Escape' });
  expect(escape).not.toHaveBeenCalled();
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.click(from);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('locks the real source and swap while preserving same-agent live handoffs', () => {
  render(<Route lockedFrom />);
  expect((screen.getByRole('button', { name: /From agent: Claude Code/ }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Swap from and to agents' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('combobox', { name: /To agent/ }));
  fireEvent.click(screen.getByRole('option', { name: 'Claude Code' }));
  expect(screen.getByRole('combobox', { name: 'To agent: Claude Code' })).toBeTruthy();
});

it('opens above and bounds its height inside a scrolling review panel', () => {
  const { container } = render(<div style={{ overflowY: 'auto' }}><Route /></div>);
  const scroller = container.firstElementChild as HTMLElement;
  const to = screen.getByRole('combobox', { name: /To agent/ });
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 500, height: 400 } as DOMRect);
  vi.spyOn(to, 'getBoundingClientRect').mockReturnValue({ top: 390, bottom: 442, height: 52 } as DOMRect);
  fireEvent.click(to);
  const list = screen.getByRole('listbox');
  expect(list.className).toContain('relay-agent-route-menu-above');
  expect(Number.parseFloat(list.style.maxHeight)).toBeLessThanOrEqual(240);
});

it('disables controls during launch and follows registry updates and reduced motion', () => {
  useAppStore.setState({ uiReduceMotion: true });
  const { container, rerender } = render(<Route disabled />);
  fireEvent.click(screen.getByRole('combobox', { name: /To agent/ }));
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(container.querySelector('[data-reduced-motion="true"]')).toBeTruthy();
  rerender(<Route />);
  fireEvent.click(screen.getByRole('combobox', { name: /To agent/ }));
  act(() => {
    setCustomAgentSpecs([{ kind: 'custom:fresh', displayName: 'Fresh Agent', binary: 'fresh', installUrl: '', installHint: '', defaultArgsHint: '' }]);
    useAgentRegistryStore.setState({ customAgents: [] });
  });
  expect(screen.getByRole('option', { name: 'Fresh Agent' })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('combobox', { name: /To agent/ }), { key: 'Tab' });
  expect(screen.queryByRole('listbox')).toBeNull();
});
