import { expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { LoginModal } from './LoginModal';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { invoke } from '@tauri-apps/api/core';
it('does not expose or activate an upstream service', () => {
  const { container } = render(<LoginModal onClose={() => {}} />);
  expect(container.firstChild).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});
