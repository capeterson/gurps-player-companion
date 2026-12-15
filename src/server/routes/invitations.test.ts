/**
 * Invitation handle resolution: exact email wins, a unique display name
 * resolves case-insensitively, an ambiguous display name is refused.
 *
 * Requires a running Postgres test DB configured by ../testConfig.ts.
 */

import { describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { SYNC_PROTOCOL_HEADER, SYNC_PROTOCOL_VERSION } from '../../shared/syncProtocol.ts';
import { createApp } from '../app.ts';
import { getDb } from '../db/client.ts';
import { users } from '../db/schema.ts';
import { configureIntegrationTestEnvironment, integrationTestConfig } from '../testConfig.ts';
import { createTestActor } from '../testFixtures.ts';

configureIntegrationTestEnvironment();
const app = createApp(integrationTestConfig);

const call = (token: string, method: string, path: string, body?: unknown) =>
  app.request(`/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION),
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const rename = (userId: string, displayName: string) =>
  getDb().update(users).set({ displayName }).where(eq(users.id, userId));

async function newCampaign(token: string) {
  const res = await call(token, 'POST', '/campaigns', { name: `Invite ${crypto.randomUUID()}` });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

describe('invitation handle resolution', () => {
  it('refuses an ambiguous display name case-insensitively without leaking candidates', async () => {
    const owner = await createTestActor('inv-amb-owner');
    const a = await createTestActor('inv-amb-a');
    const b = await createTestActor('inv-amb-b');
    const shared = `Shared ${crypto.randomUUID()}`;
    await rename(a.userId, shared);
    await rename(b.userId, shared.toUpperCase());
    const campaignId = await newCampaign(owner.accessToken);

    const res = await call(owner.accessToken, 'POST', `/campaigns/${campaignId}/invitations`, {
      handle: shared.toLowerCase(),
    });
    expect(res.status).toBe(409);
    const text = await res.text();
    expect(text).toContain('enter the invitee’s email address');
    expect(text).not.toContain(a.email);
    expect(text).not.toContain(b.email);
    expect(text).not.toContain(a.userId);
    expect(text).not.toContain(b.userId);
  });

  it('still resolves an ambiguous name by exact email, and a unique name by display name', async () => {
    const owner = await createTestActor('inv-ok-owner');
    const a = await createTestActor('inv-ok-a');
    const b = await createTestActor('inv-ok-b');
    const solo = await createTestActor('inv-ok-solo');
    const shared = `Twin ${crypto.randomUUID()}`;
    await rename(a.userId, shared);
    await rename(b.userId, shared);
    const soloName = `Solo ${crypto.randomUUID()}`;
    await rename(solo.userId, soloName);
    const campaignId = await newCampaign(owner.accessToken);
    const path = `/campaigns/${campaignId}/invitations`;

    const byEmail = await call(owner.accessToken, 'POST', path, {
      handle: a.email.toUpperCase(),
    });
    expect(byEmail.status).toBe(201);
    expect(((await byEmail.json()) as { inviteeId: string }).inviteeId).toBe(a.userId);

    const byName = await call(owner.accessToken, 'POST', path, {
      handle: soloName.toUpperCase(),
    });
    expect(byName.status).toBe(201);
    expect(((await byName.json()) as { inviteeId: string }).inviteeId).toBe(solo.userId);
  });

  it('prefers an exact email over another account whose display name equals it', async () => {
    const owner = await createTestActor('inv-pri-owner');
    const target = await createTestActor('inv-pri-target');
    const decoy = await createTestActor('inv-pri-decoy');
    await rename(decoy.userId, target.email);
    const campaignId = await newCampaign(owner.accessToken);

    const res = await call(owner.accessToken, 'POST', `/campaigns/${campaignId}/invitations`, {
      handle: target.email,
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { inviteeId: string }).inviteeId).toBe(target.userId);
  });
});
