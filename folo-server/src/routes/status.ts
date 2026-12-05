import { Hono } from 'hono';
import { ok } from '../util.js';

export const statusRoutes = new Hono();

/**
 * GET /status/configs
 *
 * The Folo client validates this against `statusConfigsSchema` and reads many
 * fields directly (e.g. PAYMENT_PLAN_LIST.find(...).limit.SECURE_IMAGE_PROXY),
 * so we must return the full shape. We present the local single user as an
 * 'admin' with an all-unlimited plan: every AI feature on, no paywall.
 */
const unlimitedLimit = {
  MAX_ACTIONS: 999999,
  MAX_INBOXES: 999999,
  MAX_LISTS: 999999,
  MAX_SUBSCRIPTIONS: 999999,
  AI_MODEL_SELECTION: 'high_performance',
  PRIVATE_SUBSCRIPTION: true,
  MAX_RSSHUB_SUBSCRIPTIONS: 999999,
  SECURE_IMAGE_PROXY: true,
  INTEGRATION_SUPPORTED: true,
  PRIORITY_SUPPORT: true,
  AI_CREDIT: 999999,
  MAX_AI_TASKS: 999999,
  MAX_AI_ENTRY_SUMMARY_PER_DAY: 999999,
  MAX_AI_ENTRY_TRANSLATION_PER_DAY: 999999,
  MAX_AI_TEXT_TO_SPEECH_PER_DAY: 999999,
  AI_BRING_YOUR_OWN_KEY: true,
  BOOSTS: 'unlimited',
};

const adminPlan = {
  planID: 'local-admin',
  name: 'Local Admin',
  tier: 999,
  priceInDollars: 0,
  priceInDollarsAnnual: 0,
  role: 'admin',
  limit: unlimitedLimit,
};

statusRoutes.get('/configs', (c) => {
  return ok(c, {
    AI_CHAT_ENABLED: true,
    AI_SHORTCUTS: [],
    ANNOUNCEMENT: '',
    IMPORTING_TITLE: 'Folo',
    INVITATION_ENABLED: false,
    INVITATION_INTERVAL_DAYS: 0,
    MAX_ACTIONS: 999999,
    MAX_INBOXES: 999999,
    MAX_LISTS: 999999,
    MAX_SUBSCRIPTIONS: 999999,
    MAX_TRIAL_USER_FEED_SUBSCRIPTION: 999999,
    MAX_TRIAL_USER_LIST_SUBSCRIPTION: 999999,
    MAX_WEBHOOKS_PER_ACTION: 999999,
    PAYMENT_ENABLED: false,
    PAYMENT_PLAN_LIST: [adminPlan],
    PRODUCT_HUNT_VOTE_URL: '',
    REFERRAL_ENABLED: false,
    REFERRAL_REQUIRED_INVITATIONS: 0,
    REFERRAL_RULE_LINK: '',
  });
});
