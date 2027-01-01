import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
const checks = vi.hoisted(() => ({
  command: 'node --test', setCommand: vi.fn(), run: vi.fn<() => Promise<void>>(), cancel: vi.fn<() => Promise<void>>(),
  busy: false, error: '', latest: null as import('../lib/handoffChecks').CheckObservation | null,
  previous: null as import('../lib/handoffChecks').CheckObservation | null, output: '', clear: vi.fn(),
  appendTo: vi.fn<(brief: string) => string>(), transfer: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(null) }));
vi.mock('../lib/handoff', async importOriginal => ({ ...(await importOriginal<typeof import('../lib/handoff')>()), loadHandoffBrief: vi.fn(), buildHandoffBrief: vi.fn(() => 'Manual brief'), launchHandoff: vi.fn() }));
vi.mock('../lib/handoffChecks', () => ({ HANDOFF_COMMANDS: ['node --test', 'npm test', 'npm run test:run', 'python -m pytest', 'cargo test'], useHandoffChecks: vi.fn(() => checks) }));
vi.mock('./relay/RelaySculpture', () => ({ RelaySculpture: () => <div data-testid="handoff-sculpture" /> }));
import { HandoffModal } from './HandoffModal';
import { loadHandoffBrief, launchHandoff } from '../lib/handoff';
import { useTerminalStore, type TerminalConfig } from '../store/terminalStore';
import { rememberHandoffReceiver } from '../lib/handoffReceiver';
import { useHandoffChecks, type CheckObservation } from '../lib/handoffChecks';
import { useAutoHandoffStore } from '../lib/autoHandoff';
import { useAppStore } from '../store/appStore';
import { useUsageLimitStore } from '../store/usageLimitStore';
const armHandoff = useAutoHandoffStore.getState().arm;
const automaticTask = 'Continue the original task and preserve its acceptance criteria.';

