import { create } from 'zustand';

/** Automatic app updates are disconnected. Releases are opened explicitly from Settings. */
export const useUpdaterStore = create(() => ({
  status: 'idle' as const,
  updateInfo: null,
  downloadProgress: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  error: null,
  lastCheckAt: null,
  bannerDismissedVersion: null,
  bannerSnoozedUntil: null,
  notifiedVersion: null,
  skippedVersion: null,
  checkForUpdates: async () => ({ available: false }),
  downloadAndInstall: async () => false,
  restart: async () => {},
  dismissBanner: () => {},
  snoozeBanner: (_ms: number) => {},
  markNotified: (_version: string) => {},
  skipVersion: () => {},
  clearDeferrals: () => {},
}));
