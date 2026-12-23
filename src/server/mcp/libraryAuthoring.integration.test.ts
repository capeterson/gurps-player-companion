/**
 * An agent importing library content through the official MCP client: it finds
 * the skill, follows it, corrects a located mistake and writes a batch. Needs
 * the test database.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import type { LibraryTextEntryResult } from '../../shared/schemas/libraryEntryText.ts';
import type { OAuthScope } from '../../shared/schemas/oauth.ts';
import { createApp } from '../app.ts';
import { closeDb, getDb } from '../db/client.ts';
import { oauthClients, oauthGrants } from '../db/schema.ts';
import type { OAuthPrincipal } from '../oauth/service.ts';
import { configureIntegrationTestEnvironment, integrationTestConfig } from '../testConfig.ts';
import { createTestActor } from '../testFixtures.ts';
import { executeOperation } from './executor.ts';
import { createMcpHandler } from './transport.ts';

configureIntegrationTestEnvironment();
const SKILL = 'skill://gpc-library-authoring/SKILL.md';
const resource = 'http://localhost:3001/mcp';
const config = { ...integrationTestConfig, appHostname: 'localhost', port: 3001 };
const app = createApp(config);
let principal: OAuthPrincipal;
const handle = createMcpHandler(
  config,
  app,
  app.getOpenAPIDocument({ openapi: '3.0.0', info: { title: 'Sunbolt API', version: '0.1.0' } }),
  { resolvePrincipal: async () => principal, execute: executeOperation },
);

type Call = { status: number; body: Record<string, unknown> };
type Report = { written?: boolean; error?: string; entries: LibraryTextEntryResult[] };
const open: Client[] = [];

/** `auto` speaks the newest revision both sides know; `legacy` opens with `initialize`. */
async function connect(mode: 'auto' | 'legacy') {
  const client = new Client(
    { name: 'library-import', version: '1.0.0' },
    { versionNegotiation: { mode } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { authorization: 'Bearer gpco_library_import' } },
      fetch: (url, init) => handle(new Request(url, init)),
    }),
  );
  open.push(client);
  return {
    client,
    skills: new SkillsClient(client),
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      return { ...(result.structuredContent as Call), isError: result.isError === true };
    },
  };
}
const as = (scopes: OAuthScope[], experimentalMcpUi = false) => {
  principal = { ...principal, scopes, experimentalMcpUi };
};

beforeAll(async () => {
  const actor = await createTestActor('library-import');
  const [client] = await getDb()
    .insert(oauthClients)
    .values({
      clientId: `library-import-${randomUUID()}`,
      name: 'Library import',
      redirectUris: ['http://127.0.0.1:49152/callback'],
      allowedScopes: ['gpc:read', 'gpc:write', 'gpc:manage'],
    })
    .returning();
  if (!client) throw new Error('client insert failed');
  const [grant] = await getDb()
    .insert(oauthGrants)
    .values({
      userId: actor.userId,
      clientId: client.id,
      scopes: ['gpc:read', 'gpc:write'],
      resource,
      authVersion: 1,
    })
    .returning();
  if (!grant) throw new Error('grant insert failed');
  principal = {
    user: {
      id: actor.userId,
      email: actor.email,
      displayName: 'Importer',
      suspendedAt: null,
      authMethod: 'oauth',
      authVersion: 1,
      authenticatedAt: null,
    },
    grantId: grant.id,
    clientDbId: client.id,
    clientId: client.clientId,
    scopes: ['gpc:read', 'gpc:write'],
    expiresAt: new Date(Date.now() + 600_000),
    resource,
    experimentalMcpUi: false,
  };
});
afterAll(async () => {
  for (const client of open) await client.close();
  closeDb();
});

/** Fenced entries of the skill's reference files: ```entry skills or ```refused skills. */
function skillExamples() {
  const folder = 'skills/gpc-library-authoring/references';
  return readdirSync(folder).flatMap((file) =>
    [
      ...readFileSync(join(folder, file), 'utf8').matchAll(
        /^```(entry|refused) (\w+)\n([\s\S]*?)\n```$/gm,
      ),
    ].map(([, kind, section, text]) => ({ file, kind, entry: { section, text } })),
  );
}

