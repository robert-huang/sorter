import type { CachedPlaylistTrack } from './spotifyPlaylist';
import { isSpotifyApiBanned } from './spotifyApi';
import {
  fetchSpotifyIsrcByTrackIds,
  type SpotifyTrackIsrcProgressCallback,
} from '../importers/anilist/themeSongs/spotifyIsrc';
import {
  clearSpotifyTrackIsrcs,
  putSpotifyTrackIsrcs,
  readAllSpotifyTrackIsrcs,
  type SpotifyTrackIsrcRecord,
} from './spotifyPlaylistCacheDb';

export const TRACK_ISRC_STORAGE_KEY = 'spotify:track-isrc:v1';

type TrackIsrcStore = Record<string, string>;

function readLegacyStore(): TrackIsrcStore {
  try {
    const raw = localStorage.getItem(TRACK_ISRC_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      return {};
    }
    const out: TrackIsrcStore = {};
    for (const [trackId, isrc] of Object.entries(parsed)) {
      if (typeof trackId === 'string' && typeof isrc === 'string' && isrc.length > 0) {
        out[trackId] = isrc;
      }
    }
    return out;
  } catch {
    return {};
  }
}

let trackIsrcStore: TrackIsrcStore | null = null;
/** Track id → `is_playable` in the signed-in account's market. */
let trackPlayableStore: Record<string, boolean> = {};
let trackIsrcHydration: Promise<void> | null = null;
let demandedTrackIds: string[] = [];

export type SpotifyTrackIsrcDemand = {
  total: number;
  missing: number;
};

let trackIsrcDemand: SpotifyTrackIsrcDemand = {
  total: 0,
  missing: 0,
};
const trackIsrcDemandListeners = new Set<() => void>();

function getMemoryStore(): TrackIsrcStore {
  if (!trackIsrcStore) {
    trackIsrcStore = readLegacyStore();
  }
  return trackIsrcStore;
}

function refreshTrackIsrcDemand(trackIds?: readonly string[]): void {
  if (trackIds) {
    demandedTrackIds = [...new Set(trackIds)];
  }
  const next: SpotifyTrackIsrcDemand = {
    total: demandedTrackIds.length,
    missing: demandedTrackIds.filter(isTrackLookupMissing).length,
  };
  if (
    next.total === trackIsrcDemand.total &&
    next.missing === trackIsrcDemand.missing
  ) {
    return;
  }
  trackIsrcDemand = next;
  for (const listener of trackIsrcDemandListeners) {
    listener();
  }
}

export function getSpotifyTrackIsrcDemand(): SpotifyTrackIsrcDemand {
  return trackIsrcDemand;
}

export function subscribeSpotifyTrackIsrcDemand(
  listener: () => void,
): () => void {
  trackIsrcDemandListeners.add(listener);
  return () => {
    trackIsrcDemandListeners.delete(listener);
  };
}

function removeLegacyStore(): void {
  try {
    localStorage.removeItem(TRACK_ISRC_STORAGE_KEY);
  } catch {
    /* The durable cache is already saved; stale local data can be retried next load. */
  }
}

/** Hydrate the synchronous ISRC lookup snapshot and migrate its localStorage predecessor. */
export function hydrateTrackIsrcStore(): Promise<void> {
  if (trackIsrcHydration) {
    return trackIsrcHydration;
  }
  trackIsrcHydration = (async () => {
    const legacyStore = getMemoryStore();
    const durableRecords = await readAllSpotifyTrackIsrcs();
    const mergedStore: TrackIsrcStore = {};
    const mergedPlayable: Record<string, boolean> = {};
    for (const record of durableRecords) {
      if (record.trackId && record.isrc) {
        mergedStore[record.trackId] = record.isrc;
        if (typeof record.playable === 'boolean') {
          mergedPlayable[record.trackId] = record.playable;
        }
      }
    }
    trackPlayableStore = { ...mergedPlayable, ...trackPlayableStore };

    const migrationRecords = Object.entries(legacyStore)
      .filter(([trackId, isrc]) => mergedStore[trackId] !== isrc)
      .map(([trackId, isrc]) => ({ trackId, isrc }));
    await putSpotifyTrackIsrcs(migrationRecords);
    Object.assign(mergedStore, legacyStore);
    trackIsrcStore = mergedStore;
    removeLegacyStore();
  })().catch(() => {
    // The auxiliary ISRC index is best-effort; the current session keeps using memory.
    trackIsrcStore = getMemoryStore();
  });
  return trackIsrcHydration;
}

export function getCachedTrackIsrc(trackId: string): string | null {
  return getMemoryStore()[trackId] ?? null;
}

export function getTrackIsrcStoreSnapshot(): ReadonlyMap<string, string> {
  return new Map(Object.entries(getMemoryStore()));
}

export function getTrackPlayableSnapshot(): ReadonlyMap<string, boolean> {
  return new Map(Object.entries(trackPlayableStore));
}

/**
 * Forget market playability (it belongs to the signed-in account) but keep ISRCs.
 * The next lookup refetches each track once.
 */
