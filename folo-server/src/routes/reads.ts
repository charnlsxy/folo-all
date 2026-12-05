import { Hono } from 'hono';
import { db, newId, DEFAULT_USER_ID } from '../db.js';
import { ok, okPlain, readJson } from '../util.js';

export const readRoutes = new Hono();

// GET /reads -> { code:0, data: Record<feedId, unreadCount> }
readRoutes.get('/', (c) => {
  const rows = db
    .prepare(
      `SELECT e.feed_id AS feedId, COUNT(*) AS count
       FROM entries e
       JOIN subscriptions s ON s.feed_id = e.feed_id AND s.user_id = ?
       LEFT JOIN reads r ON r.entry_id = e.id AND r.user_id = ?
       WHERE r.entry_id IS NULL
       GROUP BY e.feed_id`
    )
    .all(DEFAULT_USER_ID, DEFAULT_USER_ID) as Array<{ feedId: string; count: number }>;
  const data: Record<string, number> = {};
  for (const row of rows) {
    data[row.feedId] = row.count;
  }
  return ok(c, data);
});

// GET /reads/total-count
readRoutes.get('/total-count', (c) => {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count FROM entries e
       JOIN subscriptions s ON s.feed_id = e.feed_id AND s.user_id = ?
       LEFT JOIN reads r ON r.entry_id = e.id AND r.user_id = ?
       WHERE r.entry_id IS NULL`
    )
    .get(DEFAULT_USER_ID, DEFAULT_USER_ID) as { count: number };
  return ok(c, { count: row.count });
});

// POST /reads -> mark as read
readRoutes.post('/', async (c) => {
  const body = await readJson(c);
  const insert = db.prepare('INSERT OR IGNORE INTO reads (user_id, entry_id, read_at) VALUES (?, ?, ?)');
  const now = new Date().toISOString();
  for (const id of body.entryIds ?? []) {
    insert.run(DEFAULT_USER_ID, id, now);
  }
  return okPlain(c, { lastSyncId: newId() });
});

// DELETE /reads -> mark as unread
readRoutes.delete('/', async (c) => {
  const body = await readJson(c);
  if (body.entryId) {
    db.prepare('DELETE FROM reads WHERE user_id = ? AND entry_id = ?').run(DEFAULT_USER_ID, body.entryId);
  }
  return okPlain(c, { lastSyncId: newId() });
});

// POST /reads/all -> mark all as read (scoped by view / feeds / time range)
readRoutes.post('/all', async (c) => {
  const body = await readJson(c);
  const where: string[] = ['s.user_id = ?'];
  const params: unknown[] = [DEFAULT_USER_ID];
  if (body.feedId) {
    where.push('e.feed_id = ?');
    params.push(body.feedId);
  }
  if (body.feedIdList?.length) {
    where.push(`e.feed_id IN (${body.feedIdList.map(() => '?').join(',')})`);
    params.push(...body.feedIdList);
  }
  if (typeof body.view === 'number') {
    where.push('s.view = ?');
    params.push(body.view);
  }
  if (body.excludePrivate) {
    where.push('s.is_private = 0');
  }
  // startTime/endTime filter published_at; insertedBefore filters inserted_at. Both are ms epoch.
  if (Number.isFinite(body.startTime) && Number.isFinite(body.endTime)) {
    where.push('e.published_at BETWEEN ? AND ?');
    params.push(new Date(body.startTime).toISOString(), new Date(body.endTime).toISOString());
  }
  if (Number.isFinite(body.insertedBefore)) {
    where.push('e.inserted_at < ?');
    params.push(new Date(body.insertedBefore).toISOString());
  }
  // Only unread entries are marked, so the returned count is the real per-feed delta.
  where.push('NOT EXISTS (SELECT 1 FROM reads r WHERE r.entry_id = e.id AND r.user_id = ?)');
  params.push(DEFAULT_USER_ID);

  const entries = db
    .prepare(
      `SELECT e.id, e.feed_id FROM entries e JOIN subscriptions s ON s.feed_id = e.feed_id WHERE ${where.join(' AND ')}`
    )
    .all(...params) as Array<{ id: string; feed_id: string }>;
  const insert = db.prepare('INSERT OR IGNORE INTO reads (user_id, entry_id, read_at) VALUES (?, ?, ?)');
  const now = new Date().toISOString();
  const read: Record<string, number> = {};
  for (const e of entries) {
    insert.run(DEFAULT_USER_ID, e.id, now);
    read[e.feed_id] = (read[e.feed_id] ?? 0) + 1;
  }
  // lastSyncId is read off the top level (res.lastSyncId), not inside data.
  return c.json({ code: 0, data: { read }, lastSyncId: newId() });
});
