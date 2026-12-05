import { db } from './db.js';
import { safeJson, htmlToText } from './util.js';

export interface DbEntry {
  id: string;
  feed_id: string;
  guid: string;
  title: string | null;
  description: string | null;
  content: string | null;
  summary: string | null;
  author: string | null;
  url: string | null;
  language: string | null;
  categories: string | null;
  author_url: string | null;
  author_avatar: string | null;
  inserted_at: string;
  published_at: string;
  attachments: string | null;
  media: string | null;
}

export interface DbFeed {
  id: string;
  url: string;
  title: string | null;
  description: string | null;
  site_url: string | null;
  image: string | null;
  language: string | null;
  checked_at: string | null;
  owner_user_id: string | null;
  rsshub_route: string | null;
  created_at: string;
}

/** Folo FeedModel (camelCase, serialized). */
export function serializeFeed(feed: DbFeed) {
  return {
    id: feed.id,
    url: feed.url,
    title: feed.title ?? feed.url,
    description: feed.description ?? '',
    siteUrl: feed.site_url ?? feed.url,
    image: feed.image ?? null,
    language: feed.language ?? null,
    checkedAt: feed.checked_at ?? feed.created_at,
    createdAt: feed.created_at,
    ownerUserId: feed.owner_user_id,
    nsfw: false,
  };
}

/** Folo EntryWithFeed: { read, view, from, feeds, entries }. */
export function serializeEntry(entry: DbEntry, userId: string) {
  const feed = db.prepare('SELECT * FROM feeds WHERE id = ?').get(entry.feed_id) as DbFeed | undefined;
  const subscription = db
    .prepare('SELECT view FROM subscriptions WHERE user_id = ? AND feed_id = ?')
    .get(userId, entry.feed_id) as { view: number } | undefined;
  const isRead = db
    .prepare('SELECT 1 FROM reads WHERE user_id = ? AND entry_id = ?')
    .get(userId, entry.id);
  const isStarred = db
    .prepare('SELECT 1 FROM collections WHERE user_id = ? AND entry_id = ?')
    .get(userId, entry.id);

  return {
    read: Boolean(isRead),
    view: subscription?.view ?? 0,
    from: [],
    collections: isStarred ? { createdAt: new Date().toISOString() } : undefined,
    feeds: feed
      ? serializeFeed(feed)
      : null,
    entries: {
      id: entry.id,
      title: entry.title ?? '',
      description: htmlToText(entry.description),
      content: entry.content ?? null,
      summary: entry.summary ?? null,
      author: entry.author ?? null,
      url: entry.url ?? entry.guid,
      language: entry.language ?? null,
      feedId: entry.feed_id,
      guid: entry.guid,
      categories: safeJson<string[]>(entry.categories, []),
      authorUrl: entry.author_url ?? null,
      authorAvatar: entry.author_avatar ?? null,
      insertedAt: entry.inserted_at,
      publishedAt: entry.published_at,
      attachments: safeJson(entry.attachments, null),
      media: safeJson(entry.media, null),
      extra: null,
    },
  };
}
