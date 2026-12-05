import { Hono } from 'hono';
import { db, DEFAULT_USER_ID } from '../db.js';
import { okPlain, fail } from '../util.js';

export const authRoutes = new Hono();

interface UserRow {
  id: string;
  name: string;
  email: string;
  handle: string;
  image: string | null;
  bio: string | null;
  website: string | null;
  role: string;
  created_at: string;
}

function publicUser(u: UserRow) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    handle: u.handle,
    image: u.image ?? '',
    bio: u.bio ?? '',
    website: u.website ?? '',
    createdAt: u.created_at,
    twoFactorEnabled: false,
    isAnonymous: false,
    suspended: false,
    deleted: false,
    inactive: false,
    role: u.role,
  };
}

// GET /better-auth/get-session -> PlainSuccessResponse
authRoutes.get('/get-session', (c) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(DEFAULT_USER_ID) as UserRow | undefined;
  if (!user) {
    return fail(c, 'no user', 1008, 401);
  }
  const session = {
    expiresAt: '2099-01-01T00:00:00.000Z',
    createdAt: user.created_at,
    updatedAt: user.created_at,
    userId: user.id,
    id: 'local-session',
  };
  return okPlain(c, {
    session,
    user: publicUser(user),
    role: user.role,
    feedSubscriptionLimit: null,
    rsshubSubscriptionLimit: null,
  });
});

// Better Auth sign-in / sign-up (single local user; any password works).
authRoutes.post('/sign-in/email', (c) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(DEFAULT_USER_ID) as UserRow;
  return c.json({
    redirect: false,
    token: 'folo-local-session',
    user: publicUser(user),
  });
});

authRoutes.post('/sign-up/email', (c) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(DEFAULT_USER_ID) as UserRow;
  return c.json({
    redirect: false,
    token: 'folo-local-session',
    user: publicUser(user),
  });
});

authRoutes.post('/sign-out', (c) => okPlain(c));
