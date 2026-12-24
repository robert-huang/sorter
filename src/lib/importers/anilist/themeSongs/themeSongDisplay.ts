import type { ThemeSongNameDisplayMode } from '../../../spotify/themeSongDisplayPreferences';
import { compareThemeSongRowsWithinType, parseAniplaylistSongKey } from './mergeThemeSongs';
import type { MediaThemeSongRow, ThemeSongType } from './types';
import { THEME_SONG_TYPE_ORDER } from './types';

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff66-\uff9f]/;

export function containsCjkScript(text: string): boolean {
  return CJK_CHAR_RE.test(text);
}

function cjkCharCount(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (CJK_CHAR_RE.test(ch)) {
      count += 1;
    }
  }
  return count;
}

/** Pick the candidate with the most CJK characters (best-effort native label). */
export function pickBestNativeCandidate(candidates: readonly string[]): string | null {
  let best: string | null = null;
  let bestScore = 0;
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed || !containsCjkScript(trimmed)) {
      continue;
    }
    const score = cjkCharCount(trimmed);
    if (score > bestScore) {
      bestScore = score;
      best = trimmed;
    }
  }
  return best;
}

/** Extract native text from MAL-style parentheticals, e.g. `Kanade (奏（かなで）)`. */
export function extractNativeFromMalText(text: string): string | null {
  const candidates: string[] = [];
  const parenRe = /\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = parenRe.exec(text)) !== null) {
    const inner = match[1]?.trim();
    if (inner && containsCjkScript(inner)) {
      candidates.push(inner);
    }
  }
  return pickBestNativeCandidate(candidates);
}

/** Strip trailing parenthetical native titles from MAL strings. */
export function stripNativeParenthetical(text: string): string {
  let result = text.trim();
  while (result.length > 0) {
    // Second pattern: mixed bracket widths, as in MAL's `Golden Day (ゴールデン・デイ）`.
    const match =
      /^(.+?)\s*\(([^)]*)\)\s*$/.exec(result) ?? /^(.+?)\s*[(（]([^()（）]*)[)）]\s*$/.exec(result);
    if (!match || !containsCjkScript(match[2] ?? '')) {
      break;
    }
    result = match[1].trim();
  }
  return result;
}

function isCvCreditLine(text: string): boolean {
  const trimmed = text.trim();
  return /^CV\s*:/i.test(trimmed);
}

export function resolveThemeSongTitle(
  row: MediaThemeSongRow,
  mode: ThemeSongNameDisplayMode,
): string {
  const base = row.displayTitle?.trim() ?? '';
  if (!base) {
    return '';
  }
  if (mode === 'english') {
    return stripNativeParenthetical(base) || base;
  }

  const fromAni = row.aniTitles ? pickBestNativeCandidate(row.aniTitles) : null;
  if (fromAni) {
    return fromAni;
  }

  const malSource = row.malTitle ?? base;
  const fromMal = extractNativeFromMalText(malSource);
  if (fromMal) {
    return fromMal;
  }

  return stripNativeParenthetical(base) || base;
}

export function resolveThemeSongArtist(
  row: MediaThemeSongRow,
  mode: ThemeSongNameDisplayMode,
): string | null {
  const base = row.displayArtist?.trim() || null;
  if (row.aniArtistGroups && row.aniArtistGroups.length > 1) {
    const credits = new Set<string>();
    for (const aliases of row.aniArtistGroups) {
      const names = aliases.filter((name) => !isCvCreditLine(name));
      const preferred = mode === 'native'
        ? pickBestNativeCandidate(names)
        : names.find((name) => !containsCjkScript(name));
      const credit = preferred ?? names[0] ?? aliases[0];
      if (credit) credits.add(credit);
    }
    if (credits.size) return [...credits].join(', ');
  }
  if (mode === 'english') {
    return base;
  }

  const aniCandidates = (row.aniArtists ?? []).filter((name) => !isCvCreditLine(name));
  const fromAni = pickBestNativeCandidate(aniCandidates);
  if (fromAni) {
    return fromAni;
  }

  if (row.malArtist) {
    const fromMal = extractNativeFromMalText(row.malArtist);
    if (fromMal) {
      return fromMal;
    }
  }

  return base;
}

