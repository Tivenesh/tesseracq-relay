import { expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { UpdatePill } from './UpdatePill';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { invoke } from '@tauri-apps/api/core';
it('does not expose or activate an upstream service', () => {
  const { container } = render(<UpdatePill />);
  expect(container.firstChild).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});
