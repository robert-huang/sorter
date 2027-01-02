/**
 * AniList per-type list importer (Scope B). One pass = one user × one
 * MediaType (`ANIME` or `MANGA`) per the plan's per-type design: the user
 * picks `Import Anime` or `Import Manga` independently so each type's
 * scrape-lock acquisition, request cost, and refresh cadence is isolated.
 *
 * `username` is a REQUIRED parameter — the importer is fully decoupled
 * from any notion of an "active" user, so a friend's list can be
 * imported into the same DB as your own. Each call:
 *
 *   1. Resolves `username` → AniList User.id via {@link RESOLVE_USER_QUERY}
 *      and upserts the `anilist_user` row, capturing the stable id.
 *      Unknown usernames raise {@link AnilistUnknownUserError}.
 *   2. Acquires the per-source scrape lock (NOT per-user — AniList rate
 *      limits by IP, so two users importing simultaneously would just
 *      throttle each other anyway).
 *   3. Fetches every chunk of the user's list via
 *      {@link LIST_COLLECTION_QUERY} (MediaListCollection, max 500
 *      entries per chunk) into memory. Reusable media/studio/tag data is
 *      committed after each chunk; user-list rows remain untouched until
 *      every chunk succeeds. Refreshes the scrape lock between chunks.
 *      For nearly all users this is 1-2 requests total. See the query
 *      docstring for why we abandoned the per-page `Page.mediaList`
 *      path (TL;DR: `UPDATED_TIME_DESC` pagination was unstable on
 *      bulk-edited tie-timestamps, dropping ~half of one user's list).
 *   4. Single transactional batch at the end (all writes scoped to
 *      `(anilist_user_id, type)`):
 *        a. DELETE every `media_list_entry` row for this user where the
 *           referenced media is of this type. Cascades to
 *           `media_custom_list_membership` via FK so memberships clear
 *           automatically.
 *        b. UPSERT `anilist_user` (id, name, fetched_at, updated_at) so
 *           renames are reflected.
 *        c. UPSERT parent metadata (studio, tag, media) deduped across
 *           the whole import.
 *        d. Junction rebuild: DELETE + INSERT `media_studio` /
 *           `media_tag` for every media we just imported so a
 *           tag/studio removed on AniList disappears locally.
 *        e. INSERT fresh `media_list_entry` rows.
 *        f. UPSERT every `custom_list` (user, name, type) tuple
 *           referenced by the imported entries.
 *        g. INSERT `media_custom_list_membership` rows.
 *        h. GC `custom_list` rows for this user/type that have no
 *           memberships (handles list renames + list deletions).
 *        i. Stamp `_meta.last_full_refresh:<USER_ID>:<TYPE>`.
 *   5. Fire `onAutoPushRequested` so the cloud panel can push the fresh
 *      `anilist.sqlite` to Drive.
 *   6. Release the scrape lock.
 *
 * **Why user-list rows have no mid-import checkpoint**:
 *
 * AniList sorts `mediaList` by `UPDATED_TIME_DESC`. When the user adds
 * or edits an entry it jumps to the top of page 1 and shifts every
 * later entry down a slot. So "page 3" yesterday is a different set
 * of entries than "page 3" today. A page-level resume checkpoint
 * would either silently miss newly-changed entries or re-fetch entries
 * that just shifted down — neither is safe. The fix is to fetch
 * everything fresh on every import; the cost is small enough (≈9 req
 * for an average 600-entry user) that retry-from-scratch is the right
 * trade-off vs the data-correctness risk.
 *
 * The same property gives us "removed-from-list entries actually
 * disappear locally" for free — the wipe in step 4a clears stale rows
 * the new import doesn't re-INSERT.
 *
 * Media rows themselves are NOT deleted on wipe — they may still be
 * referenced by another user's `media_list_entry`, by `media_favourite`,
 * by `media_character`, or by other junctions. Garbage-collecting
 * orphaned media is left to a future sweep.
 */

