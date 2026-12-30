import { expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { SyncStatusChip } from './SyncStatusChip';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { invoke } from '@tauri-apps/api/core';
it('does not expose or activate an upstream service', () => {
  const { container } = render(<SyncStatusChip />);
  expect(container.firstChild).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});
