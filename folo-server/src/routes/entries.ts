import { Hono } from 'hono';
import { db, DEFAULT_USER_ID } from '../db.js';
import { ok, readJson } from '../util.js';
import { serializeEntry, type DbEntry } from '../serialize.js';

export const entryRoutes = new Hono();

// POST /entries -> { code:0, data: EntryWithFeed[] }
entryRoutes.post('/', async (c) => {
  const body = await readJson(c);

  const where: string[] = [];
  const params: unknown[] = [];

  if (body.feedId) {
    where.push('e.feed_id = ?');
    params.push(body.feedId);
  }
  if (body.feedIdList?.length) {
    where.push(`e.feed_id IN (${body.feedIdList.map(() => '?').join(',')})`);
    params.push(...body.feedIdList);
  }
  if (typeof body.read === 'boolean') {
    if (body.read) {
      where.push('EXISTS (SELECT 1 FROM reads r WHERE r.entry_id = e.id AND r.user_id = ?)');
    } else {
      where.push('NOT EXISTS (SELECT 1 FROM reads r WHERE r.entry_id = e.id AND r.user_id = ?)');
    }
    params.push(DEFAULT_USER_ID);
  }
  if (body.isCollection) {
    where.push('EXISTS (SELECT 1 FROM collections co WHERE co.entry_id = e.id AND co.user_id = ?)');
    params.push(DEFAULT_USER_ID);
  }
  if (body.publishedAfter) {
    where.push('e.published_at >= ?');
    params.push(body.publishedAfter);
  }
  if (body.publishedBefore) {
    where.push('e.published_at <= ?');
    params.push(body.publishedBefore);
  }
  // Only show entries from feeds the user subscribed to.
  where.push('EXISTS (SELECT 1 FROM subscriptions s WHERE s.feed_id = e.feed_id AND s.user_id = ?)');
  params.push(DEFAULT_USER_ID);

  // A timeline is scoped to one view (articles / pictures / videos ...); without this the
  // limit fills up with other views' entries before the client filters them out.
  if (typeof body.view === 'number') {
    where.push(
      'EXISTS (SELECT 1 FROM subscriptions sv WHERE sv.feed_id = e.feed_id AND sv.user_id = ? AND sv.view = ?)'
    );
    params.push(DEFAULT_USER_ID, body.view);
  }
  if (body.excludePrivate) {
    where.push(
      'NOT EXISTS (SELECT 1 FROM subscriptions sp WHERE sp.feed_id = e.feed_id AND sp.user_id = ? AND sp.is_private = 1)'
    );
    params.push(DEFAULT_USER_ID);
  }

  const limit = Math.min(Math.max(body.limit ?? 100, 1), 500);
  const order = body.sortOrder === 'asc' ? 'ASC' : 'DESC';
  const sql = `SELECT e.* FROM entries e WHERE ${where.join(' AND ')} ORDER BY e.published_at ${order} LIMIT ?`;
  const rows = db.prepare(sql).all(...params, limit) as DbEntry[];

  return ok(c, rows.map((row) => serializeEntry(row, DEFAULT_USER_ID)));
});

// POST /entries/stream -> NDJSON of { id, content } lines (entry full content)
entryRoutes.post('/stream', async (c) => {
  const body = await readJson(c);
  const ids: string[] = Array.isArray(body.ids) ? body.ids : [];
  const lines: string[] = [];
  for (const id of ids) {
    // eslint-disable-next-line no-await-in-loop
    const row = db.prepare('SELECT id, content, description FROM entries WHERE id = ?').get(id) as
      | { id: string; content: string | null; description: string | null }
      | undefined;
    if (!row) {
      continue;
    }
    lines.push(JSON.stringify({ id: row.id, content: row.content ?? row.description ?? '' }));
  }
  c.header('content-type', 'application/x-ndjson; charset=utf-8');
  return c.body(lines.length ? `${lines.join('\n')}\n` : '');
});

