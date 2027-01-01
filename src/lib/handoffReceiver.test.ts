import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { handoffReceiverFor, nextAgentFor, rememberHandoffReceiver } from './handoffReceiver';
import { setCustomAgentSpecs } from './agents';
import { useTerminalStore, type TerminalConfig } from '../store/terminalStore';

function sessions(...ids: string[]) {
  useTerminalStore.setState({ terminals: new Map(ids.map(id => [id, {
    config: { id, agent: 'claude', label: id, working_directory: '/repo' } as TerminalConfig,
    xterm: null, isWorktree: false,
  }])) });
}
beforeEach(() => { sessions(); setCustomAgentSpecs([]); });

it('keeps a new planned pair distinct and drops removed custom receivers', () => {
  expect(nextAgentFor('codex', 'codex')).toBe('claude');
  setCustomAgentSpecs([{ kind: 'custom:local', displayName: 'Local Agent', binary: 'local', installUrl: '', installHint: '', defaultArgsHint: '' }]);
  expect(nextAgentFor('claude', 'custom:local')).toBe('custom:local');
  sessions('one');
  rememberHandoffReceiver('one', 'custom:local');
  expect(handoffReceiverFor('one', 'claude')).toBe('custom:local');
  setCustomAgentSpecs([]);
  expect(handoffReceiverFor('one', 'claude')).toBe('codex');
});

it('keeps preferences per live session, supports same-agent live handoff and cleans closed IDs', () => {
  sessions('one', 'two');
  rememberHandoffReceiver('one', 'cursor');
  rememberHandoffReceiver('two', 'claude');
  expect(handoffReceiverFor('one', 'claude')).toBe('cursor');
  expect(handoffReceiverFor('two', 'claude')).toBe('claude');
  sessions('two');
  sessions('one', 'two');
  expect(handoffReceiverFor('one', 'claude')).toBe('codex');
  expect(handoffReceiverFor('two', 'claude')).toBe('claude');
});

it('bounds memory to 128 sessions and ignores missing sessions', () => {
  sessions(...Array.from({ length: 130 }, (_, index) => `session-${index}`));
  for (let index = 0; index < 130; index++) rememberHandoffReceiver(`session-${index}`, 'cursor');
  expect(handoffReceiverFor('session-0', 'claude')).toBe('codex');
  expect(handoffReceiverFor('session-1', 'claude')).toBe('codex');
  expect(handoffReceiverFor('session-2', 'claude')).toBe('cursor');
  rememberHandoffReceiver('missing', 'cursor');
  expect(handoffReceiverFor('missing', 'claude')).toBe('codex');
});
