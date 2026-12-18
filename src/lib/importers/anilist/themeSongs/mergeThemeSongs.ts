import type { AniplaylistHit } from './aniplaylistApi';
import { isAniplaylistThemeType, normalizeAniplaylistThemeType } from './aniplaylistApi';
import type { ParsedMalTheme } from './malThemeParser';
import { groupCreditMatches, recordingTitleKey } from './anisongdbMatch';
import {
  artistsRoughlyMatch,
  artistsRoughlyMatchAny as hitArtistsMatchMalArtist,
  recordingTitleCandidates,
  foldJapaneseRomanization,
  recordingQualifier,
  samePerformerCredits,
  malThemeMatchesAniplaylistHit,
  themeRecordingMatchesAniplaylistHit,
  titlesMatchStronglyAny,
  titlesRoughlyMatch,
  titlesRoughlyMatchAny,
} from './themeSongMatching';
import {
  buildSpotifySearchUrl,
  collectSpotifyTrackIds,
  mergeSpotifyTrackIdSources,
  parseSpotifyTrackIdFromUrl,
  pickSpotifyLinkDetails,
} from './spotifyLinks';
import type { MediaThemeSongRow, ThemeSongType } from './types';
import { THEME_SONG_TYPE_ORDER } from './types';

function normalizeKey(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

function malMatchKey(theme: ParsedMalTheme): string {
  return `${theme.type}\0${normalizeKey(theme.title)}\0${normalizeKey(theme.artist ?? '')}`;
}

export { artistsRoughlyMatch, titlesRoughlyMatch } from './themeSongMatching';

/** Map AniPlaylist `song_key` (OP/ED/IN) to MAL-style zero-based sort order. */
export function sortOrderFromAniplaylistSongKey(
  songKey: string,
  type: ThemeSongType,
): number | null {
  return parseAniplaylistSongKey(songKey, type).sortOrder;
}

export type ParsedAniplaylistSongKey = {
  sortOrder: number | null;
  /** Badge label: OP, OP2, ED, ED6, IN, etc. */
  badge: string | null;
  /** Episode appearance text from trailing `song_key` suffix, e.g. `ep 1`. */
  episodeLine: string | null;
};

function episodeLineFromSongKeySuffix(suffix: string): string | null {
  const trimmed = suffix.trim();
  if (!trimmed) {
    return null;
  }
  const paren = /^\((.+)\)$/.exec(trimmed);
  const line = (paren?.[1] ?? trimmed).trim();
  return line.length > 0 ? line : null;
}

function parseOpEdAniplaylistSongKey(
  key: string,
  prefix: 'OP' | 'ED',
): ParsedAniplaylistSongKey | null {
  const match = new RegExp(`^${prefix}\\s*(\\d*)(.*)$`, 'i').exec(key);
  if (!match) {
    return null;
  }
  const num = match[1] === '' ? 1 : Number(match[1]);
  return {
    sortOrder: Number.isFinite(num) && num >= 1 ? num - 1 : null,
    badge: match[1] ? `${prefix}${match[1]}` : prefix,
    episodeLine: episodeLineFromSongKeySuffix(match[2] ?? ''),
  };
}

/**
 * Parse AniPlaylist `song_key` prefix (allows trailing episode text like `ED6 (ep 1)`).
 */
export function parseAniplaylistSongKey(
  songKey: string,
  type: ThemeSongType,
): ParsedAniplaylistSongKey {
  const key = songKey.trim();
  if (!key) {
    return { sortOrder: null, badge: null, episodeLine: null };
  }

  if (type === 'Opening') {
    const opEd = parseOpEdAniplaylistSongKey(key, 'OP');
    if (opEd) {
      return opEd;
    }
    if (/^TS$/i.test(key)) {
      return { sortOrder: 0, badge: 'OP', episodeLine: null };
    }
    return { sortOrder: null, badge: null, episodeLine: null };
  }

  if (type === 'Ending') {
    return parseOpEdAniplaylistSongKey(key, 'ED') ?? { sortOrder: null, badge: null, episodeLine: null };
  }

  if (type === 'Insert') {
    const match = /^IN\s+(.+)$/i.exec(key);
    if (match) {
      const episodeLine = match[1].trim();
      const epNum = /^ep\s*(\d+)/i.exec(episodeLine);
      const ep = epNum ? Number(epNum[1]) : NaN;
      return {
        sortOrder: Number.isFinite(ep) ? ep - 1 : null,
        badge: 'IN',
        episodeLine: episodeLine.length > 0 ? episodeLine : null,
      };
    }
    return { sortOrder: null, badge: 'IN', episodeLine: null };
  }

  return { sortOrder: null, badge: null, episodeLine: null };
}

function themeSongEpisodeLineForSort(row: MediaThemeSongRow): string | null {
  if (row.songKey?.trim()) {
    const parsed = parseAniplaylistSongKey(row.songKey, row.type);
    if (parsed.episodeLine) {
      return parsed.episodeLine;
    }
  }
  return row.malEpisodes ?? null;
}

/** Episode numbers parsed from theme episode text for within-type sorting. */
export function parseThemeSongEpisodeNumbers(episodeLine: string | null): number[] {
  if (!episodeLine?.trim()) {
    return [];
  }
  const nums: number[] = [];
  const re = /\d+/g;
  let match: RegExpExecArray | null = re.exec(episodeLine);
  while (match) {
    const n = Number(match[0]);
    if (Number.isFinite(n)) {
      nums.push(n);
    }
    match = re.exec(episodeLine);
  }
  return nums;
}

export function themeSongMinEpisode(row: MediaThemeSongRow): number {
  const nums = parseThemeSongEpisodeNumbers(themeSongEpisodeLineForSort(row));
  if (nums.length === 0) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.min(...nums);
}

/** Sort within one OP/ED/IN bucket: appearance index, then earliest episode. */
export function compareThemeSongRowsWithinType(
  a: MediaThemeSongRow,
  b: MediaThemeSongRow,
): number {
  const orderCmp = a.sortOrder - b.sortOrder;
  if (orderCmp !== 0) {
    return orderCmp;
  }
  const epCmp = themeSongMinEpisode(a) - themeSongMinEpisode(b);
  if (epCmp !== 0) {
    return epCmp;
  }
  const titleA = a.displayTitle?.trim() ?? '';
  const titleB = b.displayTitle?.trim() ?? '';
  return titleA.localeCompare(titleB, undefined, { sensitivity: 'base' });
}

export function compareThemeSongRows(a: MediaThemeSongRow, b: MediaThemeSongRow): number {
  const typeCmp =
    THEME_SONG_TYPE_ORDER.indexOf(a.type) - THEME_SONG_TYPE_ORDER.indexOf(b.type);
  if (typeCmp !== 0) {
    return typeCmp;
  }
  return compareThemeSongRowsWithinType(a, b);
}

export function sortThemeSongRows(rows: readonly MediaThemeSongRow[]): MediaThemeSongRow[] {
  return [...rows].sort(compareThemeSongRows);
}

function resolveOrphanAniplaylistSortOrder(hit: AniplaylistHit, orphanIndex: number): number {
  const type = normalizeAniplaylistThemeType(hit.song_type, hit.song_key) ?? 'Opening';
  const fromKey = parseAniplaylistSongKey(hit.song_key, type).sortOrder;
  return fromKey ?? orphanIndex;
}

/**
 * Rank MAL ↔ AniPlaylist candidates when several hits share a title (rotating EDs).
 * Episode overlap and performer/CV beat first-hit-wins on title alone.
 */
export function scoreMalAniplaylistMatch(mal: ParsedMalTheme, hit: AniplaylistHit): number {
  if (!malThemeMatchesAniplaylistHit(mal, hit)) {
    return -1;
  }

  let score = 0;
  const malTitleVariants = recordingTitleCandidates(mal.title);
  if (titlesMatchStronglyAny(hit.titles, malTitleVariants)) {
    score += 1;
  }

  if (mal.artist && hitArtistsMatchMalArtist(hit.artists ?? [], mal.artist)) {
    score += 100;
  }

  const malEps = parseThemeSongEpisodeNumbers(mal.episodes ?? null);
  if (malEps.length > 0) {
    const aniType = normalizeAniplaylistThemeType(hit.song_type, hit.song_key) ?? mal.type;
    const aniEpLine = parseAniplaylistSongKey(hit.song_key, aniType).episodeLine;
    const aniEps = parseThemeSongEpisodeNumbers(aniEpLine);
    if (aniEps.length > 0) {
      const overlap = malEps.filter((ep) => aniEps.includes(ep)).length;
      if (overlap === 0) {
        return -1;
      }
      score += 50 + overlap * 10;
    }
  }

  return score;
}

function artistGroups(hit: AniplaylistHit): string[][] {
  return (hit.artists ?? [])
    .map((artist) => (artist.names ?? []).map((name) => name.trim()).filter(Boolean))
    .filter((names) => names.length > 0);
}

function fullestCredits(...groups: (string[][] | undefined)[]): string[][] | undefined {
  return groups.reduce((best, next) => (next?.length ?? 0) > (best?.length ?? 0) ? next : best);
}

function hitToPartialRow(hit: AniplaylistHit, sortOrder: number): MediaThemeSongRow {
  const type = normalizeAniplaylistThemeType(hit.song_type, hit.song_key) ?? 'Opening';
  const spotifyLink = pickSpotifyLinkDetails(hit.links ?? []);
  const spotifyUrl = spotifyLink?.url ?? null;
  const trackIds = collectSpotifyTrackIds(hit.links ?? [], hit.other_link_ids, spotifyUrl);
  const primaryTitle = hit.titles[0] ?? hit.song_key;
  const groups = artistGroups(hit);
  const artist = groups[0]?.[0] ?? null;
  const resolvedUrl =
    spotifyUrl ??
    buildSpotifySearchUrl(primaryTitle, artist);

  return {
    type,
    sortOrder,
    songKey: hit.song_key,
    aniTitles: hit.titles,
    aniArtists: groups.flat(),
    aniArtistGroups: groups,
    aniplaylistUrl: hit.short_link,
    displayTitle: primaryTitle,
    displayArtist: artist,
    spotifyUrl: resolvedUrl,
    spotifyAvailableMarkets: spotifyLink?.availableMarkets ?? undefined,
    spotifyTrackIds: trackIds,
    spotifyIsrc: null,
    hasResolvableTrackId: mergeSpotifyTrackIdSources(trackIds, resolvedUrl).length > 0,
  };
}

function malToPartialRow(mal: ParsedMalTheme): MediaThemeSongRow {
  const resolvedUrl = buildSpotifySearchUrl(mal.title, mal.artist);
  return {
    type: mal.type,
    sortOrder: mal.sortOrder,
    malRaw: mal.raw,
    malTitle: mal.title,
    malArtist: mal.artist ?? undefined,
    malEpisodes: mal.episodes ?? undefined,
    displayTitle: mal.title,
    displayArtist: mal.artist,
    spotifyUrl: resolvedUrl,
    spotifyTrackIds: [],
    spotifyIsrc: null,
    hasResolvableTrackId: false,
  };
}

function mergePair(mal: ParsedMalTheme, hit: MediaThemeSongRow): MediaThemeSongRow {
  const spotifyUrl =
    hit.spotifyTrackIds.length > 0
      ? hit.spotifyUrl
      : buildSpotifySearchUrl(mal.title, mal.artist);
  return {
    ...hit,
    type: mal.type,
    sortOrder: mal.sortOrder,
    malRaw: mal.raw,
    malTitle: mal.title,
    malArtist: mal.artist ?? undefined,
    malEpisodes: mal.episodes ?? undefined,
    displayTitle: mal.title || hit.displayTitle,
    displayArtist: mal.artist ?? hit.displayArtist,
    spotifyUrl,
  };
}

export function mergeThemeSongs(
  malThemes: readonly ParsedMalTheme[],
  aniHits: readonly AniplaylistHit[],
): MediaThemeSongRow[] {
  const themeHits = aniHits.filter((h) => isAniplaylistThemeType(h.song_type, h.song_key));
  const matchedAni = new Set<number>();
  const matchedMal = new Set<string>();
  const rows: MediaThemeSongRow[] = [];
  const orphanIndexByType: Record<ThemeSongType, number> = {
    Opening: 0,
    Ending: 0,
    Insert: 0,
  };

  for (const mal of malThemes) {
    const key = malMatchKey(mal);
    let bestHit: AniplaylistHit | null = null;
    let bestScore = -1;
    for (const hit of themeHits) {
      if (matchedAni.has(hit.id)) {
        continue;
      }
      const score = scoreMalAniplaylistMatch(mal, hit);
      if (score > bestScore) {
        bestScore = score;
        bestHit = hit;
      }
    }
    if (bestHit && bestScore >= 0) {
      matchedAni.add(bestHit.id);
      matchedMal.add(key);
      rows.push(mergePair(mal, hitToPartialRow(bestHit, mal.sortOrder)));
    } else {
      matchedMal.add(key);
      rows.push(malToPartialRow(mal));
    }
  }

  themeHits.forEach((hit) => {
    if (matchedAni.has(hit.id)) {
      return;
    }
    const type = normalizeAniplaylistThemeType(hit.song_type, hit.song_key) ?? 'Opening';
    const orphanIndex = orphanIndexByType[type];
    orphanIndexByType[type] += 1;
    rows.push(hitToPartialRow(hit, resolveOrphanAniplaylistSortOrder(hit, orphanIndex)));
  });

  rows.sort(compareThemeSongRows);

  return borrowSharedSpotifyMetadata(rows);
}

function themeSongTitleVariants(row: MediaThemeSongRow): string[] {
  const variants = new Set<string>();
  for (const title of [row.malTitle, row.displayTitle, ...(row.aniTitles ?? []), ...(row.anisongdb?.titles ?? [])]) {
    if (!title?.trim()) {
      continue;
    }
    for (const candidate of recordingTitleCandidates(title)) {
      variants.add(candidate);
    }
  }
  return [...variants];
}

function themeSongArtistCandidates(row: MediaThemeSongRow): string[] {
  const names = new Set<string>();
  for (const candidate of [row.malArtist, row.displayArtist, ...(row.aniArtists ?? [])]) {
    const trimmed = candidate?.trim();
    if (trimmed) {
      names.add(trimmed);
    }
  }
  return [...names];
}

function artistsRoughlyMatchAny(left: readonly string[], right: readonly string[]): boolean {
  for (const a of left) {
    for (const b of right) {
      if (artistsRoughlyMatch(a, b)) {
        return true;
      }
    }
  }
  return false;
}

function recordingKey(title: string): string {
  return foldJapaneseRomanization(recordingTitleKey(title)).replace(/[^\p{L}\p{N}]/gu, '');
}

function performerGroups(row: MediaThemeSongRow): string[][] {
  if (row.aniArtistGroups?.length) return row.aniArtistGroups;
  const credits = themeSongArtistCandidates(row).flatMap((credit) => {
    const primary = credit.normalize('NFKC').replace(/\s*\[[^\]]*\]$/, '').trim();
    const parts = /^(.*?)\s*\(([^()]*)\)$/.exec(primary);
    return parts ? [primary, parts[1], parts[2]] : [primary];
  });
  return credits.length ? [credits] : [];
}