import {
  acquireScrapeLock,
  refreshScrapeLock,
  releaseScrapeLock,
} from '../../db/syncManifest';
import { ANILIST_SOURCE_ID } from './anilistSource';
import { captureScoreStatement, listSnapshot, recordScore } from './activityHistory';
import {
  execStatementGroupsInChunks,
  type AnilistImportContext,
  type SqlBindable,
} from './context';
import { buildSetMetaStmt, lastFullRefreshKey } from './meta';
import { emitProgress } from './progress';
import {
  collectCustomListIdentities,
  mapAnilistUserRow,
  mapMediaListEntryRow,
  mapMediaRow,
  mapMediaStudioRows,
  mapMediaTagRows,
  mapStudioRows,
  mapTagRows,
} from './mappers';
import { LIST_COLLECTION_QUERY, RESOLVE_USER_QUERY } from './queries';
import type {
  AnilistListCollectionResponse,
  AnilistMediaListEntryGql,
  AnilistMediaType,
  AnilistUserResolveResponse,
  AnilistUserRow,
  MediaListEntryRow,
  MediaRow,
  StudioRow,
  TagRow,
} from './types';

/**
 * Default chunk size for `MediaListCollection`. AniList's documented
 * max is 500 entries per chunk. We always request the max because
 * fewer requests = fewer chances of 429 within an import.
 */
export const DEFAULT_LIST_CHUNK_SIZE = 500;

/** Thrown when another tab / call already holds the scrape lock for this source. */
export class AnilistScrapeLockHeldError extends Error {
  readonly sourceId: string;
  constructor(sourceId: string) {
    super(
      `AniList scrape already in progress for source '${sourceId}'. Wait for it to finish or close the other tab.`,
    );
    this.name = 'AnilistScrapeLockHeldError';
    this.sourceId = sourceId;
  }
}

/**
 * Thrown when AniList's `User(name:)` resolution returns `null`. The
 * caller passed a username AniList has no record of (typo, deleted
 * account, …). The importer aborts before acquiring the scrape lock
 * so the user can retry without waiting.
 */
export class AnilistUnknownUserError extends Error {
  readonly username: string;
  constructor(username: string) {
    super(`AniList has no user named '${username}'. Check the spelling and try again.`);
    this.name = 'AnilistUnknownUserError';
    this.username = username;
  }
}

export type ImportAnilistListOptions = {
  username: string;
  type: AnilistMediaType;
  /**
   * `perChunk` argument forwarded to `MediaListCollection`. Defaults to
   * {@link DEFAULT_LIST_CHUNK_SIZE} (AniList's documented max).
   */
  perChunk?: number;
  /** Abort between list chunks — leaves the local DB untouched mid-fetch. */
  abortSignal?: AbortSignal;
};

export type ImportAnilistListResult = {
  type: AnilistMediaType;
  /** AniList User.id resolved from the requested username. */
  anilistUserId: number;
  /** Username the importer ran against (echoed for caller bookkeeping). */
  username: string;
  /**
   * Number of `MediaListCollection` chunks fetched. Usually 1, sometimes
   * 2 for users with >500 entries. Caller bookkeeping; not used by the
   * importer itself.
   */
  chunksFetched: number;
  /** Total list entries written in the final wipe-and-rebuild batch. */
  entriesWritten: number;
};

// ──────────────────────────────────────────────────────────────────────
// SQL helpers
// ──────────────────────────────────────────────────────────────────────

/**
 * Build an UPSERT statement (`INSERT … ON CONFLICT(pk) DO UPDATE`) from a
 * column list. PK columns are excluded from the SET clause since updating
 * them to themselves would be a no-op (and SQLite forbids updating PK
 * columns in ON CONFLICT clauses anyway).
 */
function buildUpsertSql(
  table: string,
  pkCols: string[],
  allCols: string[],
  updateOverrides: Record<string, string> = {},
): string {
  const placeholders = allCols.map(() => '?').join(', ');
  const updates = allCols
    .filter((c) => !pkCols.includes(c))
    .map((c) => `${c} = ${updateOverrides[c] ?? `excluded.${c}`}`)
    .join(', ');
  return `INSERT INTO ${table} (${allCols.join(', ')}) VALUES (${placeholders}) ` +
    `ON CONFLICT(${pkCols.join(', ')}) DO UPDATE SET ${updates}`;
}

