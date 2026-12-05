import { Hono } from 'hono';
import { db } from '../db.js';
import { config } from '../config.js';
import { ok, fail, readJson } from '../util.js';
import { chatComplete, chatStream, getEntryContent, getEntriesForContext, type ChatMessage } from '../ai.js';

export const aiRoutes = new Hono();

function truncate(s: string, max = 12000): string {
  return s.length > max ? `${s.slice(0, max)}\n…[truncated]` : s;
}

// GET /ai/summary?id=...&language=... -> StructuredSuccessResponse<string|null>
aiRoutes.get('/summary', async (c) => {
  const id = c.req.query('id');
  const language = c.req.query('language') || 'zh-CN';
  if (!id) {
    return fail(c, 'id is required', 3);
  }

  // cache lookup
  const cached = db
    .prepare('SELECT content FROM summaries WHERE entry_id = ? AND language = ?')
    .get(id, language) as { content: string } | undefined;
  if (cached) {
    return ok(c, cached.content);
  }

  const entry = getEntryContent(id);
  if (!entry) {
    return ok(c, null);
  }

  try {
    const summary = await chatComplete([
      {
        role: 'system',
        content: `You are a concise summarizer. Summarize the article in ${language}. Output only the summary in Markdown, no preamble. Aim for 3-5 bullet points or a short paragraph.`,
      },
      {
        role: 'user',
        content: `Title: ${entry.title}\n\n${truncate(entry.content)}`,
      },
    ]);
    db.prepare(
      'INSERT OR REPLACE INTO summaries (entry_id, language, content, created_at) VALUES (?, ?, ?, ?)'
    ).run(id, language, summary, new Date().toISOString());
    return ok(c, summary);
  } catch (e) {
    return fail(c, (e as Error).message, 1, 200);
  }
});

// GET /ai/translation?id=...&language=...&fields=... -> StructuredSuccessResponse<TranslationData|null>
aiRoutes.get('/translation', async (c) => {
  const id = c.req.query('id');
  const language = c.req.query('language') || 'zh-CN';
  const fields = c.req.query('fields') || 'title,description,content';
  if (!id) {
    return fail(c, 'id is required', 3);
  }

  const cached = db
    .prepare('SELECT data FROM translations WHERE entry_id = ? AND language = ?')
    .get(id, language) as { data: string } | undefined;
  if (cached) {
    return ok(c, JSON.parse(cached.data));
  }

  const entry = getEntryContent(id);
  if (!entry) {
    return ok(c, null);
  }

  const fieldList = fields.split(',').map((f) => f.trim()).filter(Boolean);
  try {
    const result = await chatComplete([
      {
        role: 'system',
        content: `Translate the following JSON object's string values into ${language}. Return ONLY a valid JSON object with the same keys, translated values. No markdown fences.`,
      },
      {
        role: 'user',
        content: JSON.stringify({
          title: entry.title,
          description: truncate(entry.content, 3000),
        }),
      },
    ]);
    let data: Record<string, string>;
    try {
      const cleaned = result.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      data = JSON.parse(cleaned) as Record<string, string>;
    } catch {
      data = { title: entry.title, description: result };
    }
    // map title->title, description->content if content was requested
    const out: Record<string, string> = {};
    if (fieldList.includes('title')) {
      out.title = data.title ?? entry.title;
    }
    if (fieldList.includes('description') || fieldList.includes('content')) {
      out.description = data.description ?? result;
      if (fieldList.includes('content')) {
        out.content = data.description ?? result;
      }
    }
    db.prepare(
      'INSERT OR REPLACE INTO translations (entry_id, language, data, created_at) VALUES (?, ?, ?, ?)'
    ).run(id, language, JSON.stringify(out), new Date().toISOString());
    return ok(c, out);
  } catch (e) {
    return fail(c, (e as Error).message, 1, 200);
  }
});

