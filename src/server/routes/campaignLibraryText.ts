/** Campaign-library entries read and written as printed lines, for agents and bulk imports. */
import { randomUUID } from 'node:crypto';
import { createRoute, z } from '@hono/zod-openapi';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { HTTPException } from 'hono/http-exception';
import type { EntryContext, EntryFields } from '../../shared/domain/entryText/contract.ts';
import {
  type DocumentProblem,
  NAME_MAX,
  lineLabelled,
  readEntryDocument,
  splitLabel,
  writeEntryDocument,
} from '../../shared/domain/entryText/entryText.ts';
import { ENTRY_LINES } from '../../shared/domain/entryText/sections.ts';
import { type LibraryGraph, validateLibraryGraph } from '../../shared/domain/libraryGraph.ts';
import { canonicalLibraryKey, libraryEntryKey } from '../../shared/domain/libraryIdentity.ts';
import { sameRule } from '../../shared/domain/ruleText.ts';
import { LIBRARY_SECTIONS, type LibrarySectionKey } from '../../shared/schemas/campaignLibrary.ts';
import { uuid } from '../../shared/schemas/common.ts';
import {
  LIBRARY_TEXT_LIMITS,
  type LibraryTextEntryResult,
  type LibraryTextProblem,
  type LibraryTextWrite,
  libraryLineReference,
  libraryTextList,
  libraryTextQuery,
  libraryTextRefusal,
  libraryTextResult,
  libraryTextWrite,
} from '../../shared/schemas/libraryEntryText.ts';
import { sourceImportIdentity } from '../../shared/yaml/sourceReferences.ts';
import { requireActiveUser } from '../auth/middleware.ts';
import { requireCampaignMember, requireCampaignOwner } from '../auth/permissions.ts';
import { type AuditTx, withAudit } from '../db/auditContext.ts';
import { getDb } from '../db/client.ts';
import { isUniqueViolation } from '../db/errors.ts';
import { campaigns } from '../db/schema.ts';
import { createOpenApiApp, errorResponse } from '../openapi/app.ts';
import {
  advanceLibraryCampaignRevision,
  publishLibraryInvalidation,
} from '../services/libraryInvalidation.ts';
import { LibraryBatch, loadLibraryGraph } from '../services/libraryPricing.ts';
import { createLibraryEntry, updateLibraryEntry } from './campaignLibraryCrud.ts';
import { type AnyLibraryEntityConfig, librarySectionConfig } from './campaignLibraryEntities.ts';
import { libraryLineReferenceFor } from './campaignLibraryLines.ts';

interface Row {
  readonly id: string;
  readonly name: string;
  readonly revision: unknown;
  readonly sourceId?: string | null;
  readonly restricted?: boolean;
}
type Submitted = LibraryTextWrite['entries'][number];

const rowsOf = (document: string) => document.replace(/\r\n?/g, '\n').split('\n');

/** The first line of a document that `matches`, before the description starts. */
function labelledLine(
  document: string,
  matches: (label: string) => boolean,
): { line: number; at: number; text: string } | null {
  for (const [index, row] of rowsOf(document).entries()) {
    if (index > 0 && !row.trim()) return null;
    const found = splitLabel(row);
    if (found && matches(found.label)) return { line: index + 1, at: found.at, text: found.text };
  }
  return null;
}
const nameLine = (document: string) =>
  labelledLine(document, (label) => label.toLowerCase() === 'name');

/** Longer excerpts and corrected lines would only echo the submission. */
const QUOTED_MAX = 1_000;

/** Adds the words concerned and, for each fix, the whole corrected line. */
function placedProblem(problem: DocumentProblem, rows: readonly string[]): LibraryTextProblem {
  const row = rows[problem.documentLine - 1] ?? '';
  const { start, end } = problem;
  return {
    line: problem.documentLine,
    label: problem.label,
    start,
    end,
    excerpt: row.slice(start, Math.min(end, start + QUOTED_MAX)),
    message: problem.message,
    fixes:
      row.length > QUOTED_MAX
        ? []
        : problem.fixes.map((fix) => ({
            label: fix.label,
            line: row.slice(0, start) + fix.text + row.slice(end),
          })),
  };
}