const MEDIA_COLS = [
  'id',
  'type',
  'title_english',
  'title_romaji',
  'title_native',
  'cover_image',
  'format',
  'source',
  'source_fetched_at',
  'id_mal',
  'id_mal_fetched_at',
  'status',
  'episodes',
  'chapters',
  'start_year',
  'start_month',
  'start_day',
  'end_year',
  'end_month',
  'end_day',
  'season',
  'season_year',
  'mean_score',
  'favourites',
  'country_of_origin',
  'genres_json',
  'synonyms_json',
  'studios_fetched_at',
  'fetched_at',
  'updated_at',
] as const;

type MediaMetadataColumn = Exclude<
  (typeof MEDIA_COLS)[number],
  'studios_fetched_at'
>;

const MEDIA_METADATA_COLS = MEDIA_COLS.filter(
  (column): column is MediaMetadataColumn => column !== 'studios_fetched_at',
);

const MEDIA_LIST_ENTRY_COLS = [
  'anilist_user_id',
  'media_id',
  'score',
  'status',
  'repeat',
  'started_year',
  'started_month',
  'started_day',
  'completed_year',
  'completed_month',
  'completed_day',
  'anilist_created_at',
  'anilist_updated_at',
  'notes',
  'fetched_at',
  'updated_at',
] as const;

const ANILIST_USER_COLS = ['id', 'name', 'fetched_at', 'updated_at'] as const;
const CUSTOM_LIST_COLS = [
  'anilist_user_id',
  'name',
  'media_type',
  'fetched_at',
  'updated_at',
] as const;

/** Queries that don't select `idMal` (relations, favourites) must not wipe a stored one. */
const MEDIA_ID_MAL_OVERRIDES: Record<string, string> = {
  id_mal:
    'CASE WHEN excluded.id_mal_fetched_at IS NULL THEN media.id_mal ELSE excluded.id_mal END',
  id_mal_fetched_at: 'COALESCE(excluded.id_mal_fetched_at, media.id_mal_fetched_at)',
};

export const MEDIA_UPSERT_SQL = buildUpsertSql(
  'media',
  ['id'],
  [...MEDIA_COLS],
  MEDIA_ID_MAL_OVERRIDES,
);
export const MEDIA_METADATA_UPSERT_SQL = buildUpsertSql(
  'media',
  ['id'],
  MEDIA_METADATA_COLS,
  MEDIA_ID_MAL_OVERRIDES,
);
export const STUDIO_UPSERT_SQL = buildUpsertSql('studio', ['id'], ['id', 'name', 'fetched_at']);
export const TAG_UPSERT_SQL = buildUpsertSql('tag', ['name'], ['name', 'fetched_at']);
export const ANILIST_USER_UPSERT_SQL = buildUpsertSql(
  'anilist_user',
  ['id'],
  [...ANILIST_USER_COLS],
);
export const CUSTOM_LIST_UPSERT_SQL = buildUpsertSql(
  'custom_list',
  ['anilist_user_id', 'name', 'media_type'],
  [...CUSTOM_LIST_COLS],
);
// Private to importer — favourites uses a different schema for its entries.
// Plain INSERT would also work (wipe runs first) but UPSERT keeps the
// statement reusable if a future revision drops the wipe.
const MEDIA_LIST_ENTRY_UPSERT_SQL = buildUpsertSql(
  'media_list_entry',
  ['anilist_user_id', 'media_id'],
  [...MEDIA_LIST_ENTRY_COLS],
);

export function mediaRowToParams(row: MediaRow): SqlBindable[] {
  return MEDIA_COLS.map((c) => {
    if (c === 'source') {
      return row.source ?? null;
    }
    if (c === 'source_fetched_at') {
      return row.source_fetched_at ?? null;
    }
    if (c === 'id_mal' || c === 'id_mal_fetched_at') {
      return row[c] ?? null;
    }
    if (c === 'studios_fetched_at') {
      return row.studios_fetched_at ?? null;
    }
    return row[c];
  });
}

