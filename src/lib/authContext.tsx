import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ApiError, convoyApi, setUnauthorizedHandler, type AuthUser } from './apiClient.ts';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  login: (payload: { email: string; password: string }) => Promise<AuthUser>;
  signup: (payload: { email: string; password: string; displayName?: string }) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const COOKIE_BLOCKED_MESSAGE =
  'Your browser blocked the session cookie. Allow cookies for this site or open Convoy in a new tab, then sign in again.';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    try {
      const me = await convoyApi.getMe();
      setUser(me);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setUser(null);
      } else {
        setUser(null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const verifyCookieSession = useCallback(async (): Promise<AuthUser> => {
    try {
      return await convoyApi.getMe();
    } catch (err) {
      setUser(null);
      if (err instanceof ApiError && err.status === 401) {
        throw new ApiError(401, 'COOKIE_BLOCKED', COOKIE_BLOCKED_MESSAGE);
      }
      throw err;
    }
  }, []);

  const login = useCallback(
    async (payload: { email: string; password: string }) => {
      await convoyApi.login(payload);
      const verified = await verifyCookieSession();
      setUser(verified);
      return verified;
    },
    [verifyCookieSession],
  );

  const signup = useCallback(
    async (payload: { email: string; password: string; displayName?: string }) => {
      await convoyApi.signup(payload);
      const verified = await verifyCookieSession();
      setUser(verified);
      return verified;
    },
    [verifyCookieSession],
  );

  const logout = useCallback(async () => {
    try {
      await convoyApi.logout();
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, login, signup, logout, refreshUser }),
    [user, loading, login, signup, logout, refreshUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider.');
  }
  return ctx;
}
