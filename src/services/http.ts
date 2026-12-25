import { Capacitor } from '@capacitor/core';

export interface ProxyFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit | null;
  signal?: AbortSignal;
  /** Route via local Vite dev proxy when running in browser to avoid CORS */
  useProxy?: boolean;
}

const STANDARD_BROWSER_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * Unified fetch wrapper:
 * - In packaged Capacitor Android APK: uses native CapacitorHttp (no CORS).
 * - In desktop/tablet browser dev preview: optionally routes through Vite's /__proxy.
 */
export async function smartFetch(url: string, options: ProxyFetchOptions = {}): Promise<Response> {
  const method = (options.method || 'GET').toUpperCase();
  const headers: Record<string, string> = { ...(options.headers || {}) };

  const shouldProxy = Boolean(options.useProxy) && !isNativeApp();

  if (!shouldProxy) {
    return fetch(url, {
      method,
      headers,
      body: options.body,
      signal: options.signal,
    });
  }

  const proxyUrl = `/__proxy?target=${encodeURIComponent(url)}`;
  let transportMethod = method;

  // Browser Fetch API rejects non-standard methods like PROPFIND / MKCOL in some engines
  if (!STANDARD_BROWSER_METHODS.has(method)) {
    headers['X-Proxy-Method'] = method;
    transportMethod = 'POST';
  }

  return fetch(proxyUrl, {
    method: transportMethod,
    headers,
    body: options.body,
    signal: options.signal,
  });
}

export function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}
