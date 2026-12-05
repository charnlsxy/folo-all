import { db, newId, DEFAULT_USER_ID } from './db.js';
import { resolveFeedUrl } from './util.js';
import { resolveActiveRssHub } from './rsshub-service.js';
import { parseFeed, type ParsedItem } from './rss.js';

interface FeedRow {
  id: string;
  url: string;
  title: string | null;
  description: string | null;
  site_url: string | null;
  image: string | null;
  language: string | null;
}

function insertEntry(feedId: string, item: ParsedItem): boolean {
  const dup = db
    .prepare('SELECT id FROM entries WHERE feed_id = ? AND guid = ?')
    .get(feedId, item.guid);
  if (dup) {
    return false;
  }
  const id = newId();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO entries
      (id, feed_id, guid, title, description, content, summary, author, url, language,
       categories, author_url, author_avatar, inserted_at, published_at, attachments, media)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    feedId,
    item.guid,
    item.title ?? '',
    item.description ?? null,
    item.content ?? null,
    item.summary ?? null,
    item.author ?? null,
    item.url ?? null,
    null,
    item.categories ? JSON.stringify(item.categories) : null,
    null,
    null,
    now,
    item.publishedAt || now,
    item.attachments ? JSON.stringify(item.attachments) : null,
    item.media ? JSON.stringify(item.media) : null
  );
  return true;
}

export interface FetchResult {
  ok: boolean;
  feedId?: string;
  title?: string;
  items?: number;
  error?: string;
  /** Why it failed, so the route can map it to the right Folo error code. */
  kind?: 'fetch' | 'parse';
}

/** Fetch + parse a feed URL, upsert the feed and its entries. */
export async function fetchAndStore(rawUrlInput: string): Promise<FetchResult> {
  // Normalize once at the entry point so every caller (preview / subscribe /
  // refresh) shares the same canonical URL. Browsers sometimes append stray
  // whitespace or a tab to query params (e.g. %09 from DevTools copy-paste).
  const rawUrl = rawUrlInput.trim().replace(/[\t\r\n]+/g, '');
  const activeRssHub = resolveActiveRssHub();
  const url = resolveFeedUrl(rawUrl, activeRssHub.baseUrl, activeRssHub.accessKey);
  let xml = '';
  let lastErr = 'Fetch failed';
  // One retry for transient upstream failures (RSSHub 5xx / 429 / network blips).
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'user-agent': 'Mozilla/5.0 (compatible; folo-server/0.1)',
          accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
        },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        xml = await res.text();
        break;
      }
      lastErr = `Fetch failed: ${res.status} ${res.statusText}`;
      if ((res.status >= 500 || res.status === 429) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      return { ok: false, kind: 'fetch', error: lastErr };
    } catch (e) {
      // Network error / timeout cannot be helped by a retry and the caller (a modal)
      // is waiting, so fail fast instead of doubling the wait.
      return { ok: false, kind: 'fetch', error: `Fetch failed: ${(e as Error).message}` };
    }
  }
  if (!xml) {
    return { ok: false, kind: 'fetch', error: lastErr };
  }

  let parsed;
  try {
    parsed = parseFeed(xml);
  } catch (e) {
    return { ok: false, kind: 'parse', error: `Parse failed: ${(e as Error).message}` };
  }

  const existing = db.prepare('SELECT * FROM feeds WHERE url = ?').get(rawUrl) as FeedRow | undefined;
  const feedId = existing?.id ?? newId();
  const now = new Date().toISOString();

  if (existing) {
    db.prepare(
      `UPDATE feeds SET title=?, description=?, site_url=?, image=?, language=?, checked_at=?, error_message=NULL, error_at=NULL
       WHERE id=?`
    ).run(
      parsed.title || existing.title,
      parsed.description ?? existing.description,
      parsed.siteUrl ?? existing.site_url,
      parsed.image ?? existing.image,
      parsed.language ?? existing.language,
      now,
      feedId
    );
  } else {
    db.prepare(
      `INSERT INTO feeds (id, url, title, description, site_url, image, language, checked_at, owner_user_id, rsshub_route, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      feedId,
      rawUrl,
      parsed.title || rawUrl,
      parsed.description ?? null,
      parsed.siteUrl ?? null,
      parsed.image ?? null,
      parsed.language ?? null,
      now,
      DEFAULT_USER_ID,
      rawUrl.startsWith('rsshub://') ? rawUrl.slice('rsshub://'.length) : null,
      now
    );
  }

  let inserted = 0;
  for (const item of parsed.items) {
    if (insertEntry(feedId, item)) {
      inserted += 1;
    }
  }

  return { ok: true, feedId, title: parsed.title, items: inserted };
}

/** Refresh all feeds (called by timer). */
export async function refreshAllFeeds(): Promise<void> {
  const feeds = db.prepare('SELECT url FROM feeds').all() as Array<{ url: string }>;
  for (const feed of feeds) {
    // eslint-disable-next-line no-await-in-loop
    await fetchAndStore(feed.url);
  }
}
