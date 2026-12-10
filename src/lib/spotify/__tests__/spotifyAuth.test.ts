import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SPOTIFY_AUTH_STORAGE_KEY,
  SPOTIFY_SCOPES,
  _clearSpotifyAuthForTesting,
  decodeSpotifyOAuthState,
  encodeSpotifyOAuthState,
  getStoredSpotifyAuth,
  isSpotifyOAuthCallbackMessage,
} from '../spotifyAuth';

vi.mock('../spotifyApi', () => ({
  clearSpotifyApiBans: vi.fn(),
  spotifyApiFetch: vi.fn(),
}));

afterEach(() => {
  _clearSpotifyAuthForTesting();
  vi.clearAllMocks();
});

describe('spotifyAuth helpers', () => {
  it('round-trips oauth state', () => {
    const state = { origin: 'http://localhost:5173', nonce: 'abc123' };
    const encoded = encodeSpotifyOAuthState(state);
    expect(decodeSpotifyOAuthState(encoded)).toEqual(state);
  });

  it('recognizes callback messages', () => {
    expect(
      isSpotifyOAuthCallbackMessage({
        type: 'spotify-oauth-callback',
        code: 'x',
        error: null,
        nonce: 'n',
      }),
    ).toBe(true);
    expect(isSpotifyOAuthCallbackMessage({ type: 'other' })).toBe(false);
  });

  it('keeps the saved country when a token refresh profile has none', async () => {
    vi.stubEnv('VITE_SPOTIFY_CLIENT_ID', 'client');
    vi.resetModules();
    const auth = await import('../spotifyAuth');
    const api = await import('../spotifyApi');
    localStorage.setItem(
      auth.SPOTIFY_AUTH_STORAGE_KEY,
      JSON.stringify({
        accessToken: 'old',
        refreshToken: 'refresh',
        expiresAt: 0,
        displayName: 'Robert',
        spotifyUserId: 'user',
        country: 'CA',
        scope: auth.SPOTIFY_SCOPES,
      }),
    );
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ access_token: 'new', expires_in: 3600 }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(api.spotifyApiFetch).mockResolvedValue({
      ok: true,
      json: async () => ({}),
    } as Response);

    const listener = vi.fn();
    const unsubscribe = auth.subscribeSpotifyAuth(listener);

    try {
      await expect(auth.ensureSpotifyAccessToken()).resolves.toBe('new');
      expect(auth.getStoredSpotifyAuth()).toMatchObject({
        accessToken: 'new',
        displayName: 'Robert',
        spotifyUserId: 'user',
        country: 'CA',
      });
      // The profile changed nothing, so only the new-token write notifies.
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
      auth._clearSpotifyAuthForTesting();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ['no recorded scope', undefined],
    ['read-only scope', 'playlist-read-private playlist-read-collaborative user-read-private'],
  ])('signs out a sign-in with %s so the user re-authorizes for playlist edits', (_, scope) => {
    localStorage.setItem(
      SPOTIFY_AUTH_STORAGE_KEY,
      JSON.stringify({ accessToken: 'token', refreshToken: 'r', expiresAt: Date.now() + 60_000, scope }),
    );
    localStorage.setItem('spotify:playlist:v1', '{"id":"pl"}');

    expect(getStoredSpotifyAuth()).toBeNull();
    expect(localStorage.getItem(SPOTIFY_AUTH_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem('spotify:playlist:v1')).toBe('{"id":"pl"}');
  });

  it('keeps a sign-in that has every scope', () => {
    localStorage.setItem(
      SPOTIFY_AUTH_STORAGE_KEY,
      JSON.stringify({ accessToken: 'token', expiresAt: Date.now() + 60_000, scope: SPOTIFY_SCOPES }),
    );
    expect(getStoredSpotifyAuth()?.scope).toBe(SPOTIFY_SCOPES);
  });
});
