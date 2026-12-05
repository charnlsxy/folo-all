import { Hono } from 'hono';
import { db, newId, DEFAULT_USER_ID } from '../db.js';
import { ok, okPlain, fail, readJson, Codes } from '../util.js';
import { serializeFeed } from '../serialize.js';
import { fetchAndStore } from '../feed-service.js';

export const subscriptionRoutes = new Hono();

interface SubscriptionJoined {
  user_id: string;
  feed_id: string;
  view: number;
  category: string | null;
  title: string | null;
  created_at: string;
  is_private: number;
  hide_from_timeline: number;
  f_id: string;
  f_url: string;
  f_title: string | null;
  f_description: string | null;
  f_site_url: string | null;
  f_image: string | null;
  f_language: string | null;
  f_checked_at: string | null;
  f_owner: string | null;
  f_route: string | null;
  f_created: string;
}

function mapJoined(row: SubscriptionJoined) {
  return {
    userId: row.user_id,
    feedId: row.feed_id,
    view: row.view,
    category: row.category,
    title: row.title,
    createdAt: row.created_at,
    isPrivate: Boolean(row.is_private),
    hideFromTimeline: Boolean(row.hide_from_timeline),
    feeds: serializeFeed({
      id: row.f_id,
      url: row.f_url,
      title: row.f_title,
      description: row.f_description,
      site_url: row.f_site_url,
      image: row.f_image,
      language: row.f_language,
      checked_at: row.f_checked_at,
      owner_user_id: row.f_owner,
      rsshub_route: row.f_route,
      created_at: row.f_created,
    }),
  };
}

const JOIN_SELECT = `
  SELECT s.user_id, s.feed_id, s.view, s.category, s.title, s.created_at, s.is_private, s.hide_from_timeline,
         f.id AS f_id, f.url AS f_url, f.title AS f_title, f.description AS f_description,
         f.site_url AS f_site_url, f.image AS f_image, f.language AS f_language,
         f.checked_at AS f_checked_at, f.owner_user_id AS f_owner, f.rsshub_route AS f_route, f.created_at AS f_created
  FROM subscriptions s JOIN feeds f ON f.id = s.feed_id
  WHERE s.user_id = ?
`;

// GET /subscriptions -> { code:0, data: SubscriptionWithFeed[] }
subscriptionRoutes.get('/', (c) => {
  const rows = db.prepare(JOIN_SELECT).all(DEFAULT_USER_ID) as SubscriptionJoined[];
  return ok(c, rows.map(mapJoined));
});

// POST /subscriptions -> follow a feed
subscriptionRoutes.post('/', async (c) => {
  const body = await readJson(c);

  const url = body.url?.trim();
  if (!url) {
    return fail(c, 'url is required', Codes.FeedMissingId, 422);
  }

  // Find or fetch the feed.
  let feed = db.prepare('SELECT * FROM feeds WHERE url = ?').get(url) as { id: string } | undefined;
  if (!feed) {
    const result = await fetchAndStore(url);
    if (!result.ok || !result.feedId) {
      return fail(
        c,
        result.error ?? 'failed to fetch feed',
        result.kind === 'parse' ? Codes.FeedParseError : Codes.FeedFetchError,
        400
      );
    }
    feed = { id: result.feedId };
  }

  const existing = db
    .prepare('SELECT 1 FROM subscriptions WHERE user_id = ? AND feed_id = ?')
    .get(DEFAULT_USER_ID, feed.id);
  if (!existing) {
    db.prepare(
      `INSERT INTO subscriptions (user_id, feed_id, view, category, title, created_at, is_private, hide_from_timeline)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`
    ).run(
      DEFAULT_USER_ID,
      feed.id,
      body.view ?? 0,
      body.category ?? null,
      body.title ?? null,
      new Date().toISOString(),
      body.isPrivate ? 1 : 0
    );
  }

  // unread counts per feed
  const unread = db
    .prepare(
      `SELECT e.feed_id AS feedId, COUNT(*) AS count
       FROM entries e
       LEFT JOIN reads r ON r.entry_id = e.id AND r.user_id = ?
       WHERE r.entry_id IS NULL
       GROUP BY e.feed_id`
    )
    .all(DEFAULT_USER_ID) as Array<{ feedId: string; count: number }>;
  const unreadMap: Record<string, number> = {};
  for (const u of unread) {
    unreadMap[u.feedId] = u.count;
  }

  return okPlain(c, {
    feed: serializeFeed(db.prepare('SELECT * FROM feeds WHERE id = ?').get(feed.id) as never),
    list: null,
    unread: unreadMap,
    lastSyncId: newId(),
  });
});

// DELETE /subscriptions
subscriptionRoutes.delete('/', (c) => {
  const feedId = c.req.query('feedId') || c.req.query('feed_id');
  if (!feedId) {
    return fail(c, 'feedId is required', Codes.FeedMissingId, 422);
  }
  db.prepare('DELETE FROM subscriptions WHERE user_id = ? AND feed_id = ?').run(DEFAULT_USER_ID, feedId);
  return okPlain(c, { lastSyncId: newId() });
});

// PATCH /subscriptions
subscriptionRoutes.patch('/', async (c) => {
  const body = await readJson(c);
  if (body.feedId) {
    db.prepare(
      `UPDATE subscriptions SET view=?, category=?, title=?, is_private=?, hide_from_timeline=?
       WHERE user_id=? AND feed_id=?`
    ).run(
      body.view ?? 0,
      body.category ?? null,
      body.title ?? null,
      body.isPrivate ? 1 : 0,
      body.hideFromTimeline ? 1 : 0,
      DEFAULT_USER_ID,
      body.feedId
    );
  }
  return okPlain(c, { lastSyncId: newId() });
});
