import { registerSource, type SourceDescriptor } from '../../db/source-registry';
import migration001 from './migrations/001-init.sql?raw';
import migration002 from './migrations/002-cast-expansion-tracking.sql?raw';
import migration003 from './migrations/003-graph-expansion.sql?raw';
import migration004 from './migrations/004-character-birth-date.sql?raw';
import migration005 from './migrations/005-character-media-expansion.sql?raw';
import migration006 from './migrations/006-media-list-entry-notes.sql?raw';
import migration007 from './migrations/007-media-source.sql?raw';
import migration008 from './migrations/008-media-source-fetched.sql?raw';
import migration009 from './migrations/009-media-relations-expansion.sql?raw';
import migration010 from './migrations/010-media-theme-songs-expansion.sql?raw';
import migration011 from './migrations/011-media-studio-is-main.sql?raw';
import migration012 from './migrations/012-media-studios-fetched.sql?raw';
import migration013 from './migrations/013-local-graph-expansion-markers.sql?raw';
import migration014 from './migrations/014-media-id-mal.sql?raw';
import migration015 from './migrations/015-activity-history.sql?raw';
import migration016 from './migrations/016-activity-timestamp.sql?raw';
import type { AnilistFavouriteType, AnilistMediaType } from './types';

export const ANILIST_SOURCE_ID = 'anilist';

/**
 * Origin used to build canonical AniList entity URLs. Centralised so
 * a future move to a localised mirror or a self-hosted reverse proxy
 * (unlikely but cheap to support) only needs one edit.
 */
export const ANILIST_SITE_ORIGIN = 'https://anilist.co';

/**
 * Path segment AniList uses for each entity kind. Public so per-kind
 * URL builders (and tests covering them) don't hardcode the mapping
 * twice. AniList accepts `/<kind>/<id>` and silently 30x-redirects
 * to `/<kind>/<id>/<title-slug>` when missing the slug, so we never
 * need to fetch + URL-encode a title to produce a working link.
 */
export const ANILIST_ENTITY_PATH: Record<
  'ANIME' | 'MANGA' | 'CHARACTERS' | 'STAFF' | 'STUDIOS',
  string
> = {
  ANIME: 'anime',
  MANGA: 'manga',
  CHARACTERS: 'character',
  STAFF: 'staff',
  STUDIOS: 'studio',
};

/**
 * Build the canonical AniList URL for a media entry. Accepts the
 * MediaRow's `type` column directly so callers can stay shape-light
 * (no need to plumb a discriminator). Returns the bare `/anime/<id>`
 * or `/manga/<id>` form — AniList canonicalises the trailing slug
 * server-side, so no need to derive one client-side.
 *
 * Used by the start-screen item materialisers (list import,
 * favourites import) so every AniList item gets a clickable `url`
 * that opens the original entry — matches the behaviour the staged-
 * items panel + result rows expect from CSV / clipboard items.
 */
export function buildAnilistMediaUrl(
  type: AnilistMediaType,
  id: number,
): string {
  return `${ANILIST_SITE_ORIGIN}/${ANILIST_ENTITY_PATH[type]}/${id}`;
}

/**
 * Build the canonical AniList URL for any favourite-kind entity. The
 * CHARACTERS/STAFF/STUDIOS branches reuse this so a sorted list of
 * fav characters lets you click through to their AniList page —
 * critical for tie-breaking via portraits / VA credits the way the
 * sorter UI doesn't surface.
 */
export function buildAnilistFavouriteUrl(
  type: AnilistFavouriteType,
  id: number,
): string {
  return `${ANILIST_SITE_ORIGIN}/${ANILIST_ENTITY_PATH[type]}/${id}`;
}

// Both schemas are temporary copies. Prune stale rows in each direction
// before merging timestamps, while we still know which snapshot owns each set.
function pruneSupersededRows(side: 'main' | 'remote', other: 'main' | 'remote'): string {
  return `
    DELETE FROM ${side}.media_relation AS edge
    WHERE EXISTS (
      SELECT 1 FROM ${other}.media_relations_expansion newer
      LEFT JOIN ${side}.media_relations_expansion older ON older.media_id = newer.media_id
      WHERE newer.media_id = edge.from_media_id
        AND (older.media_id IS NULL OR newer.fetched_at > older.fetched_at)
    );
    DELETE FROM ${side}.media_list_entry AS entry
    WHERE EXISTS (
      SELECT 1 FROM ${side}.media m
      JOIN ${other}._meta stamp ON stamp.key IN (
        'last_full_refresh:' || entry.anilist_user_id || ':' || m.type,
        'merged_list_refresh:' || entry.anilist_user_id || ':' || m.type
      )
      WHERE m.id = entry.media_id AND CAST(stamp.value AS INTEGER) > entry.updated_at
    ) AND NOT EXISTS (
      SELECT 1 FROM ${other}.media_list_entry present
      WHERE present.anilist_user_id = entry.anilist_user_id AND present.media_id = entry.media_id
    );
  `;
}