/** Full recording evidence only; preview slot and substring fallbacks are not identities. */
export function sameRecording(a: MediaThemeSongRow, b: MediaThemeSongRow): boolean {
  if (recordingQualifier(a.displayTitle) !== recordingQualifier(b.displayTitle)) return false;
  const keys = new Set(themeSongTitleVariants(a).map(recordingKey).filter(Boolean));
  if (!themeSongTitleVariants(b).some((title) => keys.has(recordingKey(title)))) return false;
  for (const [source, target] of [[a, b], [b, a]]) {
    const group = source.anisongdb;
    if (!group?.isGroup) continue;
    if (groupCreditMatches(
      [group.artist ?? '', ...group.artistGroups.flat()], target.displayArtist, target,
    )) return true;
    if ((target.aniArtistGroups?.length ?? 0) > 1) return false;
    if (!target.aniArtistGroups?.length && target.displayArtist && source.displayArtist) {
      return samePerformerCredits(source.displayArtist, target.displayArtist);
    }
  }
  const left = performerGroups(a);
  const right = performerGroups(b);
  if (!left.length || !right.length) return false;
  if (left.length !== right.length) {
    return !!a.displayArtist && !!b.displayArtist && samePerformerCredits(a.displayArtist, b.displayArtist);
  }
  const covered = (from: string[][], to: string[][]) => from.every((group) =>
    to.some((other) => group.some((x) => other.some((y) =>
      (recordingKey(x) !== '' && recordingKey(x) === recordingKey(y)) || samePerformerCredits(x, y),
    ))),
  );
  return covered(left, right) && covered(right, left);
}