const observation = (overrides: Partial<CheckObservation> = {}): CheckObservation => ({
  command: 'node --test', directory: '/repo', status: 'failed', exitCode: 1,
  durationMs: 1250, at: '2026-12-31T09:10:00.000Z', ...overrides,
});

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  Object.assign(checks, { command: 'node --test', busy: false, error: '', latest: null, previous: null, output: '' });
  checks.appendTo.mockReset().mockImplementation(brief => brief);
  checks.run.mockResolvedValue();
  checks.cancel.mockResolvedValue();
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })));
  vi.mocked(loadHandoffBrief).mockResolvedValue('Original task');
  vi.mocked(launchHandoff).mockResolvedValue('new');
  useAutoHandoffStore.setState({ armed: {}, arm: armHandoff });
  useAppStore.setState({ usageLimitsEnabled: true, promptEditorOpen: false, promptDrafts: {} });
  useUsageLimitStore.setState({ byId: {}, resumes: {} });
  useTerminalStore.setState({ terminals: new Map(), terminalStates: new Map() });
  useTerminalStore.setState({ terminals: new Map([['one', { config: { id: 'one', agent: 'claude', label: 'Real task', working_directory: '/repo' } as TerminalConfig, xterm: null, isWorktree: false,
    sessionContext: { title: 'Real task', goal: automaticTask, latest: 'Work remains', updatedAt: '', generated: false },
  }]]) });
});
afterEach(() => { cleanup(); useAutoHandoffStore.setState({ armed: {} }); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('sends the edited brief to the selected agent', async () => {
  const close = vi.fn();
  render(<HandoffModal sourceId="one" onClose={close} />);
  const input = await screen.findByDisplayValue('Original task');
  fireEvent.change(input, { target: { value: 'My decisions and next steps' } });
  fireEvent.click(screen.getByRole('combobox', { name: /To agent/ }));
  fireEvent.click(screen.getByRole('option', { name: 'Codex' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open agent with brief' }));
  await waitFor(() => expect(launchHandoff).toHaveBeenCalledWith('one', 'codex', 'My decisions and next steps', 'same'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
});

it('discloses local task persistence and reports checkpoint storage failure without arming', async () => {
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  expect(screen.getByText(/Arming saves this exact task/).textContent).toContain('Recovery only restores a draft');
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage unavailable'); });
  fireEvent.click(screen.getByRole('button', { name: 'Arm switch to Codex' }));
  expect(screen.getByRole('alert').textContent).toContain('Could not save the local recovery task');
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  expect(launchHandoff).not.toHaveBeenCalled();
  storage.mockRestore();
});

it('restores the planned receiver and locks the actual source', async () => {
  rememberHandoffReceiver('one', 'antigravity');
  const close = vi.fn();
  render(<HandoffModal sourceId="one" onClose={close} />);
  await screen.findByDisplayValue('Original task');
  expect(screen.getByRole('combobox', { name: 'To agent: Antigravity' })).toBeTruthy();
  expect((screen.getByRole('button', { name: 'From agent: Claude Code' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('combobox', { name: /To agent/ }));
  fireEvent.keyDown(screen.getByRole('combobox', { name: /To agent/ }), { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(close).not.toHaveBeenCalled();
  expect(launchHandoff).not.toHaveBeenCalled();
});

it('keeps edits and allows retry when the agent cannot launch', async () => {
  vi.mocked(launchHandoff).mockRejectedValue(new Error('Agent not installed'));
  const close = vi.fn();
  render(<HandoffModal sourceId="one" onClose={close} />);
  fireEvent.change(await screen.findByDisplayValue('Original task'), { target: { value: 'Keep these edits' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open agent with brief' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Agent not installed');
  expect(screen.getByDisplayValue('Keep these edits')).toBeTruthy();
  expect(close).not.toHaveBeenCalled();
  expect(checks.transfer).not.toHaveBeenCalled();
});

it('provides an editable fallback when changed files cannot be loaded', async () => {
  vi.mocked(loadHandoffBrief).mockRejectedValue(new Error('Git unavailable'));
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  expect(await screen.findByDisplayValue('Manual brief')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('complete the brief manually');
});

it('stages optional author-reported evidence in the brief without claiming verification', async () => {
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  fireEvent.change(screen.getByLabelText('Verification evidence (optional)'), { target: { value: 'npm test: 12 passed. Safari not checked.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open agent with brief' }));
  await waitFor(() => expect(launchHandoff).toHaveBeenCalledWith('one', expect.any(String), expect.stringContaining('npm test: 12 passed. Safari not checked.'), 'same'));
  const staged = vi.mocked(launchHandoff).mock.calls[vi.mocked(launchHandoff).mock.calls.length - 1][2];
  expect(staged).toContain('not verified by Tesseracq Relay');
});

it('keeps a closed source disabled and retains edited brief text', async () => {
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  fireEvent.change(await screen.findByDisplayValue('Original task'), { target: { value: 'Keep me' } });
  act(() => { useTerminalStore.setState({ terminals: new Map() }); });
  expect(screen.getByRole('alert').textContent).toContain('source session is no longer open');
  expect((screen.getByRole('button', { name: 'Open agent with brief' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByDisplayValue('Keep me')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Run check' }) as HTMLButtonElement).disabled).toBe(true);
  expect(vi.mocked(useHandoffChecks)).toHaveBeenLastCalledWith('one', '');
  expect(launchHandoff).not.toHaveBeenCalled();
});

it('mounts the shared scene only when there is room for review and controls', async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })));
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  expect(screen.getByTestId('handoff-sculpture')).toBeTruthy();
  expect(screen.getByLabelText('Handoff brief')).toBeTruthy();
});

it('keeps explicit fork choice and authored evidence when a launch must be retried', async () => {
  const source = useTerminalStore.getState().terminals.get('one')!;
  useTerminalStore.setState({ terminals: new Map([['one', { ...source, config: { ...source.config,
    task: { title: 'Real task', repoPath: '/repo', worktreePath: '/wt/task', branch: 'relay/task', baseBranch: 'main' },
  } }]]) });
  vi.mocked(launchHandoff).mockRejectedValueOnce(new Error('Try again')).mockResolvedValueOnce('new');
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  fireEvent.click(screen.getByRole('radio', { name: /Fork into a new task worktree/ }));
  expect(screen.getByText(/Uncommitted changes stay in the source worktree/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Verification evidence (optional)'), { target: { value: 'Tests still needed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open agent with brief' }));
  await screen.findByRole('alert');
  expect((screen.getByRole('radio', { name: /Fork into a new task worktree/ }) as HTMLInputElement).checked).toBe(true);
  expect(screen.getByDisplayValue('Tests still needed')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open agent with brief' }));
  await waitFor(() => expect(launchHandoff).toHaveBeenCalledTimes(2));
  expect(launchHandoff).toHaveBeenLastCalledWith('one', expect.any(String), expect.stringContaining('Tests still needed'), 'fork');
  expect(checks.transfer).toHaveBeenCalledExactlyOnceWith('new', 'fork');
});

it('offers only fixed check commands and runs only after the explicit Run action', async () => {
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  const command = screen.getByRole('combobox', { name: 'Verification command' });
  expect(within(command).getAllByRole('option').map(option => option.textContent)).toEqual([
    'node --test', 'npm test', 'npm run test:run', 'python -m pytest', 'cargo test',
  ]);
  expect((command as HTMLSelectElement).value).toBe('node --test');
  expect(screen.getByText('Run the selected check in the source folder. This runs project code on your computer.')).toBeTruthy();
  expect(vi.mocked(useHandoffChecks)).toHaveBeenLastCalledWith('one', '/repo');
  fireEvent.change(command, { target: { value: 'npm run test:run' } });
  expect(checks.setCommand).toHaveBeenCalledExactlyOnceWith('npm run test:run');
  fireEvent.change(screen.getByLabelText('Verification evidence (optional)'), { target: { value: 'Tests passed according to author' } });
  expect(checks.run).not.toHaveBeenCalled();
  expect(screen.queryByRole('group', { name: 'Current check result' })).toBeNull();
  expect(screen.getByText('No check run. You can hand off without a result.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Run check' }));
  expect(checks.run).toHaveBeenCalledOnce();
  expect(launchHandoff).not.toHaveBeenCalled();
});

it('blocks launch while checking and keeps brief and author notes editable with a cancel action', async () => {
  checks.busy = true;
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  const launch = screen.getByRole('button', { name: 'Open agent with brief' }) as HTMLButtonElement;
  expect(launch.disabled).toBe(true);
  expect((screen.getByRole('combobox', { name: 'Verification command' }) as HTMLSelectElement).disabled).toBe(true);
  expect(screen.getByText('Check running. Wait or cancel before opening an agent.')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Handoff brief'), { target: { value: 'Edited during check' } });
  fireEvent.change(screen.getByLabelText('Verification evidence (optional)'), { target: { value: 'Notes during check' } });
  expect(screen.getByDisplayValue('Edited during check')).toBeTruthy();
  expect(screen.getByDisplayValue('Notes during check')).toBeTruthy();
  fireEvent.click(launch);
  expect(launchHandoff).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel check' }));
  expect(checks.cancel).toHaveBeenCalledOnce();
});

it.each([
  ['passed', 0, 'Passed'], ['failed', 1, 'Failed'], ['cancelled', null, 'Cancelled'], ['timed out', null, 'Timed out'],
] as const)('shows the observed %s status, time, command, directory and exit code without manual claims', async (status, exitCode, label) => {
  checks.latest = observation({ status, exitCode });
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  const result = within(screen.getByRole('group', { name: 'Current check result' }));
  expect(result.getByText(label)).toBeTruthy();
  expect(result.getByText('node --test')).toBeTruthy();
  expect(result.getByText('/repo')).toBeTruthy();
  expect(result.getByTitle('2026-12-31T09:10:00.000Z').getAttribute('datetime')).toBe('2026-12-31T09:10:00.000Z');
  expect(result.getByText(`${exitCode === null ? 'No exit code' : `Exit ${exitCode}`} · 1.3 s`)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Rerun check' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Evidence' }).closest('[data-check-status]')?.getAttribute('data-check-status')).toBe(status);
});

it('shows an inherited result as previous until deliberately rerun and compares only matching checks', async () => {
  checks.previous = observation();
  const { rerender } = render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  expect(screen.getByRole('group', { name: 'Previous check result' })).toBeTruthy();
  expect(screen.queryByRole('group', { name: 'Current check result' })).toBeNull();
  expect(screen.getByText('Previous result is from an earlier check. Rerun here to observe the current result.')).toBeTruthy();
  expect(checks.run).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Rerun check' }));
  expect(checks.run).toHaveBeenCalledOnce();
  checks.latest = observation({ status: 'passed', exitCode: 0, at: '2026-12-31T09:11:00.000Z' });
  rerender(<HandoffModal sourceId="one" onClose={() => {}} />);
  expect(screen.getByLabelText('Check comparison').textContent).toBe('Previous check failed; current check passed. Same command and folder.');
  checks.previous = observation({ directory: '/other-folder' });
  rerender(<HandoffModal sourceId="one" onClose={() => {}} />);
  expect(screen.getByLabelText('Check comparison').textContent).toContain('cannot be compared');
});

it('keeps output collapsed and local, resets its disclosure for a new result and clears only check state', async () => {
  checks.latest = observation();
  checks.output = 'Local test output\nAssertion failed';
  const { rerender } = render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  fireEvent.change(screen.getByLabelText('Verification evidence (optional)'), { target: { value: 'Keep my authored notes' } });
  const details = screen.getByText('View local output').closest('details')!;
  expect(details.open).toBe(false);
  fireEvent.click(screen.getByText('View local output'));
  expect(details.open).toBe(true);
  expect(screen.getByLabelText('Local check output').textContent).toBe('Local test output\nAssertion failed');
  checks.latest = observation({ at: '2026-12-31T09:12:00.000Z' });
  rerender(<HandoffModal sourceId="one" onClose={() => {}} />);
  expect(screen.getByText('View local output').closest('details')!.open).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Clear check results' }));
  expect(checks.clear).toHaveBeenCalledOnce();
  expect(screen.getByDisplayValue('Keep my authored notes')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open agent with brief' }));
  await waitFor(() => expect(launchHandoff).toHaveBeenCalledOnce());
  const brief = vi.mocked(launchHandoff).mock.calls[0][2];
  expect(brief).toContain('Keep my authored notes');
  expect(brief).not.toContain('Local test output');
  expect(brief).not.toContain('Assertion failed');
});

it('appends observations after author notes and transfers only after the new agent successfully opens', async () => {
  let completeLaunch!: (id: string) => void;
  vi.mocked(launchHandoff).mockImplementationOnce(() => new Promise(resolve => { completeLaunch = resolve; }));
  checks.latest = observation();
  checks.appendTo.mockImplementation(brief => `${brief}\n\nObserved local result: failed`);
  const close = vi.fn();
  render(<HandoffModal sourceId="one" onClose={close} />);
  await screen.findByDisplayValue('Original task');
  fireEvent.change(screen.getByLabelText('Verification evidence (optional)'), { target: { value: 'Safari still needed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open agent with brief' }));
  expect(checks.appendTo).toHaveBeenCalledOnce();
  expect(checks.appendTo.mock.calls[0][0]).toContain('Safari still needed');
  expect(checks.appendTo.mock.calls[0][0]).toContain('not verified by Tesseracq Relay');
  expect(vi.mocked(launchHandoff).mock.calls[0][2]).toMatch(/Safari still needed[\s\S]*Observed local result: failed$/);
  expect(checks.transfer).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect((screen.getByRole('button', { name: 'Rerun check' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('combobox', { name: 'Verification command' }) as HTMLSelectElement).disabled).toBe(true);
  await act(async () => { completeLaunch('received'); });
  expect(checks.transfer).toHaveBeenCalledExactlyOnceWith('received', 'same');
  expect(close).toHaveBeenCalledOnce();
  expect(checks.transfer.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
});

it('labels fork verification as source-folder only without changing the source check directory', async () => {
  const source = useTerminalStore.getState().terminals.get('one')!;
  useTerminalStore.setState({ terminals: new Map([['one', { ...source, config: { ...source.config,
    task: { title: 'Real task', repoPath: '/repo', worktreePath: '/repo', branch: 'relay/task', baseBranch: 'main' },
  } }]]) });
  checks.latest = observation({ status: 'passed', exitCode: 0 });
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  fireEvent.click(screen.getByRole('radio', { name: /Fork into a new task worktree/ }));
  expect(screen.getByText('Source-folder result only. The fork starts from the last commit and needs its own check; uncommitted changes are not included.')).toBeTruthy();
  expect(vi.mocked(useHandoffChecks)).toHaveBeenLastCalledWith('one', '/repo');
  fireEvent.click(screen.getByRole('button', { name: 'Open agent with brief' }));
  await waitFor(() => expect(checks.transfer).toHaveBeenCalledExactlyOnceWith('new', 'fork'));
});

it.each(['passed', 'failed'] as const)('offers an unchecked automatic rerun for a current %s check and passes only the selected command', async status => {
  checks.latest = observation({ status, exitCode: status === 'passed' ? 0 : 1 });
  const arm = vi.spyOn(useAutoHandoffStore.getState(), 'arm').mockReturnValue(true);
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  expect(screen.getByText(/By arming, you allow Relay to open Codex.*without another send click/)).toBeTruthy();
  const rerun = screen.getByRole('checkbox', { name: /Rerun this check after automatic continuation/ }) as HTMLInputElement;
  expect(rerun.checked).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Arm switch to Codex' }));
  expect(arm).toHaveBeenLastCalledWith('one', 'codex', undefined, automaticTask, []);
  fireEvent.click(rerun);
  fireEvent.click(screen.getByRole('button', { name: 'Arm switch to Codex' }));
  expect(arm).toHaveBeenLastCalledWith('one', 'codex', 'node --test', automaticTask, []);
});

it.each([
  { latest: null, previous: observation() },
  { latest: observation({ status: 'cancelled' }) },
  { latest: observation({ status: 'timed out' }) },
  { latest: observation({ command: 'npm test' }) },
  { latest: observation({ directory: '/other' }) },
  { latest: observation(), busy: true },
])('does not offer automatic verification for ineligible result %#', async patch => {
  Object.assign(checks, patch);
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  expect(screen.queryByRole('checkbox', { name: /Rerun this check after automatic continuation/ })).toBeNull();
});

it('drops automatic verification consent when a new observation replaces the selected check', async () => {
  checks.latest = observation();
  const view = render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  fireEvent.click(screen.getByRole('checkbox', { name: /Rerun this check after automatic continuation/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Arm switch to Codex' }));
  expect(useAutoHandoffStore.getState().armed.one?.verifyCommand).toBe('node --test');
  checks.latest = observation({ at: '2026-12-31T10:10:00.000Z' });
  view.rerender(<HandoffModal sourceId="one" onClose={() => {}} />);
  expect(useAutoHandoffStore.getState().armed).toEqual({});
  expect((screen.getByRole('checkbox', { name: /Rerun this check after automatic continuation/ }) as HTMLInputElement).checked).toBe(false);
});

it.each(['automatic task', 'brief', 'notes', 'command', 'clear', 'rerun', 'verification'] as const)('disarms when %s changes', async change => {
  checks.latest = observation();
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  fireEvent.click(screen.getByRole('button', { name: 'Arm switch to Codex' }));
  expect(useAutoHandoffStore.getState().armed.one).toBeTruthy();
  if (change === 'automatic task') fireEvent.change(screen.getByRole('textbox', { name: 'Automatic continuation task' }), { target: { value: 'Correct the complete automatic task.' } });
  if (change === 'brief') fireEvent.change(screen.getByLabelText('Handoff brief'), { target: { value: 'Changed task' } });
  if (change === 'notes') fireEvent.change(screen.getByLabelText('Verification evidence (optional)'), { target: { value: 'New author notes' } });
  if (change === 'command') fireEvent.change(screen.getByRole('combobox', { name: 'Verification command' }), { target: { value: 'npm test' } });
  if (change === 'clear') fireEvent.click(screen.getByRole('button', { name: 'Clear check results' }));
  if (change === 'rerun') fireEvent.click(screen.getByRole('button', { name: 'Rerun check' }));
  if (change === 'verification') fireEvent.click(screen.getByRole('checkbox', { name: /Rerun this check after automatic continuation/ }));
  expect(useAutoHandoffStore.getState().armed).toEqual({});
});

it('shows disabled monitoring and preserves the manual handoff action', async () => {
  useAppStore.setState({ usageLimitsEnabled: false });
  render(<HandoffModal sourceId="one" onClose={() => {}} />);
  await screen.findByDisplayValue('Original task');
  expect(screen.getByText(/Usage-limit monitoring is off/)).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Arm switch to Codex' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Open agent with brief' }) as HTMLButtonElement).disabled).toBe(false);
});
