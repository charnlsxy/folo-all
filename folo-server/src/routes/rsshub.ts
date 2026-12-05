import { Hono } from 'hono';

import { db, newId, DEFAULT_USER_ID } from '../db.js';
import { ok, fail, readJson, Codes } from '../util.js';

export const rsshubRoutes = new Hono();

const LOCAL_USER = db.prepare('SELECT id, handle, name, image FROM users WHERE id = ?');

/** Mirror of the client's `isRSSHubInstanceBaseUrl` check. */
function isValidBaseUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return false;
  }
  // fetch refuses credentials; absolute-path route fetching drops query/fragment
  if (url.username || url.password) {
    return false;
  }
  if (url.href.includes('?') || url.href.includes('#')) {
    return false;
  }
  return true;
}

interface RSSHubRow {
  id: string;
  base_url: string;
  access_key: string | null;
  owner_user_id: string;
  price: number;
  description: string | null;
  user_limit: number | null;
  error_message: string | null;
  error_at: string | null;
}

interface RSSHubUsageRow {
  id: string;
  rsshub_id: string;
  user_id: string;
}

/** RSSHubInstanceDetails — drizzle row with camelCase fields. */
function serializeInstance(row: RSSHubRow) {
  return {
    id: row.id,
    baseUrl: row.base_url,
    accessKey: row.access_key,
    ownerUserId: row.owner_user_id,
    price: row.price,
    description: row.description,
    userLimit: row.user_limit,
    errorMessage: row.error_message,
    errorAt: row.error_at,
  };
}

/** RSSHubUsageModel. */
function serializeUsage(row: RSSHubUsageRow) {
  return { id: row.id, rsshubId: row.rsshub_id, userId: row.user_id };
}

function ownerOf() {
  const u = LOCAL_USER.get(DEFAULT_USER_ID) as
    | { id: string; handle: string | null; name: string | null; image: string | null }
    | undefined;
  if (!u) {
    return null;
  }
  return { id: u.id, handle: u.handle ?? null, name: u.name ?? null, image: u.image ?? null };
}

// POST /rsshub — create (no id) or update (id) an instance. Response { code: 0 }.
rsshubRoutes.post('/', async (c) => {
  const body = await readJson(c);
  const baseUrl = String(body.baseUrl ?? '').trim();
  const accessKey = body.accessKey != null && body.accessKey !== '' ? String(body.accessKey) : null;
  const id = body.id != null ? String(body.id) : null;

  if (!baseUrl) {
    return fail(c, 'baseUrl is required', Codes.RSSHubConfigInvalid, 400);
  }

  if (id) {
    const existing = db.prepare('SELECT * FROM rsshub WHERE id = ?').get(id) as RSSHubRow | undefined;
    if (!existing) {
      return fail(c, 'instance not found', Codes.RSSHubNotFound, 404);
    }
    if (existing.owner_user_id !== DEFAULT_USER_ID) {
      return fail(c, 'forbidden', Codes.RSSHubNotOwner, 403);
    }
    // An edit that resends the stored (possibly invalid) URL is still accepted.
    if (!isValidBaseUrl(baseUrl) && baseUrl !== existing.base_url) {
      return fail(c, 'invalid baseUrl', Codes.RSSHubConfigInvalid, 400);
    }
    db.prepare('UPDATE rsshub SET base_url = ?, access_key = ? WHERE id = ?').run(baseUrl, accessKey, id);
    return c.json({ code: 0 });
  }

  if (!isValidBaseUrl(baseUrl)) {
    return fail(c, 'invalid baseUrl', Codes.RSSHubConfigInvalid, 400);
  }
  const owner = ownerOf();
  db.prepare(
    `INSERT INTO rsshub (id, base_url, access_key, owner_user_id, price, description, user_limit, error_message, error_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    newId(),
    baseUrl,
    accessKey,
    DEFAULT_USER_ID,
    0,
    owner?.name ? `${owner.name}'s instance` : 'My RSSHub instance',
    null,
    null,
    null
  );
  return c.json({ code: 0 });
});

