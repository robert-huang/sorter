import type { MediaThemeSongRow } from './types';
import {
  isSpotifyApiBanned,
  spotifyApiFetch,
  SpotifyApiRateLimitedError,
} from '../../../spotify/spotifyApi';
import { ensureSpotifyAccessToken } from '../../../spotify/spotifyAuth';
import {
  getCachedTrackIsrc,
  hydrateTrackIsrcStore,
  isTrackLookupMissing,
  mergeTrackIsrcsIntoStore,
} from '../../../spotify/spotifyTrackIsrcStore';

type SpotifyTrackResponse = {
  id?: string;
  external_ids?: { isrc?: string | null };
  /** Present because requests send `market=from_token`. */
  is_playable?: boolean;
  linked_from?: { id?: string } | null;
};

type SpotifyTrackLookup = {
  /** The requested id, even when Spotify relinked it to another edition. */
  id: string;
  isrc: string | null;
  /** Playable in the signed-in account's market. */
  playable: boolean;
};

/** Parallel `GET /tracks/{id}` lookups (batch `?ids=` removed Feb 2026). */
export const TRACK_FETCH_CONCURRENCY = 5;

export type SpotifyTrackIsrcProgress = {
  completed: number;
  total: number;
};

export type SpotifyTrackIsrcProgressCallback = (
  progress: SpotifyTrackIsrcProgress,
) => void;

// Playlist backfill, the calendar and the detail modal can ask for the same
// track concurrently. Never share a market-specific response across tokens.
const pendingTracks = new Map<string, {
  token: string;
  request: Promise<SpotifyTrackLookup | null>;
}>();

function lookupTrack(trackId: string, token: string): Promise<SpotifyTrackLookup | null> {
  const pending = pendingTracks.get(trackId);
  if (pending?.token === token) return pending.request;
  const request = fetchSpotifyTrackIsrc(trackId, token).finally(() => {
    if (pendingTracks.get(trackId)?.request === request) pendingTracks.delete(trackId);
  });
  pendingTracks.set(trackId, { token, request });
  return request;
}

async function fetchSpotifyTrackIsrc(
  trackId: string,
  token: string,
): Promise<SpotifyTrackLookup | null> {
  if (isSpotifyApiBanned('tracks')) {
    return null;
  }
  // `/me` no longer returns `country`, so let Spotify apply the account's market itself.
  const url = `https://api.spotify.com/v1/tracks/${encodeURIComponent(trackId)}?market=from_token`;
  let res: Response;
  try {
    res = await spotifyApiFetch(url, token);
  } catch (err) {
    if (err instanceof SpotifyApiRateLimitedError) {
      return null;
    }
    throw err;
  }
  if (!res.ok) {
    return null;
  }
  const track = (await res.json()) as SpotifyTrackResponse;
  if (!track.id) {
    return null;
  }
  // A relinked response describes the substitute edition; keep the requested id's own ISRC.
  const relinked = Boolean(track.linked_from?.id) && track.id !== trackId;
  const isrc = relinked
    ? (getCachedTrackIsrc(trackId) ?? track.external_ids?.isrc ?? null)
    : (track.external_ids?.isrc ?? null);
  // Treat a missing flag as playable so the track isn't refetched on every load.
  return { id: trackId, isrc, playable: track.is_playable !== false };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      if (isSpotifyApiBanned('tracks')) {
        return;
      }
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await fn(items[index]!);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/**
 * Fetch ISRC for Spotify track IDs via `GET /tracks/{id}` (one request per track).
 * No-ops when no access token is stored.
 */
export async function fetchSpotifyIsrcByTrackIds(
  trackIds: readonly string[],
  accessToken?: string | null,
  onProgress?: SpotifyTrackIsrcProgressCallback,
): Promise<Map<string, string>> {
  const uniqueTrackIds = [...new Set(trackIds)];
  onProgress?.({ completed: 0, total: uniqueTrackIds.length });
  if (!uniqueTrackIds.length) return new Map();
  await hydrateTrackIsrcStore();

  const out = new Map<string, string>();
  const playableById = new Map<string, boolean>();
  for (const trackId of uniqueTrackIds) {
    const cached = getCachedTrackIsrc(trackId);
    if (cached) {
      out.set(trackId, cached);
    }
  }
  const uncached = uniqueTrackIds.filter((trackId) => isTrackLookupMissing(trackId));
  onProgress?.({
    completed: uniqueTrackIds.length - uncached.length,
    total: uniqueTrackIds.length,
  });

  if (uncached.length > 0 && !isSpotifyApiBanned('tracks')) {
    const token = accessToken ?? (await ensureSpotifyAccessToken());
    if (!token) return out;
    let completed = uniqueTrackIds.length - uncached.length;
    const rows = await mapWithConcurrency(
      uncached,
      TRACK_FETCH_CONCURRENCY,
      async (trackId) => {
        try {
          // Another batch may have populated the store while this id waited.
          if (!isTrackLookupMissing(trackId)) {
            const cached = getCachedTrackIsrc(trackId);
            if (cached) out.set(trackId, cached);
            return null;
          }
          return await lookupTrack(trackId, token);
        } finally {
          completed += 1;
          onProgress?.({ completed, total: uniqueTrackIds.length });
        }
      },
    );
    for (const row of rows) {
      if (row?.isrc) {
        out.set(row.id, row.isrc);
      }
      if (row) {
        playableById.set(row.id, row.playable);
      }
    }
  }

  await mergeTrackIsrcsIntoStore(out, playableById);
  return out;
}

export async function enrichRowsWithSpotifyIsrc(
  rows: MediaThemeSongRow[],
): Promise<MediaThemeSongRow[]> {
  const allIds = rows.flatMap((r) => r.spotifyTrackIds);
  const isrcById = await fetchSpotifyIsrcByTrackIds(allIds);
  if (isrcById.size === 0) {
    return rows;
  }
  return rows.map((row) => {
    for (const id of row.spotifyTrackIds) {
      const isrc = isrcById.get(id);
      if (isrc) {
        return { ...row, spotifyIsrc: isrc };
      }
    }
    return row;
  });
}
