import { Hono } from 'hono';

import { db, DEFAULT_USER_ID } from '../db.js';
import { readJson } from '../util.js';

export const settingsRoutes = new Hono();

interface SettingsRow {
  tab: string;
  payload: string;
  updated_at: string;
}

function loadAll(): { settings: Record<string, unknown>; updated: Record<string, string> } {
  const rows = db
    .prepare('SELECT tab, payload, updated_at FROM settings WHERE user_id = ?')
    .all(DEFAULT_USER_ID) as SettingsRow[];
  const settings: Record<string, unknown> = {};
  const updated: Record<string, string> = {};
  for (const row of rows) {
    try {
      settings[row.tab] = JSON.parse(row.payload);
    } catch {
      settings[row.tab] = {};
    }
    updated[row.tab] = row.updated_at;
  }
  return { settings, updated };
}

// GET /settings[?tab=general,ai] -> PlainSuccessResponse<{ settings, updated }> (flat).
settingsRoutes.get('/', (c) => {
  const { settings, updated } = loadAll();
  const tabParam = c.req.query('tab');
  if (!tabParam) {
    return c.json({ code: 0, settings, updated });
  }
  const tabs = tabParam
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  const filteredSettings: Record<string, unknown> = {};
  const filteredUpdated: Record<string, string> = {};
  for (const tab of tabs) {
    if (tab in settings) {
      filteredSettings[tab] = settings[tab];
      filteredUpdated[tab] = updated[tab];
    }
  }
  return c.json({ code: 0, settings: filteredSettings, updated: filteredUpdated });
});

// PATCH /settings/:tab -> body is the tab payload; store it. PlainSuccessResponse<WithLastSyncId>.
settingsRoutes.patch('/:tab', async (c) => {
  const tab = c.req.param('tab');
  if (!tab) {
    return c.json({ code: 3, message: 'tab is required' }, 400);
  }
  const body = await readJson(c);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO settings (user_id, tab, payload, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, tab) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`
  ).run(DEFAULT_USER_ID, tab, JSON.stringify(body ?? {}), now);
  // lastSyncId is optional in WithLastSyncId; sync engine is unavailable so omit it.
  return c.json({ code: 0 });
});
