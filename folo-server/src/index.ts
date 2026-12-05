import fs from 'node:fs';
import path from 'node:path';

import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { logger as requestLogger } from 'hono/logger';

import { config } from './config.js';
import { authRoutes } from './routes/auth.js';
import { statusRoutes } from './routes/status.js';
import { feedRoutes } from './routes/feeds.js';
import { subscriptionRoutes } from './routes/subscriptions.js';
import { entryRoutes } from './routes/entries.js';
import { readRoutes } from './routes/reads.js';
import { aiRoutes } from './routes/ai.js';
import { opmlRoutes } from './routes/opml.js';
import { rsshubRoutes } from './routes/rsshub.js';
import { settingsRoutes } from './routes/settings.js';
import { discoverRoutes } from './routes/discover.js';
import { collectionRoutes } from './routes/collections.js';
import {
  profileRoutes,
  listRoutes,
  inboxRoutes,
  trendingRoutes,
  walletRoutes,
  categoryRoutes,
} from './routes/misc.js';
import { refreshAllFeeds } from './feed-service.js';
import { okPlain } from './util.js';

const app = new Hono();

// The Folo client sends `credentials: "include"` (cross-origin cookies) plus a
// moving set of `x-app-*` headers. Browsers reject `Access-Control-Allow-Origin: *`
// with credentials, and reject preflight if any requested header is not listed.
// So we echo back the concrete Origin and whatever headers the preflight asks for.
app.use('*', async (c, next) => {
  const origin = c.req.header('Origin');
  if (c.req.method === 'OPTIONS') {
    if (origin) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Credentials', 'true');
      c.header('Vary', 'Origin, Access-Control-Request-Headers');
    }
    const requested = c.req.header('Access-Control-Request-Headers');
    c.header('Access-Control-Allow-Headers', requested || 'Content-Type, Authorization, Cookie');
    c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    c.header('Access-Control-Max-Age', '600');
    return c.body(null, 204);
  }
  await next();
  // Set CORS on the ACTUAL response (after next) so it also covers handlers that
  // return a raw Response — e.g. the streaming /ai/chat — which would otherwise
  // miss the headers set via c.header() before next().
  if (origin && c.res) {
    try {
      c.res.headers.set('Access-Control-Allow-Origin', origin);
      c.res.headers.set('Access-Control-Allow-Credentials', 'true');
      c.res.headers.set('Vary', 'Origin, Access-Control-Request-Headers');
      c.res.headers.set('Access-Control-Expose-Headers', 'Content-Type, Set-Cookie');
    } catch {
      // immutable headers (e.g. redirects); leave as-is
    }
  }
});
app.use('*', requestLogger());

// Optional bundled web client: when a `build:web` output sits in PUBLIC_DIR, this
// same container serves the UI and the API on one origin (no CORS, no second port).
const publicDir = process.env.PUBLIC_DIR || './public';
const indexHtmlPath = path.join(publicDir, 'index.html');
const hasWebClient = fs.existsSync(indexHtmlPath);
const publicOrigin = (process.env.PUBLIC_ORIGIN || '').replace(/\/$/, '');

// The web bundle reads VITE_API_URL from globalThis.__followEnv at runtime, so a single
// image works on any host: rewrite the injected payload to the origin actually served.
function renderIndex(c: Context) {
  const forwardedHost = c.req.header('x-forwarded-host');
  const origin =
    publicOrigin ||
    (forwardedHost
      ? `${c.req.header('x-forwarded-proto') || 'http'}://${forwardedHost}`
      : new URL(c.req.url).origin);
  const html = fs
    .readFileSync(indexHtmlPath, 'utf8')
    .replace(
      /injectEnv\(\{[\s\S]*?\}\)/,
      `injectEnv(${JSON.stringify({ VITE_API_URL: origin, VITE_WEB_URL: origin })})`,
    );
  return c.html(html);
}

// Health
app.get('/healthz', (c) => okPlain(c, { status: 'ok' }));
app.get('/', (c) => {
  if (hasWebClient) return renderIndex(c);
  return c.json({
    name: 'folo-server',
    version: '0.1.0',
    hint: 'Self-hosted compatible backend for Folo. Configure the desktop client VITE_API_URL to this address.',
  });
});

// Mount API routes. Prefixes match the Folo client SDK.
app.route('/better-auth', authRoutes);
app.route('/status', statusRoutes);
app.route('/feeds', feedRoutes);
app.route('/subscriptions', subscriptionRoutes);
app.route('/subscriptions', opmlRoutes);
app.route('/entries', entryRoutes);
app.route('/reads', readRoutes);
app.route('/ai', aiRoutes);
app.route('/rsshub', rsshubRoutes);
app.route('/settings', settingsRoutes);
app.route('/discover', discoverRoutes);
app.route('/collections', collectionRoutes);
app.route('/profiles', profileRoutes);
app.route('/lists', listRoutes);
app.route('/inboxes', inboxRoutes);
app.route('/trending', trendingRoutes);
app.route('/wallets', walletRoutes);
app.route('/categories', categoryRoutes);

if (hasWebClient) {
  app.use('/*', serveStatic({ root: publicDir }));
  // SPA history fallback. Only browser navigations ask for text/html; API calls must
  // fall through to the catch-all so unimplemented endpoints still answer JSON.
  app.get('*', (c, next) => {
    if (!c.req.header('accept')?.includes('text/html')) return next();
    return renderIndex(c);
  });
}

// Catch-all for unimplemented endpoints: answer with a benign success so the
// client does not crash on optional modules (collections, lists, sync, etc.).
app.all('*', (c) => {
  const reqPath = c.req.path;
  if (reqPath.startsWith('/sync/')) {
    // Tell the client sync is unavailable -> it falls back to full refetch.
    return c.json({ code: 404, message: 'sync not available' }, 404);
  }
  return okPlain(c);
});

console.log(`[folo-server] starting on ${config.host}:${config.port}`);
console.log(`[folo-server] data dir: ${config.dataDir}`);
console.log(`[folo-server] RSSHub: ${config.rsshub.baseUrl}`);
console.log(`[folo-server] AI: ${config.ai.baseUrl} (model ${config.ai.model}, models: ${config.ai.models.join(', ')})${config.ai.apiKey ? '' : ' [no AI_API_KEY set]'}`);

serve({
  fetch: app.fetch,
  port: config.port,
  hostname: config.host,
});

// Periodic feed refresh
if (config.feedRefreshMinutes > 0) {
  const intervalMs = config.feedRefreshMinutes * 60 * 1000;
  // Initial refresh after a short delay (non-blocking).
  setTimeout(() => {
    refreshAllFeeds().catch((e) => console.error('[folo-server] initial refresh error', e));
  }, 3000).unref();
  setInterval(() => {
    refreshAllFeeds().catch((e) => console.error('[folo-server] refresh error', e));
  }, intervalMs).unref();
  console.log(`[folo-server] feed auto-refresh every ${config.feedRefreshMinutes} min`);
}
