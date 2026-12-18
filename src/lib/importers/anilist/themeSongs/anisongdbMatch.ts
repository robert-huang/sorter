import type { AnisongdbSearchHit } from './anisongdbApi';
import { hitHasPlayableMedia, pickPlayableSource } from './anisongdbApi';
import type { MediaThemeSongRow } from './types';
import type { ThemeSongType } from './types';
import {
  artistsRoughlyMatch,
  collectTitleMatchCandidates,
  foldJapaneseRomanization,
  normalizeThemeDashes,
  samePerformerCredits,
  titlesMatchStronglyAny,
  titlesRoughlyMatch,
} from './themeSongMatching';

export type AnisongdbMatchInput = {
  mediaId: number;
  animeTitle: string;
  row: MediaThemeSongRow;
  songTitle: string;
  songArtist: string | null;
};

export type AnisongdbPreviewUrls = {
  videoUrl: string;
  audioUrl: string | null;
  annSongId: number;
};

export type ParsedAnisongdbSongType = {
  type: ThemeSongType;
  sortOrder: number | null;
};

export function parseAnisongdbSongType(songType: string): ParsedAnisongdbSongType | null {
  const trimmed = songType.trim();
  const opening = /^opening\s*(\d+)?$/i.exec(trimmed);
  if (opening) {
    const num = opening[1] === undefined ? 1 : Number(opening[1]);
    return {
      type: 'Opening',
      sortOrder: Number.isFinite(num) && num >= 1 ? num - 1 : 0,
    };
  }
  const ending = /^ending\s*(\d+)?$/i.exec(trimmed);
  if (ending) {
    const num = ending[1] === undefined ? 1 : Number(ending[1]);
    return {
      type: 'Ending',
      sortOrder: Number.isFinite(num) && num >= 1 ? num - 1 : 0,
    };
  }
  if (/^insert/i.test(trimmed)) {
    return { type: 'Insert', sortOrder: null };
  }
  return null;
}

