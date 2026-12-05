import { Hono } from 'hono';

import { db, newId, DEFAULT_USER_ID } from '../db.js';
import { ok, okPlain, fail, readJson, Codes } from '../util.js';

export const collectionRoutes = new Hono();

// GET /collections?entryId= -> StructuredSuccessResponse<boolean>
collectionRoutes.get('/', (c) => {
  const entryId = c.req.query('entryId');
  if (!entryId) {
    return fail(c, 'entryId is required', Codes.UnprocessableContent, 400);
  }
  const row = db
    .prepare('SELECT 1 FROM collections WHERE user_id = ? AND entry_id = ?')
    .get(DEFAULT_USER_ID, entryId);
  return ok(c, Boolean(row));
});

// POST /collections {entryId, view} -> star an entry (persisted server-side).
collectionRoutes.post('/', async (c) => {
  const body = await readJson(c);
  const entryId = body.entryId != null ? String(body.entryId) : '';
  if (!entryId) {
    return fail(c, 'entryId is required', Codes.UnprocessableContent, 400);
  }
  db.prepare(
    'INSERT OR IGNORE INTO collections (user_id, entry_id, created_at) VALUES (?, ?, ?)'
  ).run(DEFAULT_USER_ID, entryId, new Date().toISOString());
  return okPlain(c, { lastSyncId: newId() });
});

// DELETE /collections {entryId} -> unstar.
collectionRoutes.delete('/', async (c) => {
  const body = await readJson(c);
  const entryId = body.entryId != null ? String(body.entryId) : c.req.query('entryId');
  if (!entryId) {
    return fail(c, 'entryId is required', Codes.UnprocessableContent, 400);
  }
  db.prepare('DELETE FROM collections WHERE user_id = ? AND entry_id = ?').run(DEFAULT_USER_ID, entryId);
  return okPlain(c, { lastSyncId: newId() });
});