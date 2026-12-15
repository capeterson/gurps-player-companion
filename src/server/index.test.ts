import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import { createApp } from './app.ts';
import { resetConfigCache } from './config.ts';
import { getDb } from './db/client.ts';
import { users } from './db/schema.ts';
import { startServer } from './index.ts';
import { configureIntegrationTestEnvironment, integrationTestConfig } from './testConfig.ts';

configureIntegrationTestEnvironment();

describe('Bun public auth transport', () => {
  let server: ReturnType<typeof startServer>;
  const userIds: string[] = [];

  beforeEach(async () => {
    configureIntegrationTestEnvironment();
    process.env.AUTH_RATE_LIMIT_LOGIN_MAX = '2';
    process.env.AUTH_RATE_LIMIT_REGISTER_MAX = '2';
    process.env.AUTH_RATE_LIMIT_RESET_MAX = '2';
    process.env.AUTH_RATE_LIMIT_CHALLENGE_MAX = '2';
    resetConfigCache();
    await getDb().execute(sql`delete from auth_rate_limits`);
    server = startServer(integrationTestConfig);
  });

  afterEach(async () => {
    server.stop(true);
    for (const id of userIds.splice(0)) await getDb().delete(users).where(eq(users.id, id));
    await getDb().execute(sql`delete from auth_rate_limits`);
    configureIntegrationTestEnvironment();
  });

  function post(path: string, body: unknown, spoof = '203.0.113.1') {
    return fetch(new URL(`/api/v1/auth/${path}`, server.url), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-gpc-client-ip': spoof,
        'x-forwarded-for': spoof,
      },
      body: JSON.stringify(body),
    });
  }

  it('limits password login by the real peer and keeps 401/429 responses JSON', async () => {
    for (let i = 0; i < 3; i++) {
      const response = await post(
        'login',
        {
          email: `missing-${i}@example.com`,
          password: 'wrong-password',
        },
        `203.0.113.${i + 1}`,
      );
      expect(response.status).toBe(i < 2 ? 401 : 429);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(await response.json()).toHaveProperty('error');
      if (i === 2) expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    }
  });

  it('counts failed logins across trusted source IPs while successful logins stay available', async () => {
    process.env.TRUST_PROXY = 'true';
    resetConfigCache();
    const email = `login-limit-${crypto.randomUUID()}@example.com`;
    const registration = await post(
      'register',
      {
        email,
        password: 'correct-password',
        displayName: 'Test',
      },
      '192.0.2.10',
    );
    expect(registration.status).toBe(201);
    await registration.body?.cancel();
    const rows = await getDb().select({ id: users.id }).from(users).where(eq(users.email, email));
    userIds.push(...rows.map((row) => row.id));

    const login = (password: string, ip: string) => post('login', { email, password }, ip);
    expect((await login('correct-password', '192.0.2.11')).status).toBe(200);
    expect((await login('correct-password', '192.0.2.12')).status).toBe(200);
    expect((await login('wrong-password', '192.0.2.13')).status).toBe(401);
    expect((await login('wrong-password', '192.0.2.14')).status).toBe(401);
    const blocked = await login('wrong-password', '192.0.2.15');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await login('correct-password', '192.0.2.16')).status).toBe(200);

    const counters = await getDb().execute(
      sql`select key, attempts from auth_rate_limits where scope = 'login'`,
    );
    expect(counters.rows).toHaveLength(7); // six sources and one failed-account bucket
    expect(counters.rows.filter((row) => Number(row.attempts) === 3)).toHaveLength(1);
  });

  it('registers the same address from another trusted source without an account throttle', async () => {
    process.env.TRUST_PROXY = 'true';
    resetConfigCache();
    const email = `register-limit-${crypto.randomUUID()}@example.com`;
    const body = { email, password: 'test-password', displayName: 'Test' };
    const first = await post('register', body, '192.0.2.20');
    expect(first.status).toBe(201);
    await first.body?.cancel();
    const rows = await getDb().select({ id: users.id }).from(users).where(eq(users.email, email));
    userIds.push(...rows.map((row) => row.id));
    const duplicate = await post('register', body, '192.0.2.21');
    expect(duplicate.status).toBe(409);
    await duplicate.body?.cancel();
    const counters = await getDb().execute(
      sql`select key from auth_rate_limits where scope = 'register'`,
    );
    expect(counters.rows).toHaveLength(2);
  });

  it('limits accountless passkey options even when client IP headers change', async () => {
    for (let i = 0; i < 3; i++) {
      const response = await post('passkeys/login/options', {}, `203.0.113.${i + 1}`);
      expect(response.status).toBe(i < 2 ? 200 : 429);
      await response.body?.cancel();
    }
  });

  it('shares the passkey source budget with assertion verification', async () => {
    for (let i = 0; i < 2; i++) {
      const response = await post('passkeys/login/options', {});
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    const response = await post('passkeys/login', {
      id: 'invalid',
      rawId: 'invalid',
      type: 'public-key',
      response: { clientDataJSON: 'invalid', authenticatorData: 'invalid', signature: 'invalid' },
    });
    expect(response.status).toBe(429);
    await response.body?.cancel();
  });

  it('limits password recovery and reset before token work', async () => {
    for (let i = 0; i < 2; i++) {
      const response = await post('forgot-password', { email: `reset-${i}@example.com` });
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    const response = await post('reset-password', {
      token: 'invalid',
      newPassword: 'new-password',
    });
    expect(response.status).toBe(429);
    await response.body?.cancel();
  });

  it('limits registration before inserting a user and preserves authenticated sync upgrades', async () => {
    let accessToken = '';
    for (let i = 0; i < 3; i++) {
      const email = `transport-${crypto.randomUUID()}@example.com`;
      const response = await post('register', {
        email,
        password: 'test-password',
        displayName: 'Test',
      });
      const rows = await getDb().select({ id: users.id }).from(users).where(eq(users.email, email));
      userIds.push(...rows.map((row) => row.id));
      expect(response.status).toBe(i < 2 ? 201 : 429);
      expect(rows).toHaveLength(i < 2 ? 1 : 0);
      const body = (await response.json()) as { accessToken?: string };
      if (body.accessToken) accessToken = body.accessToken;
    }

    const url = new URL('/api/v1/sync/ws', server.url);
    url.searchParams.set('token', accessToken);
    const plainGet = await fetch(url);
    expect(plainGet.status).toBe(400);
    expect(await plainGet.json()).toEqual({ error: 'WebSocket upgrade failed' });

    // Keep Hono's actual Bun adapter; drop the client exactly when the
    // authenticated request reaches server.upgrade, without a timing race.
    const controller = new AbortController();
    const abandoned = await createApp(integrationTestConfig).request(
      url.href,
      { headers: { Upgrade: 'websocket' }, signal: controller.signal },
      {
        upgrade() {
          controller.abort();
          return false;
        },
      },
    );
    expect(controller.signal.aborted).toBe(true);
    expect(abandoned.status).toBe(400);
    expect(await abandoned.json()).toEqual({ error: 'WebSocket upgrade failed' });

    url.protocol = 'ws:';
    const ws = new WebSocket(url);
    try {
      const messages = await new Promise<string[]>((resolve, reject) => {
        const received: string[] = [];
        const timeout = setTimeout(() => reject(new Error('WebSocket handshake timed out')), 2000);
        ws.onmessage = (event) => {
          received.push(String(event.data));
          if (received.length === 1) ws.send('ping');
          else {
            clearTimeout(timeout);
            resolve(received);
          }
        };
        ws.onerror = () => {
          clearTimeout(timeout);
          reject(new Error('WebSocket upgrade failed'));
        };
      });
      expect(JSON.parse(messages[0] ?? '')).toHaveProperty('kind', 'hello');
      expect(messages[1]).toBe('pong');
    } finally {
      ws.close();
    }
  });
});
