import { z } from '@hono/zod-openapi';
import { librarySectionKey } from './campaignLibrary.ts';
import { revision, uuid } from './common.ts';

/** Library entries as printed lines: the document agents and scripts read and write. */
export const LIBRARY_TEXT_LIMITS = { entries: 100, characters: 40_000, page: 200 } as const;

export const libraryTextWrite = z
  .object({
    checkOnly: z
      .boolean()
      .default(false)
      .describe('Read and validate everything exactly as a write would, then save nothing.'),
    entries: z
      .array(
        z
          .object({
            section: librarySectionKey,
            text: z
              .string()
              .min(1)
              .max(LIBRARY_TEXT_LIMITS.characters)
              .describe(
                'The whole entry: “Name: …”, one line per rule as “Label: text”, a blank line, then the description.',
              ),
            id: uuid
              .optional()
              .describe(
                'The existing entry to replace. Omit to add one. Lines left out of a replacement are removed.',
              ),
            revision: revision
              .optional()
              .describe('Revision the entry had when read. Refused if it changed since.'),
          })
          .strict()
          .refine((entry) => entry.id !== undefined || entry.revision === undefined, {
            message: 'A revision needs the id of the entry it belongs to.',
            path: ['revision'],
          }),
      )
      .min(1)
      .max(LIBRARY_TEXT_LIMITS.entries),
  })
  .strict()
  .openapi('LibraryTextWrite');
export type LibraryTextWrite = z.infer<typeof libraryTextWrite>;

export const libraryTextProblem = z
  .object({
    line: z
      .number()
      .int()
      .nonnegative()
      .describe('Line of the submitted text, from 1; 0 when a line is missing.'),
    label: z.string().describe('The kind of line, such as Defaults.'),
    start: z.number().int().nonnegative().describe('First character of the part, from 0.'),
    end: z.number().int().nonnegative(),
    excerpt: z.string().describe('The part that could not be accepted.'),
    message: z.string(),
    fixes: z
      .array(z.object({ label: z.string(), line: z.string() }))
      .describe('Likely corrections, each with the whole corrected line.'),
    existingId: uuid.optional().describe('The entry already in the library with this identity.'),
  })
  .openapi('LibraryTextProblem');
export type LibraryTextProblem = z.infer<typeof libraryTextProblem>;

export const libraryTextEntryResult = z
  .object({
    index: z.number().int().nonnegative().describe('Position in the submitted entries.'),
    section: librarySectionKey,
    name: z.string(),
    outcome: z
      .enum(['created', 'updated', 'unchanged', 'refused'])
      .describe('What was done, or what would be done when nothing was written.'),
    id: uuid.optional(),
    revision: revision.optional(),
    problems: z.array(libraryTextProblem),
  })
  .openapi('LibraryTextEntryResult');
export type LibraryTextEntryResult = z.infer<typeof libraryTextEntryResult>;

export const libraryTextResult = z
  .object({
    written: z.boolean().describe('False after a check, or when every entry was unchanged.'),
    entries: z.array(libraryTextEntryResult),
  })
  .openapi('LibraryTextResult');
/** A refused write: the same per-entry report, with nothing saved. */
export const libraryTextRefusal = z
  .object({ error: z.string(), entries: z.array(libraryTextEntryResult).optional() })
  .openapi('LibraryTextRefusal');

export const libraryTextQuery = z.object({
  section: librarySectionKey.optional().describe('Only this kind of entry.'),
  sourceId: uuid.optional().describe('Only entries citing this book.'),
  search: z.string().trim().min(1).max(120).optional().describe('Name contains this text.'),
  limit: z.coerce.number().int().min(1).max(LIBRARY_TEXT_LIMITS.page).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export const libraryTextList = z
  .object({
    total: z.number().int().nonnegative().describe('Matching entries before limit and offset.'),
    entries: z.array(
      z.object({
        section: librarySectionKey,
        id: uuid,
        revision,
        name: z.string(),
        text: z.string(),
        unwritable: z
          .array(z.string())
          .describe(
            'Labels of lines whose stored rule no text can say. They are missing from the text and kept as stored when it is written back.',
          ),
      }),
    ),
  })
  .openapi('LibraryTextList');

export const libraryLineReference = z
  .object({
    format: z.array(z.string()).describe('How every entry is written.'),
    sections: z.array(
      z.object({
        section: librarySectionKey,
        lines: z.array(
          z.object({
            label: z.string(),
            required: z.boolean(),
            repeats: z.boolean().describe('Several lines of this kind may be written.'),
            names: z
              .array(librarySectionKey)
              .describe('Kinds of entry this line may name. A name must exist or be quoted.'),
            examples: z.array(z.object({ text: z.string(), means: z.string() })),
            refused: z
              .array(z.object({ text: z.string(), because: z.string() }))
              .describe('Wording that is not accepted, with the message it gets.'),
          }),
        ),
      }),
    ),
  })
  .openapi('LibraryLineReference');
export type LibraryLineReference = z.infer<typeof libraryLineReference>;
