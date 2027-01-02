/**
 * App-level runner facade. The UI layer (StartScreen anilist mode,
 * AnilistSourcePanel, AnilistDetailModal) reaches for these — not the
 * raw importers — so the autopush / dirty-bump / scrape-lock-error
 * surfacing is wired in exactly one place.
 *
 * Why a separate module rather than inline in App.tsx:
 *   - App.tsx already passes ~30 props down to SettingsMenu; adding
 *     three more context-bound functions would compound the noise.
 *   - These runners need to be callable from inside the StartScreen
 *     "anilist" mode tab content WITHOUT prop-drilling them past every
 *     intermediate component. Importing from a module is cleaner than
 *     adding more props.
 *   - Tests can drop in `__setRunnerHooksForTesting` to swap the
 *     autopush + dirty-bump hooks without spinning up the whole App.
 *
 * Production hooks:
 *   - autopush -> calls App.tsx's onDbPushSource('anilist') iff cloud
 *     ready (App wires this via `configureAnilistRunnerHooks`).
 *   - dirtyBump -> bumps the syncManifest pendingChanges counter and
 *     fires the App's dbSyncRevision bump so the UI refreshes labels.
 */

import {
  getSourceSyncMeta,
  patchSourceSyncMeta,
  recordSourceDbDirtyWrite,
} from '../../db/syncManifest';
import { ANILIST_SOURCE_ID } from './anilistSource';
import { bumpCharacterStaffFilterChipOptions } from './characterStaffFilters';
import { findAnilistAccountByName, resolveAccessTokenForUsername } from './anilistAuth';
import {
  makeAnilistImportContext,
  type AnilistDbChange,
} from './context';
import { importAnilistFavourites } from './favourites';
import { importAnilistList } from './importer';
import { writeLastAnilistUsername } from './lastUsername';
import { ensureMediaRelations } from './ensureGraph';
import { expandCharacterMedia, type ExpandCharacterMediaResult } from './expandCharacterMedia';
import { expandStaffFilmography, type ExpandStaffFilmographyResult } from './expandStaffFilmography';
import {
  excludeMediaThemeSongRow,
  expandMediaThemeSongs,
  type ExpandMediaThemeSongsOptions,
  type ExpandMediaThemeSongsResult,
} from './expandMediaThemeSongs';
import type { MediaThemeSongsPayload } from './themeSongs/types';
import { expandMediaRelations, type ExpandMediaRelationsResult } from './expandMediaRelations';
import {
  getMediaRelationsExpansionFetchedAt,
  getToolsMediaRelationsFromDb,
} from './graphQueries';
import type { ToolsMediaRelationsResponse } from './toolsMediaRelationsApi';
import { needsGraphDataRefresh } from './toolsFetchPolicy';
import {
  expandAnilistMediaDetail,
  type ExpandAnilistMediaDetailResult,
  type ExpandAnilistMediaDetailOptions,
} from './lazyExpansion';
import type { AnilistProgressReporter } from './progress';
import type {
  AnilistFavouriteType,
  AnilistMediaType,
} from './types';
import type { ImportAnilistListResult } from './importer';
import type { ImportAnilistFavouritesResult } from './favourites';
import { parseEntitySearch, searchCachedEntities, searchRemoteEntities, type SearchHit } from './entitySearch';

export interface AnilistRunnerHooks {
  /**
   * Called after a successful import/favourites refresh. Production
   * wiring delegates to App.tsx's onDbPushSource('anilist') — that
   * already gates on `cloudStatus === 'ready'` so the hook is safe
   * to call regardless of cloud auth state.
   */
  onAutoPushRequested?: () => Promise<void> | void;
  /**
   * Called after every per-entry lazy expansion. Default wiring
   * bumps the pending-changes counter; production wiring also
   * triggers App.tsx's dbSyncRevision bump so the source panel
   * picks up the new value.
   */
  onDirtyBumped?: (newCount: number, change: AnilistDbChange) => void;
}

let hooks: AnilistRunnerHooks = {};

