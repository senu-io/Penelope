import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, type ReactNode } from 'react';
import { ApiError, authApi } from '../../lib/api';
import type { AuthMeResponse, MePermissions, UserResponse } from '../../lib/types';

export const AUTH_ME_QUERY_KEY = ['auth', 'me'] as const;

const EMPTY_PERMISSIONS: MePermissions = {
  is_admin: false,
  can_manage: false,
  can_operate: false,
  can_view_confidential_notes: false,
};

interface AuthContextValue {
  me: AuthMeResponse | null;
  user: UserResponse | null;
  permissions: MePermissions;
  isAuthenticated: boolean;
  isLoading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  clearSession: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function fetchAuthMe(): Promise<AuthMeResponse | null> {
  try {
    return await authApi.me();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      return null;
    }
    throw err;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: AUTH_ME_QUERY_KEY,
    queryFn: fetchAuthMe,
    retry: false,
    staleTime: 60_000,
  });

  const me = query.data ?? null;
  const user = me?.user ?? null;
  const permissions = me?.permissions ?? EMPTY_PERMISSIONS;
  const isAuthenticated = Boolean(me);

  const signIn = useCallback(
    async (email: string, password: string) => {
      await authApi.login(email, password);
      const nextMe = await authApi.me();
      queryClient.setQueryData(AUTH_ME_QUERY_KEY, nextMe);
    },
    [queryClient],
  );

  const signOut = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      queryClient.clear();
      queryClient.setQueryData(AUTH_ME_QUERY_KEY, null);
    }
  }, [queryClient]);

  const clearSession = useCallback(() => {
    queryClient.setQueryData(AUTH_ME_QUERY_KEY, null);
  }, [queryClient]);

  return (
    <AuthContext.Provider
      value={{
        me,
        user,
        permissions,
        isAuthenticated,
        isLoading: query.isPending,
        signIn,
        signOut,
        clearSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
