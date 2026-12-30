import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { startOAuthLogin, signinCredentials, signupCredentials, rehydrateAuth, subscribeToAuthEvents, logout } from './auth';
import { useAuthStore } from '../store/authStore';
beforeEach(() => vi.clearAllMocks());
it('rejects app-account sign-in without opening a transport', async () => {
  await expect(startOAuthLogin('google')).rejects.toThrow('Sign in through your coding CLI');
  await expect(signinCredentials('test@example.invalid', 'not-a-real-password')).rejects.toThrow('not available');
  await expect(signupCredentials('test@example.invalid', 'not-a-real-password')).rejects.toThrow('not available');
  expect(invoke).not.toHaveBeenCalled();
  expect(listen).not.toHaveBeenCalled();
});
it('does not restore or subscribe to remote app sessions', async () => {
  expect(await rehydrateAuth()).toEqual({ kind: 'no_session' });
  (await subscribeToAuthEvents())();
  await logout();
  expect(useAuthStore.getState().mode).toBe('guest');
  expect(invoke).not.toHaveBeenCalled();
  expect(listen).not.toHaveBeenCalled();
});
