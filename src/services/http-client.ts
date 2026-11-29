import axios from 'axios';

import { getTenantId, getValidAccessToken } from './auth-client';

const API_BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://localhost:8080';

export function createApiClient(basePath: string) {
  const client = axios.create({
    baseURL: `${API_BASE_URL}${basePath}`,
  });

  client.interceptors.request.use(async (config) => {
    const accessToken = await getValidAccessToken();
    if (accessToken) {
      config.headers.set('Authorization', `Bearer ${accessToken}`);
      // Cognito puts the tenant in the ID token, not the access token.
      const tenantId = getTenantId();
      if (tenantId) {
        config.headers.set('X-Tenant-Id', tenantId);
      }
    }
    return config;
  });

  return client;
}
