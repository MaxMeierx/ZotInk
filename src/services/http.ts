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

// The packaged ArkWeb page runs without Vite's development proxy.
export function isHarmonyApp(): boolean {
  return typeof window !== 'undefined' && window.location.origin === 'https://zotink.invalid';
}

export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function createAbortError(): Error {
  try {
    return new DOMException('The operation was aborted.', 'AbortError');
  } catch {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    return err;
  }
}

/**
 * Ensures an async operation immediately rejects with AbortError when `signal` aborts.
 * Critical on Android CapacitorHttp where native patched `fetch` does not honor AbortSignal.
 */
export function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Unified fetch wrapper:
 * - In packaged Capacitor Android APK: uses native CapacitorHttp (no CORS).
 * - In desktop/tablet browser dev preview: optionally routes through Vite's /__proxy.
 */
export async function smartFetch(url: string, options: ProxyFetchOptions = {}): Promise<Response> {
  if (options.signal?.aborted) {
    throw createAbortError();
  }

  const method = (options.method || 'GET').toUpperCase();
  const headers: Record<string, string> = { ...(options.headers || {}) };

  const shouldProxy = Boolean(options.useProxy) && !isNativeApp() && !isHarmonyApp();

  if (!shouldProxy) {
    return raceWithAbort(
      fetch(url, {
        method,
        headers,
        body: options.body,
        signal: options.signal,
      }),
      options.signal,
    );
  }

  const proxyUrl = `/__proxy?target=${encodeURIComponent(url)}`;
  let transportMethod = method;

  // Browser Fetch API rejects non-standard methods like PROPFIND / MKCOL in some engines
  if (!STANDARD_BROWSER_METHODS.has(method)) {
    headers['X-Proxy-Method'] = method;
    transportMethod = 'POST';
  }

  return raceWithAbort(
    fetch(proxyUrl, {
      method: transportMethod,
      headers,
      body: options.body,
      signal: options.signal,
    }),
    options.signal,
  );
}

export function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}
