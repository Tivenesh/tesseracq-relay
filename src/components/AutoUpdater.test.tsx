import { expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { AutoUpdater } from './AutoUpdater';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { invoke } from '@tauri-apps/api/core';
it('does not expose or activate an upstream service', () => {
  const { container } = render(<AutoUpdater />);
  expect(container.firstChild).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});