export const THEME_SONG_SECTION_LABEL: Record<ThemeSongType, string> = {
  Opening: 'Openings',
  Ending: 'Endings',
  Insert: 'Inserts',
};

export function groupThemeRowsByType(
  rows: readonly MediaThemeSongRow[],
): Record<ThemeSongType, MediaThemeSongRow[]> {
  const groups: Record<ThemeSongType, MediaThemeSongRow[]> = {
    Opening: [],
    Ending: [],
    Insert: [],
  };
  for (const row of rows) {
    groups[row.type].push(row);
  }
  for (const type of THEME_SONG_TYPE_ORDER) {
    groups[type].sort(compareThemeSongRowsWithinType);
  }
  return groups;
}

/** Badge from zero-based MAL / merged `sortOrder` (OP, OP2, ED3, …). */
export function themeSongSortOrderBadge(type: ThemeSongType, sortOrder: number): string {
  if (type === 'Insert') {
    return 'IN';
  }
  if (type === 'Opening') {
    return sortOrder === 0 ? 'OP' : `OP${sortOrder + 1}`;
  }
  return sortOrder === 0 ? 'ED' : `ED${sortOrder + 1}`;
}

function rowHasMalThemeData(row: MediaThemeSongRow): boolean {
  return Boolean(row.malRaw?.trim() || row.malTitle?.trim());
}

/** Links and aliases can be borrowed from a different role; use the recording keys. */
export function themeSongSourceTooltip(row: MediaThemeSongRow): string | undefined {
  const sources: string[] = [];
  if (rowHasMalThemeData(row)) sources.push('MAL');
  if (row.songKey != null) sources.push('AniPlaylist');
  if (row.anisongdb) sources.push('AniSongDB');
  if (!sources.length) return undefined;
  return sources.length === 1 ? `Source: ${sources[0]}` : `Merged from: ${sources.join(' + ')}`;
}

/** Left-column badge: OP, OP2, ED, IN, etc. */
export function themeSongTypeBadge(row: MediaThemeSongRow): string {
  if (row.type === 'Insert') {
    return 'IN';
  }

  // MAL numbering is authoritative when we have a MAL row (merged or MAL-only).
  // AniPlaylist often uses bare `ED` / `ED (ep N)` without an ordinal; sortOrder
  // from MAL's `#N:` prefix or list index supplies OP2 / ED3 etc.
  if (rowHasMalThemeData(row)) {
    return themeSongSortOrderBadge(row.type, row.sortOrder);
  }

  if (row.songKey?.trim()) {
    const parsed = parseAniplaylistSongKey(row.songKey, row.type);
    if (parsed.badge) {
      return parsed.badge;
    }
    return row.songKey.trim();
  }

  return themeSongSortOrderBadge(row.type, row.sortOrder);
}

/**
 * Episode appearance line from AniPlaylist `song_key` suffix or MAL episode text.
 * e.g. `ED6 (ep 1)` → `ep 1`, `IN ep 12` → `ep 12`, MAL `(eps 1-12)` → `eps 1-12`.
 */
export function themeSongEpisodeLine(row: MediaThemeSongRow): string | null {
  if (row.songKey?.trim()) {
    const parsed = parseAniplaylistSongKey(row.songKey, row.type);
    if (parsed.episodeLine) {
      return parsed.episodeLine;
    }
  }
  if (row.malEpisodes) {
    return row.malEpisodes;
  }
  return null;
}

/**
 * Episode line for inserts (legacy helper — prefer `themeSongEpisodeLine`).
 * Falls back to MAL episode text when present.
 */
export function themeSongInsertEpisodeLine(row: MediaThemeSongRow): string | null {
  if (row.type !== 'Insert') {
    return null;
  }
  return themeSongEpisodeLine(row);
}