/** Same recording within a show — ignores OP/ED role. */
export function rowsShareSongIdentity(a: MediaThemeSongRow, b: MediaThemeSongRow): boolean {
  if (a.anisongdb || b.anisongdb) return sameRecording(a, b);
  if (recordingQualifier(a.displayTitle) !== recordingQualifier(b.displayTitle)) return false;
  const titlesA = themeSongTitleVariants(a);
  const titlesB = themeSongTitleVariants(b);
  if (titlesA.length === 0 || titlesB.length === 0) {
    return false;
  }
  const strongTitleMatch = titlesMatchStronglyAny(titlesA, titlesB);
  if (!strongTitleMatch && !titlesRoughlyMatchAny(titlesA, titlesB)) {
    return false;
  }

  const artistsA = themeSongArtistCandidates(a);
  const artistsB = themeSongArtistCandidates(b);
  if (artistsA.length === 0 || artistsB.length === 0) {
    // Only skip artist when we cannot compare — and only on an exact title match.
    return strongTitleMatch;
  }
  return artistsRoughlyMatchAny(artistsA, artistsB);
}

function mergeSharedAliases(
  recipient: readonly string[] | undefined,
  donor: readonly string[] | undefined,
): string[] | undefined {
  const aliases = [...new Set([...(recipient ?? []), ...(donor ?? [])])];
  return aliases.length > 0 ? aliases : undefined;
}

