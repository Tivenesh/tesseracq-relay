import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const invokeMock = vi.fn().mockResolvedValue(undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));

import { isCancellationError, reportError } from './errorReporter';

describe('isCancellationError', () => {
  it('matches monaco CancellationError (name and message both "Canceled")', () => {
    const err = new Error('Canceled');
    err.name = 'Canceled';
    expect(isCancellationError(err)).toBe(true);
  });

  it('rejects a plain Error whose message happens to be "Canceled"', () => {
    expect(isCancellationError(new Error('Canceled'))).toBe(false);
  });

  it('rejects an Error named "Canceled" with a different message', () => {
    const err = new Error('operation aborted');
    err.name = 'Canceled';
    expect(isCancellationError(err)).toBe(false);
  });

  it('rejects the bare string "Canceled"', () => {
    expect(isCancellationError('Canceled')).toBe(false);
  });

  it('rejects ordinary errors and non-error values', () => {
    expect(isCancellationError(new Error('boom'))).toBe(false);
    expect(isCancellationError(undefined)).toBe(false);
    expect(isCancellationError(null)).toBe(false);
    expect(isCancellationError({ name: 'Canceled', message: 'Canceled' })).toBe(false);
  });
});

describe('remote reporting is disconnected', () => {
  beforeEach(() => { vi.stubEnv('DEV', false); invokeMock.mockClear(); });
  afterEach(() => vi.unstubAllEnvs());
  it('never forwards production errors or stack traces to a native transport', () => {
    reportError('TypeError', "Cannot read properties of undefined (reading 'config')", 'private stack');
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
