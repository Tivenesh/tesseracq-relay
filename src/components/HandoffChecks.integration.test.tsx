import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { HandoffModal } from './HandoffModal';
import { useAppStore } from '../store/appStore';
import { useAgentRegistryStore } from '../store/agentRegistryStore';
import { useTerminalStore, type TerminalConfig } from '../store/terminalStore';
import type { RaceCheckResult } from '../lib/races';

const directory = '/fixture/handoff-workspace';
const forkDirectory = '/fixture/handoff-fork';
const localFailureOutput = 'LOCAL_STDOUT_FAILURE\nLOCAL_STDERR_FAILURE';
const localSuccessOutput = 'LOCAL_STDOUT_SUCCESS\nLOCAL_STDERR_SUCCESS';
const sourceConfig: TerminalConfig = {
  id: 'integration-source', label: 'Integration task', nickname: null, profile_id: null,
  working_directory: directory, claude_args: [], env_vars: {}, created_at: '',
  status: 'Running', color_tag: null, agent: 'claude',
};

const checkResult = (exitCode: number, output: string): RaceCheckResult => ({
  exit_code: exitCode, timed_out: false, cancelled: false,
  duration_ms: exitCode === 0 ? 17 : 23, output_tail: output, truncated: false,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

let results: Array<RaceCheckResult | Promise<RaceCheckResult>>;
let unexpectedCommands: string[];
let receiverCount: number;

const nativeCalls = (command: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === command);
const currentResult = () => screen.getByRole('group', { name: 'Current check result' });
const previousResult = () => screen.getByRole('group', { name: 'Previous check result' });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('matchMedia', vi.fn(() => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(),
  })));
  localStorage.clear();
  results = [];
  unexpectedCommands = [];
  receiverCount = 0;
  useTerminalStore.setState({
    terminals: new Map([[sourceConfig.id, { config: sourceConfig, xterm: null, isWorktree: false }]]),
    activeTerminalId: sourceConfig.id, gitInfoCache: new Map(), taskDivergence: new Map(),
  });
  useAppStore.setState({
    promptDrafts: {}, promptEditorOpen: false, promptEditorTargetId: null, promptEditorSeed: null,
    splitMode: false, gridMode: false,
    defaultAgentArgs: { claude: [], codex: [], cursor: [], antigravity: [] },
  });
  useAgentRegistryStore.setState({ customAgents: [], builtinBindings: {} });
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    switch (command) {
      case 'get_terminal_changes':
        return { changes: [], branch: 'main', repo_root: directory, is_git_repo: true, error: null };
      case 'run_handoff_check': {
        const result = results.shift();
        if (!result) throw new Error('A check ran without an explicit test action.');
        return result;
      }
      case 'cancel_handoff_check': return true;
      case 'create_terminal': {
        const { request } = args as { request: Partial<TerminalConfig> };
        return { ...sourceConfig, ...request, id: `integration-receiver-${++receiverCount}` };
      }
      case 'get_worktree_info':
        return { is_git_repo: true, is_worktree: false, worktree_root: directory, main_repo_path: directory, branch: 'main' };
      case 'list_package_scripts': return [];
      case 'get_task_status': return { ahead: 0, behind: 0 };
      case 'start_task':
        return { worktree_path: forkDirectory, branch: 'relay/integration-fork', base_branch: 'relay/integration', repo_path: directory, copied_files: [] };
      case 'run_task_setup': return null;
      default:
        unexpectedCommands.push(command);
        throw new Error(`Unexpected native operation: ${command}`);
    }
  });
});

afterEach(() => {
  cleanup();
  useTerminalStore.setState({ terminals: new Map() });
  vi.unstubAllGlobals();
});

