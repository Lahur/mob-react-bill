import * as AuthSession from 'expo-auth-session';
import * as SecureStore from 'expo-secure-store';

// Hosted UI base, e.g. https://<prefix>.auth.<region>.amazoncognito.com (the
// cognitoHostedUiUrl stack output); Cognito's OAuth endpoints live under it.
const HOSTED_UI_URL = process.env.EXPO_PUBLIC_COGNITO_HOSTED_UI_URL?.replace(/\/+$/, '');
const CLIENT_ID = process.env.EXPO_PUBLIC_COGNITO_CLIENT_ID;
if (!HOSTED_UI_URL) throw new Error('EXPO_PUBLIC_COGNITO_HOSTED_UI_URL is not set');
if (!CLIENT_ID) throw new Error('EXPO_PUBLIC_COGNITO_CLIENT_ID is not set');

export const authClientId = CLIENT_ID;
// Must stay within the app client's allowed OAuth scopes. Cognito has no
// offline_access: the code flow always returns a refresh token.
export const authScopes = ['openid', 'email', 'profile'];
// Must be one of the app client's callback (and logout) URLs in Cognito.
export const authRedirectUri = AuthSession.makeRedirectUri({ scheme: 'mobreactbill', path: 'callback' });

// Cognito access tokens can't carry custom attributes, so the tenant comes from
// this user pool attribute in the ID token; the backend expects it as X-Tenant-Id.
const TENANT_CLAIM = 'custom:tenant-id';

const REFRESH_TOKEN_KEY = 'auth_refresh_token';

export const discovery: AuthSession.DiscoveryDocument = {
  authorizationEndpoint: `${HOSTED_UI_URL}/oauth2/authorize`,
  tokenEndpoint: `${HOSTED_UI_URL}/oauth2/token`,
  revocationEndpoint: `${HOSTED_UI_URL}/oauth2/revoke`,
  userInfoEndpoint: `${HOSTED_UI_URL}/oauth2/userInfo`,
  endSessionEndpoint: `${HOSTED_UI_URL}/logout`,
};

let currentTokens: AuthSession.TokenResponse | null = null;

export async function persistTokens(tokens: AuthSession.TokenResponse) {
  // A Cognito refresh response has no refresh_token (it isn't rotated), so keep
  // the one we already have; otherwise the next refresh would have nothing to use.
  if (!tokens.refreshToken && currentTokens?.refreshToken) {
    tokens = new AuthSession.TokenResponse({ ...tokens.getRequestConfig(), refreshToken: currentTokens.refreshToken });
  }
  currentTokens = tokens;
  if (tokens.refreshToken) {
    await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, tokens.refreshToken);
  }
}

export async function clearTokens() {
  currentTokens = null;
  await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY);
}

export async function restoreSession(): Promise<AuthSession.TokenResponse | null> {
  const refreshToken = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY);
  if (!refreshToken) return null;

  try {
    const tokens = await AuthSession.refreshAsync({ clientId: authClientId, refreshToken }, discovery);
    // Seed the stored refresh token so persistTokens carries it over.
    currentTokens = new AuthSession.TokenResponse({ accessToken: '', refreshToken });
    await persistTokens(tokens);
    return currentTokens;
  } catch {
    await clearTokens();
    return null;
  }
}

export async function getValidAccessToken(): Promise<string | null> {
  if (!currentTokens) return null;
  if (AuthSession.TokenResponse.isTokenFresh(currentTokens)) {
    return currentTokens.accessToken;
  }
  if (!currentTokens.refreshToken) return currentTokens.accessToken;

  try {
    const tokens = await AuthSession.refreshAsync(
      { clientId: authClientId, refreshToken: currentTokens.refreshToken },
      discovery,
    );
    await persistTokens(tokens);
    return tokens.accessToken;
  } catch {
    await clearTokens();
    return null;
  }
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  // Percent-encode each byte so decodeURIComponent restores UTF-8 without
  // relying on TextDecoder being available in the JS engine.
  const json = decodeURIComponent(
    Array.from(atob(payload), (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''),
  );
  return JSON.parse(json);
}

/** The signed-in user's tenant, from the current ID token (each refresh returns a new one). */
export function getTenantId(): string | undefined {
  const idToken = currentTokens?.idToken;
  if (!idToken) return undefined;
  try {
    const tenantId = decodeJwtPayload(idToken)[TENANT_CLAIM];
    return tenantId != null ? String(tenantId) : undefined;
  } catch {
    return undefined;
  }
}

export async function fetchUser(accessToken: string) {
  return AuthSession.fetchUserInfoAsync({ accessToken }, discovery);
}

/** Revokes the refresh token (and the access tokens issued from it) server-side. */
export async function revokeRefreshToken(): Promise<void> {
  const refreshToken = currentTokens?.refreshToken ?? (await SecureStore.getItemAsync(REFRESH_TOKEN_KEY));
  if (!refreshToken) return;
  await AuthSession.revokeAsync(
    { clientId: authClientId, token: refreshToken, tokenTypeHint: AuthSession.TokenTypeHint.RefreshToken },
    discovery,
  );
}

/** Ends the hosted UI session, so the next login shows the sign-in form again. */
export function getEndSessionUrl(): string {
  const params = new URLSearchParams({ client_id: authClientId, logout_uri: authRedirectUri });
  return `${discovery.endSessionEndpoint}?${params.toString()}`;
}
