import { config } from './config.js';
import { db, DEFAULT_USER_ID } from './db.js';

export interface ChatMessage {
  role: string;
  content: string;
}

/** Call an OpenAI-compatible chat completions API (non-streaming). */
export async function chatComplete(
  messages: ChatMessage[],
  extra?: { temperature?: number; model?: string }
): Promise<string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (config.ai.apiKey) {
    headers.authorization = `Bearer ${config.ai.apiKey}`;
  }
  const res = await fetch(`${config.ai.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: extra?.model ?? config.ai.model,
      messages,
      temperature: extra?.temperature ?? 0.7,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`AI provider error ${res.status}: ${t.slice(0, 300)}`);
  }
  const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return json.choices?.[0]?.message?.content ?? '';
}

/** Stream from OpenAI-compatible API, yielding content deltas. */
export async function* chatStream(
  messages: ChatMessage[],
  model?: string
): AsyncGenerator<string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (config.ai.apiKey) {
    headers.authorization = `Bearer ${config.ai.apiKey}`;
  }
  const res = await fetch(`${config.ai.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: model ?? config.ai.model,
      messages,
      stream: true,
      temperature: 0.7,
    }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok || !res.body) {
    const t = await res.text().catch(() => '');
    throw new Error(`AI provider error ${res.status}: ${t.slice(0, 300)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    // eslint-disable-next-line no-await-in-loop
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) {
        continue;
      }
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') {
        return;
      }
      try {
        const parsed = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string } }>;
        };
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          yield delta;
        }
      } catch {
        // ignore malformed chunk
      }
    }
  }
}

export function getEntryContent(entryId: string): { title: string; content: string; url: string } | null {
  const row = db
    .prepare('SELECT title, content, description, url FROM entries WHERE id = ?')
    .get(entryId) as { title: string; content: string | null; description: string | null; url: string | null } | undefined;
  if (!row) {
    return null;
  }
  return {
    title: row.title ?? '',
    content: row.content ?? row.description ?? '',
    url: row.url ?? '',
  };
}

/**
 * Collect entries for chat context from the current turn's data-block
 * (mainEntry / mainFeed / mainView / unreadOnly).
 */
export function getEntriesForContext(opts: {
  entryIds?: string[];
  feedIds?: string[];
  unreadOnly?: boolean;
  view?: number | null;
  limit?: number;
}): Array<{ title: string; content: string; url: string }> {
  const entryIds = opts.entryIds ?? [];
  const feedIds = opts.feedIds ?? [];
  const limit = opts.limit ?? 15;
  const where: string[] = [];
  const params: unknown[] = [];

  if (entryIds.length) {
    where.push(`e.id IN (${entryIds.map(() => '?').join(',')})`);
    params.push(...entryIds);
  } else {
    where.push(`EXISTS (SELECT 1 FROM subscriptions s WHERE s.feed_id = e.feed_id AND s.user_id = ?)`);
    params.push(DEFAULT_USER_ID);
    if (feedIds.length) {
      where.push(`e.feed_id IN (${feedIds.map(() => '?').join(',')})`);
      params.push(...feedIds);
    }
    if (opts.unreadOnly) {
      where.push(`NOT EXISTS (SELECT 1 FROM reads r WHERE r.entry_id = e.id AND r.user_id = ?)`);
      params.push(DEFAULT_USER_ID);
    }
    if (opts.view != null && Number.isFinite(opts.view)) {
      where.push(
        `EXISTS (SELECT 1 FROM subscriptions sv WHERE sv.feed_id = e.feed_id AND sv.user_id = ? AND sv.view = ?)`
      );
      params.push(DEFAULT_USER_ID, opts.view);
    }
  }

  const sql = `SELECT e.title, e.content, e.description, e.url FROM entries e WHERE ${where.join(
    ' AND '
  )} ORDER BY e.published_at DESC LIMIT ?`;
  params.push(limit);
  const rows = db.prepare(sql).all(...params) as Array<{
    title: string | null;
    content: string | null;
    description: string | null;
    url: string | null;
  }>;
  return rows.map((r) => ({ title: r.title ?? '', content: r.content ?? r.description ?? '', url: r.url ?? '' }));
}