// POST /ai/chat -> SSE stream (AI SDK data stream protocol)
aiRoutes.post('/chat', async (c) => {
  const body = await readJson(c);

  // Normalize messages. AI SDK v5+ UI messages carry the text in `parts`
  // ([{type:'text', text}]) rather than `content`; support both and drop empties
  // so the model never receives blank turns.
  type AnyPart = { type?: string; text?: string; data?: unknown };
  type AnyMsg = { role: string; content?: unknown; parts?: AnyPart[] };
  const rawMessages = (body.messages ?? []) as AnyMsg[];
  const messages: ChatMessage[] = [];
  for (const m of rawMessages) {
    let content = '';
    if (typeof m.content === 'string') {
      content = m.content;
    } else if (Array.isArray(m.content)) {
      content = (m.content as AnyPart[])
        .filter((p) => p.type === 'text' || !p.type)
        .map((p) => p.text ?? '')
        .join('');
    }
    // Folo UI messages put user text in a `data-rich-text` part (data.text) and
    // model/assistant text in `text` parts; collect both.
    if (Array.isArray(m.parts)) {
      let fromParts = '';
      for (const p of m.parts) {
        if (!p) continue;
        if (typeof p.text === 'string' && (!p.type || p.type === 'text' || p.type.startsWith('text'))) {
          fromParts += p.text;
        } else if (p.type === 'data-rich-text') {
          const d = p.data as { text?: unknown } | undefined;
          if (d && typeof d.text === 'string') {
            fromParts += d.text;
          }
        }
      }
      if (!content) {
        content = fromParts;
      }
    }
    if (content && content.trim()) {
      messages.push({ role: m.role, content });
    }
  }

  // Inject context from the current user turn's `data-block`
  // (mainEntry / mainFeed / mainView / unreadOnly), which is how the Folo client
  // passes "summarize this entry/feed/timeline" references.
  const lastUser = [...rawMessages].reverse().find((m) => m.role === 'user');
  const blockPart = (lastUser?.parts ?? []).find((p) => p.type === 'data-block');
  try {
    console.log(
      '[ai/chat][debug] partTypes=',
      (lastUser?.parts ?? []).map((p) => p?.type).join(','),
      '| dataBlock=',
      JSON.stringify(blockPart?.data ?? null).slice(0, 500)
    );
  } catch {
    // ignore
  }
  const blockList = Array.isArray(blockPart?.data)
    ? (blockPart!.data as Array<{ type?: string; value?: string; disabled?: boolean }>)
    : [];
  const ctxEntryIds: string[] = [];
  const ctxFeedIds: string[] = [];
  let unreadOnly = false;
  let view: number | null = null;
  for (const bl of blockList) {
    if (!bl || bl.disabled) continue;
    if (bl.type === 'mainEntry' && bl.value) {
      ctxEntryIds.push(String(bl.value));
    } else if (bl.type === 'mainFeed' && bl.value) {
      ctxFeedIds.push(...String(bl.value).split(',').map((s) => s.trim()).filter(Boolean));
    } else if (bl.type === 'unreadOnly') {
      unreadOnly = true;
    } else if (bl.type === 'mainView' && bl.value != null) {
      const n = Number(bl.value);
      if (Number.isFinite(n)) view = n;
    }
  }
  // Legacy fallbacks some clients send in the body.
  for (const eid of [
    ...(body.context?.referEntryIds ?? []),
    ...(body.context?.mainEntryId ? [body.context.mainEntryId] : []),
  ]) {
    ctxEntryIds.push(String(eid));
  }

  if (blockList.length > 0 || ctxEntryIds.length > 0) {
    const ctx = getEntriesForContext({ entryIds: ctxEntryIds, feedIds: ctxFeedIds, unreadOnly, view, limit: 15 });
    if (ctx.length) {
      const contextText = ctx
        .map((e) => `--- ${e.title}${e.url ? ` (${e.url})` : ''}\n${truncate(e.content, 1500)}`)
        .join('\n\n');
      // Put context into the USER turn: some OpenAI-compatible gateways (this one
      // included) ignore `system` messages, so context there is silently dropped.
      const lastIdx = messages.map((m) => m.role).lastIndexOf('user');
      if (lastIdx >= 0) {
        messages[lastIdx] = {
          role: 'user',
          content: `以下是用户当前正在阅读/订阅的内容，请据此回答或总结：\n\n${contextText}\n\n【用户问题】\n${messages[lastIdx]!.content}`,
        };
      } else {
        messages.push({ role: 'user', content: contextText });
      }
    }
  }

  if (!messages.some((m) => m.role === 'system')) {
    messages.unshift({
      role: 'system',
      content: 'You are a helpful reading assistant. Answer clearly and concisely in the user\'s language.',
    });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      // AI SDK v5/v7 "UI message stream" (SSE): each event is `data: <UIMessageChunk>`.
      const send = (chunk: Record<string, unknown>) =>
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      const textId = 'txt-0';
      const reqModel =
        typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;
      try {
        send({ type: 'start' });
        send({ type: 'start-step' });
        send({ type: 'text-start', id: textId });
        for await (const delta of chatStream(messages, reqModel)) {
          send({ type: 'text-delta', id: textId, delta });
        }
        send({ type: 'text-end', id: textId });
        send({ type: 'finish-step' });
        send({ type: 'finish', finishReason: 'stop' });
      } catch (e) {
        send({ type: 'error', errorText: (e as Error).message });
      } finally {
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'x-vercel-ai-ui-message-stream': 'v1',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    },
  });
});

