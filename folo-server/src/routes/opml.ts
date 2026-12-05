import { Hono } from 'hono';
import { db, newId, DEFAULT_USER_ID } from '../db.js';
import { okPlain, resolveFeedUrl } from '../util.js';
import { fetchAndStore } from '../feed-service.js';
import { parseDocument } from 'htmlparser2';

export const opmlRoutes = new Hono();

// POST /subscriptions/import (multipart: file = OPML xml)
opmlRoutes.post('/import', async (c) => {
  let xml = '';
  try {
    const formData = await c.req.formData();
    const file = formData.get('file');
    if (file && typeof file === 'object' && 'text' in file) {
      xml = await (file as File).text();
    }
  } catch {
    return c.json({ code: 1, message: 'invalid form data' }, 400);
  }
  if (!xml) {
    return c.json({ code: 1, message: 'no OPML file' }, 400);
  }

  const doc = parseDocument(xml, { xmlMode: true, decodeEntities: true });
  const outlines: Array<{ xmlUrl?: string; title?: string; category?: string }> = [];
  const walk = (nodes: typeof doc.children) => {
    for (const n of nodes) {
      if (n.type === 'tag' && n.name === 'outline') {
        const xmlUrl = n.attribs?.xmlurl || n.attribs?.xmlUrl;
        if (xmlUrl) {
          outlines.push({
            xmlUrl,
            title: n.attribs?.title || n.attribs?.text,
            category: n.attribs?.category,
          });
        }
        walk(n.children);
      }
    }
  };
  walk(doc.children);

  const successful: Array<{ url: string }> = [];
  const conflicts: Array<{ id: string; url: string }> = [];
  const errors: Array<{ url: string }> = [];

  for (const o of outlines) {
    if (!o.xmlUrl) {
      continue;
    }
    const exists = db.prepare('SELECT id FROM feeds WHERE url = ?').get(o.xmlUrl);
    if (exists && db.prepare('SELECT 1 FROM subscriptions WHERE user_id=? AND feed_id=?').get(DEFAULT_USER_ID, (exists as { id: string }).id)) {
      conflicts.push({ id: (exists as { id: string }).id, url: o.xmlUrl });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const result = await fetchAndStore(o.xmlUrl);
    if (!result.ok || !result.feedId) {
      errors.push({ url: o.xmlUrl });
      continue;
    }
    db.prepare(
      `INSERT OR IGNORE INTO subscriptions (user_id, feed_id, view, category, title, created_at, is_private, hide_from_timeline)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0)`
    ).run(DEFAULT_USER_ID, result.feedId, 0, o.category ?? null, o.title ?? null, new Date().toISOString());
    successful.push({ url: o.xmlUrl });
  }

  return c.json({
    code: 0,
    data: {
      successfulItems: successful,
      conflictItems: conflicts,
      parsedErrorItems: errors,
    },
    lastSyncId: newId(),
  });
});

// POST /subscriptions/parse-opml -> preview
opmlRoutes.post('/parse-opml', async (c) => {
  let xml = '';
  try {
    const formData = await c.req.formData();
    const file = formData.get('file');
    if (file && typeof file === 'object' && 'text' in file) {
      xml = await (file as File).text();
    }
  } catch {
    // ignore
  }
  const doc = parseDocument(xml, { xmlMode: true, decodeEntities: true });
  const subscriptions: Array<{ userId: string; url: string; view: number; category: string | null; title: string | null }> = [];
  const walk = (nodes: typeof doc.children) => {
    for (const n of nodes) {
      if (n.type === 'tag' && n.name === 'outline') {
        const url = n.attribs?.xmlurl || n.attribs?.xmlUrl;
        if (url) {
          subscriptions.push({
            userId: DEFAULT_USER_ID,
            url,
            view: 0,
            category: n.attribs?.category ?? null,
            title: n.attribs?.title ?? n.attribs?.text ?? null,
          });
        }
        walk(n.children);
      }
    }
  };
  walk(doc.children);
  return c.json({ code: 0, data: { subscriptions, remaining: 0 } });
});

// GET /subscriptions/export -> OPML XML
opmlRoutes.get('/export', (c) => {
  const rows = db
    .prepare(
      `SELECT s.category, s.title, f.url, f.title AS feed_title, f.rsshub_route
       FROM subscriptions s JOIN feeds f ON f.id = s.feed_id WHERE s.user_id = ?`
    )
    .all(DEFAULT_USER_ID) as Array<{ category: string | null; title: string | null; url: string; feed_title: string | null; rsshub_route: string | null }>;

  const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0"><head><title>Folo subscriptions</title></head><body>',
  ];
  for (const r of rows) {
    const title = esc(r.title || r.feed_title || r.url);
    const cat = r.category ? ` category="${esc(r.category)}"` : '';
    lines.push(`  <outline type="rss" text="${title}" title="${title}" xmlUrl="${esc(r.url)}"${cat} />`);
  }
  lines.push('</body></opml>');
  c.header('content-type', 'application/xml; charset=utf-8');
  return c.body(lines.join('\n'));
});