/**
 * Configure the runner hooks. Called once by App.tsx on mount; safe to
 * call again to swap hooks (tests or hot-reload). Subsequent calls
 * REPLACE rather than merge — the App holds the canonical set.
 */
export function configureAnilistRunnerHooks(next: AnilistRunnerHooks): void {
  hooks = next;
}

/** Build a fresh import context with hooks bound at call-time so a
 *  hook change between import start and completion is honoured. The
 *  per-call `onProgress` is passed in by the UI caller — runner
 *  hooks deliberately don't carry it because progress is highly
 *  caller-scoped (one input box / one button needs the labels). */
function buildContext(
  onProgress?: AnilistProgressReporter,
  auth?: { username: string },
) {
  const account = auth ? findAnilistAccountByName(auth.username) : null;
  const accessToken = auth ? resolveAccessTokenForUsername(auth.username) : null;
  return makeAnilistImportContext({
    onAutoPushRequested: async () => {
      if (hooks.onAutoPushRequested) await hooks.onAutoPushRequested();
    },
    onDirtyIncrement: async (change = { kind: 'unrelated' }) => {
      const next = recordSourceDbDirtyWrite(ANILIST_SOURCE_ID);
      if (hooks.onDirtyBumped) hooks.onDirtyBumped(next, change);
    },
    onProgress,
    accessToken: accessToken ?? undefined,
    authFailureUserId: account?.userId,
  });
}

/**
 * Mark the source as having a local DB once any successful write
 * completes. This is what tells boot-time `pullDbFromDrive` whether the
 * tab already has data (skip the pull) or is empty (pull from Drive so
 * the user doesn't have to click anything). Previously `hasLocalDb` was
 * only set by push/pull — so a first-ever import on a device left it
 * `false` and the next tab open would trigger an unwanted pull-and-merge.
 * Idempotent: a noop write when the flag is already true.
 */
function markLocalDbPresent(): void {
  const meta = getSourceSyncMeta(ANILIST_SOURCE_ID);
  if (meta.hasLocalDb) return;
  patchSourceSyncMeta(ANILIST_SOURCE_ID, { hasLocalDb: true });
}

/** Publish local matches immediately. An explicit search always puts AniList matches first. */
export async function runEntitySearch(
  type: AnilistFavouriteType,
  input: string,
  force: boolean,
  signal: AbortSignal,
  show: (hits: SearchHit[]) => void,
): Promise<void> {
  const query = parseEntitySearch(type, input);
  if (!query.value) return;
  const ctx = buildContext();
  const local = await searchCachedEntities(ctx, query).catch(error => {
    if (!force && typeof query.value === 'string' && query.value.length < 2) throw error;
    return [];
  });
  if (signal.aborted) return;
  show(local);
  if (!force && (typeof query.value === 'number'
    ? local.length > 0
    : query.value.length < 2 || local.length >= 5)) return;

  const { hits, persist } = await searchRemoteEntities(ctx, query);
  if (signal.aborted) return;
  const combined = new Map(local.map(hit => [hit.item.id, hit]));
  for (const hit of hits) combined.set(hit.item.id, hit);
  if (force) {
    const remoteIds = new Set(hits.map(hit => hit.item.id));
    show([...hits, ...local.filter(hit => !remoteIds.has(hit.item.id))]);
  } else {
    show([...combined.values()]);
  }
  if (hits.length) {
    try {
      await persist();
      markLocalDbPresent();
    } catch {
      throw new Error('Results loaded, but could not be cached on this device.');
    }
  }
}

let scrapeQueue: Promise<unknown> = Promise.resolve();

/**
 * Runs lock-taking imports one at a time within this tab. The scrape lock is
 * per source, so parallel callers (e.g. multi-user Seasonal Scores) would
 * otherwise fail with AnilistScrapeLockHeldError against their own tab.
 */
function queueAnilistScrape<T>(run: () => Promise<T>, abortSignal?: AbortSignal): Promise<T> {
  const next = scrapeQueue.then(() => {
    abortSignal?.throwIfAborted();
    return run();
  });
  scrapeQueue = next.catch(() => undefined);
  return next;
}

