import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import * as Sentry from '@sentry/react-native';
import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';

import {
  authClientId,
  authRedirectUri,
  authScopes,
  clearTokens,
  discovery,
  fetchUser,
  getEndSessionUrl,
  persistTokens,
  restoreSession,
  revokeRefreshToken,
} from '@/services/auth-client';

export type AuthUser = {
  name?: string;
  email?: string;
  preferredUsername?: string;
};

type AuthContextValue = {
  user: AuthUser | null;
  isLoading: boolean;
  error: string | null;
  canLogin: boolean;
  login: () => void;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
}

function toUser(info: Record<string, unknown>): AuthUser {
  return {
    name: typeof info.name === 'string' ? info.name : undefined,
    email: typeof info.email === 'string' ? info.email : undefined,
    // Cognito's userInfo has the pool username in "username" (the user's sub with email sign-in).
    preferredUsername: typeof info.username === 'string' ? info.username : undefined,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const restoreAttempted = useRef(false);

  const [request, , promptAsync] = AuthSession.useAuthRequest(
    {
      clientId: authClientId,
      redirectUri: authRedirectUri,
      scopes: authScopes,
      usePKCE: true,
    },
    discovery,
  );

  useEffect(() => {
    if (restoreAttempted.current) return;
    restoreAttempted.current = true;
    restoreSession()
      .then(async (tokens) => {
        if (!tokens) return;
        const info = await fetchUser(tokens.accessToken);
        setUser(toUser(info));
      })
      .catch((err) => Sentry.captureException(err))
      .finally(() => setIsLoading(false));
  }, []);

  const login = useCallback(async () => {
    if (!request) return;
    setIsLoading(true);
    try {
      const result = await promptAsync();
      if (result.type === 'success') {
        const tokens = await AuthSession.exchangeCodeAsync(
          {
            clientId: authClientId,
            code: result.params.code,
            redirectUri: authRedirectUri,
            extraParams: { code_verifier: request.codeVerifier ?? '' },
          },
          discovery,
        );
        await persistTokens(tokens);
        const info = await fetchUser(tokens.accessToken);
        setUser(toUser(info));
        setError(null);
      } else if (result.type === 'error') {
        setError((result.error as Error | null | undefined)?.message ?? 'Autentifikacija nije uspjela');
      }
    } catch (err) {
      Sentry.captureException(err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  }, [request, promptAsync]);

  const logout = useCallback(async () => {
    try {
      await revokeRefreshToken();
    } catch (err) {
      Sentry.captureException(err);
    }
    await WebBrowser.openAuthSessionAsync(getEndSessionUrl(), authRedirectUri);
    await clearTokens();
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, isLoading, error, canLogin: !!request, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}