export function mediaMetadataRowToParams(row: MediaRow): SqlBindable[] {
  return MEDIA_METADATA_COLS.map((column) => {
    if (column === 'source') {
      return row.source ?? null;
    }
    if (column === 'source_fetched_at') {
      return row.source_fetched_at ?? null;
    }
    if (column === 'id_mal' || column === 'id_mal_fetched_at') {
      return row[column] ?? null;
    }
    return row[column];
  });
}

export async function persistMediaGraphCheckpoint(
  ctx: AnilistImportContext,
  mediaNodes: readonly AnilistMediaListEntryGql['media'][],
  options: { studiosAuthoritative?: boolean; tagsAuthoritative?: boolean } = {},
): Promise<void> {
  if (mediaNodes.length === 0) {
    return;
  }

  const studiosAuthoritative = options.studiosAuthoritative ?? true;
  const tagsAuthoritative = options.tagsAuthoritative ?? true;
  const now = ctx.now();
  const uniqueMedia = new Map(mediaNodes.map((media) => [media.id, media]));
  const studios = new Map<number, StudioRow>();
  const tags = new Map<string, TagRow>();
  const statements: Statement[] = [];

  for (const media of uniqueMedia.values()) {
    if (studiosAuthoritative) {
      for (const studio of mapStudioRows(media, now)) {
        studios.set(studio.id, studio);
      }
    }
    if (tagsAuthoritative) {
      for (const tag of mapTagRows(media, now)) {
        tags.set(tag.name, tag);
      }
    }
  }

  for (const studio of studios.values()) {
    statements.push({
      sql: STUDIO_UPSERT_SQL,
      params: [studio.id, studio.name, studio.fetched_at],
    });
  }
  for (const tag of tags.values()) {
    statements.push({ sql: TAG_UPSERT_SQL, params: [tag.name, tag.fetched_at] });
  }
  for (const media of uniqueMedia.values()) {
    const row = mapMediaRow(media, now);
    statements.push({
      sql: studiosAuthoritative ? MEDIA_UPSERT_SQL : MEDIA_METADATA_UPSERT_SQL,
      params: studiosAuthoritative
        ? mediaRowToParams(row)
        : mediaMetadataRowToParams(row),
    });
  }

  // One group per media keeps its junction DELETE + INSERTs in one transaction.
  const junctionGroups: Statement[][] = [];
  for (const media of uniqueMedia.values()) {
    const group: Statement[] = [];
    if (studiosAuthoritative) {
      group.push({ sql: 'DELETE FROM media_studio WHERE media_id = ?', params: [media.id] });
      for (const row of mapMediaStudioRows(media)) {
        group.push({
          sql: 'INSERT INTO media_studio (media_id, studio_id, sort_order, is_main) VALUES (?, ?, ?, ?)',
          params: [row.media_id, row.studio_id, row.sort_order, row.is_main],
        });
      }
      group.push({
        sql: 'UPDATE media SET studios_fetched_at = ? WHERE id = ?',
        params: [now, media.id],
      });
    }
    if (tagsAuthoritative) {
      group.push({ sql: 'DELETE FROM media_tag WHERE media_id = ?', params: [media.id] });
      for (const row of mapMediaTagRows(media)) {
        group.push({
          sql: 'INSERT INTO media_tag (media_id, tag_name, rank) VALUES (?, ?, ?)',
          params: [row.media_id, row.tag_name, row.rank],
        });
      }
    }
    if (group.length > 0) junctionGroups.push(group);
  }

  await execStatementGroupsInChunks(ctx.db, [
    ...statements.map((statement) => [statement]),
    ...junctionGroups,
  ]);
  if (ctx.onDirtyIncrement) {
    await ctx.onDirtyIncrement();
  }
}

function listEntryRowToParams(row: MediaListEntryRow): SqlBindable[] {
  return MEDIA_LIST_ENTRY_COLS.map((c) => row[c]);
}

function anilistUserRowToParams(row: AnilistUserRow): SqlBindable[] {
  return ANILIST_USER_COLS.map((c) => row[c]);
}

// ──────────────────────────────────────────────────────────────────────
// Final-batch builder (wipe + reinsert)
// ──────────────────────────────────────────────────────────────────────

type Statement = { sql: string; params: readonly SqlBindable[] };