// GET /entries?id=... -> single entry
entryRoutes.get('/', (c) => {
  const id = c.req.query('id');
  if (!id) {
    return ok(c, null);
  }
  const entry = db.prepare('SELECT * FROM entries WHERE id = ?').get(id) as DbEntry | undefined;
  if (!entry) {
    return ok(c, null);
  }
  const serialized = serializeEntry(entry, DEFAULT_USER_ID);
  return ok(c, {
    feeds: serialized.feeds,
    entries: serialized.entries,
  });
});

// GET /entries/readability?id=...
entryRoutes.get('/readability', (c) => {
  const id = c.req.query('id');
  if (!id) {
    return ok(c, null);
  }
  const entry = db.prepare('SELECT content FROM entries WHERE id = ?').get(id) as { content: string | null } | undefined;
  return ok(c, { content: entry?.content ?? null });
});

// GET /entries/check-new?insertedAfter=&view=&feedId=&feedIdList=&read=
entryRoutes.get('/check-new', (c) => {
  const where: string[] = [
    'EXISTS (SELECT 1 FROM subscriptions s WHERE s.feed_id = e.feed_id AND s.user_id = ?)',
  ];
  const params: unknown[] = [DEFAULT_USER_ID];

  const insertedAfter = Number(c.req.query('insertedAfter'));
  if (Number.isFinite(insertedAfter)) {
    where.push('e.inserted_at > ?');
    params.push(new Date(insertedAfter).toISOString());
  }
  const feedId = c.req.query('feedId');
  if (feedId) {
    where.push('e.feed_id = ?');
    params.push(feedId);
  }
  const feedIdList = c.req.queries('feedIdList');
  if (feedIdList?.length) {
    where.push(`e.feed_id IN (${feedIdList.map(() => '?').join(',')})`);
    params.push(...feedIdList);
  }
  const view = c.req.query('view');
  if (view !== undefined && view !== '' && Number.isFinite(Number(view))) {
    where.push(
      'EXISTS (SELECT 1 FROM subscriptions sv WHERE sv.feed_id = e.feed_id AND sv.user_id = ? AND sv.view = ?)'
    );
    params.push(DEFAULT_USER_ID, Number(view));
  }
  const read = c.req.query('read');
  if (read === 'true' || read === 'false') {
    where.push(
      read === 'true'
        ? 'EXISTS (SELECT 1 FROM reads r WHERE r.entry_id = e.id AND r.user_id = ?)'
        : 'NOT EXISTS (SELECT 1 FROM reads r WHERE r.entry_id = e.id AND r.user_id = ?)'
    );
    params.push(DEFAULT_USER_ID);
  }

  const row = db
    .prepare(
      `SELECT e.id, e.inserted_at FROM entries e WHERE ${where.join(' AND ')} ORDER BY e.inserted_at DESC LIMIT 1`
    )
    .get(...params) as { id: string; inserted_at: string } | undefined;
  return ok(
    c,
    row ? { has_new: true, lastest_at: row.inserted_at, entry_id: row.id } : { has_new: false }
  );
});

// GET /entries/read-histories/:id — no social read tracking on a single-user self-host.
// The client reads res.data.users unconditionally, so the envelope must carry the full shape.
entryRoutes.get('/read-histories/:id', (c) => {
  return ok(c, { users: {}, total: 0, entryReadHistories: null });
});

// POST /entries/preview {id} — EntryOpenAPISchema (or null when unknown).
entryRoutes.post('/preview', async (c) => {
  const body = await readJson(c);
  const id = body.id != null ? String(body.id) : '';
  const entry = id ? (db.prepare('SELECT * FROM entries WHERE id = ?').get(id) as DbEntry | undefined) : undefined;
  if (!entry) {
    return ok(c, null);
  }
  const serialized = serializeEntry(entry, DEFAULT_USER_ID);
  return ok(c, { ...serialized.entries, feedId: entry.feed_id, content: entry.content ?? null });
});