interface Draft {
  readonly index: number;
  readonly section: LibrarySectionKey;
  readonly cfg: AnyLibraryEntityConfig;
  readonly submitted: Submitted;
  readonly name: string;
  /** The stored row's id, or one PostgreSQL allotted, so that entries can refer to each other. */
  readonly id: string;
  /** The row this entry replaces. */
  readonly row?: Row | undefined;
  readonly problems: LibraryTextProblem[];
  /** Without `row`: a stored entry with the same identity, to be left alone or refused. */
  twin?: Row | undefined;
  body?: Record<string, unknown>;
  outcome: LibraryTextEntryResult['outcome'];
}
const storedId = ({ twin, id }: Draft) => twin?.id ?? id;

/** A problem with the entry as a whole, shown at its name. */
function entryProblem(draft: Draft, message: string, existingId?: string): void {
  const { line = 0, at = 0, text = '' } = nameLine(draft.submitted.text) ?? {};
  draft.problems.push({
    line,
    label: 'Name',
    start: at,
    end: at + text.length,
    excerpt: text.slice(0, QUOTED_MAX),
    message,
    fixes: [],
    ...(existingId ? { existingId } : {}),
  });
  draft.outcome = 'refused';
}

const identityOf = (section: LibrarySectionKey, entry: EntryFields): string =>
  section === 'sources'
    ? sourceImportIdentity(entry as Parameters<typeof sourceImportIdentity>[0])
    : libraryEntryKey(entry as Parameters<typeof libraryEntryKey>[0]);
const storedFields = (draft: Draft, row: Row | undefined): EntryFields | null =>
  row ? (draft.cfg.rowToCreate(row as never) as EntryFields) : null;

/** The fields of an entry that differ from what is stored. */
const changedFields = (body: EntryFields, stored: EntryFields): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(body)
      .filter(([key, value]) => !sameRule(value ?? null, stored[key] ?? null))
      .map(([key, value]) => [key, value ?? null]),
  );

/** The library as the batch will leave it, filled in as entries are understood. */
class BatchLibrary implements EntryContext {
  readonly names: EntryContext['names'];
  readonly #cache = new Map<LibrarySectionKey, readonly EntryFields[]>();
  readonly #understood = new Map<LibrarySectionKey, Map<string, EntryFields>>();

  constructor(
    readonly graph: LibraryGraph,
    drafts: readonly Draft[],
    readonly enforceLegalityClass: boolean,
  ) {
    this.names = Object.fromEntries(
      LIBRARY_SECTIONS.map((section) => {
        const own = drafts.filter((draft) => draft.section === section);
        const replaced = new Set(own.map((draft) => draft.id));
        const kept = (graph[section] ?? []).filter((row) => !replaced.has(row.id ?? ''));
        return [section, [...new Set([...kept, ...own].map(({ name }) => name).filter(Boolean))]];
      }),
    ) as unknown as EntryContext['names'];
  }
  rows(section: LibrarySectionKey): readonly Row[] {
    return (this.graph[section] ?? []) as unknown as readonly Row[];
  }
  readonly entries = (section: LibrarySectionKey): readonly EntryFields[] => {
    const cached = this.#cache.get(section);
    if (cached) return cached;
    const understood = this.#understood.get(section) ?? new Map<string, EntryFields>();
    const cfg = librarySectionConfig(section);
    const entries = [
      ...this.rows(section)
        .filter((row) => !understood.has(row.id))
        .map((row) => cfg.toOut(row as never) as EntryFields),
      ...understood.values(),
    ];
    this.#cache.set(section, entries);
    return entries;
  };
  get sources(): EntryContext['sources'] {
    return this.entries('sources') as unknown as EntryContext['sources'];
  }
  /** Makes an entry of the batch available to the others, in place of the row it stands for. */
  add(section: LibrarySectionKey, id: string, entry: EntryFields): void {
    const understood = this.#understood.get(section) ?? new Map<string, EntryFields>();
    this.#understood.set(section, understood.set(id, { ...entry, id }));
    this.#cache.delete(section);
  }
}

/**
 * Reads every entry against the finished library. An entry may name others that
 * are read later, so unread ones are tried again while that helps; the last
 * reading, with everything known, is the one that counts.
 */