/**
 * Dedup a list of `mediaList` entries by `media.id` keeping the FIRST
 * occurrence. See callers for why duplicates can happen (AniList
 * pagination-during-mutation) and why first-wins is the right tie-break.
 */
function dedupEntriesByMediaId(
  entries: AnilistMediaListEntryGql[],
): AnilistMediaListEntryGql[] {
  if (entries.length < 2) return entries;
  const seen = new Set<number>();
  const out: AnilistMediaListEntryGql[] = [];
  for (const e of entries) {
    if (seen.has(e.media.id)) continue;
    seen.add(e.media.id);
    out.push(e);
  }
  return out;
}

/**
 * Build the single transactional batch that wipes (user, type)'s list
 * entries and rewrites every row from the accumulated entries. Returns
 * statements in the order they must execute:
 *
 *   1. Upsert `anilist_user` so renames stick and the FK below resolves.
 *   2. Wipe `media_list_entry` for (user, type). Cascades to
 *      `media_custom_list_membership` via FK.
 *   3. Insert fresh `media_list_entry` rows. Shared media parents already
 *      exist because each fetched chunk was checkpointed before the next.
 *   4. Upsert `custom_list` rows for every (user, name, type) referenced.
 *   5. Insert `media_custom_list_membership` rows.
 *   6. GC orphan `custom_list` rows for this (user, type) — handles list
 *      renames and deletions on AniList side.
 *   7. Stamp `_meta.last_full_refresh:<USER_ID>:<TYPE>`.
 */
