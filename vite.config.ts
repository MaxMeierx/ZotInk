import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Local dev/LAN CORS proxy middleware so WebDAV (Jianguoyun/Synology/Alist)
 * and AI endpoints work seamlessly when previewing in PC or Honor tablet browser.
 * In the packaged Capacitor Android APK, CapacitorHttp handles requests natively.
 */
function localCorsProxyPlugin(): Plugin {
  const handleProxy = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      const target = reqUrl.searchParams.get('target');
      if (!target || !/^https?:\/\//i.test(target)) {
        res.statusCode = 400;
        res.end('Missing or invalid target URL');
        return;
      }

      if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS,PROPFIND,MKCOL');
        res.setHeader('Access-Control-Allow-Headers', '*');
        res.end();
        return;
      }

      const forwardMethod = (req.headers['x-proxy-method'] as string) || req.method || 'GET';
      const forwardHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        const lower = k.toLowerCase();
        if (
          [
            'host',
            'origin',
            'referer',
            'connection',
            'content-length',
            'x-proxy-method',
            'accept-encoding',
          ].includes(lower)
        ) {
          continue;
        }
        if (typeof v === 'string') {
          forwardHeaders[k] = v;
        } else if (Array.isArray(v)) {
          forwardHeaders[k] = v.join(', ');
        }
      }

      const chunks: Buffer[] = [];
      if (!['GET', 'HEAD'].includes(forwardMethod.toUpperCase())) {
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
      }

      const upstreamAbort = new AbortController();
      req.on('close', () => {
        if (!res.writableEnded) {
          upstreamAbort.abort();
        }
      });

      const upstream = await fetch(target, {
        method: forwardMethod,
        headers: forwardHeaders,
        body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
        redirect: 'follow',
        signal: upstreamAbort.signal,
      });

      res.statusCode = upstream.status;
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', '*');

      upstream.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (['content-encoding', 'transfer-encoding', 'content-length'].includes(lower)) {
          return;
        }
        res.setHeader(key, value);
      });

      if (upstream.body) {
        const reader = upstream.body.getReader();
        const cancelReader = () => {
          void reader.cancel().catch(() => {});
        };
        upstreamAbort.signal.addEventListener('abort', cancelReader, { once: true });
        try {
          while (true) {
            if (upstreamAbort.signal.aborted) break;
            const { done, value } = await reader.read();
            if (done || upstreamAbort.signal.aborted) break;
            res.write(value);
          }
        } finally {
          upstreamAbort.signal.removeEventListener('abort', cancelReader);
        }
      }
      if (!res.writableEnded) {
        res.end();
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || res.writableEnded || req.destroyed) {
        if (!res.writableEnded) res.end();
        return;
      }
      res.statusCode = 502;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  };

  return {
    name: 'local-cors-proxy',
    configureServer(server) {
      server.middlewares.use('/__proxy', (req, res) => {
        void handleProxy(req, res);
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use('/__proxy', (req, res) => {
        void handleProxy(req, res);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), localCorsProxyPlugin()],
  server: {
    host: true,
    port: 18080,
  },
  optimizeDeps: {
    exclude: ['pdfjs-dist'],
  },
  build: {
    target: 'es2022',
  },
});
