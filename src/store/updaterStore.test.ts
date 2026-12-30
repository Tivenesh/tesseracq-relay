import { expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn() }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { invoke } from '@tauri-apps/api/core';
import { useUpdaterStore } from './updaterStore';
it('does not check, download, restart, or attach analytics to an app update', async () => {
  const updater = useUpdaterStore.getState();
  expect(await updater.checkForUpdates()).toEqual({ available: false });
  expect(await updater.downloadAndInstall()).toBe(false);
  await updater.restart();
  expect(check).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
  expect(useUpdaterStore.getState().status).toBe('idle');
});