function buildListImportStatements(
  entries: AnilistMediaListEntryGql[],
  anilistUser: AnilistUserRow,
  type: AnilistMediaType,
  now: number,
): Statement[] {
  // Dedup by media.id BEFORE anything else. Every downstream loop
  // (parent metadata, junctions, list entries, custom-list memberships)
  // assumes one row per media; a duplicate would blow PK / UNIQUE
  // constraints on `media_list_entry`, `media_studio`, `media_tag`,
  // and `media_custom_list_membership` simultaneously.
  //
  // Duplicates can arrive from:
  //   - Pagination overlap during AniList list mutations (UPDATED_TIME_DESC
  //     re-orders entries between pages while the importer is mid-fetch).
  //   - A retry path that re-injected an in-flight page.
  // Keep FIRST occurrence — earlier pages are the most recently updated
  // snapshot in AniList's UPDATED_TIME_DESC ordering.
  entries = dedupEntriesByMediaId(entries);

  const stmts: Statement[] = [];

  // 1. Upsert the user row first so the FK on media_list_entry resolves
  //    on a freshly-installed DB. Refreshing name covers AniList renames.
  stmts.push({
    sql: ANILIST_USER_UPSERT_SQL,
    params: anilistUserRowToParams(anilistUser),
  });

  // 2. Wipe (user, type) entries. Scoped via the media table so an
  //    anime refresh never touches manga rows, and via anilist_user_id
  //    so importing your list doesn't nuke a friend's. Runs even when
  //    entries is empty — captures the "user cleared their list" case.
  stmts.push({
    sql:
      'DELETE FROM media_list_entry ' +
      'WHERE anilist_user_id = ? ' +
      '  AND media_id IN (SELECT id FROM media WHERE type = ?)',
    params: [anilistUser.id, type],
  });

  if (entries.length === 0) {
    // No parents / junctions / inserts to write. Still GC orphan custom
    // lists (in case the user cleared their list AND deleted lists) and
    // stamp the refresh time so the panel reflects "we ran the import."
    stmts.push(buildCustomListGcStatement(anilistUser.id, type));
    const stampStmt = buildSetMetaStmt(lastFullRefreshKey(anilistUser.id, type), now);
    stmts.push({ sql: stampStmt.sql, params: stampStmt.params ?? [] });
    return stmts;
  }

  // 3. Fresh list entries. Shared media parents were committed at each
  //    fetch checkpoint, and the user row was upserted above.
  for (const entry of entries) {
    const row = mapMediaListEntryRow(entry, anilistUser.id, now);
    stmts.push({
      sql: MEDIA_LIST_ENTRY_UPSERT_SQL,
      params: listEntryRowToParams(row),
    });
  }

  // 4. Custom lists — upsert every (user, name, type) triple this
  //    import touched. UPSERT (not plain INSERT) so existing rows from
  //    previous imports stick around with updated fetched/updated_at.
  //    Orphans get GC'd in step 8.
  const identities = collectCustomListIdentities(entries, anilistUser.id);
  for (const ident of identities) {
    stmts.push({
      sql: CUSTOM_LIST_UPSERT_SQL,
      params: [ident.anilist_user_id, ident.name, ident.media_type, now, now],
    });
  }

  // 5. Memberships — wipe in step 2 cascaded these away (FK to
  //    media_list_entry), so we INSERT fresh. The FK back to
  //    custom_list (added in step 4) resolves because we just upserted
  //    every name we're about to reference.
  //
  //    `customLists` is the `asArray: true` form: one entry per
  //    custom list the user has DEFINED for this media type, with
  //    `enabled` telling us whether THIS media is actually in it. We
  //    only emit a membership row when enabled — otherwise a list
  //    the user defined but never put this entry in would surface as
  //    a stale chip on the detail panel. See
  //    {@link AnilistCustomListMembership} for the shape.
  //
  //    Dedupping per-entry — the AniList field is user-curated so
  //    duplicate names within one entry shouldn't happen, but the
  //    `media_custom_list_membership` PK is
  //    (anilist_user_id, media_id, custom_list_name, media_type) and
  //    a duplicate would blow the whole transaction with a UNIQUE
  //    constraint failure.
  for (const entry of entries) {
    const seenNames = new Set<string>();
    for (const membership of entry.customLists ?? []) {
      if (!membership?.enabled) continue;
      const name = membership.name;
      if (seenNames.has(name)) continue;
      seenNames.add(name);
      stmts.push({
        sql:
          'INSERT INTO media_custom_list_membership ' +
          '(anilist_user_id, media_id, custom_list_name, media_type) ' +
          'VALUES (?, ?, ?, ?)',
        params: [anilistUser.id, entry.media.id, name, entry.media.type],
      });
    }
  }

  // 6. GC orphan custom_list rows for this (user, type). A list with
  //    zero memberships means either the user renamed/deleted it on
  //    AniList, OR they removed every entry from it. Either way the
  //    chip should disappear from the UI.
  stmts.push(buildCustomListGcStatement(anilistUser.id, type));

  // 7. Stamp full-refresh time inside the same transaction so the wipe
  //    + writes + stamp commit atomically.
  const stampStmt = buildSetMetaStmt(lastFullRefreshKey(anilistUser.id, type), now);
  stmts.push({ sql: stampStmt.sql, params: stampStmt.params ?? [] });

  return stmts;
}

/**
 * Delete custom_list rows for (user, type) that have zero memberships.
 * Runs as the last data-write step of every import so renames /
 * deletions on the AniList side don't leave stale empty chips in the UI.
 *
 * Note that this is scoped per (user, type), not per user: an "ANIME"
 * import doesn't GC a user's MANGA custom lists.
 */
function buildCustomListGcStatement(anilistUserId: number, type: AnilistMediaType): Statement {
  return {
    sql:
      'DELETE FROM custom_list ' +
      'WHERE anilist_user_id = ? AND media_type = ? AND NOT EXISTS (' +
      '  SELECT 1 FROM media_custom_list_membership ' +
      '  WHERE anilist_user_id = custom_list.anilist_user_id ' +
      '    AND custom_list_name = custom_list.name ' +
      '    AND media_type = custom_list.media_type)',
    params: [anilistUserId, type],
  };
}

// ──────────────────────────────────────────────────────────────────────
// Public entry
// ──────────────────────────────────────────────────────────────────────

