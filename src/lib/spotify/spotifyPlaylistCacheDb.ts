import type { SpotifyPlaylistCache } from './spotifyPlaylist';

const DATABASE_NAME = 'queue-sorter-spotify';
const DATABASE_VERSION = 1;
const PLAYLIST_CACHE_STORE = 'playlistCaches';
const TRACK_ISRC_STORE = 'trackIsrcs';

export type SpotifyTrackIsrcRecord = {
  trackId: string;
  isrc: string;
  /** `is_playable` for the signed-in account's market; missing on records saved before it was fetched. */
  playable?: boolean;
};

export type SpotifyPlaylistCachePersistence = {
  readAll: () => Promise<SpotifyPlaylistCache[]>;
  put: (cache: SpotifyPlaylistCache) => Promise<void>;
  clear: () => Promise<void>;
  deleteExcept?: (playlistIds: ReadonlySet<string>) => Promise<void>;
};

export type SpotifyCacheDatabaseStats = {
  playlistCaches: { entries: number; bytes: number };
  trackIsrcs: { entries: number; bytes: number };
};

let databasePromise: Promise<IDBDatabase> | null = null;
let persistenceOverride: SpotifyPlaylistCachePersistence | null = null;
let trackIsrcPersistenceOverride: {
  readAll: () => Promise<SpotifyTrackIsrcRecord[]>;
  putAll: (records: SpotifyTrackIsrcRecord[]) => Promise<void>;
  clear: () => Promise<void>;
} | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) {
    return databasePromise;
  }
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable.'));
  }
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(PLAYLIST_CACHE_STORE)) {
        database.createObjectStore(PLAYLIST_CACHE_STORE, { keyPath: 'playlistId' });
      }
      if (!database.objectStoreNames.contains(TRACK_ISRC_STORE)) {
        database.createObjectStore(TRACK_ISRC_STORE, { keyPath: 'trackId' });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB.'));
    request.onblocked = () => reject(new Error('Spotify cache database upgrade is blocked.'));
  });
  databasePromise = opening.catch((error: unknown) => {
    databasePromise = null;
    throw error;
  });
  return databasePromise;
}

async function readAllFromIndexedDb(): Promise<SpotifyPlaylistCache[]> {
  const database = await openDatabase();
  return new Promise<SpotifyPlaylistCache[]>((resolve, reject) => {
    const transaction = database.transaction(PLAYLIST_CACHE_STORE, 'readonly');
    const request = transaction.objectStore(PLAYLIST_CACHE_STORE).getAll();
    request.onsuccess = () => resolve(request.result as SpotifyPlaylistCache[]);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to read Spotify playlist caches.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Spotify cache read transaction aborted.'));
  });
}

async function putInIndexedDb(cache: SpotifyPlaylistCache): Promise<void> {
  const database = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(PLAYLIST_CACHE_STORE, 'readwrite');
    transaction.objectStore(PLAYLIST_CACHE_STORE).put(cache);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Failed to save Spotify playlist cache.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Spotify cache write transaction aborted.'));
  });
}

async function clearIndexedDb(): Promise<void> {
  const database = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(PLAYLIST_CACHE_STORE, 'readwrite');
    transaction.objectStore(PLAYLIST_CACHE_STORE).clear();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Failed to clear Spotify playlist caches.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Spotify cache clear transaction aborted.'));
  });
}

async function deletePlaylistCachesExceptInIndexedDb(
  playlistIds: ReadonlySet<string>,
): Promise<void> {
  const database = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(PLAYLIST_CACHE_STORE, 'readwrite');
    const request = transaction.objectStore(PLAYLIST_CACHE_STORE).openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        return;
      }
      const cache = cursor.value as SpotifyPlaylistCache;
      if (!playlistIds.has(cache.playlistId)) {
        cursor.delete();
      }
      cursor.continue();
    };
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to filter Spotify caches.'));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Spotify cache filter failed.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Spotify cache filter aborted.'));
  });
}

async function readAllTrackIsrcsFromIndexedDb(): Promise<SpotifyTrackIsrcRecord[]> {
  const database = await openDatabase();
  return new Promise<SpotifyTrackIsrcRecord[]>((resolve, reject) => {
    const transaction = database.transaction(TRACK_ISRC_STORE, 'readonly');
    const request = transaction.objectStore(TRACK_ISRC_STORE).getAll();
    request.onsuccess = () => resolve(request.result as SpotifyTrackIsrcRecord[]);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to read Spotify track ISRC cache.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Spotify ISRC cache read transaction aborted.'));
  });
}

