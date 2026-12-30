import { useAuthStore, type AuthUser } from '../store/authStore';
import type { RehydrateOutcome } from './rehydrate';

const UNAVAILABLE = 'App accounts are not available in Tesseracq Relay. Sign in through your coding CLI.';
// Compatibility surface for dormant controls. No browser, IPC, listeners, or network calls.
export async function startOAuthLogin(_provider: 'google' | 'github'): Promise<void> { throw new Error(UNAVAILABLE); }
export async function signupCredentials(_email: string, _password: string, _name?: string): Promise<void> { throw new Error(UNAVAILABLE); }
export async function signinCredentials(_email: string, _password: string): Promise<void> { throw new Error(UNAVAILABLE); }
export async function markAuthPromptSeen(): Promise<void> {}
export async function getAuthPromptSeen(): Promise<boolean> { return true; }
export interface LogoutOutcome { server_revoked: boolean; local_error: string | null }
export async function logout(): Promise<void> { useAuthStore.getState().setGuest(); }
export async function fetchCurrentUser(_accessToken: string): Promise<AuthUser> { throw new Error(UNAVAILABLE); }
export async function rehydrateAuth(): Promise<RehydrateOutcome> { return { kind: 'no_session' }; }
export async function subscribeToAuthEvents(): Promise<() => void> { return () => {}; }