function readDrafts(drafts: readonly Draft[], library: BatchLibrary): void {
  const read = (draft: Draft) =>
    readEntryDocument(draft.section, draft.submitted.text, library, storedFields(draft, draft.row));
  const settle = (draft: Draft, body: Record<string, unknown>) => {
    const identity = identityOf(draft.section, body);
    if (!draft.row)
      draft.twin = library
        .rows(draft.section)
        .find((row) => identityOf(draft.section, row as unknown as EntryFields) === identity);
    library.add(draft.section, storedId(draft), {
      ...body,
      ...(draft.section === 'sources'
        ? {}
        : { key: canonicalLibraryKey(String(body.key || body.name)) }),
    });
  };
  const refuse = (draft: Draft, problems: readonly DocumentProblem[]) => {
    const rows = rowsOf(draft.submitted.text);
    draft.problems.push(...problems.map((problem) => placedProblem(problem, rows)));
    draft.outcome = 'refused';
  };

  for (const draft of drafts.filter(({ section }) => section === 'sources')) {
    const result = draft.outcome === 'refused' ? null : read(draft);
    if (result?.ok) {
      draft.body = result.body;
      settle(draft, result.body);
      continue;
    }
    if (result) refuse(draft, result.problems);
    // A refused book still lends its abbreviation, so entries citing it are not refused as well.
    const abbreviation = labelledLine(draft.submitted.text, (label) =>
      Boolean(lineLabelled('sources', label)?.owns.includes('abbreviation')),
    )?.text;
    if (abbreviation) library.add('sources', draft.id, { name: draft.name, abbreviation });
  }

  const others = drafts.filter(
    ({ section, outcome }) => section !== 'sources' && outcome !== 'refused',
  );
  let waiting = others;
  for (let before = Number.POSITIVE_INFINITY; waiting.length && waiting.length < before; ) {
    before = waiting.length;
    waiting = waiting.filter((draft) => {
      const result = read(draft);
      if (result.ok) settle(draft, result.body);
      return !result.ok;
    });
  }
  for (const draft of others) {
    const result = read(draft);
    if (result.ok) draft.body = result.body;
    else refuse(draft, result.problems);
  }
}

/** Decides what a write would do with each understood entry. */
function settleOutcomes(drafts: readonly Draft[], library: BatchLibrary): void {
  const taken = new Map<string, number>();
  for (const draft of drafts) {
    const { section, cfg, submitted, body, row, twin } = draft;
    if (draft.outcome === 'refused' || !body) continue;
    const identity = identityOf(section, body);
    const slot = `${section}:${identity}`;
    const earlier = taken.get(slot);
    if (earlier !== undefined) {
      entryProblem(draft, `Entry ${earlier} of this batch is the same entry. Send it once.`);
      continue;
    }
    taken.set(slot, draft.index);
    if (twin) {
      // Sending an import again must be harmless: an entry that says exactly this is left alone.
      const kept = storedFields(draft, twin) as EntryFields;
      const again = readEntryDocument(section, submitted.text, library, kept);
      if (
        again.ok &&
        !Object.keys(changedFields(again.body, kept)).length &&
        !writeEntryDocument(section, kept, library).unwritable.length
      )
        draft.outcome = 'unchanged';
      else
        entryProblem(
          draft,
          `${draft.name} is already in this library. To replace it, send its id. To add another edition, cite the other book.`,
          twin.id,
        );
      continue;
    }
    const other = library
      .rows(section)
      .find(
        (entry) =>
          entry.id !== row?.id && identityOf(section, entry as unknown as EntryFields) === identity,
      );
    if (other) {
      entryProblem(
        draft,
        `Another ${cfg.entityLabel} here is already called ${other.name} in the same book.`,
        other.id,
      );
      continue;
    }
    try {
      cfg.validateCreate?.(body);
    } catch (error) {
      entryProblem(draft, (error as Error).message);
      continue;
    }
    if (!row) continue;
    draft.body = changedFields(body, storedFields(draft, row) as EntryFields);
    draft.outcome = Object.keys(draft.body).length ? 'updated' : 'unchanged';
  }
}

/** Saves one entry through the services the single-entry routes and sync use. */
async function saveDraft(
  tx: AuditTx,
  campaignId: string,
  draft: Draft,
  batch: LibraryBatch,
): Promise<void> {
  const { cfg, row, body, id } = draft;
  try {
    if (row) {
      const patch = cfg.updateSchema.parse(body);
      const result = await updateLibraryEntry(tx, cfg, campaignId, row.id, patch, { batch });
      if (result.kind !== 'updated')
        throw new HTTPException(409, { message: `${cfg.entityLabel} changed; read it again` });
    } else await createLibraryEntry(tx, cfg, campaignId, body, id, { batch });
  } catch (error) {
    if (!(error instanceof HTTPException) || error.status >= 500) throw error;
    entryProblem(draft, error.message);
  }
}

