import type { Table } from 'dexie';
import type { LibrarySectionKey } from '../../shared/schemas/campaignLibrary.ts';
import type { EntityClass } from '../../shared/schemas/sync.ts';
import {
  LIBRARY_STORE_BY_SECTION,
  type LocalLibraryEntry,
  type LocalLibraryItem,
  getLocalDb,
  storeForEntityClass,
} from './dexie.ts';

/**
 * Read just the requested campaign section, with the same numbers in every
 * consumer. Inside a live query the array and rows are shared with other
 * subscribers: copy before sorting or changing them.
 */
export async function readLibraryRows<K extends LibrarySectionKey>(
  campaignId: string,
  section: K,
): Promise<LocalLibraryEntry<K>[]> {
  const rows = await getLocalDb()
    .table<LocalLibraryEntry<K>, string>(LIBRARY_STORE_BY_SECTION[section])
    .where('campaignId')
    .equals(campaignId)
    .toArray();
  if (section !== 'items') return rows;
  // Cursor rows carry PostgreSQL decimal strings. The section fixes the row
  // type, but TypeScript cannot narrow K here.
  return (rows as LocalLibraryItem[]).map((item) => ({
    ...item,
    cost: Number(item.cost),
    weightLbs: Number(item.weightLbs),
    hideawayCapacityLbs: Number(item.hideawayCapacityLbs),
  })) as LocalLibraryEntry<K>[];
}

type SyncRow = { id: string; revision: number; [key: string]: unknown };

/** One store lookup for cursor reads and local-first outbox writes. */
export function syncEntityTable(entityClass: EntityClass): Table<SyncRow, string> | null {
  const store = storeForEntityClass(entityClass);
  if (!store) return null;
  return getLocalDb()[store] as unknown as Table<SyncRow, string>;
}

export function writableSyncEntityTable(entityClass: EntityClass): Table<SyncRow, string> {
  const table = syncEntityTable(entityClass);
  if (!table) throw new Error(`No local writer for ${entityClass}`);
  return table;
}

export async function readSyncEntity(
  entityClass: EntityClass,
  entityId: string,
): Promise<SyncRow | undefined> {
  return syncEntityTable(entityClass)?.get(entityId);
}

export async function updateSyncEntity(
  entityClass: EntityClass,
  entityId: string,
  updates: Record<string, unknown>,
): Promise<void> {
  await writableSyncEntityTable(entityClass).update(entityId, updates);
}

export async function deleteSyncEntity(entityClass: EntityClass, entityId: string): Promise<void> {
  await writableSyncEntityTable(entityClass).delete(entityId);
}

export async function stampSyncEntityRevision(
  entityClass: EntityClass,
  entityId: string,
  revision: number,
): Promise<void> {
  const db = getLocalDb();
  const table = writableSyncEntityTable(entityClass);
  await db.transaction('rw', table, async () => {
    await table
      .where(':id')
      .equals(entityId)
      .modify((existing) => {
        if (existing.revision < revision) existing.revision = revision;
      });
  });
}
