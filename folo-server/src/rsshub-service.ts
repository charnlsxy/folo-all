import { config } from './config.js';
import { db, DEFAULT_USER_ID } from './db.js';

export interface ActiveRssHub {
  baseUrl: string;
  accessKey: string;
}

/**
 * Resolve the RSSHub instance a `rsshub://` feed should be fetched through.
 *
 * The Folo client model: each user "uses" one instance as a fallback (tracked in
 * `rsshub_usage`). We honour that selection here and fall back to the
 * `RSSHUB_BASE_URL` env config when nothing is chosen.
 */
export function resolveActiveRssHub(): ActiveRssHub {
  const usage = db
    .prepare('SELECT rsshub_id FROM rsshub_usage WHERE user_id = ? LIMIT 1')
    .get(DEFAULT_USER_ID) as { rsshub_id: string } | undefined;

  if (usage?.rsshub_id) {
    const inst = db
      .prepare('SELECT base_url, access_key FROM rsshub WHERE id = ?')
      .get(usage.rsshub_id) as { base_url: string; access_key: string | null } | undefined;
    if (inst?.base_url) {
      return { baseUrl: String(inst.base_url), accessKey: inst.access_key ? String(inst.access_key) : '' };
    }
  }

  return { baseUrl: config.rsshub.baseUrl, accessKey: config.rsshub.accessKey };
}
