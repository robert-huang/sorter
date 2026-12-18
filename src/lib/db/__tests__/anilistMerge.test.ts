import { describe, expect, it } from 'vitest';
import type { Database } from '@sqlite.org/sqlite-wasm';
import '../../importers/anilist/anilistSource';
import {
  anilistSourceDescriptor,
  ensureAnilistSourceRegistered,
} from '../../importers/anilist/anilistSource';
import {
  openTestAnilistDb,
  seedMediaRow,
  TEST_ANILIST_NOW,
} from '../../importers/anilist/__tests__/testAnilistDb';
import { openDbFromBytes, serializeDb } from '../dbBytes';
import { pullMerge } from '../merge';
import { getTestSqlite } from './testSqlite';

function exportAndClose(
  sqlite3: Awaited<ReturnType<typeof getTestSqlite>>,
  db: Database,
): Uint8Array {
  const bytes = serializeDb(sqlite3, db);
  db.close();
  return bytes;
}

describe('pullMerge — anilist media relations', () => {
  it.each([true, false])('respects empty refreshes and newer individual edits (remote newer: %s)', async (remoteNewer) => {
    ensureAnilistSourceRegistered();
    const sqlite = await getTestSqlite();
    const old = await openTestAnilistDb();
    const fresh = await openTestAnilistDb();
    for (const db of [old, fresh]) {
      seedMediaRow(db, 50);
      seedMediaRow(db, 51);
      db.exec(`INSERT INTO anilist_user (id, name, fetched_at, updated_at)
        VALUES (1, 'one', 0, 0), (2, 'two', 0, 0)`);
    }
    old.exec(`
      INSERT INTO media_relation VALUES (50, 51, 'SEQUEL');
      INSERT INTO media_relations_expansion (media_id, fetched_at) VALUES (50, 10);
      INSERT INTO media_list_entry (anilist_user_id, media_id, status, fetched_at, updated_at)
        VALUES (1, 50, 'COMPLETED', 10, 10), (1, 51, 'COMPLETED', 30, 30), (2, 50, 'COMPLETED', 10, 10);
    `);
    fresh.exec(`
      INSERT INTO media_relations_expansion (media_id, fetched_at) VALUES (50, 20);
      INSERT INTO _meta (key, value) VALUES ('last_full_refresh:1:ANIME', '20');
    `);
    const older = exportAndClose(sqlite, old);
    const newer = exportAndClose(sqlite, fresh);
    const merge = (a: Uint8Array, b: Uint8Array) => pullMerge(sqlite, a, anilistSourceDescriptor.id, b);
    const result = remoteNewer ? merge(older, newer) : merge(newer, older);
    for (const bytes of [result, merge(result, older)]) {
      const db = openDbFromBytes(sqlite, bytes);
      try {
        expect(db.selectObjects('SELECT * FROM media_relation')).toEqual([]);
        expect(db.selectObjects('SELECT anilist_user_id, media_id FROM media_list_entry ORDER BY 1')).toEqual([
          { anilist_user_id: 1, media_id: 51 }, { anilist_user_id: 2, media_id: 50 },
        ]);
      } finally {
        db.close();
      }
    }
  });

  it('unions disjoint relation edges from local and remote', async () => {
    ensureAnilistSourceRegistered();
    const sqlite3 = await getTestSqlite();
    const localDb = await openTestAnilistDb();
    seedMediaRow(localDb, 50);
    seedMediaRow(localDb, 51);
    localDb.exec(
      `INSERT INTO media_relation (from_media_id, to_media_id, relation_type)
         VALUES (?, ?, ?)`,
      { bind: [50, 51, 'SEQUEL'] },
    );
    const localBytes = exportAndClose(sqlite3, localDb);

    const remoteDb = await openTestAnilistDb();
    seedMediaRow(remoteDb, 50);
    seedMediaRow(remoteDb, 52);
    remoteDb.exec(
      `INSERT INTO media_relation (from_media_id, to_media_id, relation_type)
         VALUES (?, ?, ?)`,
      { bind: [50, 52, 'PREQUEL'] },
    );
    const remoteBytes = exportAndClose(sqlite3, remoteDb);

    const mergedBytes = pullMerge(sqlite3, localBytes, anilistSourceDescriptor.id, remoteBytes);
    const mergedDb = openDbFromBytes(sqlite3, mergedBytes);
    try {
      const edges = mergedDb.selectObjects(
        `SELECT to_media_id, relation_type
           FROM media_relation
          WHERE from_media_id = 50
          ORDER BY to_media_id`,
      );
      expect(edges).toEqual([
        { to_media_id: 51, relation_type: 'SEQUEL' },
        { to_media_id: 52, relation_type: 'PREQUEL' },
      ]);
    } finally {
      mergedDb.close();
    }
  });

  it('keeps the newer media_relations_expansion marker for the same seed', async () => {
    ensureAnilistSourceRegistered();
    const sqlite3 = await getTestSqlite();
    const localDb = await openTestAnilistDb();
    seedMediaRow(localDb, 50);
    localDb.exec(
      `INSERT INTO media_relations_expansion (media_id, fetched_at) VALUES (?, ?)`,
      { bind: [50, 100] },
    );
    const localBytes = exportAndClose(sqlite3, localDb);

    const remoteDb = await openTestAnilistDb();
    seedMediaRow(remoteDb, 50);
    remoteDb.exec(
      `INSERT INTO media_relations_expansion (media_id, fetched_at) VALUES (?, ?)`,
      { bind: [50, TEST_ANILIST_NOW] },
    );
    const remoteBytes = exportAndClose(sqlite3, remoteDb);

    const mergedBytes = pullMerge(sqlite3, localBytes, anilistSourceDescriptor.id, remoteBytes);
    const mergedDb = openDbFromBytes(sqlite3, mergedBytes);
    try {
      const marker = mergedDb.selectObject(
        'SELECT fetched_at FROM media_relations_expansion WHERE media_id = 50',
      );
      expect(marker?.fetched_at).toBe(TEST_ANILIST_NOW);
    } finally {
      mergedDb.close();
    }
  });
});

