import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TRACK_FETCH_CONCURRENCY,
  fetchSpotifyIsrcByTrackIds,
} from '../../importers/anilist/themeSongs/spotifyIsrc';
import { spotifyApiFetch } from '../spotifyApi';
import { ensureSpotifyAccessToken } from '../spotifyAuth';
import { _setSpotifyTrackIsrcPersistenceForTesting } from '../spotifyPlaylistCacheDb';
import {
  TRACK_ISRC_STORAGE_KEY,
  _clearTrackIsrcStoreForTesting,
  clearTrackPlayability,
  getCachedTrackIsrc,
  getTrackPlayableSnapshot,
  hydrateTrackIsrcStore,
  mergeTrackIsrcsIntoStore,
} from '../spotifyTrackIsrcStore';
import { createTrackIsrcPersistence } from './spotifyCachePersistenceTestUtils';

vi.mock('../spotifyApi', () => ({
  isSpotifyApiBanned: vi.fn(() => false),
  spotifyApiFetch: vi.fn(),
  SpotifyApiRateLimitedError: class SpotifyApiRateLimitedError extends Error {},
}));

vi.mock('../spotifyAuth', () => ({
  ensureSpotifyAccessToken: vi.fn(async () => 'token'),
}));

afterEach(async () => {
  await _clearTrackIsrcStoreForTesting();
  _setSpotifyTrackIsrcPersistenceForTesting(null);
  vi.clearAllMocks();
});