export async function clearTrackPlayability(): Promise<void> {
  await hydrateTrackIsrcStore();
  if (Object.keys(trackPlayableStore).length === 0) {
    return;
  }
  trackPlayableStore = {};
  refreshTrackIsrcDemand();
  const store = getMemoryStore();
  await putSpotifyTrackIsrcs(
    Object.entries(store).map(([trackId, isrc]) => ({ trackId, isrc })),
  );
}

/** A successful market lookup can legitimately return no ISRC. */
export function isTrackLookupMissing(trackId: string): boolean {
  return trackPlayableStore[trackId] === undefined;
}

export async function mergeTrackIsrcsIntoStore(
  isrcById: ReadonlyMap<string, string>,
  playableById: ReadonlyMap<string, boolean> = new Map(),
): Promise<void> {
  if (isrcById.size === 0 && playableById.size === 0) {
    return;
  }
  await hydrateTrackIsrcStore();
  const store = getMemoryStore();
  // Keep successful responses without a code for this session only. A failed
  // request has no playability entry and remains eligible for retry.
  for (const [id, playable] of playableById) {
    if (!isrcById.has(id)) trackPlayableStore[id] = playable;
  }
  const changedRecords: SpotifyTrackIsrcRecord[] = [];
  for (const [trackId, isrc] of isrcById) {
    const playable = playableById.get(trackId) ?? trackPlayableStore[trackId];
    if (store[trackId] !== isrc || playable !== trackPlayableStore[trackId]) {
      changedRecords.push(playable === undefined ? { trackId, isrc } : { trackId, isrc, playable });
    }
  }
  if (changedRecords.length > 0) {
    try {
      await putSpotifyTrackIsrcs(changedRecords);
    } catch {
      // Playlist rows still retain fetched ISRCs even if this reusable index cannot persist.
    }
    for (const { trackId, isrc, playable } of changedRecords) {
      store[trackId] = isrc;
      if (playable !== undefined) {
        trackPlayableStore[trackId] = playable;
      }
    }
  }
  refreshTrackIsrcDemand();
}

export function applyIsrcMapToPlaylistTracks(
  tracks: readonly CachedPlaylistTrack[],
  isrcById: ReadonlyMap<string, string>,
): CachedPlaylistTrack[] {
  if (isrcById.size === 0) {
    return [...tracks];
  }
  return tracks.map((track) => {
    const isrc = track.isrc ?? isrcById.get(track.id) ?? null;
    return isrc === track.isrc ? track : { ...track, isrc };
  });
}

/** Apply persisted track→ISRC mappings without hitting Spotify. */
export function applyTrackIsrcStoreToPlaylistTracks(
  tracks: readonly CachedPlaylistTrack[],
): CachedPlaylistTrack[] {
  const store = getMemoryStore();
  if (Object.keys(store).length === 0) {
    return [...tracks];
  }
  const isrcById = new Map<string, string>();
  for (const track of tracks) {
    const isrc = store[track.id];
    if (isrc) {
      isrcById.set(track.id, isrc);
    }
  }
  return applyIsrcMapToPlaylistTracks(tracks, isrcById);
}

export function listPlaylistTracksMissingIsrc(tracks: readonly CachedPlaylistTrack[]): string[] {
  const missingTrackIds = new Set<string>();
  for (const track of tracks) {
    if (!track.isrc) {
      // Preserve first appearance in playlist order without scheduling duplicate lookups.
      missingTrackIds.add(track.id);
    }
  }
  return [...missingTrackIds];
}

/** Fetch missing ISRCs from Spotify and persist them in IndexedDB. */
export async function ensureTrackIsrcsCached(
  trackIds: readonly string[],
  accessToken?: string | null,
  onProgress?: SpotifyTrackIsrcProgressCallback,
): Promise<ReadonlyMap<string, string>> {
  await hydrateTrackIsrcStore();
  const uniqueTrackIds = [...new Set(trackIds)];
  refreshTrackIsrcDemand(uniqueTrackIds);
  const missing = uniqueTrackIds.filter((id) => isTrackLookupMissing(id));
  const cachedCount = uniqueTrackIds.length - missing.length;
  onProgress?.({ completed: cachedCount, total: uniqueTrackIds.length });
  if (missing.length > 0 && !isSpotifyApiBanned('tracks')) {
    const fetched = await fetchSpotifyIsrcByTrackIds(
      missing,
      accessToken,
      ({ completed }) => {
        onProgress?.({
          completed: cachedCount + completed,
          total: uniqueTrackIds.length,
        });
      },
    );
    await mergeTrackIsrcsIntoStore(fetched);
  }
  return getTrackIsrcStoreSnapshot();
}

/** Test-only reset. */
export async function _clearTrackIsrcStoreForTesting(): Promise<void> {
  try {
    localStorage.removeItem(TRACK_ISRC_STORAGE_KEY);
    await clearSpotifyTrackIsrcs();
  } catch {
    /* ignore */
  }
  trackIsrcStore = null;
  trackPlayableStore = {};
  trackIsrcHydration = null;
  demandedTrackIds = [];
  trackIsrcDemand = { total: 0, missing: 0 };
  for (const listener of trackIsrcDemandListeners) {
    listener();
  }
}
