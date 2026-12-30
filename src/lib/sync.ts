import { useSyncStore } from '../store/syncStore';

// Relay workspaces stay local. These dormant compatibility calls never use IPC or the network.
export async function getSyncEnabled(): Promise<boolean> { return false; }
export async function setSyncEnabled(_enabled: boolean): Promise<void> {
  useSyncStore.getState().setEnabled(false);
}
export async function syncNow(): Promise<void> {}
export async function subscribeToSyncEvents(): Promise<() => void> { return () => {}; }
