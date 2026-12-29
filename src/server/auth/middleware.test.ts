import { describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { getDb } from '../db/client.ts';
import { apiKeys, users } from '../db/schema.ts';
import { attachTrustedExecution } from '../services/executionContext.ts';
import { configureIntegrationTestEnvironment } from '../testConfig.ts';
import { generatePlaintextKey, hashApiKey } from './apiKey.ts';
import { signAccessToken, signGuestToken } from './jwt.ts';
import {
  type AuthVariables,
  requireActiveJwt,
  requireActiveUser,
  requireUser,
} from './middleware.ts';

configureIntegrationTestEnvironment();
const app = new Hono<{ Variables: AuthVariables }>();
app.use('/user', requireUser);
app.use('/active', requireActiveUser);
app.use('/jwt', requireActiveJwt);
app.get('*', (c) => c.json({ method: c.var.user.authMethod }));

async function check(request: Request, status: number, result: string) {
  const response = await app.request(request);
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual(status === 200 ? { method: result } : { error: result });
}

function bearer(path: string, token: string) {
  return new Request(`http://localhost/${path}`, { headers: { authorization: `Bearer ${token}` } });
}

describe('authentication policies', () => {
  it('distinguishes missing credentials from an invalid bearer token', async () => {
    await check(new Request('http://localhost/user'), 401, 'unauthorized');
    await check(bearer('active', 'invalid'), 401, 'invalid_token');
  });

  it('uses the trusted actor instead of the header and never accepts delegation as JWT', async () => {
    function delegated(path: string, suspendedAt: Date | null) {
      const request = bearer(path, 'invalid');
      attachTrustedExecution(request, {
        user: {
          id: crypto.randomUUID(),
          displayName: 'Actor',
          email: 'actor@example.com',
          authMethod: 'oauth',
          authVersion: 0,
          authenticatedAt: null,
          suspendedAt,
        },
        oauthClientDbId: crypto.randomUUID(),
        oauthClientId: 'client',
        oauthGrantId: crypto.randomUUID(),
        scopes: [],
      });
      return request;
    }
    await check(delegated('active', null), 200, 'oauth');
    await check(delegated('user', new Date()), 200, 'oauth');
    await check(delegated('active', new Date()), 403, 'suspended');
    await check(delegated('jwt', new Date()), 401, 'unauthorized');
  });

  it('checks credential type before suspension on JWT-only routes', async () => {
    const db = getDb();
    const id = crypto.randomUUID();
    await db.insert(users).values({
      id,
      email: `middleware-${id}@example.com`,
      displayName: 'Middleware test',
      passwordHash: 'unused',
    });
    try {
      const { token } = await signAccessToken(id);
      const key = generatePlaintextKey();
      await db.insert(apiKeys).values({
        userId: id,
        name: 'Middleware test',
        keyHash: hashApiKey(key),
        lastUsedAt: new Date(),
      });
      await check(bearer('jwt', token), 200, 'jwt');
      await check(bearer('active', key), 200, 'api_key');
      await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, id));
      await check(bearer('user', token), 200, 'jwt');
      await check(bearer('active', key), 403, 'suspended');
      await check(bearer('jwt', key), 401, 'unauthorized');
      await check(bearer('jwt', token), 403, 'suspended');
    } finally {
      await db.delete(users).where(eq(users.id, id));
    }
  });

  it('admits preview guests to active-user but not JWT-only routes', async () => {
    const db = getDb();
    const id = crypto.randomUUID();
    await db.insert(users).values({
      id,
      email: `guest-${id}@example.com`,
      displayName: 'Guest',
      passwordHash: 'unused',
      systemRole: 'preview_guest',
    });
    try {
      const { token } = await signGuestToken(id, 0);
      await check(bearer('active', token), 200, 'guest');
      await check(bearer('jwt', token), 401, 'unauthorized');
    } finally {
      await db.delete(users).where(eq(users.id, id));
    }
  });
});
