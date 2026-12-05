import { Hono } from 'hono';
import { db } from '../db.js';
import { ok, fail, Codes } from '../util.js';
import { serializeFeed, type DbFeed } from '../serialize.js';
import { fetchAndStore } from '../feed-service.js';

export const feedRoutes = new Hono();

interface FeedQuery {
  id?: string;
  url?: string;
}

// GET /feeds -> { code:0, data: { feed: FeedModel, subscription?, analytics? } }
// The Folo client reads `res.data.feed` (see feed/store.ts fetchFeedById), so the
// feed must be wrapped under a `feed` key rather than returned as bare data.
feedRoutes.get('/', async (c) => {
  const id = c.req.query('id');
  const url = c.req.query('url');

  if (!id && !url) {
    return fail(c, 'feedId or url required', Codes.FeedMissingId, 422);
  }

  let feed: DbFeed | undefined;
  if (id) {
    feed = db.prepare('SELECT * FROM feeds WHERE id = ?').get(id) as DbFeed | undefined;
  }
  // The client sends `id` AND `url` together (e.g. a discover result with a synthetic
  // id). If the id is unknown, fall back to resolving by url instead of 404-ing.
  if (!feed && url) {
    feed = db.prepare('SELECT * FROM feeds WHERE url = ?').get(url) as DbFeed | undefined;
    if (!feed) {
      // Preview/fetch an unfollowed feed (Folo calls this when adding a source).
      const result = await fetchAndStore(url);
      if (!result.ok || !result.feedId) {
        return fail(
          c,
          result.error ?? 'failed to fetch feed',
          result.kind === 'parse' ? Codes.FeedParseError : Codes.FeedFetchError,
          400
        );
      }
      feed = db.prepare('SELECT * FROM feeds WHERE id = ?').get(result.feedId) as DbFeed;
    }
  }

  if (!feed) {
    // A 404 makes clients take their error branch instead of crashing on `feed.id`.
    return fail(c, 'feed not found', Codes.FeedNoFound, 404);
  }

  const subscription = db
    .prepare('SELECT * FROM subscriptions WHERE user_id = ? AND feed_id = ?')
    .get('local-user', feed.id) as Record<string, unknown> | undefined;

  return ok(c, {
    feed: serializeFeed(feed),
    subscription: subscription
      ? {
          feedId: feed.id,
          view: subscription.view,
          category: subscription.category,
          title: subscription.title,
          createdAt: subscription.created_at,
          isPrivate: Boolean(subscription.is_private),
        }
      : null,
    analytics: null,
  });
});

// GET /feeds/refresh
feedRoutes.get('/refresh', async (c) => {
  const id = c.req.query('id');
  const url = c.req.query('url');
  let targetUrl = url;
  if (!targetUrl && id) {
    const feed = db.prepare('SELECT url FROM feeds WHERE id = ?').get(id) as { url: string } | undefined;
    targetUrl = feed?.url;
  }
  if (!targetUrl) {
    return fail(c, 'id or url required', Codes.FeedMissingId, 422);
  }
  const result = await fetchAndStore(targetUrl);
  if (!result.ok) {
    return fail(
      c,
      result.error ?? 'failed to fetch feed',
      result.kind === 'parse' ? Codes.FeedParseError : Codes.FeedFetchError,
      400
    );
  }
  return ok(c, { feed: { id: result.feedId } });
});

// Feed claiming is a social/ownership feature absent on a single-user self-host. Return the
// envelopes the client reads res.data from so the claim UI stays empty instead of crashing.
feedRoutes.get('/claim/list', (c) => ok(c, []));
feedRoutes.get('/claim/message', (c) => ok(c, { json: '{}', xml: '' }));
