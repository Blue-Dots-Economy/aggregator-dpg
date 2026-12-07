'use client';

/**
 * Client-side auth context.
 *
 * Filled from the server session through the `initialUser` prop on the
 * protected layout. The browser gets public claims only, never tokens.
 *
 * `signOut()` goes to the BFF logout endpoint, which ends the session and
 * signs out of Keycloak.
 */

import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import type { User } from '../types';
import { can as canWith } from './capabilities';

interface AuthContextValue {
  user: User | null;
  isAuthenticated: boolean;
  isHydrated: boolean;
  signOut: () => Promise<void>;
  supportEnabled: boolean;
  /** The caller's capabilities; null when access control is off (nothing hidden). */
  capabilities: readonly string[] | null;
  /** Whether a feature needing `capability` should be shown. */
  can: (capability: string) => boolean;
  /** True when an org owner is using the portal as their own coordinator account. */
  acting: boolean;
  /** The acting account's organisation name; null when not acting or not known. */
  actingOrgName: string | null;
  /** True when the acting account belongs to the network admin's team org. */
  actingInNetworkTeam: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  children: ReactNode;
  initialUser?: User | null;
  /**
   * Whether contact-support is available, from `GET /v1/support/config`.
   * Defaults to `false`.
   */
  supportEnabled?: boolean;
  /**
   * The caller's capabilities from `GET /v1/user/read/me`. Null or absent
   * means access control is off.
   */
  capabilities?: readonly string[] | null;
  /**
   * Set when an org owner acts as their own coordinator account, with that
   * account's organisation name (null when not known) and whether that org is
   * the network admin's team. Null or absent otherwise.
   */
  acting?: { orgName: string | null; networkTeam?: boolean } | null;
}

/**
 * Provides the active user to client components. Does not fetch.
 *
 * @param props - `children` plus optional `initialUser`, `supportEnabled`, `capabilities` and `acting`.
 */
export function AuthProvider({
  children,
  initialUser = null,
  supportEnabled = false,
  capabilities = null,
  acting = null,
}: AuthProviderProps) {
  const signOut = useCallback(async () => {
    window.location.href = '/api/auth/logout';
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: initialUser,
      isAuthenticated: initialUser !== null,
      isHydrated: true,
      signOut,
      supportEnabled,
      capabilities,
      can: (capability: string) => canWith(capabilities, capability),
      acting: acting !== null,
      actingOrgName: acting?.orgName ?? null,
      actingInNetworkTeam: acting?.networkTeam === true,
    }),
    [initialUser, signOut, supportEnabled, capabilities, acting],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/**
 * Reads the active session in client components.
 *
 * @returns The current `user` plus auth-state booleans and `signOut`.
 * @throws If called outside an `AuthProvider`.
 */
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}

/**
 * Returns the capability check for client components.
 *
 * Outside an `AuthProvider`, or with access control off, everything is
 * allowed. The API still authorises every request.
 *
 * @returns `can(capability)`.
 */
export function useCan(): (capability: string) => boolean {
  const ctx = useContext(AuthContext);
  return ctx ? ctx.can : () => true;
}
