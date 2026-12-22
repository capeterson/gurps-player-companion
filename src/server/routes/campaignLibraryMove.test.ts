/** Entries keep pointing at a definition whose type, key or book changes. Needs the test database. */
import { afterAll, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { fixedCalculation } from '../../shared/domain/calculation.ts';
import type { CalculationDefinitionV1 } from '../../shared/schemas/calculation.ts';
import { SYNC_PROTOCOL_HEADER, SYNC_PROTOCOL_VERSION } from '../../shared/syncProtocol.ts';
import { createApp } from '../app.ts';
import { closeDb } from '../db/client.ts';
import { configureIntegrationTestEnvironment, integrationTestConfig } from '../testConfig.ts';
import { createTestActor } from '../testFixtures.ts';

configureIntegrationTestEnvironment();
const app = createApp(integrationTestConfig);
afterAll(() => closeDb());

type Entry = Record<string, unknown> & { id: string; revision: number };

/** A trait, a modifier that applies only to it and an item priced from it, all citing book A. */
async function library() {
  const { accessToken } = await createTestActor('library-move');
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await app.request(`/api/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION),
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as Entry };
  };
  const campaign = (await send('POST', '/campaigns', { name: `Move ${randomUUID()}` })).body.id;
  const base = `/campaigns/${campaign}/library`;
  const add = async (section: string, body: unknown) => {
    const created = await send('POST', `${base}/${section}`, body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body;
  };
  const from = (await add('sources', { name: 'Old Book', abbreviation: 'OLD' })).id;
  const to = (await add('sources', { name: 'New Book', abbreviation: 'NEW' })).id;
  const trait = await add('traits', {
    kind: 'advantage',
    name: 'Storm Gift',
    basePoints: 15,
    sourceId: from,
  });
  const reference = {
    section: 'traits' as const,
    key: 'storm gift',
    sourceId: from,
    kind: 'advantage',
  };
  const modifier = await add('modifiers', {
    name: 'Only at Sea',
    category: 'limitation',
    applicability: { traits: [reference] },
    calculation: fixedCalculation({ modifier: { value: -20, unit: 'percentage' } }),
  });
  const fixed = fixedCalculation({
    cost: { value: 15, unit: 'currency' },
    weightLbs: { value: 1, unit: 'pounds' },
  });
  const costNode = fixed.outputs.find((output) => output.key === 'cost')?.node ?? '';
  const calculation: CalculationDefinitionV1 = {
    ...fixed,
    nodes: [
      { id: costNode, op: 'call', reference, output: 'points', arguments: {} },
      ...fixed.nodes.filter((node) => node.id !== costNode),
    ],
  };
  const item = await add('items', { name: 'Storm Charm', calculation });
  const read = async (section: string, id: string) =>
    ((await send('GET', `${base}?section=${section}`)).body as unknown as Record<string, Entry[]>)[
      section
    ]?.find((entry) => entry.id === id) as Entry;
  const expectFollowed = async (sourceId: string, key = 'storm gift') => {
    const changedModifier = await read('modifiers', modifier.id);
    const changedItem = await read('items', item.id);
    expect(changedModifier.applicability).toMatchObject({ traits: [{ key, sourceId }] });
    expect((changedItem.calculation as CalculationDefinitionV1).nodes[0]).toMatchObject({
      reference: { key, sourceId },
    });
    return { modifier: changedModifier, item: changedItem };
  };
  return { send, base, campaign, add, from, to, trait, modifier, item, read, expectFollowed };
}

describe('changing what identifies a library entry', () => {
  it('REST: references follow in one history batch, with new revisions', async () => {
    const at = await library();
    const moved = await at.send('PATCH', `${at.base}/traits/${at.trait.id}`, { sourceId: at.to });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const after = await at.expectFollowed(at.to);
    expect(after.modifier.revision).toBeGreaterThan(at.modifier.revision);
    expect(after.item.revision).toBeGreaterThan(at.item.revision);

    const history = (await at.send('GET', `/campaigns/${at.campaign}/history?limit=100`))
      .body as unknown as { entityClass: string; op: string; batchId: string | null }[];
    const updates = history.filter(
      (event) => event.op === 'update' && event.entityClass.startsWith('campaign_library_'),
    );
    expect(updates.map((event) => event.entityClass).sort()).toEqual([
      'campaign_library_item',
      'campaign_library_modifier',
      'campaign_library_trait',
    ]);
    expect(new Set(updates.map((event) => event.batchId)).size).toBe(1);
    expect(updates[0]?.batchId).toBeTruthy();
  });

  it('sync: the same patch follows the same references', async () => {
    const at = await library();
    const result = await at.send('POST', '/sync/operations', {
      operations: [
        {
          clientOpId: randomUUID(),
          entityClass: 'campaign_library_trait',
          entityId: at.trait.id,
          parentId: at.campaign,
          command: 'patch',
          attemptedValue: { sourceId: at.to, key: 'tempest gift' },
          baseRevision: at.trait.revision,
          validationVersion: 1,
          createdAt: new Date().toISOString(),
        },
      ],
    });
    expect(result.body).toMatchObject({ outcomes: [{ status: 'applied' }] });
    await at.expectFollowed(at.to, 'tempest gift');
  });

  it('refuses a move onto another entry, names it and changes nothing', async () => {
    const at = await library();
    await at.add('traits', { kind: 'advantage', name: 'Storm Gift', sourceId: at.to });
    const moved = await at.send('PATCH', `${at.base}/traits/${at.trait.id}`, { sourceId: at.to });
    expect(moved.status).toBe(409);
    expect(moved.body.error).toBe('Storm Gift from New Book is already in this library');
    await at.expectFollowed(at.from);
    expect((await at.read('traits', at.trait.id)).sourceId).toBe(at.from);
  });
});
