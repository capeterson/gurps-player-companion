import { DrizzleQueryError } from 'drizzle-orm/errors';

/**
 * Helpers for translating Postgres driver errors into HTTP-meaningful
 * shapes.  Drizzle wraps the underlying `pg` error, which carries the
 * SQLSTATE on `.code`, in a `DrizzleQueryError` whose message embeds the
 * failed SQL and its parameters.
 *
 * Reference: https://www.postgresql.org/docs/current/errcodes-appendix.html
 */

export const PG_UNIQUE_VIOLATION = '23505';

export const PG_INSUFFICIENT_PRIVILEGE = '42501';

interface PgErrorShape {
  code?: string;
  constraint?: string;
  hint?: string;
}

/** The driver error behind a Drizzle query failure; other errors pass through. */
export function driverError(err: unknown): unknown {
  return err instanceof DrizzleQueryError && err.cause !== undefined ? err.cause : err;
}

function pgError(err: unknown): PgErrorShape | null {
  const cause = driverError(err);
  if (cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string') {
    return cause as PgErrorShape;
  }
  return null;
}

export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const pg = pgError(err);
  if (!pg || pg.code !== PG_UNIQUE_VIOLATION) return false;
  if (constraint && pg.constraint !== constraint) return false;
  return true;
}

/** Raised by the database guards that keep the guest preview campaign read-only. */
export function isPreviewReadOnlyViolation(err: unknown): boolean {
  const pg = pgError(err) ?? pgError((err as { cause?: unknown } | null)?.cause);
  return pg?.code === PG_INSUFFICIENT_PRIVILEGE && pg.hint === 'preview_read_only';
}