it('stages an observed failure and requires the same-folder receiver to deliberately rerun before passing', async () => {
  const pendingFailure = deferred<RaceCheckResult>();
  results.push(pendingFailure.promise, checkResult(0, localSuccessOutput));
  const close = vi.fn();
  const source = render(<HandoffModal sourceId={sourceConfig.id} onClose={close} />);
  const brief = await screen.findByRole('textbox', { name: 'Handoff brief' });
  await waitFor(() => expect((brief as HTMLTextAreaElement).value).toContain('# Handoff:'));
  const commandSelect = screen.getByRole('combobox', { name: 'Verification command' });
  fireEvent.change(commandSelect, { target: { value: 'npm run test:run' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Verification evidence (optional)' }), {
    target: { value: 'Author note: Safari not checked. Keep the draft for review.' },
  });
  expect(nativeCalls('run_handoff_check')).toHaveLength(0);
  expect(nativeCalls('create_terminal')).toHaveLength(0);

  fireEvent.click(screen.getByRole('button', { name: 'Run check' }));
  await waitFor(() => expect(nativeCalls('run_handoff_check')).toHaveLength(1));
  expect(nativeCalls('run_handoff_check')[0][1]).toEqual({
    id: sourceConfig.id, runId: expect.any(String), command: 'npm run test:run', expectedDirectory: directory,
  });
  expect((screen.getByRole('button', { name: 'Open agent with brief' }) as HTMLButtonElement).disabled).toBe(true);
  expect((brief as HTMLTextAreaElement).disabled).toBe(false);
  fireEvent.change(brief, { target: { value: 'Preserve these decisions while fixing the failed check.' } });
  await act(async () => { pendingFailure.resolve(checkResult(1, localFailureOutput)); });
  await waitFor(() => expect(currentResult().textContent).toMatch(/failed/i));
  expect(currentResult().textContent).toContain('npm run test:run');
  expect(currentResult().textContent).toContain(directory);

  const outputToggle = screen.getByText('View local output', { selector: 'summary' });
  expect(outputToggle.closest('details')?.open).toBe(false);
  fireEvent.click(outputToggle);
  expect(outputToggle.closest('details')?.textContent).toContain(localFailureOutput);
  fireEvent.click(screen.getByRole('button', { name: 'Open agent with brief' }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  const receiverId = 'integration-receiver-1';
  const staged = useAppStore.getState().promptDrafts[receiverId];
  expect(staged).toContain('Preserve these decisions while fixing the failed check.');
  expect(staged).toContain('Author note: Safari not checked.');
  expect(staged).toContain('not verified by Tesseracq Relay');
  expect(staged).toContain('npm run test:run');
  expect(staged).toContain(directory);
  expect(staged).toMatch(/failed/i);
  expect(staged).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
  expect(staged).not.toMatch(/\bpassed\b/i);
  expect(staged).not.toContain('LOCAL_STDOUT_');
  expect(staged).not.toContain('LOCAL_STDERR_');
  expect(useAppStore.getState().promptEditorTargetId).toBe(receiverId);
  expect(useAppStore.getState().promptEditorSeed).toBe(staged);
  expect(useAppStore.getState().promptEditorOpen).toBe(true);
  expect(nativeCalls('create_terminal')).toHaveLength(1);
  expect(nativeCalls('create_terminal')[0][1]).toEqual(expect.objectContaining({ request: expect.objectContaining({
    working_directory: directory, initial_prompt: null,
  }) }));
  source.unmount();

  render(<HandoffModal sourceId={receiverId} onClose={() => {}} />);
  await screen.findByRole('button', { name: 'Rerun check' });
  expect((screen.getByRole('combobox', { name: 'Verification command' }) as HTMLSelectElement).value).toBe('npm run test:run');
  expect(previousResult().textContent).toMatch(/failed/i);
  expect(screen.queryByRole('group', { name: 'Current check result' })).toBeNull();
  expect(nativeCalls('run_handoff_check')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Rerun check' }));
  await waitFor(() => expect(currentResult().textContent).toMatch(/passed/i));
  expect(previousResult().textContent).toMatch(/failed/i);
  const comparison = screen.getByLabelText('Check comparison');
  expect(comparison.textContent).toMatch(/failed/i);
  expect(comparison.textContent).toMatch(/passed/i);
  expect(nativeCalls('run_handoff_check')).toHaveLength(2);
  expect(nativeCalls('run_handoff_check')[1][1]).toEqual({
    id: receiverId, runId: expect.any(String), command: 'npm run test:run', expectedDirectory: directory,
  });
  expect((nativeCalls('run_handoff_check')[0][1] as { runId: string }).runId)
    .not.toBe((nativeCalls('run_handoff_check')[1][1] as { runId: string }).runId);
  expect(nativeCalls('write_to_terminal')).toHaveLength(0);
  expect(unexpectedCommands).toEqual([]);
  expect(JSON.stringify(localStorage)).not.toMatch(/LOCAL_STD(?:OUT|ERR)_/);
});

it('keeps a fork result as source-folder evidence and gives its receiver no inherited verification', async () => {
  const task = {
    title: 'Integration task', repoPath: directory, worktreePath: directory,
    branch: 'relay/integration', baseBranch: 'main',
  };
  useTerminalStore.setState({ terminals: new Map([[sourceConfig.id, {
    config: { ...sourceConfig, task }, xterm: null, isWorktree: true,
  }]]) });
  results.push(checkResult(0, localSuccessOutput));
  const close = vi.fn();
  const source = render(<HandoffModal sourceId={sourceConfig.id} onClose={close} />);
  await waitFor(() => expect((screen.getByRole('textbox', { name: 'Handoff brief' }) as HTMLTextAreaElement).value).toContain('# Handoff:'));
  fireEvent.click(screen.getByRole('button', { name: 'Run check' }));
  await waitFor(() => expect(currentResult().textContent).toMatch(/passed/i));
  fireEvent.click(screen.getByRole('radio', { name: /Fork into a new task worktree/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Open agent with brief' }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  const receiverId = 'integration-receiver-1';
  const staged = useAppStore.getState().promptDrafts[receiverId];
  expect(staged).toContain(directory);
  expect(staged).toMatch(/source folder/i);
  expect(staged).not.toContain(forkDirectory);
  expect(staged).not.toContain('LOCAL_STDOUT_');
  expect(staged).not.toContain('LOCAL_STDERR_');
  expect(useTerminalStore.getState().terminals.get(receiverId)?.config.working_directory).toBe(forkDirectory);
  source.unmount();

  render(<HandoffModal sourceId={receiverId} onClose={() => {}} />);
  const run = await screen.findByRole('button', { name: 'Run check' });
  expect(run).toBeTruthy();
  expect(screen.queryByRole('group', { name: 'Current check result' })).toBeNull();
  expect(screen.queryByRole('group', { name: 'Previous check result' })).toBeNull();
  expect(screen.queryByLabelText('Check comparison')).toBeNull();
  expect(nativeCalls('run_handoff_check')).toHaveLength(1);
  expect(nativeCalls('write_to_terminal')).toHaveLength(0);
  expect(unexpectedCommands).toEqual([]);
  expect(within(screen.getByRole('dialog')).getByRole('combobox', { name: 'Verification command' })).toBeTruthy();
});
