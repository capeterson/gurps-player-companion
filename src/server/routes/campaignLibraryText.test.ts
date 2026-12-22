/** Library entries read and written as printed lines. Needs the test database. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Client } from 'pg';
import { LIBRARY_SECTIONS } from '../../shared/schemas/campaignLibrary.ts';
import type { LibraryTextEntryResult } from '../../shared/schemas/libraryEntryText.ts';
import { SYNC_PROTOCOL_HEADER, SYNC_PROTOCOL_VERSION } from '../../shared/syncProtocol.ts';
import { createApp } from '../app.ts';
import { closeDb, getDb } from '../db/client.ts';
import { mutationIdempotency } from '../db/schema.ts';
import { configureIntegrationTestEnvironment, integrationTestConfig } from '../testConfig.ts';
import { createTestActor } from '../testFixtures.ts';
import { COMMON_MISTAKES, libraryLineReferenceFor } from './campaignLibraryLines.ts';

configureIntegrationTestEnvironment();
const app = createApp(integrationTestConfig);
afterAll(() => closeDb());

interface Report {
  written?: boolean;
  error?: string;
  entries: LibraryTextEntryResult[];
}
interface Listed {
  total: number;
  entries: {
    section: string;
    id: string;
    revision: number;
    name: string;
    text: string;
    unwritable: string[];
  }[];
}
type Submitted = { section: string; text: string; id?: string; revision?: number };

let owner: Awaited<ReturnType<typeof createTestActor>>;
beforeAll(async () => {
  owner = await createTestActor('library-text');
});

async function send<T>(token: string, method: string, path: string, body?: unknown) {
  const response = await app.request(`/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION),
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as T };
}

async function campaign() {
  const created = await send<{ id: string }>(owner.accessToken, 'POST', '/campaigns', {
    name: `Text ${randomUUID()}`,
  });
  const { id } = created.body;
  const base = `/campaigns/${id}/library`;
  return {
    id,
    base,
    write: (entries: Submitted[], checkOnly = false) =>
      send<Report>(owner.accessToken, 'POST', `${base}/entries`, { entries, checkOnly }),
    read: async (query = '', token = owner.accessToken) =>
      (await send<Listed>(token, 'GET', `${base}/entries?limit=200&${query}`)).body,
    history: async () =>
      (
        await send<{ entityClass: string; op: string; batchId: string | null }[]>(
          owner.accessToken,
          'GET',
          `/campaigns/${id}/history?limit=100`,
        )
      ).body,
  };
}

const book: Submitted = {
  section: 'sources',
  text: 'Name: Harbor Tales\nAbbreviation: HBT\n\nSailing rules for the campaign.',
};
const seamanship: Submitted = {
  section: 'skills',
  text: 'Name: Rope Lore\nRating: DX/Easy\nDefaults: Knot Lore−2\nSource: HBT12\n\nHandling lines.',
};
const knots: Submitted = {
  section: 'skills',
  text: 'Name: Knot Lore\nRating: DX/Easy\nDefaults: DX−4, Rope Lore−2\nSource: HBT12',
};
const legs: Submitted = {
  section: 'traits',
  text: 'Name: Deck Legs\nType: Advantage\nCost: 5 points\nGives: +1 to Rope Lore\nSource: HBT13',
};

describe('writing library entries as text', () => {
  it('writes a book and entries that refer to each other in one history batch', async () => {
    const at = await campaign();
    const before = (await at.read()).total;
    const check = await at.write([legs, seamanship, knots, book], true);
    expect(check.status).toBe(200);
    expect(check.body.written).toBe(false);
    expect(check.body.entries.map(({ outcome, id }) => ({ outcome, id }))).toEqual(
      Array.from({ length: 4 }, () => ({ outcome: 'created', id: undefined })) as never,
    );
    expect((await at.read()).total).toBe(before);

    const written = await at.write([legs, seamanship, knots, book]);
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    expect(written.body.written).toBe(true);
    const source = written.body.entries[3]?.id;
    const cited = await at.read(`sourceId=${source}`);
    expect(cited.total).toBe(4);
    expect(cited.entries.map(({ id }) => id).sort()).toEqual(
      written.body.entries.map(({ id }) => String(id)).sort(),
    );
    expect(cited.entries.find(({ name }) => name === 'Rope Lore')).toMatchObject({
      text: seamanship.text,
      unwritable: [],
      revision: written.body.entries[1]?.revision,
    });
    const events = (await at.history()).filter(({ entityClass }) =>
      ['campaign_library_trait', 'campaign_library_skill'].includes(entityClass),
    );
    expect(events.length).toBe(3);
    expect(new Set(events.map(({ batchId }) => batchId)).size).toBe(1);
    expect(events[0]?.batchId).toBeTruthy();
  });

  it('places a problem in the text, offers the corrected line and writes nothing', async () => {
    const at = await campaign();
    const typo = { ...seamanship, text: seamanship.text.replace('Knot Lore', 'Knot Lroe') };
    const refused = await at.write([book, typo, knots]);
    expect(refused.status).toBe(422);
    expect(refused.body.error).toBe('Nothing was written: 1 of 3 entries need correcting.');
    expect(refused.body.entries.map(({ outcome }) => outcome)).toEqual([
      'created',
      'refused',
      'created',
    ]);
    const [problem] = refused.body.entries[1]?.problems ?? [];
    expect(problem).toMatchObject({ line: 3, label: 'Defaults', excerpt: 'Knot Lroe' });
    expect(typo.text.split('\n')[2]?.slice(problem?.start, problem?.end)).toBe('Knot Lroe');
    expect(problem?.fixes[0]?.line).toBe('Defaults: Knot Lore−2');
    expect((await at.read('section=skills')).total).toBe(0);
  });

  it('refuses an unknown abbreviation, a stray label and an unnamed entry', async () => {
    const at = await campaign();
    const { body } = await at.write(
      [
        { section: 'skills', text: 'Name: A\nRating: DX/Easy\nSource: ZZ9' },
        { section: 'skills', text: 'Name: B\nRating: DX/Easy\nPage: 9' },
        { section: 'skills', text: 'Rating: DX/Easy' },
      ],
      true,
    );
    expect(body.entries.map(({ problems }) => problems[0])).toMatchObject([
      { line: 3, label: 'Source', excerpt: 'ZZ', message: expect.stringContaining('Sources') },
      { line: 3, label: 'Page', start: 0, end: 7, excerpt: 'Page: 9' },
      { line: 0, label: 'Name' },
    ]);
  });

  it('places a problem inside a line that runs over several rows', async () => {
    const at = await campaign();
    const race = {
      section: 'races',
      text: 'Name: Tidefolk\nType: Race\nPoints: 10 points\nTraits: Keen Balance [15]\n  Gives +1 to Jugling.',
    };
    const { body } = await at.write(
      [race, { ...knots, text: 'Name: Juggling\nRating: DX/Easy' }],
      true,
    );
    const [problem] = body.entries[0]?.problems ?? [];
    expect(problem).toMatchObject({ line: 5, excerpt: 'Jugling' });
    expect(problem?.fixes[0]?.line).toBe('  Gives +1 to Juggling.');
  });

  it('marks the words themselves on a continued row, whatever its indent', async () => {
    const at = await campaign();
    const race = (rows: string) => ({
      section: 'races',
      text: `Name: Tidefolk\nType: Race\nPoints: 10 points\nTraits: Night Vision 3 [3]\n${rows}`,
    });
    const juggling = { section: 'skills', text: 'Name: Juggling\nRating: DX/Easy' };
    for (const indent of ['  ', '      ', '\t', '\t  ']) {
      const row = `${indent}Gives +1 to Jugling.`;
      const entry = race(`Traits: Keen Balance [15]\n${row}`);
      const { body } = await at.write([entry, juggling], true);
      const [problem] = body.entries[0]?.problems ?? [];
      expect(problem).toMatchObject({ line: 6, excerpt: 'Jugling' });
      expect(row.slice(problem?.start, problem?.end)).toBe('Jugling');
      expect(problem?.fixes[0]?.line).toBe(`${indent}Gives +1 to Juggling.`);
    }
    const variant = race('Variant: Deep Kin, 20 points\n  As Tidefolk. Adds Fnis.');
    const [problem] = (await at.write([variant], true)).body.entries[0]?.problems ?? [];
    expect(problem?.line).toBe(6);
    expect('  As Tidefolk. Adds Fnis.'.slice(problem?.start, problem?.end)).toBe(
      String(problem?.excerpt),
    );
    expect(problem?.excerpt).toContain('Fnis');
  });

  it('refuses a second name and uses the first everywhere', async () => {
    const at = await campaign();
    const twice = {
      section: 'sources',
      text: 'Name: Harbor Tales\nName: Coastal Tales\nAbbreviation: HBT',
    };
    const refused = await at.write([twice, knots, seamanship]);
    expect(refused.status).toBe(422);
    expect(refused.body.entries.map(({ outcome }) => outcome)).toEqual([
      'refused',
      'created',
      'created',
    ]);
    expect(refused.body.entries[0]).toMatchObject({
      name: 'Harbor Tales',
      problems: [{ line: 2 }],
    });
    expect((await at.read('section=sources&search=tales')).total).toBe(0);
  });

  it('refuses hostile text quickly, at its line', async () => {
    const at = await campaign();
    const spaces = ' '.repeat(39_000);
    const texts = [
      `Name: A\n${`a${spaces}`}b`,
      `Name: B\nRating:${spaces}x`,
      `Name: ${'n'.repeat(39_000)}\nRating: DX/Easy`,
      `Name: D\nRating: DX/Easy\nDefaults: ${'z'.repeat(39_000)}`,
    ];
    const entries = Array.from({ length: 90 }, (_, index) => ({
      section: 'skills',
      text: String(texts[index % texts.length]),
    }));
    // Just short enough to be read, on a line whose parts are separated by spaces.
    const casts = `Name: E\nCategory: gear\nCost: $1\nWeight: 1 lb\nCasts: a${' '.repeat(20_000)}b`;
    entries.push(...Array.from({ length: 10 }, () => ({ section: 'items', text: casts })));
    const started = performance.now();
    const { body } = await at.write(entries, true);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(body.entries.slice(0, 4).map(({ problems }) => problems[0]?.line)).toEqual([2, 2, 1, 3]);
    expect(body.entries.every(({ outcome }) => outcome === 'refused')).toBe(true);
    // A report quotes what is wrong without echoing the whole submission.
    expect(JSON.stringify(body).length).toBeLessThan(200_000);
  });

  it('reports only the book when entries cite a book that was refused', async () => {
    const at = await campaign();
    const { body } = await at.write(
      [
        { ...book, text: `${book.text.replace('\n\n', '\nPriority: soon\n\n')}` },
        knots,
        seamanship,
      ],
      true,
    );
    expect(body.entries.map(({ outcome }) => outcome)).toEqual(['refused', 'created', 'created']);
  });

  it('never replaces an existing entry unasked, and repeats are harmless', async () => {
    const at = await campaign();
    const first = await at.write([book, seamanship, knots]);
    const id = first.body.entries[1]?.id as string;
    const again = await at.write([book, seamanship, knots]);
    expect(again.status).toBe(200);
    expect(again.body.written).toBe(false);
    expect(again.body.entries.map(({ outcome, id: same }) => [outcome, same])).toEqual(
      first.body.entries.map(({ id: same }) => ['unchanged', same]) as never,
    );

    const changed = { ...seamanship, text: seamanship.text.replace('Easy', 'Average') };
    const refused = await at.write([changed]);
    expect(refused.status).toBe(422);
    expect(refused.body.entries[0]?.problems[0]).toMatchObject({ existingId: id, line: 1 });

    const other = { section: 'sources', text: 'Name: Second Voyage\nAbbreviation: SV' };
    const edition = { ...changed, text: changed.text.replace('HBT12', 'SV3') };
    const added = await at.write([other, edition]);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect((await at.read('section=skills&search=rope')).total).toBe(2);
  });

  it('replaces the named entry, drops omitted lines and respects its revision', async () => {
    const at = await campaign();
    const first = await at.write([book, seamanship, knots]);
    const { id, revision } = first.body.entries[1] as { id: string; revision: number };
    const text = 'Name: Rope Lore\nRating: DX/Average\nSource: HBT12';
    const updated = await at.write([{ section: 'skills', text, id, revision }]);
    expect(updated.body.entries[0]).toMatchObject({ outcome: 'updated', id });
    expect((await at.read('section=skills&search=rope')).entries[0]?.text).toBe(text);

    const stale = await at.write([{ section: 'skills', text: seamanship.text, id, revision }]);
    expect(stale.status).toBe(422);
    expect(stale.body.entries[0]?.problems[0]?.message).toContain('changed after you read it');
    const missing = await at.write([{ section: 'skills', text, id: randomUUID() }]);
    expect(missing.body.entries[0]?.problems[0]?.message).toContain('no skill with that id');
    const twice = await at.write([
      { section: 'skills', text, id },
      { section: 'skills', text: 'Name: Rope Arts\nRating: DX/Easy', id },
    ]);
    expect(twice.body.entries.map(({ outcome }) => outcome)).toContain('refused');
    const repeated = await at.write([
      { section: 'skills', text: 'Name: Sail Lore\nRating: DX/Easy' },
      { section: 'skills', text: 'Name: sail  lore\nRating: DX/Hard' },
    ]);
    expect(repeated.body.entries[1]?.problems[0]?.message).toContain('Entry 0 of this batch');
  });

  it('checks rules that span entries on the finished library', async () => {
    const at = await campaign();
    const second = { section: 'sources', text: 'Name: Second Voyage\nAbbreviation: SV' };
    const preferred = (source: string) => ({
      section: 'skills',
      text: `Name: Rope Lore\nRating: DX/Easy\nSource: ${source}\nEdition: preferred`,
    });
    const first = await at.write([book, second, preferred('HBT1'), preferred('SV1')]);
    expect(first.status).toBe(422);
    expect(first.body.entries.flatMap(({ problems }) => problems)).toHaveLength(1);
    expect(JSON.stringify(first.body)).toContain('Multiple preferred editions of Rope Lore');

    // Swapping which edition is preferred is valid only once both are saved.
    const plain = { section: 'skills', text: 'Name: Rope Lore\nRating: DX/Easy\nSource: SV1' };
    const saved = await at.write([book, second, preferred('HBT1'), plain]);
    const [, , ht, sv] = saved.body.entries;
    const swapped = await at.write([
      { ...preferred('SV1'), id: String(sv?.id) },
      { ...plain, text: plain.text.replace('SV1', 'HBT1'), id: String(ht?.id) },
    ]);
    expect(swapped.status, JSON.stringify(swapped.body)).toBe(200);
  });

  it('connects entries of different kinds in one batch, whatever their order', async () => {
    const at = await campaign();
    const hook = (extra: string) => ({
      section: 'items',
      text: `Name: Hook\nCategory: weapon\nCost: $60\nWeight: 3 lb\nAttack: Swing: sw+1 cut, reach 1, parry 0, ST 10\n${extra}Source: HBT40`,
    });
    const written = await at.write([
      hook('Enchanted with: Surehold, Power 15\n'),
      {
        section: 'modifiers',
        text: 'Name: At Sea\nType: Limitation\nCost: −10%\nApplies to: Deck Legs\nSource: HBT14',
      },
      { section: 'enchantments', text: 'Name: Surehold\nFits: weapons\nGives: +1 to hit' },
      legs,
      knots,
      seamanship,
      book,
    ]);
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    const shown = await at.read('search=hook');
    expect(shown.entries[0]?.text).toContain('Enchanted with: Surehold, Power 15');

    // Moving a trait to another book takes the modifier that names it along.
    const moved = await at.write([
      { section: 'sources', text: 'Name: Second Voyage\nAbbreviation: SV' },
      {
        ...legs,
        text: legs.text.replace('HBT13', 'SV1'),
        id: String(written.body.entries[3]?.id),
      },
    ]);
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const modifier = (await at.read('section=modifiers')).entries[0];
    expect(modifier?.text).toContain('Applies to: Deck Legs');
    expect(modifier?.revision).toBeGreaterThan(Number(written.body.entries[1]?.revision));
  });

  it('returns the revision each entry ends with, even when a later one rewrites it', async () => {
    const at = await campaign();
    const atSea = {
      section: 'modifiers',
      text: 'Name: At Sea\nType: Limitation\nCost: −10%\nApplies to: Deck Legs\nSource: HBT14',
    };
    const first = await at.write([book, legs, seamanship, knots, atSea]);
    const [, trait, , , modifier] = first.body.entries;
    const text = atSea.text.replace('−10%', '−15%');
    const both = await at.write([
      { section: 'sources', text: 'Name: Second Voyage\nAbbreviation: SV' },
      { ...atSea, text, id: String(modifier?.id) },
      { ...legs, text: legs.text.replace('HBT13', 'SV1'), id: String(trait?.id) },
    ]);
    expect(both.status, JSON.stringify(both.body)).toBe(200);
    const stored = (await at.read('section=modifiers')).entries[0];
    expect(both.body.entries[1]?.revision).toBe(Number(stored?.revision));
    const next = await at.write([
      { ...atSea, id: String(modifier?.id), revision: Number(both.body.entries[1]?.revision) },
    ]);
    expect(next.status, JSON.stringify(next.body)).toBe(200);

    // Its text is the same, but the trait it names is moving back.
    const back = await at.write([
      { ...atSea, id: String(modifier?.id) },
      { ...legs, id: String(trait?.id) },
    ]);
    expect(back.body.entries[0]?.revision).toBe(
      Number((await at.read('section=modifiers')).entries[0]?.revision),
    );
  });

  it('never replays a check, and still replays a write', async () => {
    const at = await campaign();
    const keyed = (checkOnly: boolean) =>
      app.request(`/api/v1${at.base}/entries`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${owner.accessToken}`,
          'content-type': 'application/json',
          'idempotency-key': `text-${at.id}-${checkOnly}`,
        },
        body: JSON.stringify({
          entries: [{ section: 'skills', text: 'Name: Solo\nRating: DX/Easy' }],
          checkOnly,
        }),
      });
    const outcome = async (response: Response) =>
      ((await response.json()) as Report).entries[0]?.outcome;
    expect(await outcome(await keyed(true))).toBe('created');
    expect(
      await getDb()
        .select({ id: mutationIdempotency.id })
        .from(mutationIdempotency)
        .where(eq(mutationIdempotency.idempotencyKey, `text-${at.id}-true`)),
    ).toEqual([]);
    expect(await outcome(await keyed(false))).toBe('created');
    const again = await keyed(true);
    expect(again.headers.get('idempotency-replayed')).toBeNull();
    expect(await outcome(again)).toBe('unchanged');
    const replay = await keyed(false);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(await outcome(replay)).toBe('created');
  });

  it('moves a hundred skills to another book without rereading the library for each', async () => {
    const at = await campaign();
    const sail = { section: 'sources', text: 'Name: Second Voyage\nAbbreviation: SV' };
    const lore = (index: number, source: string) => ({
      section: 'skills',
      text: `Name: Lore ${index}\nRating: IQ/Hard\nSource: ${source}${index + 1}`,
    });
    const numbers = Array.from({ length: 100 }, (_, index) => index);
    await at.write([book, sail]);
    const saved = await at.write(numbers.map((index) => lore(index, 'HBT')));
    expect(saved.status, JSON.stringify(saved.body).slice(0, 300)).toBe(200);

    const query = Client.prototype.query;
    const statements: string[] = [];
    Client.prototype.query = function (this: Client, ...args: unknown[]) {
      const [first] = args as [string | { text?: string }];
      statements.push(typeof first === 'string' ? first : (first?.text ?? ''));
      return (query as (...all: unknown[]) => unknown).apply(this, args);
    } as typeof query;
    try {
      const moved = await at.write(
        numbers.map((index) => ({
          ...lore(index, 'SV'),
          id: String(saved.body.entries[index]?.id),
        })),
      );
      expect(moved.body.entries.every(({ outcome }) => outcome === 'updated')).toBe(true);
    } finally {
      Client.prototype.query = query;
    }
    const wholeSections = statements.filter((text) =>
      /from "campaign_library_\w+" where "campaign_library_\w+"\."campaign_id" = \$1$/.test(text),
    );
    expect(wholeSections.length).toBe(LIBRARY_SECTIONS.length);
  });

  it('is for the owner; members read what they may see', async () => {
    const at = await campaign();
    await at.write([
      book,
      { ...knots, text: `${knots.text}\nAccess: hidden from players` },
      seamanship,
    ]);
    const member = await createTestActor('library-text-member');
    expect((await send(member.accessToken, 'GET', `${at.base}/entries`)).status).toBe(403);
    await send(owner.accessToken, 'POST', `/campaigns/${at.id}/members`, { email: member.email });
    const seen = await at.read('section=skills', member.accessToken);
    expect(seen.entries.map(({ name }) => name)).toEqual(['Rope Lore']);
    const body = { entries: [knots], checkOnly: true };
    expect((await send(member.accessToken, 'POST', `${at.base}/entries`, body)).status).toBe(403);
  });

  it('keeps a large batch well inside the request deadline', async () => {
    const at = await campaign();
    const entries = Array.from({ length: 99 }, (_, index) => ({
      section: 'skills',
      text: `Name: Lore ${index}\nRating: IQ/Hard\nDefaults: Lore ${(index + 1) % 99}−3\nSource: HBT${index + 1}`,
    }));
    const started = performance.now();
    const written = await at.write([...entries, book]);
    expect(written.status, JSON.stringify(written.body).slice(0, 500)).toBe(200);
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(
      (
        await send(owner.accessToken, 'POST', `${at.base}/entries`, {
          entries: [...entries, book, book],
        })
      ).status,
    ).toBe(422);
  });
});

describe('line reference', () => {
  it('describes every kind of entry with working examples of refused wording', async () => {
    const { status, body } = await send<ReturnType<typeof libraryLineReferenceFor>>(
      owner.accessToken,
      'GET',
      '/library/entry-lines',
    );
    expect(status).toBe(200);
    expect(body).toEqual(libraryLineReferenceFor());
    expect(body.sections.map(({ section }) => section)).toEqual([...LIBRARY_SECTIONS]);
    const refused = new Set(
      body.sections.flatMap(({ lines }) =>
        lines.flatMap((line) => line.refused.map(({ text }) => text)),
      ),
    );
    for (const [line, mistakes] of Object.entries(COMMON_MISTAKES))
      for (const text of mistakes)
        expect({ line, text, refused: refused.has(text) }).toEqual({ line, text, refused: true });
  });

  it('narrows to the kinds asked for and names the valid ones', async () => {
    const some = await send<ReturnType<typeof libraryLineReferenceFor>>(
      owner.accessToken,
      'GET',
      '/library/entry-lines?sections=skills,%20traits',
    );
    expect(some.body.sections.map(({ section }) => section)).toEqual(['traits', 'skills']);
    const wrong = await send<{ error: string }>(
      owner.accessToken,
      'GET',
      '/library/entry-lines?sections=feats',
    );
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toContain('skills');
  });
});
