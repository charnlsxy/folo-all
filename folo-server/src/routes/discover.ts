import { Hono } from 'hono';

import { ok, fail, readJson, Codes } from '../util.js';
import { resolveActiveRssHub } from '../rsshub-service.js';

export const discoverRoutes = new Hono();

interface RouteMeta {
  path: string | string[];
  categories?: string[];
  example?: string;
  name?: string;
  maintainers?: string[];
  view?: number;
  location?: string;
  description?: string;
  parameters?: Record<string, unknown>;
  [k: string]: unknown;
}

interface NamespaceData {
  routes: Record<string, RouteMeta>;
  name?: string;
  url?: string;
  description?: string;
  lang?: string;
}

type Catalog = Record<string, NamespaceData>;

// The RSSHub catalog is large (~4MB) and rarely changes; cache it briefly.
let cache: { at: number; data: Catalog } | null = null;
const CACHE_TTL_MS = 30 * 60 * 1000;

async function fetchCatalog(): Promise<Catalog> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.data;
  }
  const { baseUrl, accessKey } = resolveActiveRssHub();
  const url = `${baseUrl.replace(/\/$/, '')}/api/namespace${accessKey ? `?key=${encodeURIComponent(accessKey)}` : ''}`;
  const res = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'folo-server/0.1' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`RSSHub /api/namespace responded ${res.status}`);
  }
  const data = (await res.json()) as Catalog;
  cache = { at: Date.now(), data };
  return data;
}

/** Keep only the fields the client consumes, and drop the heavy `features` blob. */
function slimRoute(route: RouteMeta): RouteMeta {
  const out: RouteMeta = { path: route.path };
  for (const key of ['categories', 'example', 'name', 'maintainers', 'view', 'location', 'description', 'parameters'] as const) {
    if (route[key] !== undefined) {
      (out as Record<string, unknown>)[key] = route[key];
    }
  }
  return out;
}

function slimNamespace(ns: NamespaceData, routes: Record<string, RouteMeta>): NamespaceData {
  return { routes, name: ns.name, url: ns.url, description: ns.description, lang: ns.lang };
}

function routeCategories(route: RouteMeta): string[] {
  return Array.isArray(route.categories) ? route.categories : [];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+^${}()|[\]\\]/g, '\\$&');
}

/** Compile an RSSHub route pattern ("/hot/:category?") into a concrete-path matcher. */
function patternToRegExp(pattern: string): RegExp {
  const segments = pattern.split('/').filter((s) => s.length > 0);
  let source = '^';
  for (const seg of segments) {
    if (seg.startsWith(':')) {
      source += seg.endsWith('?') ? '(?:/[^/]+)?' : '/[^/]+';
    } else {
      source += `/${escapeRegExp(seg)}`;
    }
  }
  source += '/?$';
  return new RegExp(source);
}

/** Match a requested sub-path against a catalog pattern: exact, pattern-vs-pattern, or concrete. */
function routeMatches(pattern: string, subPath: string): boolean {
  if (pattern === subPath) {
    return true;
  }
  // The caller may pass the pattern itself; optional markers should not block equality.
  if (pattern.replace(/\?/g, '') === subPath.replace(/\?/g, '')) {
    return true;
  }
  try {
    return patternToRegExp(pattern).test(subPath);
  } catch {
    return false;
  }
}

function totalView(ns: NamespaceData): number {
  return Object.values(ns.routes).reduce((acc, r) => acc + (typeof r.view === 'number' ? r.view : 0), 0);
}

// GET /discover/rsshub?category&categories&namespace&lang
discoverRoutes.get('/rsshub', async (c) => {
  const namespace = c.req.query('namespace');
  const categoryParam = c.req.query('category');
  const categoriesParam = c.req.query('categories');
  const lang = c.req.query('lang');

  let catalog: Catalog;
  try {
    catalog = await fetchCatalog();
  } catch {
    return ok(c, {});
  }

  // Single namespace
  if (namespace) {
    const ns = catalog[namespace];
    if (!ns) {
      return ok(c, {});
    }
    const routes: Record<string, RouteMeta> = {};
    for (const [p, r] of Object.entries(ns.routes)) {
      routes[p] = slimRoute(r);
    }
    return ok(c, { [namespace]: slimNamespace(ns, routes) });
  }

  // Category filter (comma list). "popular"/"all" means "everything, ranked".
  const raw = [categoryParam, categoriesParam].filter(Boolean).join(',');
  const cats = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const wantPopular = cats.length === 0 || cats.includes('popular') || cats.includes('all');

  // Language filter: match the namespace lang; treat "all"/absent as no filter.
  const langFilter = lang && lang !== 'all' ? lang : null;

  const result: Catalog = {};

  if (wantPopular) {
    // Rank namespaces by aggregated route views, cap the payload.
    const entries = Object.entries(catalog)
      .filter(([, ns]) => !langFilter || !ns.lang || ns.lang === langFilter)
      .sort((a, b) => totalView(b[1]) - totalView(a[1]))
      .slice(0, 60);
    for (const [key, ns] of entries) {
      const routes: Record<string, RouteMeta> = {};
      for (const [p, r] of Object.entries(ns.routes)) {
        routes[p] = slimRoute(r);
      }
      result[key] = slimNamespace(ns, routes);
    }
    return ok(c, result);
  }

  const catSet = new Set(cats);
  for (const [key, ns] of Object.entries(catalog)) {
    if (langFilter && ns.lang && ns.lang !== langFilter) {
      continue;
    }
    const routes: Record<string, RouteMeta> = {};
    for (const [p, r] of Object.entries(ns.routes)) {
      if (routeCategories(r).some((cat) => catSet.has(cat))) {
        routes[p] = slimRoute(r);
      }
    }
    if (Object.keys(routes).length > 0) {
      result[key] = slimNamespace(ns, routes);
    }
  }
  return ok(c, result);
});