function stripSeasonQualifiers(title: string): string {
  return title
    .replace(/\b\d+(?:st|nd|rd|th)\s+season\b/gi, '')
    .replace(/\bseason\s+\d+\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function animeNamesForHit(hit: AnisongdbSearchHit): string[] {
  const names = [hit.animeENName, hit.animeJPName, ...(hit.animeAltName ?? [])];
  return names.filter((name) => name.trim().length > 0);
}

function animeCompareKey(title: string): string {
  return foldJapaneseRomanization(
    normalizeThemeDashes(title).replace(/-/g, '').replace(/\s+/g, ' ').trim().toLowerCase(),
  );
}

function animeNamesRoughlyMatch(left: string, right: string): boolean {
  if (titlesRoughlyMatch(left, right)) {
    return true;
  }
  const a = animeCompareKey(left);
  const b = animeCompareKey(right);
  return a.length > 0 && b.length > 0 && (a === b || a.includes(b) || b.includes(a));
}

function animeRowMatchesHit(input: AnisongdbMatchInput, hit: AnisongdbSearchHit): boolean {
  if (input.mediaId > 0 && hit.linked_ids?.anilist) {
    return hit.linked_ids.anilist === input.mediaId;
  }
  if (!input.animeTitle.trim()) {
    return false;
  }
  return animeTitleMatchesHit(input.animeTitle, hit);
}

function animeTitleMatchCandidates(animeTitle: string): string[] {
  const trimmed = animeTitle.trim();
  const out = new Set<string>();
  if (trimmed) {
    out.add(trimmed);
    const stripped = stripSeasonQualifiers(trimmed);
    if (stripped) {
      out.add(stripped);
    }
    for (const candidate of collectTitleMatchCandidates(trimmed)) {
      out.add(candidate);
      const strippedCandidate = stripSeasonQualifiers(candidate);
      if (strippedCandidate) {
        out.add(strippedCandidate);
      }
    }
  }
  return [...out];
}

function animeTitleMatchesHit(animeTitle: string, hit: AnisongdbSearchHit): boolean {
  const candidates = animeTitleMatchCandidates(animeTitle);
  const hitNames = animeNamesForHit(hit);
  for (const candidate of candidates) {
    for (const hitName of hitNames) {
      if (animeNamesRoughlyMatch(candidate, hitName)) {
        return true;
      }
      const strippedHit = stripSeasonQualifiers(hitName);
      if (strippedHit && animeNamesRoughlyMatch(candidate, strippedHit)) {
        return true;
      }
    }
  }
  return false;
}

export function songTypeMatchesRow(hit: AnisongdbSearchHit, row: MediaThemeSongRow): boolean {
  const parsed = parseAnisongdbSongType(hit.songType);
  if (!parsed || parsed.type !== row.type) {
    return false;
  }
  if (parsed.sortOrder === null || row.type === 'Insert') {
    return true;
  }
  return parsed.sortOrder === row.sortOrder;
}

// Compare the whole title, including version labels. Do not treat an arbitrary
// parenthetical or substring as proof that two differently numbered songs match.
export function recordingTitleKey(title: string): string {
  return title.normalize('NFKC').toLowerCase().replace(/["“”‘’]/g, "'").replace(/[\s,]/g, '');
}

function groupKey(name: string): string {
  return foldJapaneseRomanization(name.normalize('NFKC')).replace(/[\s-]/g, '');
}

function matchesGroupCredit(hit: AnisongdbSearchHit, input: AnisongdbMatchInput): boolean {
  const group = hit.artists?.length === 1 ? hit.artists[0] : null;
  if (group?.type !== 'group') return false;
  return groupCreditMatches([hit.songArtist, ...group.names], input.songArtist, input.row);
}

export function groupCreditMatches(aliases: string[], artist: string | null, row: MediaThemeSongRow): boolean {
  const names = new Set(aliases.map(groupKey).filter(Boolean));
  // MAL puts the group before the cast list, or expands an acronym in parentheses.
  const credit = artist?.normalize('NFKC').replace(/\s*\[[^\]]*\]$/, '').trim();
  const groups = row.aniArtistGroups ?? [];
  if (groups.length > 1) {
    // AniPlaylist can list both names of a band and then its cast. A
    // separately credited collaborator is not another alias for the band.
    const performers = groups.filter((group) => !group.some((name) => /\bCV\s*[:：]/i.test(name)));
    return performers.length > 0 && performers.every((group) =>
      group.some((name) => names.has(groupKey(name))),
    );
  }
  if (credit && /[,、&×]|\b(?:feat|ft|and|x)\b/i.test(credit)) {
    return names.has(groupKey(credit));
  }
  const parts = /^(.*?)\s*\(([^()]*)\)$/.exec(credit ?? '');
  return [credit, parts?.[1], parts?.[2], ...(row.aniArtists ?? [])].some(
    (credit) => credit && names.has(groupKey(credit)),
  );
}

export function titleMatchesSongQuery(hit: AnisongdbSearchHit, songTitle: string): boolean {
  const key = recordingTitleKey(songTitle);
  if (key && key === recordingTitleKey(hit.songName)) return true;
  const variants = collectTitleMatchCandidates(songTitle);
  if (titlesMatchStronglyAny([hit.songName], variants)) {
    return true;
  }
  return variants.some((variant) => titlesRoughlyMatch(variant, hit.songName));
}

export function artistMatchesSongQuery(hit: AnisongdbSearchHit, songArtist: string | null): boolean {
  if (!songArtist?.trim()) {
    return true;
  }
  return artistsRoughlyMatch(hit.songArtist, songArtist);
}

export function isEpisodeOneEnding(row: MediaThemeSongRow): boolean {
  if (row.type !== 'Ending') return false;
  return row.malEpisodes?.trim()
    ? /^(?:ep(?:isode)?s?\.?\s*)?0*1$/i.test(row.malEpisodes.trim())
    : /^ED\d*\s+\(?ep\.?\s*0*1\)?$/i.test(row.songKey?.trim() ?? '');
}

/**
 * On API results (title search): title → anime → artist → song type.
 * Tie-break with AniList id when still ambiguous.
 */
export function pickBestAnisongdbHit(
  hits: readonly AnisongdbSearchHit[],
  input: AnisongdbMatchInput,
): AnisongdbSearchHit | null {
  // ED1 may actually be the next episode's song. A substring (e.g. a remix)
  // must not end the title search before we can check the show's openings.
  const episodeOne = isEpisodeOneEnding(input.row);
  const title = recordingTitleKey(input.songTitle);
  let pool = hits.filter((hit) => hitHasPlayableMedia(hit) && (
    episodeOne
      ? title !== '' && recordingTitleKey(hit.songName) === title
      : titleMatchesSongQuery(hit, input.songTitle)
  ));
  if (pool.length === 0) {
    return null;
  }

  if (input.animeTitle.trim() || input.mediaId > 0) {
    const animeMatches = pool.filter((hit) => animeRowMatchesHit(input, hit));
    if (animeMatches.length === 0) {
      return null;
    }
    pool = animeMatches;
  }

  const artist = input.songArtist?.trim();
  if (artist) {
    const artistMatches = pool.filter((hit) =>
      (episodeOne
        ? samePerformerCredits(hit.songArtist, artist)
        : artistMatchesSongQuery(hit, artist)) ||
      (hit.linked_ids?.anilist === input.mediaId && matchesGroupCredit(hit, input)),
    );
    if (artistMatches.length === 0) {
      return null;
    }
    pool = artistMatches;
  }

  const typeMatches = pool.filter((hit) => songTypeMatchesRow(hit, input.row));
  if (typeMatches.length === 0) {
    return null;
  }
  pool = typeMatches;

  const anilistMatches = pool.filter((hit) => hit.linked_ids?.anilist === input.mediaId);
  if (anilistMatches.length === 1) {
    return anilistMatches[0];
  }
  if (anilistMatches.length > 1) {
    pool = anilistMatches;
  }

  if (pool.length === 0) {
    return null;
  }
  if (pool.length === 1) {
    return pool[0];
  }

  let best: AnisongdbSearchHit = pool[0];
  let bestScore = -1;
  for (const hit of pool) {
    let score = 0;
    if (hit.linked_ids?.anilist === input.mediaId) {
      score += 40;
    }
    if (animeTitleMatchesHit(input.animeTitle, hit)) {
      score += 20;
    }
    if (artistMatchesSongQuery(hit, input.songArtist)) {
      score += 10;
    }
    if (songTypeMatchesRow(hit, input.row)) {
      score += 5;
    }
    if (titlesMatchStronglyAny([hit.songName], collectTitleMatchCandidates(input.songTitle))) {
      score += 2;
    }
    if (hit.HQ) {
      score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = hit;
    }
  }
  return best;
}

/**
 * On anime-search results, for a song whose title is romanized differently between
 * MAL and AnisongDB (e.g. 光の側で as "Hikari no Gawa de" vs "Hikari no Soba de"):
 * accept the only playable hit for this anime's OP/ED slot whose artist matches.
 * Inserts have no slot number, so they never match without a title.
 */
export function pickAnisongdbHitBySlot(
  hits: readonly AnisongdbSearchHit[],
  input: AnisongdbMatchInput,
): AnisongdbSearchHit | null {
  if (input.row.type === 'Insert' || isEpisodeOneEnding(input.row) || !input.songArtist?.trim()) {
    return null;
  }
  const pool = hits.filter(
    (hit) =>
      hitHasPlayableMedia(hit) &&
      (input.mediaId > 0
        ? hit.linked_ids?.anilist === input.mediaId
        : animeTitleMatchesHit(input.animeTitle, hit)) &&
      songTypeMatchesRow(hit, input.row) &&
      artistMatchesSongQuery(hit, input.songArtist),
  );
  const songs = new Set(pool.map((hit) => hit.annSongId));
  return songs.size === 1 ? pool[0]! : null;
}

export function previewUrlsForHit(hit: AnisongdbSearchHit | null): AnisongdbPreviewUrls | null {
  if (!hit) {
    return null;
  }
  const source = pickPlayableSource(hit);
  const primary = source.videoUrl ?? source.audioUrl;
  if (!primary) {
    return null;
  }
  const fallbackAudio =
    source.videoUrl && source.audioUrl && source.videoUrl !== source.audioUrl
      ? source.audioUrl
      : null;
  return {
    annSongId: source.annSongId,
    videoUrl: primary,
    audioUrl: fallbackAudio,
  };
}

export function resolveAnisongdbPreviewFromHits(
  hits: readonly AnisongdbSearchHit[],
  input: AnisongdbMatchInput,
): AnisongdbPreviewUrls | null {
  if (input.row.anisongdb) return knownRecordingPreview(hits, input);
  return previewUrlsForHit(pickBestAnisongdbHit(hits, input));
}

function knownRecordingPreview(hits: readonly AnisongdbSearchHit[], input: AnisongdbMatchInput) {
  return previewUrlsForHit(hits.find((hit) =>
    hit.linked_ids?.anilist === input.mediaId &&
    hit.annSongId === input.row.anisongdb?.annSongId &&
    !hit.isDub && !hit.isRebroadcast && hitHasPlayableMedia(hit),
  ) ?? null);
}

/** MAL counts a reused opening as ED1; AniSongDB can omit it and number the next ED1. */
function pickRenumberedTheme(
  hits: readonly AnisongdbSearchHit[],
  input: AnisongdbMatchInput,
): AnisongdbSearchHit | null {
  const { row, mediaId, songArtist } = input;
  const title = recordingTitleKey(input.songTitle);
  if (!title || !songArtist?.trim() || mediaId <= 0 || row.type === 'Insert') return null;
  const sameRecording = hits.filter((hit) =>
    hit.linked_ids?.anilist === mediaId &&
    hitHasPlayableMedia(hit) &&
    recordingTitleKey(hit.songName) === title &&
    (samePerformerCredits(hit.songArtist, songArtist) || matchesGroupCredit(hit, input)),
  );
  const sameRole = sameRecording.filter((hit) => parseAnisongdbSongType(hit.songType)?.type === row.type);
  const unique = (pool: AnisongdbSearchHit[]) =>
    new Set(pool.map((hit) => hit.annSongId)).size === 1 ? pool[0] : null;
  if (sameRole.length) return unique(sameRole);
  if (!isEpisodeOneEnding(row)) return null;
  // Reuse only an exact OP, not a punctuation-stripped title or partial artist credit.
  const exactTitle = input.songTitle.normalize('NFKC').trim().toLowerCase();
  return unique(sameRecording.filter((hit) =>
    parseAnisongdbSongType(hit.songType)?.type === 'Opening' &&
    hit.songName.normalize('NFKC').trim().toLowerCase() === exactTitle &&
    samePerformerCredits(hit.songArtist, songArtist),
  ));
}

/** Prefer the correct slot, then a confirmed recording, then the title-less slot match. */
export function resolveAnisongdbPreviewFromAnimeHits(
  hits: readonly AnisongdbSearchHit[],
  input: AnisongdbMatchInput,
): AnisongdbPreviewUrls | null {
  if (input.row.anisongdb) return knownRecordingPreview(hits, input);
  return previewUrlsForHit(
    pickBestAnisongdbHit(hits, input) ??
      pickRenumberedTheme(hits, input) ??
      pickAnisongdbHitBySlot(hits, input),
  );
}