async function putTrackIsrcsInIndexedDb(records: SpotifyTrackIsrcRecord[]): Promise<void> {
  if (records.length === 0) {
    return;
  }
  const database = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(TRACK_ISRC_STORE, 'readwrite');
    const store = transaction.objectStore(TRACK_ISRC_STORE);
    for (const record of records) {
      store.put(record);
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Failed to save Spotify track ISRC cache.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Spotify ISRC cache write transaction aborted.'));
  });
}

async function clearTrackIsrcsInIndexedDb(): Promise<void> {
  const database = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(TRACK_ISRC_STORE, 'readwrite');
    transaction.objectStore(TRACK_ISRC_STORE).clear();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Failed to clear Spotify track ISRC cache.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Spotify ISRC cache clear transaction aborted.'));
  });
}

function persistence(): SpotifyPlaylistCachePersistence {
  return (
    persistenceOverride ?? {
      readAll: readAllFromIndexedDb,
      put: putInIndexedDb,
      clear: clearIndexedDb,
      deleteExcept: deletePlaylistCachesExceptInIndexedDb,
    }
  );
}

export function readAllSpotifyPlaylistCaches(): Promise<SpotifyPlaylistCache[]> {
  return persistence().readAll();
}

export function putSpotifyPlaylistCache(cache: SpotifyPlaylistCache): Promise<void> {
  return persistence().put(cache);
}

export function clearSpotifyPlaylistCaches(): Promise<void> {
  return persistence().clear();
}

export async function clearSpotifyPlaylistCachesExcept(
  playlistIds: ReadonlySet<string>,
): Promise<void> {
  const currentPersistence = persistence();
  if (currentPersistence.deleteExcept) {
    await currentPersistence.deleteExcept(playlistIds);
    return;
  }
  const retained = (await currentPersistence.readAll()).filter(
    (cache) => playlistIds.has(cache.playlistId),
  );
  await currentPersistence.clear();
  await Promise.all(retained.map((cache) => currentPersistence.put(cache)));
}

export function readAllSpotifyTrackIsrcs(): Promise<SpotifyTrackIsrcRecord[]> {
  return (trackIsrcPersistenceOverride?.readAll ?? readAllTrackIsrcsFromIndexedDb)();
}

export function putSpotifyTrackIsrcs(records: SpotifyTrackIsrcRecord[]): Promise<void> {
  return (trackIsrcPersistenceOverride?.putAll ?? putTrackIsrcsInIndexedDb)(records);
}

export function clearSpotifyTrackIsrcs(): Promise<void> {
  return (trackIsrcPersistenceOverride?.clear ?? clearTrackIsrcsInIndexedDb)();
}

function estimateJsonBytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return 0;
  }
}

export async function measureSpotifyCacheDatabase(): Promise<SpotifyCacheDatabaseStats> {
  const [playlistCaches, trackIsrcs] = await Promise.all([
    readAllSpotifyPlaylistCaches(),
    readAllSpotifyTrackIsrcs(),
  ]);
  return {
    playlistCaches: {
      entries: playlistCaches.length,
      bytes: playlistCaches.reduce(
        (total, cache) => total + estimateJsonBytes(cache),
        0,
      ),
    },
    trackIsrcs: {
      entries: trackIsrcs.length,
      bytes: trackIsrcs.reduce(
        (total, record) => total + estimateJsonBytes(record),
        0,
      ),
    },
  };
}

/** Test-only persistence injection and connection reset. */
export function _setSpotifyPlaylistCachePersistenceForTesting(
  next: SpotifyPlaylistCachePersistence | null,
): void {
  persistenceOverride = next;
  void databasePromise?.then(
    (database) => database.close(),
    () => {},
  );
  databasePromise = null;
}

/** Test-only track-ISRC persistence injection and connection reset. */
export function _setSpotifyTrackIsrcPersistenceForTesting(
  next: typeof trackIsrcPersistenceOverride,
): void {
  trackIsrcPersistenceOverride = next;
  void databasePromise?.then(
    (database) => database.close(),
    () => {},
  );
  databasePromise = null;
}