export async function importAnilistList(
  ctx: AnilistImportContext,
  options: ImportAnilistListOptions,
): Promise<ImportAnilistListResult> {
  const { username, type } = options;
  const perChunk = options.perChunk ?? DEFAULT_LIST_CHUNK_SIZE;

  // Resolve username → User.id BEFORE acquiring the scrape lock so a
  // typo doesn't tie up the lock for the duration of the GraphQL
  // request. The transport has its own rate-limit handling, so this
  // single request can't go faster than AniList allows even outside
  // the lock.
  emitProgress(ctx.onProgress, { kind: 'resolving-user', username });
  const resolveResponse = await ctx.executeQuery<AnilistUserResolveResponse>(
    RESOLVE_USER_QUERY,
    { username },
  );
  if (!resolveResponse?.User) {
    throw new AnilistUnknownUserError(username);
  }
  const anilistUserRow = mapAnilistUserRow(resolveResponse.User, ctx.now());

  const acquired = acquireScrapeLock(ANILIST_SOURCE_ID, ctx.now());
  if (!acquired) {
    throw new AnilistScrapeLockHeldError(ANILIST_SOURCE_ID);
  }
  const lockToken = acquired.token;

  try {
    // Accumulate user-list rows in memory for the atomic wipe-and-rebuild
    // contract. Shared media graph data is independently safe to checkpoint
    // after each chunk and remains useful if a later chunk fails.
    //
    // `MediaListCollection.lists` returns one group per (status section
    // OR custom list), so the same MediaList entry appears in every
    // group it belongs to. We flatten everything into one array here
    // and let `dedupEntriesByMediaId` collapse the cross-group dupes
    // below.
    const accumulated: AnilistMediaListEntryGql[] = [];
    let chunk = 1;
    let chunksFetched = 0;

    while (true) {
      options.abortSignal?.throwIfAborted();
      const response = await ctx.executeQuery<AnilistListCollectionResponse>(
        LIST_COLLECTION_QUERY,
        { username, type, chunk, perChunk },
      );
      chunksFetched += 1;

      const collection = response?.MediaListCollection;
      if (!Array.isArray(collection?.lists) || typeof collection.hasNextChunk !== 'boolean')
        throw Error('Incomplete AniList list response.');
      const lists = collection.lists;
      const chunkEntries: AnilistMediaListEntryGql[] = [];
      for (const group of lists) {
        if (group?.entries) {
          chunkEntries.push(...group.entries);
          accumulated.push(...group.entries);
        }
      }
      await persistMediaGraphCheckpoint(
        ctx,
        dedupEntriesByMediaId(chunkEntries).map((entry) => entry.media),
      );
      // The progress event still uses the `fetching-page` kind so the
      // UI subscriber doesn't need a new branch — for the list
      // importer the `page` slot carries the chunk index, which is
      // monotonic and 1-indexed just like the old page number was.
      emitProgress(ctx.onProgress, {
        kind: 'fetching-page',
        what: 'list',
        page: chunk,
        itemsSoFar: accumulated.length,
      });

      refreshScrapeLock(ANILIST_SOURCE_ID, lockToken, ctx.now());

      if (!collection?.hasNextChunk) {
        break;
      }
      chunk += 1;
    }

    const now = ctx.now();
    // Dedup at the import boundary so `entriesWritten` reflects the
    // true row count after collapsing the per-group duplication that
    // `MediaListCollection` returns by design (one row per group the
    // entry belongs to). The same dedup is applied again inside
    // `buildListImportStatements` as a defensive measure for any
    // direct callers, but here it's a no-op since `dedupedEntries`
    // is already unique.
    const dedupedEntries = dedupEntriesByMediaId(accumulated);
    const stmts = buildListImportStatements(dedupedEntries, anilistUserRow, type, now);
    const snapshot = listSnapshot(type, now);
    for (const entry of dedupedEntries)
      recordScore(snapshot, entry.media.id, entry.score, entry.completedAt);
    stmts.push(captureScoreStatement(anilistUserRow.id, snapshot));
    emitProgress(ctx.onProgress, { kind: 'writing', statements: stmts.length });
    await ctx.db.execBatch(stmts);

    if (ctx.onAutoPushRequested) {
      await ctx.onAutoPushRequested();
    }

    emitProgress(ctx.onProgress, { kind: 'done' });
    return {
      type,
      anilistUserId: anilistUserRow.id,
      username,
      chunksFetched,
      entriesWritten: dedupedEntries.length,
    };
  } finally {
    releaseScrapeLock(ANILIST_SOURCE_ID, lockToken);
  }
}