describe.each(['auto', 'legacy'] as const)('importing with a %s client', (mode) => {
  test('finds the skill, corrects a located mistake, writes and reads back', async () => {
    as(['gpc:read', 'gpc:write']);
    const { client, skills, call } = await connect(mode);
    expect(client.getProtocolEra()).toBe(mode === 'auto' ? 'modern' : 'legacy');
    expect(client.getInstructions()).toContain(SKILL);
    expect(skills.supported).toBe(true);
    const listed = await skills.list();
    expect(listed.skills.map(({ frontmatter }) => frontmatter.name)).toContain(
      'gpc-library-authoring',
    );
    // The client verifies size, digest and frontmatter of everything it reads.
    const { skill } = await skills.get(SKILL);
    const guide = await skills.read(skill);
    expect(guide.verified).toBe(true);
    expect(String(guide.text)).toContain('write_library_entries');
    expect(String((await skills.read(skill, 'references/skills-and-traits.md')).text)).toContain(
      'Knot Work',
    );
    expect(JSON.stringify(skill.resources)).not.toMatch(/evals|openai/);

    const lines = await call('get_library_line_reference', { query: { sections: 'skills' } });
    expect(JSON.stringify(lines.body)).toContain('Defaults');

    const campaign = await call('campaign', {
      action: 'create',
      body: { name: `Import ${randomUUID()}` },
    });
    const path = { id: campaign.body.resourceId };
    const entries = [
      { section: 'sources', text: 'Name: Harbor Tales\nAbbreviation: HBT' },
      {
        section: 'skills',
        text: 'Name: Rope Lore\nRating: DX/Easy\nDefaults: Knot Lroe−2\nSource: HBT12',
      },
      {
        section: 'skills',
        text: 'Name: Knot Lore\nRating: DX/Easy\nDefaults: Rope Lore−2\nSource: HBT12',
      },
      {
        section: 'traits',
        text: 'Name: Deck Legs\nType: Advantage\nCost: 5 points\nGives: +1 to Rope Lore\nSource: HBT13',
      },
    ];
    const check = async () =>
      (await call('write_library_entries', { path, body: { checkOnly: true, entries } }))
        .body as unknown as Report;
    const [problem] = (await check()).entries[1]?.problems ?? [];
    expect(problem).toMatchObject({ line: 3, label: 'Defaults', excerpt: 'Knot Lroe' });

    const refused = await call('write_library_entries', { path, body: { entries } });
    expect(refused).toMatchObject({
      status: 422,
      isError: true,
      body: { entries: [{}, {}, {}, {}] },
    });

    const corrected = (entries[1]?.text ?? '').split('\n');
    corrected[Number(problem?.line) - 1] = problem?.fixes[0]?.line ?? '';
    entries[1] = { section: 'skills', text: corrected.join('\n') };
    expect((await check()).entries.every(({ outcome }) => outcome === 'created')).toBe(true);

    const write = { path, body: { entries }, idempotencyKey: randomUUID() };
    const written = (await call('write_library_entries', write)).body as unknown as Report;
    expect(written.written).toBe(true);
    // A lost response is recovered with the same key, not written twice.
    expect((await call('write_library_entries', write)).body).toEqual(written as never);

    const read = await call('read_library_entries', {
      path,
      query: { sourceId: written.entries[0]?.id },
    });
    const texts = (read.body.entries as { text: string }[]).map(({ text }) => text);
    expect(read.body.total).toBe(4);
    expect(texts.sort()).toEqual(entries.map(({ text }) => text).sort());
  });
});

test('printed equipment authoring ignores dormant ratings without erasing them', async () => {
  as(['gpc:read', 'gpc:write']);
  const { call } = await connect('auto');
  const created = await call('campaign', {
    action: 'create',
    body: { name: `Equipment ratings ${randomUUID()}`, enforceLegalityClass: false },
  });
  const path = { id: created.body.resourceId };
  const entry = 'Name: Tidemark key\nCategory: gear\nCost: $10\nWeight: 1 lb\nTech level: 4';
  const write = async (text: string, id?: string) =>
    (
      await call('write_library_entries', {
        path,
        body: { entries: [{ section: 'items', text, id }] },
      })
    ).body as unknown as Report;
  const read = async () =>
    (await call('read_library_entries', { path, query: { section: 'items' } })).body.entries as {
      id: string;
      text: string;
    }[];
  const setting = (enforceLegalityClass: boolean) =>
    call('campaign', { action: 'update', path, body: { enforceLegalityClass } });
  expect((await write(`${entry}\nLegality class: 4`)).written).toBe(true);
  await setting(true);
  const [createdItem] = await read();
  if (!createdItem) throw new Error('Missing written item');
  expect(createdItem.text).not.toContain('Legality class:');
  expect((await write(`${entry}\nLegality class: 0`, createdItem.id)).written).toBe(true);
  await setting(false);
  expect((await read())[0]?.text).not.toContain('Legality class:');
  expect(
    (await write(entry.replace('Tech level: 4', 'Tech level: 8'), createdItem.id)).written,
  ).toBe(true);
  await setting(true);
  expect((await read())[0]?.text).toContain('Tech level: 8\nLegality class: 0');
});

describe('workflow skills over MCP', () => {
  test('are readable by any approved client and never reach the filesystem', async () => {
    as(['gpc:write']);
    const { client, skills } = await connect('auto');
    const { skill } = await skills.get(SKILL);
    expect((await skills.read(skill)).verified).toBe(true);
    for (const uri of [
      'skill://gpc-library-authoring/evals/evals.json',
      'skill://gpc-library-authoring/../../package.json',
      'skill://gpc-library-authoring/%2e%2e/%2e%2e/package.json',
      'skill:///etc/passwd',
      'skill://missing/SKILL.md',
    ])
      await expect(client.readResource({ uri })).rejects.toMatchObject({ code: -32602 });
    await expect(skills.get('skill://missing/SKILL.md')).rejects.toMatchObject({ code: -32602 });
    // Player data still needs the read scope.
    await expect(
      client.readResource({ uri: 'ui://gurps-player-companion/character.html' }),
    ).rejects.toThrow();
    expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain(
      'read_library_entries',
    );
  });

  test('every example entry of the authoring skill is accepted, and every mistake refused', async () => {
    as(['gpc:read', 'gpc:write']);
    const { call } = await connect('auto');
    const campaign = await call('campaign', {
      action: 'create',
      body: { name: `Examples ${randomUUID()}` },
    });
    const examples = skillExamples();
    const check = async (chosen: typeof examples) =>
      (
        await call('write_library_entries', {
          path: { id: campaign.body.resourceId },
          body: { checkOnly: true, entries: chosen.map(({ entry }) => entry) },
        })
      ).body as unknown as Report;
    const good = examples.filter(({ kind }) => kind === 'entry');
    expect(good.length).toBeGreaterThan(15);
    const accepted = await check(good);
    expect(accepted.entries.filter(({ outcome }) => outcome !== 'created')).toEqual([]);
    const mistakes = examples.filter(({ kind }) => kind === 'refused');
    const refused = await check([...good, ...mistakes]);
    expect(
      refused.entries
        .slice(good.length)
        .filter(({ outcome }) => outcome !== 'refused')
        .map(({ name }) => name),
    ).toEqual([]);
  });
});