export async function runAnilistImport(
  username: string,
  type: AnilistMediaType,
  onProgress?: AnilistProgressReporter,
  abortSignal?: AbortSignal,
): Promise<ImportAnilistListResult> {
  const result = await queueAnilistScrape(
    () =>
      importAnilistList(buildContext(onProgress, { username }), {
        username,
        type,
        abortSignal,
      }),
    abortSignal,
  );
  writeLastAnilistUsername(result.username);
  markLocalDbPresent();
  return result;
}

export async function runAnilistFavourites(
  username: string,
  type: AnilistFavouriteType,
  onProgress?: AnilistProgressReporter,
  abortSignal?: AbortSignal,
): Promise<ImportAnilistFavouritesResult> {
  const result = await queueAnilistScrape(
    () =>
      importAnilistFavourites(buildContext(onProgress), {
        username,
        type,
        abortSignal,
      }),
    abortSignal,
  );
  writeLastAnilistUsername(result.username);
  markLocalDbPresent();
  if (type === 'CHARACTERS' || type === 'STAFF') {
    bumpCharacterStaffFilterChipOptions();
  }
  return result;
}

export async function runAnilistMediaLazyExpansion(
  mediaId: number,
  onProgress?: AnilistProgressReporter,
  options?: ExpandAnilistMediaDetailOptions,
): Promise<ExpandAnilistMediaDetailResult | null> {
  const result = await expandAnilistMediaDetail(
    buildContext(onProgress),
    mediaId,
    options,
  );
  if (result) markLocalDbPresent();
  return result;
}

export async function runAnilistStaffFilmographyExpansion(
  staffId: number,
  onProgress?: AnilistProgressReporter,
): Promise<ExpandStaffFilmographyResult | null> {
  const result = await expandStaffFilmography(buildContext(onProgress), staffId);
  if (result) markLocalDbPresent();
  return result;
}

export async function runAnilistCharacterMediaExpansion(
  characterId: number,
  onProgress?: AnilistProgressReporter,
): Promise<ExpandCharacterMediaResult | null> {
  const result = await expandCharacterMedia(buildContext(onProgress), characterId);
  if (result) markLocalDbPresent();
  return result;
}

export async function runAnilistMediaThemeSongsExpansion(
  mediaId: number,
  onProgress?: AnilistProgressReporter,
  options?: ExpandMediaThemeSongsOptions,
): Promise<ExpandMediaThemeSongsResult | null> {
  const result = await expandMediaThemeSongs(buildContext(onProgress), mediaId, options);
  if (result) {
    markLocalDbPresent();
  }
  return result;
}

export async function runAnilistExcludeMediaThemeSongRow(
  mediaId: number,
  rowKey: string,
): Promise<MediaThemeSongsPayload | null> {
  const payload = await excludeMediaThemeSongRow(buildContext(), mediaId, rowKey);
  if (payload) {
    markLocalDbPresent();
  }
  return payload;
}

export async function runAnilistMediaRelationsExpansion(
  mediaId: number,
  onProgress?: AnilistProgressReporter,
): Promise<ExpandMediaRelationsResult | null> {
  const ctx = buildContext(onProgress);
  const fetchedAt = await getMediaRelationsExpansionFetchedAt(ctx.db, mediaId);
  if (!needsGraphDataRefresh(fetchedAt)) {
    return { fromMediaId: mediaId, relationsWritten: 0, mediaUpserted: 0 };
  }
  const result = await expandMediaRelations(ctx, mediaId);
  if (result) {
    markLocalDbPresent();
  }
  return result;
}

export async function runAnilistMediaRelationsRefresh(
  mediaId: number,
  onProgress?: AnilistProgressReporter,
): Promise<ToolsMediaRelationsResponse | null> {
  const ctx = buildContext(onProgress);
  const ok = await ensureMediaRelations(ctx, mediaId, { force: true });
  if (!ok) {
    return null;
  }
  markLocalDbPresent();
  return getToolsMediaRelationsFromDb(ctx.db, mediaId);
}