/**
 * AniList source descriptor — migrations + the row-level merge spec consumed
 * by `src/lib/db/merge.ts`.
 *
 * Merge spec design notes (v1):
 *
 *   - **Source-owned metadata** (anilist_user, media, studio, tag, character,
 *     staff) merges on `fetched_at`. Both `fetched_at` and `updated_at`
 *     exist on media / character / staff but the importer upserts them
 *     together, so the two timestamps are effectively equal per row.
 *     `fetched_at` is the cross-source convention (see
 *     `src/lib/db/testSource.ts`). `anilist_user` is in here so two
 *     devices that both imported the same user converge on the latest
 *     fetched name (matters when the user has renamed on AniList).
 *
 *   - **User-data tables** (media_list_entry) merge on `updated_at` to
 *     match the test-source convention. PK is composite
 *     `(anilist_user_id, media_id)` so multiple users' rows coexist in
 *     the same DB and merge independently — your friend's entries
 *     don't fight your own.
 *
 *   - **Junctions** (`media_studio`, `media_tag`, `media_character`,
 *     `character_voice_actor`, `media_staff`) are deliberately NOT in the
 *     merge spec — they carry no independent timestamp and are rebuilt
 *     transactionally on every parent refresh. Their expansion markers are
 *     also local-only; merging a marker without its junction rows would make
 *     an incomplete graph look complete.
 *
 *   - **Favourites** (`media_favourite`, `character_favourite`,
 *     `staff_favourite`, `studio_favourite`) are also NOT in the merge spec.
 *     They carry `fetched_at` for "row last touched" diagnostics, but row-
 *     level merge would resurrect favourites the user has *removed* on
 *     AniList (the wipe-and-rebuild contract drops the row on one device;
 *     row-level merge from a stale snapshot would re-introduce it). Same
 *     applies to `custom_list` and `media_custom_list_membership` —
 *     both are wipe-and-rebuild on per-(user, type) import. v1
 *     trade-off: per-user mutable data only syncs via wipe-and-rebuild
 *     on the device that runs the refresh — multi-device drift means
 *     the user must re-refresh on whichever device has the canonical view.
 *     If this becomes painful, options are (a) "favourites table snapshot"
 *     merge (last writer of the per-type fetch wins the whole table), or
 *     (b) AniList OAuth so favourites can be sourced live without local
 *     truth. See AniList plan §B "rebuild semantics" for context.
 */
export const anilistSourceDescriptor: SourceDescriptor = {
  id: ANILIST_SOURCE_ID,
  migrations: [
    { version: 1, sql: migration001 },
    { version: 2, sql: migration002 },
    { version: 3, sql: migration003 },
    { version: 4, sql: migration004 },
    { version: 5, sql: migration005 },
    { version: 6, sql: migration006 },
    { version: 7, sql: migration007 },
    { version: 8, sql: migration008 },
    { version: 9, sql: migration009 },
    { version: 10, sql: migration010 },
    { version: 11, sql: migration011 },
    { version: 12, sql: migration012 },
    { version: 13, sql: migration013 },
    { version: 14, sql: migration014 },
    { version: 15, sql: migration015 },
    { version: 16, sql: migration016 },
  ],
  merge: {
    // Carry deletion evidence forward without claiming that local-only
    // custom lists were refreshed on this device.
    prepareSql: `
      ${pruneSupersededRows('main', 'remote')}
      ${pruneSupersededRows('remote', 'main')}
      INSERT INTO main._meta (key, value)
      SELECT replace(key, 'last_full_refresh:', 'merged_list_refresh:'), value
      FROM remote._meta WHERE key GLOB 'last_full_refresh:*' OR key GLOB 'merged_list_refresh:*'
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
        WHERE CAST(excluded.value AS INTEGER) > CAST(_meta.value AS INTEGER);
    `,
    metadataTables: [
      { name: 'anilist_user', pk: ['id'], timestampCol: 'fetched_at' },
      { name: 'media', pk: ['id'], timestampCol: 'fetched_at' },
      { name: 'studio', pk: ['id'], timestampCol: 'fetched_at' },
      { name: 'tag', pk: ['name'], timestampCol: 'fetched_at' },
      { name: 'character', pk: ['id'], timestampCol: 'fetched_at' },
      { name: 'staff', pk: ['id'], timestampCol: 'fetched_at' },
      { name: 'media_relations_expansion', pk: ['media_id'], timestampCol: 'fetched_at' },
      { name: 'media_theme_songs_expansion', pk: ['media_id'], timestampCol: 'fetched_at' },
    ],
    userDataTables: [
      { name: 'activity_history', pk: ['account', 'kind', 'identity'], timestampCol: 'updated_at' },
      {
        name: 'media_list_entry',
        pk: ['anilist_user_id', 'media_id'],
        timestampCol: 'updated_at',
      },
    ],
    junctionUnionTables: ['media_relation'],
  },
};

let registered = false;

/** Registers the AniList source (idempotent). */
export function ensureAnilistSourceRegistered(): void {
  if (registered) {
    return;
  }
  registerSource(anilistSourceDescriptor);
  registered = true;
}