/** Apply aliases from the same confirmed recording even when its anime or OP/ED role differs. */
export function applyAniplaylistRecordingAliases(
  rows: readonly MediaThemeSongRow[],
  aliasHits: readonly AniplaylistHit[],
): MediaThemeSongRow[] {
  if (aliasHits.length === 0) {
    return [...rows];
  }
  return rows.map((row) => {
    const matchingHits = aliasHits.filter((hit) =>
      themeRecordingMatchesAniplaylistHit(
        {
          title: row.malTitle ?? row.displayTitle,
          artist: row.malArtist ?? row.displayArtist,
        },
        hit,
      ),
    );
    if (matchingHits.length === 0) {
      return row;
    }
    return {
      ...row,
      aniArtistGroups: fullestCredits(row.aniArtistGroups, ...matchingHits.map(artistGroups)),
      aniTitles: matchingHits.reduce(
        (aliases, hit) => mergeSharedAliases(aliases, hit.titles),
        row.aniTitles,
      ),
      aniArtists: matchingHits.reduce(
        (aliases, hit) =>
          mergeSharedAliases(
            aliases,
            (hit.artists ?? []).flatMap((artist) => artist.names ?? []),
          ),
        row.aniArtists,
      ),
    };
  });
}

function rowsShareSpotifyIdentity(
  a: MediaThemeSongRow,
  b: MediaThemeSongRow,
): boolean {
  const trackIds = new Set(a.spotifyTrackIds);
  if (b.spotifyTrackIds.some((trackId) => trackIds.has(trackId))) {
    return true;
  }
  return Boolean(a.spotifyIsrc && b.spotifyIsrc && a.spotifyIsrc === b.spotifyIsrc);
}

