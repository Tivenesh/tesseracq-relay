import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';

const paneStyles = readFileSync('src/components/RelayPanes.css', 'utf8');

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock('./ChangelistSection', () => ({ ChangelistSection: () => null, joinRepoPath: (root: string, path: string) => `${root}/${path}` }));

import { FileChangesPanel } from './FileChangesPanel';
import { useTerminalStore } from '../store/terminalStore';
import { useAppStore } from '../store/appStore';

beforeEach(() => {
  useTerminalStore.setState({ terminals: new Map(), activeTerminalId: null, gitInfoCache: new Map() });
  useAppStore.setState({ showGitPanel: true, pinnedRepoPath: null });
});
afterEach(cleanup);

it('sizes toolbar icons without shrinking the nested Options menu items', () => {
  render(<><style>{`.w-full { width: 100%; } .w-6 { width: 24px; } .h-6 { height: 24px; } ${paneStyles}`}</style><FileChangesPanel /></>);
  const options = screen.getByRole('button', { name: 'Options' });
  expect(getComputedStyle(options).width).toBe('27px');
  expect(getComputedStyle(options).height).toBe('27px');
  fireEvent.click(options);

  for (const name of ['Rescan Repositories', 'Manage Worktrees…']) {
    const item = screen.getByRole('button', { name });
    expect(item.closest('.relay-changes-heading')).not.toBeNull();
    expect(getComputedStyle(item).width).toBe('100%');
    expect(getComputedStyle(item).height).not.toBe('27px');
  }
});
