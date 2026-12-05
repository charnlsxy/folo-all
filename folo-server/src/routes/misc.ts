import { Hono } from 'hono';

import { db, DEFAULT_USER_ID } from '../db.js';
import { ok, fail, readJson } from '../util.js';

/**
 * Lightweight modules the Folo client queries but a single-user self-host does not really
 * have (social profiles, shared lists, inboxes, trending, wallets). Each returns the exact
 * envelope the client reads `res.data` from, so optional UI degrades to empty instead of
 * crashing on `undefined.map` / `Object.values(undefined)`.
 */

interface UserRow {
  id: string;
  name: string;
  handle: string;
  image: string | null;
  bio: string | null;
  website: string | null;
  role: string;
  created_at: string;
}

/** UserProfile = the users row minus email (public API). */
function publicProfile(u: UserRow) {
  return {
    id: u.id,
    name: u.name,
    handle: u.handle,
    image: u.image ?? '',
    bio: u.bio ?? '',
    website: u.website ?? '',
    role: u.role,
    createdAt: u.created_at,
  };
}

export const profileRoutes = new Hono();

// GET /profiles?id=|handle=
profileRoutes.get('/', (c) => {
  const id = c.req.query('id');
  const handle = c.req.query('handle');
  const row = (
    id
      ? db.prepare('SELECT * FROM users WHERE id = ?').get(id)
      : handle
        ? db.prepare('SELECT * FROM users WHERE handle = ?').get(handle)
        : undefined
  ) as UserRow | undefined;
  if (!row) {
    return fail(c, 'profile not found', 1, 404);
  }
  return ok(c, publicProfile(row));
});

// POST /profiles/batch {ids} -> Record<id, UserProfile>
profileRoutes.post('/batch', async (c) => {
  const body = await readJson(c);
  const ids: string[] = Array.isArray(body.ids) ? body.ids.map(String) : [];
  const out: Record<string, ReturnType<typeof publicProfile>> = {};
  const stmt = db.prepare('SELECT * FROM users WHERE id = ?');
  for (const id of ids) {
    const row = stmt.get(id) as UserRow | undefined;
    if (row) {
      out[id] = publicProfile(row);
    }
  }
  return ok(c, out);
});

export const listRoutes = new Hono();
// GET /lists/list -> ListWithStats[] (no shared lists on a single-user self-host)
listRoutes.get('/list', (c) => ok(c, []));
// GET /lists?listId= -> 404 so the client takes its error branch instead of reading data.list
listRoutes.get('/', (c) => fail(c, 'list not found', 1, 404));

export const inboxRoutes = new Hono();
// GET /inboxes/list -> InboxSchema[]
inboxRoutes.get('/list', (c) => ok(c, []));
// GET /inboxes?handle= -> 404 (client reads data.id)
inboxRoutes.get('/', (c) => fail(c, 'inbox not found', 1, 404));

export const trendingRoutes = new Hono();
// GET /trending/feeds -> TrendingFeedItem[]
trendingRoutes.get('/feeds', (c) => ok(c, []));

export const walletRoutes = new Hono();
// GET /wallets -> WalletModel[]
walletRoutes.get('/', (c) => ok(c, []));
// GET /wallets/transactions -> TransactionWithRelations[]
walletRoutes.get('/transactions', (c) => ok(c, []));

export const categoryRoutes = new Hono();
// GET /categories?view= -> string[] (distinct categories the user actually has)
categoryRoutes.get('/', (c) => {
  const view = c.req.query('view');
  const rows = (
    view !== undefined && view !== '' && Number.isFinite(Number(view))
      ? db
          .prepare(
            'SELECT DISTINCT category FROM subscriptions WHERE user_id = ? AND view = ? AND category IS NOT NULL ORDER BY category'
          )
          .all(DEFAULT_USER_ID, Number(view))
      : db
          .prepare(
            'SELECT DISTINCT category FROM subscriptions WHERE user_id = ? AND category IS NOT NULL ORDER BY category'
          )
          .all(DEFAULT_USER_ID)
  ) as Array<{ category: string }>;
  return ok(c, rows.map((r) => r.category));
});