// GET /discover/rsshub/route?route=zhihu/hot
discoverRoutes.get('/rsshub/route', async (c) => {
  const routeParam = (c.req.query('route') ?? '').split(/[?#]/)[0].replace(/^\/+/, '');
  if (!routeParam) {
    return fail(c, 'route is required', Codes.UnprocessableContent, 400);
  }
  let catalog: Catalog;
  try {
    catalog = await fetchCatalog();
  } catch {
    return fail(c, 'rsshub unavailable', Codes.RSSHubUnavailable, 502);
  }
  const slash = routeParam.indexOf('/');
  const prefix = slash >= 0 ? routeParam.slice(0, slash) : routeParam;
  const subPath = slash >= 0 ? routeParam.slice(slash) : '';
  const ns = catalog[prefix];
  if (!ns) {
    return fail(c, 'route not found', Codes.RSSHubRouteError, 404);
  }
  // Catalog paths are patterns like "/hot/:category?"; accept a concrete path or the pattern.
  let matched: RouteMeta | undefined;
  for (const r of Object.values(ns.routes)) {
    const paths = Array.isArray(r.path) ? r.path : [r.path];
    if (paths.some((p) => routeMatches(p, subPath))) {
      matched = r;
      break;
    }
  }
  if (!matched) {
    return fail(c, 'route not found', Codes.RSSHubRouteError, 404);
  }
  return ok(c, {
    route: slimRoute(matched),
    prefix,
    name: ns.name ?? prefix,
    description: ns.description ?? '',
    url: ns.url ?? '',
  });
});

// GET /discover/rsshub-analytics — no analytics backend; empty record keeps the UI happy.
discoverRoutes.get('/rsshub-analytics', (c) => {
  return ok(c, {});
});

// POST /discover — keyword search over the RSSHub catalog (target "feeds").
discoverRoutes.post('/', async (c) => {
  const body = await readJson(c);
  const keyword = String(body.keyword ?? '').trim().toLowerCase();
  const target = body.target === 'lists' ? 'lists' : 'feeds';
  if (!keyword) {
    return ok(c, []);
  }
  if (target === 'lists') {
    // No shared lists on a single-user self-host.
    return ok(c, []);
  }

  let catalog: Catalog;
  try {
    catalog = await fetchCatalog();
  } catch {
    return ok(c, []);
  }

  const items: Array<Record<string, unknown>> = [];
  const MAX = 30;
  for (const [nsKey, ns] of Object.entries(catalog)) {
    const nsName = (ns.name ?? '').toLowerCase();
    const nsHit = nsKey.toLowerCase().includes(keyword) || nsName.includes(keyword);
    for (const [routePath, route] of Object.entries(ns.routes)) {
      if (items.length >= MAX) {
        break;
      }
      const routeName = (route.name ?? '').toLowerCase();
      const example = (route.example ?? '').toLowerCase();
      if (!nsHit && !routeName.includes(keyword) && !routePath.toLowerCase().includes(keyword) && !example.includes(keyword)) {
        continue;
      }
      // Prefer the example path (params filled); fall back to prefix + path.
      const usablePath = route.example && route.example !== '/'
        ? route.example.replace(/^\/+/, '')
        : `${nsKey}${routePath}`.replace(/^\/+/, '');
      const id = `${nsKey}${routePath}`.replace(/[^\w]+/g, '_');
      items.push({
        feed: {
          type: 'feed',
          id,
          url: `rsshub://${usablePath}`,
          title: routeName ? `${ns.name ?? nsKey} - ${route.name}` : `${ns.name ?? nsKey}${routePath}`,
          description: ns.description ?? null,
          siteUrl: ns.url ? `https://${ns.url}` : null,
          image: null,
        },
        docs: undefined,
        subscriptionCount: 0,
      });
    }
    if (items.length >= MAX) {
      break;
    }
  }
  return ok(c, items);
});
