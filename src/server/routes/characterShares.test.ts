import { describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import type { CharacterDetail } from '../../shared/schemas/character.ts';
import { characterShareOut } from '../../shared/schemas/characterShare.ts';
import { SYNC_PROTOCOL_HEADER, SYNC_PROTOCOL_VERSION } from '../../shared/syncProtocol.ts';
import { createApp } from '../app.ts';
import { getDb } from '../db/client.ts';
import { mediaAssets, users } from '../db/schema.ts';
import { attachTrustedExecution } from '../services/executionContext.ts';
import { mediaStorage } from '../services/media/storage.ts';
import { configureIntegrationTestEnvironment, integrationTestConfig } from '../testConfig.ts';
import { createTestActor } from '../testFixtures.ts';

configureIntegrationTestEnvironment();
const app = createApp(integrationTestConfig);

function api(token: string | undefined, method: string, path: string, body?: unknown) {
  return app.request(`/api/v1${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function createCharacter(token: string, name: string, campaignId?: string) {
  const response = await api(token, 'POST', '/characters', { name, campaignId });
  expect(response.status).toBe(201);
  return (await response.json()) as { id: string };
}

async function publish(token: string, sharesPath: string) {
  const response = await api(token, 'POST', sharesPath);
  expect(response.status).toBe(201);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const body: unknown = await response.json();
  const share = characterShareOut.parse(body);
  expect(body).toEqual(share);
  expect(share.revokedAt).toBeNull();
  return share;
}

async function readPublic(path: string, status: 200 | 404) {
  const response = await app.request(path);
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toMatch(/^text\/html\b/);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  expect(response.headers.get('x-robots-tag')).toContain('noindex');
  return response.text();
}

describe('public character links', () => {
  it('reads current saved data and invalidates only the revoked link', async () => {
    const owner = await createTestActor('share-owner');
    const { accessToken } = owner;
    const { id } = await createCharacter(accessToken, 'Mara the Cartographer');
    const characterPath = `/characters/${id}`;
    const sharesPath = `${characterPath}/shares`;
    const empty = await api(accessToken, 'GET', sharesPath);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual([]);

    const first = await publish(accessToken, sharesPath);
    const second = await publish(accessToken, sharesPath);
    expect(first.id).not.toBe(second.id);
    const firstPath = `/share/${first.id}`;
    const secondPath = `/share/${second.id}`;
    expect(await readPublic(firstPath, 200)).toContain('Mara the Cartographer');
    expect(
      (await api(accessToken, 'PATCH', characterPath, { name: 'Mara the Stargazer' })).status,
    ).toBe(200);
    expect(
      (
        await api(accessToken, 'POST', `${characterPath}/traits`, {
          name: 'Celestial Compass',
          kind: 'advantage',
          points: 5,
        })
      ).status,
    ).toBe(201);
    const current = await readPublic(firstPath, 200);
    expect(current).toMatch(/^<!doctype html>/i);
    expect(current).toContain('Mara the Stargazer');
    expect(current).toContain('Celestial Compass');
    expect(current).not.toContain('Mara the Cartographer');
    const plain = await readPublic(`${firstPath}?view=html`, 200);
    expect(plain).not.toMatch(/<script\b/i);
    expect(plain).toContain('Celestial Compass');
    for (const privateValue of [id, owner.userId, owner.email, first.id, second.id]) {
      expect(current).not.toContain(privateValue);
    }

    const revokedResponse = await api(accessToken, 'DELETE', `${sharesPath}/${first.id}`);
    expect(revokedResponse.status).toBe(200);
    expect(revokedResponse.headers.get('cache-control')).toBe('no-store');
    const revoked = characterShareOut.parse(await revokedResponse.json());
    expect(revoked).toEqual({ ...first, revokedAt: expect.any(String) });
    const repeated = await api(accessToken, 'DELETE', `${sharesPath}/${first.id}`);
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toEqual(revoked);

    const unavailable = await readPublic(firstPath, 404);
    expect(await readPublic(`${firstPath}?view=html`, 404)).toBe(unavailable);
    for (const token of [crypto.randomUUID(), 'invalid', '%ZZ', `${second.id}/extra`]) {
      expect(await readPublic(`/share/${token}`, 404)).toBe(unavailable);
    }
    expect(await readPublic('/share', 404)).toBe(unavailable);
    expect(await readPublic(secondPath, 200)).toContain('Mara the Stargazer');
    const list = await api(accessToken, 'GET', sharesPath);
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('no-store');
    expect(await list.json()).toEqual(expect.arrayContaining([revoked, second]));

    const history = await api(accessToken, 'GET', `${characterPath}/history`);
    expect(history.status).toBe(200);
    const sync = await api(accessToken, 'POST', '/sync/cursor', {
      cursors: [{ entityClass: 'character', sinceRevision: 0 }],
    });
    expect(sync.status).toBe(200);
    for (const content of [await history.text(), await sync.text()]) {
      expect(content).not.toContain(first.id);
      expect(content).not.toContain(second.id);
    }
  });

  it('prints what each situation would make of a number, for a character without a campaign', async () => {
    const { accessToken } = await createTestActor('share-situations');
    const { id } = await createCharacter(accessToken, 'Orin');
    const path = `/characters/${id}`;
    const when = (
      conditionLabel: string,
      target: string,
      value: number,
      conditionGroup: string,
    ) => ({
      target,
      value,
      scaling: 'flat',
      conditionGroup,
      conditionLabel,
    });
    const trait = await api(accessToken, 'POST', `${path}/traits`, {
      name: 'Sailor',
      kind: 'advantage',
      points: 1,
      customEffects: [
        when('on open water', 'dodge', 1, 'on_open_water'),
        // An older entry can store the same words under another name.
        when('mounted', 'dodge', -1, 'horse'),
      ],
    });
    expect(trait.status, await trait.clone().text()).toBe(201);
    const share = await publish(accessToken, `${path}/shares`);
    expect(await readPublic(`/share/${share.id}?view=html`, 200)).toContain(
      '<dt>Dodge before DB</dt><dd>8<span class="sr">; </span><small class="alt">7 mounted; 9 on open water</small></dd>',
    );
    const on = await api(accessToken, 'POST', `${path}/conditions/horse`);
    expect(on.status, await on.clone().text()).toBe(200);
    const { character } = (await on.json()) as { character: CharacterDetail };
    expect(character.derived.dodge).toBe(7);
    expect(character.situations).toEqual([
      {
        group: 'mounted',
        label: 'mounted',
        groups: ['mounted', 'horse'],
        active: true,
        sheet: true,
      },
      expect.objectContaining({ group: 'on_open_water', active: false }),
    ]);
    const left = await readPublic(`/share/${share.id}`, 200);
    expect(left).toContain(
      '<dt>Dodge before DB</dt><dd>7<span class="sr">; </span><small class="alt">8 on open water</small></dd>',
    );
    expect(left).toContain('<dt>Conditions</dt><dd>mounted</dd>');
    const off = await api(accessToken, 'DELETE', `${path}/conditions/mounted`);
    expect(
      ((await off.json()) as { activeConditionGroups: string[] }).activeConditionGroups,
    ).toEqual([]);
  });

  it('ends one situation of an older shared name, and shows every saved change at once', async () => {
    const { accessToken } = await createTestActor('share-older-name');
    const { id } = await createCharacter(accessToken, 'Orin');
    const path = `/characters/${id}`;
    const when = (conditionLabel: string, target: string) => ({
      target,
      value: 1,
      scaling: 'flat',
      conditionGroup: 'rage',
      conditionLabel,
    });
    const trait = await api(accessToken, 'POST', `${path}/traits`, {
      name: 'Berserk',
      kind: 'disadvantage',
      points: -5,
      customEffects: [when('angry', 'st'), when('cornered', 'dodge')],
    });
    expect(trait.status, await trait.clone().text()).toBe(201);
    const switched = async (method: string, group: string) => {
      const response = await api(accessToken, method, `${path}/conditions/${group}`);
      expect(response.status, await response.clone().text()).toBe(200);
      return (await response.json()) as {
        activeConditionGroups: string[];
        character: CharacterDetail;
      };
    };
    // As an older device stored it.
    expect(
      (await api(accessToken, 'PATCH', path, { activeConditionGroups: ['rage'] })).status,
    ).toBe(200);
    const ended = await switched('DELETE', 'angry');
    expect(ended.activeConditionGroups).toEqual(['cornered']);
    expect(ended.character.derived).toMatchObject({ effectiveSt: 10, dodge: 9 });
    expect((await switched('POST', 'angry')).activeConditionGroups).toEqual(['angry', 'cornered']);
    expect((await switched('DELETE', 'rage')).activeConditionGroups).toEqual([]);

    const share = await publish(accessToken, `${path}/shares`);
    const read = () => readPublic(`/share/${share.id}?view=html`, 200);
    expect(await read()).toContain(
      '<dt>ST</dt><dd>10<span class="sr">; </span><small class="alt">11 angry</small></dd>',
    );
    const hurt = await api(accessToken, 'PATCH', `${path}/combat`, { currentHp: 2 });
    expect(hurt.status, await hurt.clone().text()).toBe(200);
    expect(await read()).toContain('<dt>HP</dt><dd>2 / 10</dd>');
    const { trait: added } = (await trait.json()) as { trait: { id: string } };
    const removed = await api(accessToken, 'DELETE', `${path}/traits/${added.id}`);
    expect(removed.ok, await removed.clone().text()).toBe(true);
    expect(await read()).toContain('<dt>ST</dt><dd>10</dd>');
  });

  it('renders Markdown safely and lays containers out as a nested inventory table', async () => {
    const owner = await createTestActor('share-markdown');
    const token = owner.accessToken;
    const created = await api(token, 'POST', '/characters', {
      name: 'Marked Up',
      appearance:
        '**Weathered** and tall.\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) ![portrait &lt;mark&gt;literal&lt;/mark&gt;](https://tracker.example/p.png)',
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const path = `/characters/${id}`;
    const add = async (sub: string, body: Record<string, unknown>) => {
      const response = await api(token, 'POST', `${path}/${sub}`, body);
      expect(response.status).toBe(201);
      const result = (await response.json()) as { id?: string; item?: { id: string } };
      return { id: result.item?.id ?? result.id ?? '' };
    };
    await add('skills', {
      name: 'Navigation',
      attribute: 'IQ',
      difficulty: 'A',
      points: 2,
      notes: '- read the *stars*\n- keep a **log**\n\n| a | b |\n|---|---|\n| 1 | 2 |',
    });
    const pack = await add('inventory', {
      name: 'Backpack',
      worn: true,
      isContainer: true,
      weightLbs: 2,
      cost: 50,
    });
    const pouch = await add('inventory', {
      name: 'Pouch',
      isContainer: true,
      parentId: pack.id,
      weightLbs: 0.5,
      cost: 5,
      notes: 'Waxed **leather**.',
    });
    await add('inventory', {
      name: 'Rations',
      parentId: pouch.id,
      quantity: 7,
      weightLbs: 0.5,
      cost: 2,
    });
    await add('inventory', { name: 'Dagger', equipped: true, weightLbs: 1, cost: 30 });
    await add('inventory', { name: 'Tent', worn: false, externalLocation: 'Cellar', weightLbs: 5 });
    const share = await publish(token, `${path}/shares`);

    for (const suffix of ['', '?view=html']) {
      const page = await readPublic(`/share/${share.id}${suffix}`, 200);
      expect(page).toContain('<strong>Weathered</strong>');
      expect(page).toContain('<em>stars</em>');
      expect(page).toMatch(/<ul>\s*<li>read the <em>stars<\/em><\/li>/);
      expect(page).toContain('<div class="prose-table"><table>');
      expect(page).toContain('Waxed <strong>leather</strong>.');
      // Raw HTML stays inert text; unsafe links and remote images never reach the page.
      expect(page).not.toMatch(/<script>alert/i);
      expect(page).toContain('alert(1)');
      expect(page).not.toMatch(/href="javascript:/i);
      expect(page).not.toContain('tracker.example');
      expect(page).not.toMatch(/<img[^>]*tracker/i);
      expect(page).toContain('<a>bad</a> portrait ');
      expect(page).toContain('literal');
      expect(page).not.toContain('<mark>literal</mark>');
      expect(page).not.toMatch(/<details\b|<summary\b/i);

      expect(page).toContain('<caption>On person');
      expect(page).toContain('Stashed — Cellar');
      const order = ['Backpack', 'Pouch', 'Rations', 'Dagger'].map((name) =>
        page.indexOf(`<span class="item-name">${name}</span>`),
      );
      expect(order.every((position) => position > 0)).toBe(true);
      // Containers precede their contents; Dagger sorts after the Backpack tree.
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(page).toContain('<span class="count">2 items</span>');
      expect(page).toContain('<span class="count">1 item</span>');
      expect(page).toContain('<span class="inside">in Pouch</span>');
      expect(page).toContain('<h3>Equipped (1)</h3>');
      expect(page).toMatch(/<span class="item-name">Dagger<\/span><span class="pill">✓ Equipped</);
      expect(page).toMatch(/<th scope="row" id="inv0-\d+" style="--depth:2">/);
    }
    const plain = await readPublic(`/share/${share.id}?view=html`, 200);
    expect(plain).not.toMatch(/<script\b/i);
    // Nothing in the saveable view can be pressed or typed into.
    expect(plain).not.toMatch(/<(button|input|select)\b/i);
    const browser = await readPublic(`/share/${share.id}`, 200);
    expect(browser).toMatch(/<script>/);
    expect(browser).toContain('aria-label="Filter inventory"');
  });

  it('requires an interactive owner and leaves the campaign share gate unchanged', async () => {
    const owner = await createTestActor('share-player');
    const gm = await createTestActor('share-gm');
    const teammate = await createTestActor('share-teammate');
    const campaign = await api(gm.accessToken, 'POST', '/campaigns', {
      name: 'Private sheets',
      shareCharacterSheets: false,
      allowGmCharacterEditing: true,
    });
    expect(campaign.status).toBe(201);
    const { id: campaignId } = (await campaign.json()) as { id: string };
    for (const member of [owner, teammate]) {
      expect(
        (
          await api(gm.accessToken, 'POST', `/campaigns/${campaignId}/members`, {
            email: member.email,
          })
        ).status,
      ).toBe(200);
    }
    const { id } = await createCharacter(owner.accessToken, 'Owned Sheet', campaignId);
    const sharesPath = `/characters/${id}/shares`;
    const share = await publish(owner.accessToken, sharesPath);
    const keyResponse = await api(owner.accessToken, 'POST', '/auth/api-keys', {
      name: 'Share test',
    });
    expect(keyResponse.status).toBe(201);
    const { plaintextKey } = (await keyResponse.json()) as { plaintextKey: string };
    const management = [
      ['GET', sharesPath],
      ['POST', sharesPath],
      ['DELETE', `${sharesPath}/${share.id}`],
    ] as const;
    for (const [method, path] of management) {
      expect((await api(undefined, method, path)).status).toBe(401);
      expect((await api(plaintextKey, method, path)).status).toBe(401);
      expect((await api(gm.accessToken, method, path)).status).toBe(404);

      const request = new Request(`https://gpc.internal/api/v1${path}`, { method });
      attachTrustedExecution(request, {
        user: {
          id: owner.userId,
          email: owner.email,
          displayName: 'Agent owner',
          suspendedAt: null,
          authMethod: 'oauth',
          authVersion: 0,
          authenticatedAt: null,
        },
        oauthClientDbId: crypto.randomUUID(),
        oauthClientId: 'share-test',
        oauthGrantId: crypto.randomUUID(),
        scopes: ['gpc:read', 'gpc:write', 'gpc:manage'],
      });
      expect((await app.fetch(request)).status).toBe(401);
    }

    const other = await createCharacter(owner.accessToken, 'Different Sheet');
    expect(
      (await api(owner.accessToken, 'DELETE', `/characters/${other.id}/shares/${share.id}`)).status,
    ).toBe(404);
    const memberView = await api(teammate.accessToken, 'GET', `/characters/${id}`);
    expect(memberView.status).toBe(200);
    expect(await memberView.json()).toMatchObject({ view: 'minimal' });
    expect(await readPublic(`/share/${share.id}`, 200)).toContain('Owned Sheet');
    const list = await api(owner.accessToken, 'GET', sharesPath);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual([share]);
  });

  it('uses the current attached portrait and pauses publication during owner suspension', async () => {
    const owner = await createTestActor('share-portrait');
    const { id } = await createCharacter(owner.accessToken, 'Portrait Sheet');
    const path = `/characters/${id}`;
    const share = await publish(owner.accessToken, `${path}/shares`);
    const publicPath = `/share/${share.id}`;
    const portraitToken = randomBytes(32).toString('hex');
    const portraitUrl = `/media/${portraitToken}/thumb.webp`;
    const objectPrefix = `fixture/${portraitToken}`;
    const thumb = await sharp({
      create: { width: 2, height: 2, channels: 3, background: '#ad7f32' },
    })
      .webp()
      .toBuffer();
    await mediaStorage().put(`${objectPrefix}/thumb.webp`, thumb);
    const [portrait] = await getDb()
      .insert(mediaAssets)
      .values({
        uploaderId: owner.userId,
        clientUploadId: crypto.randomUUID(),
        targetType: 'character',
        targetId: id,
        inputBytes: 100,
        sha256: randomBytes(32).toString('hex'),
        token: portraitToken,
        state: 'ready',
        objectPrefix,
        thumbBytes: thumb.length,
      })
      .returning({ id: mediaAssets.id });
    if (!portrait) throw new Error('Missing portrait fixture');
    expect(await readPublic(publicPath, 200)).not.toContain(portraitUrl);
    const attached = await api(owner.accessToken, 'PATCH', path, { portraitAssetId: portrait.id });
    expect(attached.status).toBe(200);
    const page = await readPublic(publicPath, 200);
    expect(page).toContain(portraitUrl);
    expect(page).not.toContain(portrait.id);
    const portable = await readPublic(`${publicPath}?view=html`, 200);
    expect(portable).toContain(`data:image/webp;base64,${thumb.toString('base64')}`);
    expect(portable).not.toContain(portraitUrl);

    await getDb().update(users).set({ suspendedAt: sql`now()` }).where(eq(users.id, owner.userId));
    expect(await readPublic(publicPath, 404)).toBe(await readPublic('/share/invalid', 404));
    expect((await api(owner.accessToken, 'GET', `${path}/shares`)).status).toBe(403);
    await getDb().update(users).set({ suspendedAt: null }).where(eq(users.id, owner.userId));
    expect(await readPublic(publicPath, 200)).toContain(portraitUrl);
    expect((await api(owner.accessToken, 'PATCH', path, { portraitAssetId: null })).status).toBe(
      200,
    );
    expect(await readPublic(publicPath, 200)).not.toContain(portraitUrl);
  });

  it.each(['REST', 'sync'] as const)(
    'revokes all links on %s deletion, even after restore',
    async (method) => {
      const owner = await createTestActor(`share-bin-${method}`);
      const { id } = await createCharacter(owner.accessToken, 'Binned Sheet');
      const characterPath = `/characters/${id}`;
      const sharesPath = `${characterPath}/shares`;
      const first = await publish(owner.accessToken, sharesPath);
      const second = await publish(owner.accessToken, sharesPath);
      if (method === 'REST') {
        expect((await api(owner.accessToken, 'DELETE', characterPath)).status).toBe(204);
      } else {
        const sync = await api(owner.accessToken, 'POST', '/sync/operations', {
          operations: [
            {
              clientOpId: crypto.randomUUID(),
              entityClass: 'character',
              entityId: id,
              command: 'delete',
              validationVersion: 1,
              createdAt: new Date().toISOString(),
            },
          ],
        });
        expect(sync.status).toBe(200);
        expect(await sync.json()).toMatchObject({ outcomes: [{ status: 'applied' }] });
      }
      expect((await api(owner.accessToken, 'GET', sharesPath)).status).toBe(404);
      expect((await api(owner.accessToken, 'POST', sharesPath)).status).toBe(404);
      expect((await api(owner.accessToken, 'DELETE', `${sharesPath}/${first.id}`)).status).toBe(
        404,
      );
      const unavailable = await readPublic(`/share/${first.id}`, 404);
      expect(await readPublic(`/share/${second.id}`, 404)).toBe(unavailable);
      expect((await api(owner.accessToken, 'POST', `${characterPath}/restore`)).status).toBe(204);
      expect(await readPublic(`/share/${first.id}`, 404)).toBe(unavailable);
      expect(await readPublic(`/share/${second.id}`, 404)).toBe(unavailable);

      const list = await api(owner.accessToken, 'GET', sharesPath);
      expect(list.status).toBe(200);
      expect(await list.json()).toEqual(
        expect.arrayContaining([
          { ...first, revokedAt: expect.any(String) },
          { ...second, revokedAt: expect.any(String) },
        ]),
      );
      const newLink = await publish(owner.accessToken, sharesPath);
      expect(await readPublic(`/share/${newLink.id}`, 200)).toContain('Binned Sheet');
    },
  );
});