describe('fetchSpotifyIsrcByTrackIds', () => {
  let trackPersistence: ReturnType<typeof createTrackIsrcPersistence>;

  beforeEach(async () => {
    trackPersistence = createTrackIsrcPersistence();
    _setSpotifyTrackIsrcPersistenceForTesting(trackPersistence);
    await _clearTrackIsrcStoreForTesting();
    vi.mocked(spotifyApiFetch).mockImplementation(async (url: string) => {
      const trackId = url.split('/tracks/')[1]?.split('?')[0] ?? '';
      return {
        ok: true,
        json: async () => ({
          id: trackId,
          external_ids: { isrc: `ISRC-${trackId}` },
        }),
      } as Response;
    });
  });

  it('fetches each uncached track via GET /tracks/{id}', async () => {
    const result = await fetchSpotifyIsrcByTrackIds(['track-a', 'track-b'], 'token');

    expect(spotifyApiFetch).toHaveBeenCalledTimes(2);
    expect(spotifyApiFetch).toHaveBeenCalledWith(
      'https://api.spotify.com/v1/tracks/track-a?market=from_token',
      'token',
    );
    expect(spotifyApiFetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/tracks?ids='),
      expect.anything(),
    );
    expect(result.get('track-a')).toBe('ISRC-track-a');
    expect(result.get('track-b')).toBe('ISRC-track-b');
  });

  it('shares overlapping requests and skips auth for empty and fully cached batches', async () => {
    await fetchSpotifyIsrcByTrackIds([]);
    const results = await Promise.all([
      fetchSpotifyIsrcByTrackIds(['shared'], 'token'),
      fetchSpotifyIsrcByTrackIds(['shared'], 'token'),
    ]);
    for (const result of results) expect(result.get('shared')).toBe('ISRC-shared');
    expect((await fetchSpotifyIsrcByTrackIds(['shared'])).get('shared')).toBe('ISRC-shared');
    expect(spotifyApiFetch).toHaveBeenCalledTimes(1);
    expect(ensureSpotifyAccessToken).not.toHaveBeenCalled();
  });

  it('retries failures but remembers a successful no-ISRC response until playability is cleared', async () => {
    vi.mocked(spotifyApiFetch)
      .mockResolvedValueOnce({ ok: false } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'track', is_playable: false }) } as Response);
    for (let i = 0; i < 3; i++) {
      expect((await fetchSpotifyIsrcByTrackIds(['track'])).size).toBe(0);
    }
    expect(spotifyApiFetch).toHaveBeenCalledTimes(2);
    expect(getTrackPlayableSnapshot().get('track')).toBe(false);
    await clearTrackPlayability();
    await fetchSpotifyIsrcByTrackIds(['track']);
    expect(spotifyApiFetch).toHaveBeenCalledTimes(3);
  });

  it('limits parallel track lookups to five', async () => {
    const pending: Array<() => void> = [];
    let activeRequests = 0;
    let maxActiveRequests = 0;
    vi.mocked(spotifyApiFetch).mockImplementation(
      (url: string) =>
        new Promise<Response>((resolve) => {
          activeRequests += 1;
          maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
          const trackId = url.split('/tracks/')[1]?.split('?')[0] ?? '';
          pending.push(() => {
            activeRequests -= 1;
            resolve({
              ok: true,
              json: async () => ({
                id: trackId,
                external_ids: { isrc: `ISRC-${trackId}` },
              }),
            } as Response);
          });
        }),
    );
    const trackIds = Array.from(
      { length: TRACK_FETCH_CONCURRENCY + 1 },
      (_, index) => `track-${index}`,
    );

    const lookup = fetchSpotifyIsrcByTrackIds(trackIds, 'token');

    await vi.waitFor(() => {
      expect(spotifyApiFetch).toHaveBeenCalledTimes(TRACK_FETCH_CONCURRENCY);
    });
    expect(TRACK_FETCH_CONCURRENCY).toBe(5);
    expect(maxActiveRequests).toBe(TRACK_FETCH_CONCURRENCY);

    pending.splice(0).forEach((resolve) => resolve());
    await vi.waitFor(() => {
      expect(spotifyApiFetch).toHaveBeenCalledTimes(trackIds.length);
    });
    pending.splice(0).forEach((resolve) => resolve());
    await lookup;
  });

  it('skips API calls for IDs already in the local store', async () => {
    await mergeTrackIsrcsIntoStore(
      new Map([['cached-track', 'USRC111']]),
      new Map([['cached-track', true]]),
    );

    const result = await fetchSpotifyIsrcByTrackIds(['cached-track', 'new-track'], 'token');

    expect(spotifyApiFetch).toHaveBeenCalledTimes(1);
    expect(result.get('cached-track')).toBe('USRC111');
    expect(result.get('new-track')).toBe('ISRC-new-track');
  });

  it('refetches a cached ISRC once to record market playability', async () => {
    await mergeTrackIsrcsIntoStore(new Map([['cached-track', 'USRC111']]));
    vi.mocked(spotifyApiFetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'cached-track',
        external_ids: { isrc: 'USRC111' },
        is_playable: false,
      }),
    } as Response);

    await fetchSpotifyIsrcByTrackIds(['cached-track'], 'token');
    await fetchSpotifyIsrcByTrackIds(['cached-track'], 'token');

    expect(spotifyApiFetch).toHaveBeenCalledTimes(1);
    expect(getTrackPlayableSnapshot().get('cached-track')).toBe(false);
    expect(trackPersistence.snapshot()).toEqual([
      { trackId: 'cached-track', isrc: 'USRC111', playable: false },
    ]);
  });

  it('clears playability but keeps ISRCs', async () => {
    await mergeTrackIsrcsIntoStore(
      new Map([['cached-track', 'USRC111']]),
      new Map([['cached-track', false]]),
    );

    await clearTrackPlayability();

    expect(getTrackPlayableSnapshot().size).toBe(0);
    expect(getCachedTrackIsrc('cached-track')).toBe('USRC111');
    expect(trackPersistence.snapshot()).toEqual([{ trackId: 'cached-track', isrc: 'USRC111' }]);
  });

  it('keeps a relinked result under the requested id with its own ISRC', async () => {
    vi.mocked(spotifyApiFetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'substitute',
        external_ids: { isrc: 'ISRC-substitute' },
        is_playable: true,
        linked_from: { id: 'original' },
      }),
    } as Response);

    const result = await fetchSpotifyIsrcByTrackIds(['original'], 'token');

    expect(result.get('original')).toBe('ISRC-substitute');
    expect(result.has('substitute')).toBe(false);
    expect(getTrackPlayableSnapshot().get('original')).toBe(true);
  });

  it('migrates the legacy localStorage ISRC map into durable storage', async () => {
    localStorage.setItem(
      TRACK_ISRC_STORAGE_KEY,
      JSON.stringify({ 'cached-track': 'USRC111' }),
    );

    await hydrateTrackIsrcStore();

    expect(getCachedTrackIsrc('cached-track')).toBe('USRC111');
    expect(trackPersistence.snapshot()).toEqual([
      { trackId: 'cached-track', isrc: 'USRC111' },
    ]);
    expect(localStorage.getItem(TRACK_ISRC_STORAGE_KEY)).toBeNull();
  });
});