describe('pullMerge — local graph expansion state', () => {
  it('does not merge cast markers without their unmerged junction rows', async () => {
    ensureAnilistSourceRegistered();
    const sqlite3 = await getTestSqlite();
    const localDb = await openTestAnilistDb();
    seedMediaRow(localDb, 50);
    localDb.exec(
      `INSERT INTO media_cast_expansion (
         media_id, language, fetched_at, staff_fetched_at, staff_complete
       ) VALUES (50, 'JAPANESE', 100, 100, 1)`,
    );
    const localBytes = exportAndClose(sqlite3, localDb);

    const remoteDb = await openTestAnilistDb();
    seedMediaRow(remoteDb, 50);
    seedMediaRow(remoteDb, 51);
    remoteDb.exec(
      `INSERT INTO media_cast_expansion (
         media_id, language, fetched_at, staff_fetched_at, staff_complete
       ) VALUES
         (50, 'JAPANESE', 200, 200, 1),
         (51, 'JAPANESE', 200, 200, 1)`,
    );
    const remoteBytes = exportAndClose(sqlite3, remoteDb);

    const mergedBytes = pullMerge(
      sqlite3,
      localBytes,
      anilistSourceDescriptor.id,
      remoteBytes,
    );
    const mergedDb = openDbFromBytes(sqlite3, mergedBytes);
    try {
      expect(
        mergedDb.selectObjects(
          `SELECT media_id, staff_fetched_at
             FROM media_cast_expansion
            ORDER BY media_id`,
        ),
      ).toEqual([{ media_id: 50, staff_fetched_at: 100 }]);
    } finally {
      mergedDb.close();
    }
  });
});