function isMalOnlyRow(row: MediaThemeSongRow): boolean {
  return Boolean(row.malRaw) && !row.songKey;
}

function isAniplaylistOnlyRow(row: MediaThemeSongRow): boolean {
  return !row.malRaw && Boolean(row.songKey);
}

function mergeBorrowedSourceRows(
  malRow: MediaThemeSongRow,
  aniplaylistRow: MediaThemeSongRow,
): MediaThemeSongRow {
  const spotifyTrackIds = [
    ...new Set([...malRow.spotifyTrackIds, ...aniplaylistRow.spotifyTrackIds]),
  ];
  const spotifyUrl = malRow.spotifyUrl ?? aniplaylistRow.spotifyUrl;
  return {
    ...aniplaylistRow,
    ...malRow,
    songKey: aniplaylistRow.songKey,
    aniArtistGroups: fullestCredits(malRow.aniArtistGroups, aniplaylistRow.aniArtistGroups),
    aniTitles: mergeSharedAliases(malRow.aniTitles, aniplaylistRow.aniTitles),
    aniArtists: mergeSharedAliases(malRow.aniArtists, aniplaylistRow.aniArtists),
    aniplaylistUrl: malRow.aniplaylistUrl ?? aniplaylistRow.aniplaylistUrl,
    spotifyUrl,
    spotifyAvailableMarkets: mergeSharedAliases(
      malRow.spotifyAvailableMarkets,
      aniplaylistRow.spotifyAvailableMarkets,
    ),
    spotifyTrackIds,
    spotifyIsrc: malRow.spotifyIsrc ?? aniplaylistRow.spotifyIsrc,
    hasResolvableTrackId:
      mergeSpotifyTrackIdSources(spotifyTrackIds, spotifyUrl).length > 0,
  };
}