// GET /ai/chat/config
// NOTE: the SDK types this route's response as a bare `ConfigResponse` (no
// StructuredSuccessResponse wrapper) and the client reads `usage`/`rateLimit`
// off the top level. So we return a FLAT object that still carries `code`.
aiRoutes.get('/chat/config', (c) => {
  const model = configModel();
  const models = config.ai.models;
  const windowDuration = 86_400; // seconds
  const windowResetTime = Math.floor(Date.now() / 1000) + windowDuration;
  const big = 1_000_000_000;
  return c.json({
    code: 0,
    defaultModel: model,
    availableModels: models,
    availableModelsMenu: models.map((m) => ({ label: m, value: m })),
    rateLimit: {
      maxTokens: big,
      currentTokens: 0,
      remainingTokens: big,
      windowDuration,
      windowResetTime,
      usageRate: 0,
      projectedLimitTime: null,
      warningLevel: 'safe',
    },
    attachmentLimits: { maxFiles: 5, remainingFiles: 5, windowDuration, windowResetTime },
    usage: {
      total: big,
      used: 0,
      remaining: big,
      resetAt: new Date(windowResetTime * 1000).toISOString(),
    },
    freeQuota: {
      shouldCheckDailyLimit: false,
      remainingRequests: big,
      remainingMonthlyRequests: big,
      role: 'admin',
      dailyLimit: big,
      monthlyLimit: big,
    },
    models: models.map((m) => ({ id: m, name: m })),
  });
});

function configModel(): string {
  return config.ai.model;
}

// POST /ai/summary-title -> generate a chat title
aiRoutes.post('/summary-title', async (c) => {
  const body = await readJson(c);
  const firstUser = (body.messages as Array<{ role: string; content: unknown }> | undefined)?.find((m: { role: string }) => m.role === 'user');
  let text = '';
  if (firstUser) {
    text = typeof firstUser.content === 'string'
      ? firstUser.content
      : JSON.stringify(firstUser.content);
  }
  try {
    const title = await chatComplete([
      { role: 'system', content: 'Generate a short 3-8 word title for this conversation. Output only the title.' },
      { role: 'user', content: truncate(text, 1000) },
    ]);
    return c.json({ title: title.replace(/^["']|["']$/g, '').slice(0, 100) });
  } catch {
    return c.json({ title: 'New chat' });
  }
});
