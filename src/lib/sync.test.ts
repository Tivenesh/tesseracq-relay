import { expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getSyncEnabled, setSyncEnabled, syncNow, subscribeToSyncEvents } from './sync';
import { useSyncStore } from '../store/syncStore';
it('keeps cloud sync disconnected even when an old caller asks to enable it', async () => {
  await setSyncEnabled(true);
  expect(await getSyncEnabled()).toBe(false);
  expect(useSyncStore.getState().enabled).toBe(false);
  await syncNow();
  (await subscribeToSyncEvents())();
  expect(invoke).not.toHaveBeenCalled();
  expect(listen).not.toHaveBeenCalled();
});