/**
 * Alias borrowing can prove that independently emitted MAL and AniPlaylist rows
 * describe the same role and recording. Coalesce only that complementary source
 * pair; the same recording remains separate when used as an OP, ED, or insert.
 */
function coalesceBorrowedSourceRows(rows: MediaThemeSongRow[]): MediaThemeSongRow[] {
  const pairedAniplaylistIndexes = new Set<number>();
  const replacementByIndex = new Map<number, MediaThemeSongRow>();
  const removedIndexes = new Set<number>();

  rows.forEach((malRow, malIndex) => {
    if (!isMalOnlyRow(malRow)) {
      return;
    }
    const aniplaylistIndex = rows.findIndex(
      (candidate, candidateIndex) =>
        !pairedAniplaylistIndexes.has(candidateIndex) &&
        isAniplaylistOnlyRow(candidate) &&
        candidate.type === malRow.type &&
        rowsShareSongIdentity(malRow, candidate) &&
        rowsShareSpotifyIdentity(malRow, candidate),
    );
    if (aniplaylistIndex < 0) {
      return;
    }

    pairedAniplaylistIndexes.add(aniplaylistIndex);
    const replacementIndex = Math.min(malIndex, aniplaylistIndex);
    replacementByIndex.set(
      replacementIndex,
      mergeBorrowedSourceRows(malRow, rows[aniplaylistIndex]!),
    );
    removedIndexes.add(Math.max(malIndex, aniplaylistIndex));
  });

  return rows.flatMap((row, index) => {
    const replacement = replacementByIndex.get(index);
    if (replacement) {
      return [replacement];
    }
    return removedIndexes.has(index) ? [] : [row];
  });
}

function mergeSameRoleSpotifyRows(
  primary: MediaThemeSongRow,
  duplicate: MediaThemeSongRow,
): MediaThemeSongRow {
  const spotifyTrackIds = [
    ...new Set([...primary.spotifyTrackIds, ...duplicate.spotifyTrackIds]),
  ];
  const spotifyUrl = primary.spotifyUrl ?? duplicate.spotifyUrl;
  return {
    ...duplicate,
    ...primary,
    sortOrder: Math.min(primary.sortOrder, duplicate.sortOrder),
    songKey: primary.songKey ?? duplicate.songKey,
    malRaw: primary.malRaw ?? duplicate.malRaw,
    malTitle: primary.malTitle ?? duplicate.malTitle,
    malArtist: primary.malArtist ?? duplicate.malArtist,
    malEpisodes: primary.malEpisodes ?? duplicate.malEpisodes,
    aniTitles: mergeSharedAliases(primary.aniTitles, duplicate.aniTitles),
    aniArtists: mergeSharedAliases(primary.aniArtists, duplicate.aniArtists),
    aniArtistGroups: fullestCredits(primary.aniArtistGroups, duplicate.aniArtistGroups),
    aniplaylistUrl: primary.aniplaylistUrl ?? duplicate.aniplaylistUrl,
    spotifyUrl,
    spotifyAvailableMarkets: mergeSharedAliases(
      primary.spotifyAvailableMarkets,
      duplicate.spotifyAvailableMarkets,
    ),
    spotifyTrackIds,
    spotifyIsrc: primary.spotifyIsrc ?? duplicate.spotifyIsrc,
    hasResolvableTrackId:
      mergeSpotifyTrackIdSources(spotifyTrackIds, spotifyUrl).length > 0,
  };
}