// GET /rsshub/list — RSSHubListItem[]. Response { code: 0, data }.
rsshubRoutes.get('/list', (c) => {
  const rows = db.prepare('SELECT * FROM rsshub ORDER BY id').all() as RSSHubRow[];
  const owner = ownerOf();
  const list = rows.map((row) => {
    const cnt = db
      .prepare('SELECT COUNT(*) AS c FROM rsshub_usage WHERE rsshub_id = ?')
      .get(row.id) as { c: number } | undefined;
    return {
      id: row.id,
      ownerUserId: row.owner_user_id,
      price: row.price,
      userLimit: row.user_limit,
      description: row.description,
      errorMessage: row.error_message,
      errorAt: row.error_at,
      userCount: Number(cnt?.c ?? 0),
      owner: row.owner_user_id === owner?.id ? owner : null,
    };
  });
  return ok(c, list);
});

// GET /rsshub/status — { usage?, purchase }. Response { code: 0, data }.
rsshubRoutes.get('/status', (c) => {
  const usage = db
    .prepare('SELECT * FROM rsshub_usage WHERE user_id = ? LIMIT 1')
    .get(DEFAULT_USER_ID) as RSSHubUsageRow | undefined;
  return ok(c, {
    usage: usage ? serializeUsage(usage) : undefined,
    purchase: null,
  });
});

// GET /rsshub?id= — { instance, purchase }. Response { code: 0, data }.
rsshubRoutes.get('/', (c) => {
  const id = c.req.query('id');
  if (!id) {
    return fail(c, 'id is required', Codes.UnprocessableContent, 400);
  }
  const row = db.prepare('SELECT * FROM rsshub WHERE id = ?').get(id) as RSSHubRow | undefined;
  if (!row) {
    return fail(c, 'instance not found', 1, 404);
  }
  return ok(c, { instance: serializeInstance(row), purchase: null });
});

// POST /rsshub/use — choose the fallback instance (id=null reverts to official). Response { code: 0 }.
rsshubRoutes.post('/use', async (c) => {
  const body = await readJson(c);
  const id = body.id === null || body.id === undefined ? null : String(body.id);

  if (id === null) {
    db.prepare('DELETE FROM rsshub_usage WHERE user_id = ?').run(DEFAULT_USER_ID);
    return c.json({ code: 0 });
  }

  const inst = db.prepare('SELECT id FROM rsshub WHERE id = ?').get(id) as { id: string } | undefined;
  if (!inst) {
    return fail(c, 'instance not found', 1, 404);
  }

  const existing = db
    .prepare('SELECT id FROM rsshub_usage WHERE user_id = ?')
    .get(DEFAULT_USER_ID) as { id: string } | undefined;
  if (existing) {
    db.prepare('UPDATE rsshub_usage SET rsshub_id = ? WHERE id = ?').run(id, existing.id);
  } else {
    db.prepare('INSERT INTO rsshub_usage (id, rsshub_id, user_id) VALUES (?, ?, ?)').run(
      newId(),
      id,
      DEFAULT_USER_ID
    );
  }
  return c.json({ code: 0 });
});

// DELETE /rsshub — body { id }. Response { code: 0 }.
rsshubRoutes.delete('/', async (c) => {
  const body = await readJson(c);
  const id = body.id != null ? String(body.id) : c.req.query('id');
  if (!id) {
    return fail(c, 'id is required', Codes.UnprocessableContent, 400);
  }
  const inst = db.prepare('SELECT * FROM rsshub WHERE id = ?').get(id) as RSSHubRow | undefined;
  if (inst && inst.owner_user_id !== DEFAULT_USER_ID) {
    return fail(c, 'forbidden', 1, 403);
  }
  db.prepare('DELETE FROM rsshub_usage WHERE rsshub_id = ?').run(id);
  db.prepare('DELETE FROM rsshub WHERE id = ?').run(id);
  return c.json({ code: 0 });
});
