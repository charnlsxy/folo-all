import type { Context } from 'hono';

/**
 * Folo server error codes (`@folo-services/exceptions` ExceptionCodeMap). The
 * client maps these codes to localized messages via `errors:<code>`, so using
 * the right code is what makes a failure read correctly (e.g. `1` means "another
 * operation is still running", NOT "fetch failed").
 */
export const Codes = {
  Lock: 1,
  UnprocessableContent: 3,
  FeedNoFound: 2001,
  FeedMissingId: 2002,
  FeedFetchError: 2003,
  FeedParseError: 2004,
  RSSHubRouteError: 13000,
  RSSHubNotOwner: 13001,
  RSSHubInUse: 13002,
  RSSHubNotFound: 13003,
  RSSHubConfigInvalid: 13006,
  RSSHubUnavailable: 13007,
} as const;

/** Safely parse a JSON request body, returning an empty object on failure. */
export async function readJson(c: Context): Promise<any> {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

/** Structured response: { code: 0, data: T } */
export function ok<T>(c: Context, data: T) {
  return c.json({ code: 0, data });
}

/** Plain response: { code: 0, ...extra } (Folo uses this for many endpoints) */
export function okPlain(c: Context, extra: Record<string, unknown> = {}) {
  return c.json({ code: 0, ...extra });
}

export function fail(c: Context, message: string, code = 1, status = 400) {
  return c.json({ code, message }, status as never);
}

/**
 * Expand a `rsshub://` URL into a real HTTP URL.
 *
 * Supported forms:
 *   rsshub://github/trending                 -> <rsshubBase>/github/trending
 *   rsshub://host:1200/github/trending       -> http://host:1200/github/trending
 *   rsshub://https://host/github/trending    -> https://host/github/trending
 *   http(s)://...                            -> passed through unchanged
 */
export function resolveFeedUrl(url: string, rsshubBase: string, accessKey = ''): string {
  if (!url.startsWith('rsshub://')) {
    return url;
  }

  let rest = url.slice('rsshub://'.length).replace(/^\/+/, '');
  let base = rsshubBase.replace(/\/$/, '');

  // Form 3: rsshub://https://host/... — explicit scheme after the prefix.
  const schemeMatch = rest.match(/^(https?):\/\//i);
  if (schemeMatch) {
    const afterScheme = rest.slice(schemeMatch[0].length);
    const slash = afterScheme.indexOf('/');
    base = `${schemeMatch[1]}://${slash >= 0 ? afterScheme.slice(0, slash) : afterScheme}`;
    rest = slash >= 0 ? afterScheme.slice(slash + 1) : '';
  } else {
    // Form 2: first segment looks like a host (contains ':' port or a dot),
    // treat it as the instance address instead of a route.
    const slash = rest.indexOf('/');
    const firstSeg = slash >= 0 ? rest.slice(0, slash) : rest;
    if (/^[^\s]+\.[^\s]+(?::\d+)?$/.test(firstSeg) || /^[\w.-]+:\d+$/.test(firstSeg)) {
      base = `http://${firstSeg}`;
      rest = slash >= 0 ? rest.slice(slash + 1) : '';
    }
  }

  const route = rest.replace(/\/$/, '');
  // A route may already carry a query string; append the key with the right separator
  // so we never produce `?a=1?key=k`.
  let sep = '?';
  if (route.includes('?')) {
    sep = route.endsWith('?') || route.endsWith('&') ? '' : '&';
  }
  const key = accessKey ? `${sep}key=${encodeURIComponent(accessKey)}` : '';
  return `${base}/${route}${key}`;
}

export function safeJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) {
    return fallback;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** Strip HTML tags/entities down to a plain-text snippet (for list previews). */
export function htmlToText(html: string | null | undefined): string {
  if (!html) {
    return '';
  }
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}