/** One recording used under one role is one song row, regardless of source or sequence label. */
function coalesceSameRoleSpotifyRows(rows: MediaThemeSongRow[]): MediaThemeSongRow[] {
  const merged: MediaThemeSongRow[] = [];
  for (const row of rows) {
    const duplicateIndex = merged.findIndex(
      (candidate) =>
        candidate.type === row.type &&
        recordingQualifier(candidate.displayTitle) === recordingQualifier(row.displayTitle) &&
        rowsShareSpotifyIdentity(candidate, row),
    );
    if (duplicateIndex < 0) {
      merged.push(row);
      continue;
    }
    merged[duplicateIndex] = mergeSameRoleSpotifyRows(
      merged[duplicateIndex]!,
      row,
    );
  }
  return merged;
}

/**
 * Rows that missed AniPlaylist pairing (e.g. MAL ED ep-1 OP pollution) still share
 * the same recording metadata when title+artist identify the same song.
 */
export function borrowSharedSpotifyMetadata(rows: MediaThemeSongRow[]): MediaThemeSongRow[] {
  const donors = rows.filter(
    (row) => row.spotifyTrackIds.length > 0 || row.spotifyIsrc !== null,
  );
  if (donors.length === 0) {
    return rows;
  }
  const borrowedRows = rows.map((row) => {
    const needsSpotifyMetadata = row.spotifyTrackIds.length === 0;
    const needsAniTitles = (row.aniTitles?.length ?? 0) === 0;
    const needsAniArtists = (row.aniArtists?.length ?? 0) === 0;
    const needsAniplaylistUrl = !row.aniplaylistUrl;
    if (
      !needsSpotifyMetadata &&
      !needsAniTitles &&
      !needsAniArtists &&
      !needsAniplaylistUrl
    ) {
      return row;
    }
    const donor = donors.find(
      (candidate) =>
        candidate !== row &&
        rowsShareSongIdentity(row, candidate) &&
        (needsSpotifyMetadata ||
          (needsAniTitles && (candidate.aniTitles?.length ?? 0) > 0) ||
          (needsAniArtists && (candidate.aniArtists?.length ?? 0) > 0) ||
          (needsAniplaylistUrl && Boolean(candidate.aniplaylistUrl))),
    );
    if (!donor) {
      return row;
    }
    return {
      ...row,
      aniTitles: mergeSharedAliases(row.aniTitles, donor.aniTitles),
      aniArtists: mergeSharedAliases(row.aniArtists, donor.aniArtists),
      aniArtistGroups: fullestCredits(row.aniArtistGroups, donor.aniArtistGroups),
      aniplaylistUrl: row.aniplaylistUrl ?? donor.aniplaylistUrl,
      spotifyUrl:
        needsSpotifyMetadata ? (donor.spotifyUrl ?? row.spotifyUrl) : row.spotifyUrl,
      spotifyAvailableMarkets: needsSpotifyMetadata
        ? (donor.spotifyAvailableMarkets ?? row.spotifyAvailableMarkets)
        : row.spotifyAvailableMarkets,
      spotifyTrackIds:
        needsSpotifyMetadata ? [...donor.spotifyTrackIds] : row.spotifyTrackIds,
      spotifyIsrc:
        needsSpotifyMetadata ? (donor.spotifyIsrc ?? row.spotifyIsrc) : row.spotifyIsrc,
      hasResolvableTrackId: needsSpotifyMetadata
        ? mergeSpotifyTrackIdSources(donor.spotifyTrackIds, donor.spotifyUrl).length > 0
        : row.hasResolvableTrackId,
    };
  });
  return coalesceSameRoleSpotifyRows(
    coalesceBorrowedSourceRows(borrowedRows),
  );
}

export function sortThemeRows(rows: readonly MediaThemeSongRow[]): MediaThemeSongRow[] {
  return sortThemeSongRows(rows);
}

/** Exported for tests — detect loose duplicate keys between MAL and AniPlaylist. */
export function malAniKeysMatch(malKey: string, aniKey: string): boolean {
  const [malType, malTitle, malArtist] = malKey.split('\0');
  const [aniType, aniTitle, aniArtist] = aniKey.split('\0');
  if (malType !== aniType) {
    return false;
  }
  if (!titlesRoughlyMatch(malTitle, aniTitle)) {
    return false;
  }
  if (!malArtist) {
    return true;
  }
  return artistsRoughlyMatch(malArtist, aniArtist);
}

export { parseSpotifyTrackIdFromUrl };