const graphProblem = (graph: LibraryGraph): string | null => {
  try {
    validateLibraryGraph(graph);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
};

/** Checks rules that span entries once, on the library as the batch leaves it. */
function validateBatch(graph: LibraryGraph, drafts: readonly Draft[]): void {
  const message = graphProblem(graph);
  if (!message) return;
  // The entry at fault is one whose absence makes this problem go away.
  const causes = drafts.filter(
    ({ section, id, row, outcome }) =>
      outcome !== 'unchanged' &&
      graphProblem({
        ...graph,
        [section]: (graph[section] ?? []).flatMap((entry) =>
          entry.id !== id ? [entry] : row ? [row as unknown as typeof entry] : [],
        ),
      }) !== message,
  );
  const cause = causes.find(({ name }) => message.includes(name)) ?? causes.at(-1);
  if (!cause) throw new HTTPException(400, { message });
  entryProblem(cause, message);
}

/**
 * The revisions entries end with. Saving one entry may rewrite another, such as
 * a modifier whose trait moved, so they are read once everything is saved.
 */
async function finalRevisions(
  tx: AuditTx,
  drafts: readonly Draft[],
): Promise<ReadonlyMap<string, number>> {
  const revisions = new Map<string, number>();
  for (const section of new Set(drafts.map((draft) => draft.section))) {
    const { table } = librarySectionConfig(section);
    const ids = drafts.filter((draft) => draft.section === section).map((draft) => storedId(draft));
    const rows = (await tx
      .select()
      .from(table as PgTable)
      .where(inArray(table.id, ids))) as unknown as Row[];
    for (const row of rows) revisions.set(row.id, Number(row.revision));
  }
  return revisions;
}

/** Books are cited and enchantments attached by id, so they are saved first. */
const SAVE_ORDER: readonly LibrarySectionKey[] = [
  ...new Set<LibrarySectionKey>(['sources', 'enchantments', ...LIBRARY_SECTIONS]),
];

/**
 * Reads, checks and saves a batch inside the caller's transaction. The caller
 * rolls back when any entry is refused.
 */
async function applyLibraryText(
  tx: AuditTx,
  campaignId: string,
  submitted: readonly Submitted[],
): Promise<LibraryTextEntryResult[]> {
  // Touching the campaign row also makes concurrent library writes wait their turn.
  await advanceLibraryCampaignRevision(tx, campaignId);
  const [campaign] = await tx
    .select({ enforceLegalityClass: campaigns.enforceLegalityClass })
    .from(campaigns)
    .where(and(eq(campaigns.id, campaignId), isNull(campaigns.deletedAt)));
  if (!campaign) throw new HTTPException(404, { message: 'Campaign not found' });
  const graph = await loadLibraryGraph(tx, campaignId);
  const { rows: allotted } = await tx.execute<{ id: string }>(
    sql`select uuidv7() as id from generate_series(1, ${submitted.length})`,
  );
  const targets = new Set<string>();
  const drafts = submitted.map((entry, index): Draft => {
    const cfg = librarySectionConfig(entry.section);
    const id = entry.id?.toLowerCase();
    const row =
      id === undefined
        ? undefined
        : ((graph[entry.section] ?? []) as unknown as Row[]).find((item) => item.id === id);
    const draft: Draft = {
      index,
      section: entry.section,
      cfg,
      submitted: entry,
      name: nameLine(entry.text)?.text.slice(0, NAME_MAX) ?? '',
      id: row?.id ?? String(allotted[index]?.id),
      row,
      problems: [],
      outcome: 'created',
    };
    if (id === undefined) return draft;
    if (!row) entryProblem(draft, `This library has no ${cfg.entityLabel} with that id.`);
    else if (targets.has(id)) entryProblem(draft, 'Another entry in this batch has the same id.');
    else if (entry.revision !== undefined && Number(row.revision) !== entry.revision)
      entryProblem(draft, 'This entry changed after you read it. Read it again first.', id);
    targets.add(id);
    return draft;
  });

  const library = new BatchLibrary(graph, drafts, campaign.enforceLegalityClass);
  const batch = new LibraryBatch(graph);
  readDrafts(drafts, library);
  settleOutcomes(drafts, library);
  const refused = () => drafts.some(({ outcome }) => outcome === 'refused');
  if (!refused()) {
    // An entry that changes identity takes its references along, so it moves after all others are saved.
    const moves = ({ section, row, body }: Draft) =>
      row !== undefined &&
      section !== 'sources' &&
      ['kind', 'key', 'sourceId'].some((field) => body && field in body);
    const changing = SAVE_ORDER.flatMap((section) =>
      drafts.filter((draft) => draft.section === section && draft.outcome !== 'unchanged'),
    );
    for (const draft of [
      ...changing.filter((draft) => !moves(draft)),
      ...changing.filter((draft) => moves(draft)),
    ])
      await saveDraft(tx, campaignId, draft, batch);
  }
  if (!refused()) validateBatch(batch.graph, drafts);
  const revisions = refused() ? undefined : await finalRevisions(tx, drafts);

  return drafts.map((draft) => {
    const { index, section, name, outcome, row, problems } = draft;
    const id = outcome === 'refused' ? row?.id : storedId(draft);
    const revision = revisions?.get(storedId(draft));
    return {
      index,
      section,
      name,
      outcome,
      ...(id ? { id } : {}),
      ...(revision === undefined ? {} : { revision }),
      problems,
    };
  });
}

/** Rolls the batch back and carries its report out of the transaction. */
class NothingWritten extends Error {
  readonly entries: LibraryTextEntryResult[];
  constructor(entries: readonly LibraryTextEntryResult[]) {
    super('nothing written');
    // Ids and revisions assigned inside the undone transaction never existed.
    this.entries = entries.map(({ id, revision, ...entry }) => ({
      ...entry,
      ...(id && entry.outcome !== 'created' ? { id } : {}),
      ...(revision !== undefined && entry.outcome === 'unchanged' ? { revision } : {}),
    }));
  }
}

const router = createOpenApiApp();
router.use('/campaigns/*', requireActiveUser);
router.use('/library/*', requireActiveUser);

router.openapi(
  createRoute({
    method: 'get',
    path: '/library/entry-lines',
    tags: ['campaigns'],
    security: [{ bearerAuth: [] }],
    summary: 'Describe how library entries are written',
    description:
      'Every line a library entry may have, by kind of entry: its label, whether it is required or may repeat, examples with their meaning, and wording that is refused with the reason. Read the kinds you are about to write before calling write_library_entries. This is generated from the reader itself, so it is always what the server accepts.',
    request: {
      query: z.object({
        sections: z
          .string()
          .max(200)
          .optional()
          .describe('Comma-separated kinds, such as "skills,traits". All kinds when omitted.'),
      }),
    },
    responses: {
      200: {
        description: 'Line reference',
        content: { 'application/json': { schema: libraryLineReference } },
      },
      400: errorResponse('Unknown kind of entry'),
    },
  }),
  (c) => {
    const wanted = c.req
      .valid('query')
      .sections?.split(',')
      .map((name) => name.trim());
    const unknown = wanted?.find((name) => !LIBRARY_SECTIONS.some((section) => section === name));
    if (unknown !== undefined)
      throw new HTTPException(400, {
        message: `No kind of entry is called “${unknown}”. Use: ${LIBRARY_SECTIONS.join(', ')}.`,
      });
    return c.json(
      libraryLineReferenceFor(LIBRARY_SECTIONS.filter((name) => !wanted || wanted.includes(name))),
      200,
    );
  },
);

router.openapi(
  createRoute({
    method: 'get',
    path: '/campaigns/{id}/library/entries',
    tags: ['campaigns'],
    security: [{ bearerAuth: [] }],
    summary: 'Read library entries as printed lines (member or owner)',
    description:
      'Library entries as the lines a book prints, in the same text write_library_entries accepts, with each id and revision. Prefer this to get_campaign_library for reading, reviewing or editing: it is shorter and can be edited and sent back. unwritable names lines whose stored rule no text can say; they are left out of the text, stay as stored when you send it back, and need the matching library_* tool to change. Narrow with section, sourceId or search, and page with limit and offset until total is reached. Entries hidden from players are returned only to the campaign owner.',
    request: { params: z.object({ id: uuid }), query: libraryTextQuery },
    responses: {
      200: {
        description: 'Entries as text',
        content: { 'application/json': { schema: libraryTextList } },
      },
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const { section, sourceId, search, limit, offset } = c.req.valid('query');
    const { campaign } = await requireCampaignMember(id, user.id);
    const owner = campaign.ownerId === user.id;
    const graph = await loadLibraryGraph(getDb() as unknown as AuditTx, id);
    const visible = Object.fromEntries(
      LIBRARY_SECTIONS.map((key) => [
        key,
        ((graph[key] ?? []) as unknown as Row[])
          .filter((row) => owner || !row.restricted)
          .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1)),
      ]),
    ) as unknown as Record<LibrarySectionKey, Row[]>;
    const context = new BatchLibrary(
      visible as unknown as LibraryGraph,
      [],
      campaign.enforceLegalityClass,
    );
    const wanted = search && canonicalLibraryKey(search);
    const matching = LIBRARY_SECTIONS.filter((key) => !section || section === key).flatMap((key) =>
      visible[key]
        .filter(
          (row) =>
            (!wanted || canonicalLibraryKey(row.name).includes(wanted)) &&
            (!sourceId || (key === 'sources' ? row.id : row.sourceId) === sourceId.toLowerCase()),
        )
        .map((row) => ({ key, row })),
    );
    return c.json(
      {
        total: matching.length,
        entries: matching.slice(offset, offset + limit).map(({ key, row }) => {
          const { text, unwritable } = writeEntryDocument(
            key,
            librarySectionConfig(key).rowToCreate(row as never) as EntryFields,
            context,
          );
          return {
            section: key,
            id: row.id,
            revision: Number(row.revision),
            name: row.name,
            text,
            unwritable: ENTRY_LINES[key]
              .filter((line) => unwritable.includes(line.id))
              .map((line) => line.label),
          };
        }),
      },
      200,
    );
  },
);

router.openapi(
  createRoute({
    method: 'post',
    path: '/campaigns/{id}/library/entries',
    tags: ['campaigns'],
    security: [{ bearerAuth: [] }],
    summary: 'Check or write library entries as printed lines (owner only)',
    description: `Add or replace up to ${LIBRARY_TEXT_LIMITS.entries} library entries of any kind, written as the lines a book prints. Use this rather than the library_* tools for new content and for every import; call get_library_line_reference first for the lines each kind has. Send checkOnly: true, correct each reported line, then send the same entries without it. The batch is all or nothing: one refused entry means nothing is saved. Entries may name each other and cite books added in the same batch, in any order. An entry is identified by its name, its book and, for traits, its type. One that already exists is refused unless you give its id, and a replacement must be the whole entry, because lines you leave out are removed. The same name from another book is a separate edition. Sending an entry that is already stored exactly is reported as unchanged. A book abbreviation that is not in the library is refused: add the book as a sources entry, in this batch if you like. Characters keep the prices they paid; copies of changed traits and skills pick up the new rules. Give each write its own idempotencyKey and repeat the same arguments with it after a lost response. A check needs no key: it saves nothing and always reads the library as it is now.`,
    request: {
      params: z.object({ id: uuid }),
      body: { required: true, content: { 'application/json': { schema: libraryTextWrite } } },
    },
    responses: {
      200: {
        description: 'Checked or written, entry by entry',
        content: { 'application/json': { schema: libraryTextResult } },
      },
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
      409: errorResponse('The library changed at the same time'),
      422: {
        description: 'Nothing was written because at least one entry was refused',
        content: { 'application/json': { schema: libraryTextRefusal } },
      },
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const { checkOnly, entries } = c.req.valid('json');
    await requireCampaignOwner(id, user.id);
    const outcome = await withAudit(user.id, randomUUID(), async (tx) => {
      const results = await applyLibraryText(tx, id, entries);
      if (
        checkOnly ||
        results.some((entry) => entry.outcome === 'refused') ||
        results.every((entry) => entry.outcome === 'unchanged')
      )
        throw new NothingWritten(results);
      return results;
    }).catch((error: unknown) => {
      if (error instanceof NothingWritten) return error;
      if (isUniqueViolation(error))
        throw new HTTPException(409, {
          message: 'An entry with that name and book already exists',
        });
      throw error;
    });
    if (!(outcome instanceof NothingWritten)) {
      await publishLibraryInvalidation(id);
      return c.json({ written: true, entries: outcome }, 200);
    }
    const refused = outcome.entries.filter((entry) => entry.outcome === 'refused').length;
    if (refused && !checkOnly)
      return c.json(
        {
          error: `Nothing was written: ${refused} of ${entries.length} entries need correcting.`,
          entries: outcome.entries,
        },
        422,
      );
    return c.json({ written: false, entries: outcome.entries }, 200);
  },
);

export const campaignLibraryTextRouter = router;
