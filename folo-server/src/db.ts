import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });

const rawDb = new DatabaseSync(config.dbPath);
rawDb.exec('PRAGMA journal_mode = WAL');
rawDb.exec('PRAGMA foreign_keys = ON');

/**
 * Lightweight typed facade over node:sqlite. The native API returns
 * `Record<string, SQLOutputValue>` and enforces narrow input types, which is
 * noisy for application code. We erase those types here while keeping behaviour.
 */
export const db = {
  exec: (sql: string) => rawDb.exec(sql),
  prepare: (sql: string) => {
    const stmt = rawDb.prepare(sql);
    return {
      get: (...params: unknown[]) => stmt.get(...(params as never[])) as any,
      all: (...params: unknown[]) => stmt.all(...(params as never[])) as any,
      run: (...params: unknown[]) => stmt.run(...(params as never[])) as any,
    };
  },
};

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  handle TEXT NOT NULL UNIQUE,
  image TEXT,
  password TEXT NOT NULL,
  bio TEXT,
  website TEXT,
  role TEXT NOT NULL DEFAULT 'admin',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS feeds (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  title TEXT,
  description TEXT,
  site_url TEXT,
  image TEXT,
  language TEXT,
  checked_at TEXT,
  error_message TEXT,
  error_at TEXT,
  etag_header TEXT,
  last_modified_header TEXT,
  ttl INTEGER,
  owner_user_id TEXT,
  rsshub_route TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS entries (
  id TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL,
  guid TEXT NOT NULL,
  title TEXT,
  description TEXT,
  content TEXT,
  summary TEXT,
  author TEXT,
  url TEXT,
  language TEXT,
  categories TEXT,
  author_url TEXT,
  author_avatar TEXT,
  inserted_at TEXT NOT NULL,
  published_at TEXT NOT NULL,
  attachments TEXT,
  media TEXT,
  UNIQUE(feed_id, guid),
  FOREIGN KEY (feed_id) REFERENCES feeds(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS subscriptions (
  user_id TEXT NOT NULL,
  feed_id TEXT NOT NULL,
  view INTEGER NOT NULL DEFAULT 0,
  category TEXT,
  title TEXT,
  created_at TEXT NOT NULL,
  is_private INTEGER NOT NULL DEFAULT 0,
  hide_from_timeline INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, feed_id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (feed_id) REFERENCES feeds(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reads (
  user_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  read_at TEXT NOT NULL,
  PRIMARY KEY (user_id, entry_id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS collections (
  user_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, entry_id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS summaries (
  entry_id TEXT NOT NULL,
  language TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (entry_id, language),
  FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS translations (
  entry_id TEXT NOT NULL,
  language TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (entry_id, language),
  FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS rsshub (
  id TEXT PRIMARY KEY,
  base_url TEXT NOT NULL,
  access_key TEXT,
  owner_user_id TEXT NOT NULL,
  price INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  user_limit INTEGER,
  error_message TEXT,
  error_at TEXT
);

CREATE TABLE IF NOT EXISTS rsshub_usage (
  id TEXT PRIMARY KEY,
  rsshub_id TEXT NOT NULL,
  user_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  user_id TEXT NOT NULL,
  tab TEXT NOT NULL,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, tab)
);

CREATE INDEX IF NOT EXISTS idx_entries_published ON entries(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_entries_feed ON entries(feed_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions(user_id);
`);

export const DEFAULT_USER_ID = 'local-user';
export const DEFAULT_SESSION_TOKEN = 'folo-local-session';

// Migration: earlier versions stored an invalid role 'user'; normalize to admin.
db.prepare("UPDATE users SET role = 'admin' WHERE role NOT IN ('guest','admin','pro','plus','basic','free','trial')").run();

const now = new Date().toISOString();

db.prepare(
  `INSERT OR IGNORE INTO users (id, name, email, handle, image, password, bio, website, role, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
).run(
  DEFAULT_USER_ID,
  config.user.name,
  config.user.email,
  config.user.handle,
  '',
  config.user.password,
  '',
  '',
  'admin',
  now
);

db.prepare(
  `INSERT OR IGNORE INTO sessions (id, user_id, token, expires_at, created_at, updated_at)
   VALUES (?, ?, ?, ?, ?, ?)`
).run(
  'local-session',
  DEFAULT_USER_ID,
  DEFAULT_SESSION_TOKEN,
  '2099-01-01T00:00:00.000Z',
  now,
  now
);

/**
 * Folo validates ids with `isBizId`: 13-19 digit numeric strings whose
 * high bits decode (with EPOCH 1712546615000) to a date in 2024-2050.
 * We mirror that snowflake layout: (now - EPOCH) << 22 | sequence.
 */
const EPOCH = 1712546615000n;
let lastMs = 0n;
let seq = 0n;

export function newId(): string {
  let ms = BigInt(Date.now());
  if (ms === lastMs) {
    seq = (seq + 1n) & 0x3fffffn; // 22-bit sequence
    if (seq === 0n) {
      ms += 1n;
    }
  } else {
    seq = 0n;
  }
  lastMs = ms;
  const id = ((ms - EPOCH) << 22n) | seq;
  return id.toString();
}
