import type { AniplaylistArtist, AniplaylistHit } from './aniplaylistApi';
import { normalizeAniplaylistThemeType } from './aniplaylistApi';

/**
 * Fold common Japanese romanization variants so `Oohara` / `Ohara`, `Yuuko` / `Yuko`,
 * `Toukyo` / `Tokyo`, etc. compare equal. Safe in narrow same-anime matching sets.
 */
export function foldJapaneseRomanization(s: string): string {
  let out = s.toLowerCase();
  for (let i = 0; i < 3; i += 1) {
    const next = out
      .replace(/ou/g, 'o')
      .replace(/oo/g, 'o')
      .replace(/uu/g, 'u')
      .replace(/aa/g, 'a')
      .replace(/ei/g, 'e')
      .replace(/ii/g, 'i');
    if (next === out) {
      break;
    }
    out = next;
  }
  return out;
}

/** MAL uses ASCII `~`; AniPlaylist/JP credits often use wave dash `〜` / fullwidth `～`. */
export function normalizeThemeDashes(s: string): string {
  return s.replace(/[~〜～−–—]/g, '~');
}

function normalizeKey(s: string): string {
  return normalizeThemeDashes(
    foldJapaneseRomanization(s.normalize('NFKC'))
      .replace(/[\u2018\u2019\u201b]/g, "'")
      .replace(/\s*([\p{S}\p{Pd}])\s*/gu, '$1')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

function comparableKey(s: string): string {
  return normalizeKey(s);
}

function quoteKey(text: string): string {
  return comparableKey(text).replace(/["“”„‟]/g, "'");
}

function titleKey(title: string): string {
  return quoteKey(title).replace(/ *, */g, ',');
}

function keysOverlap(a: string, b: string): boolean {
  return Boolean(a && b && (a.includes(b) || b.includes(a)));
}

/** Substring / equality match on a single title string pair. */
export function titlesRoughlyMatch(a: string, b: string): boolean {
  return keysOverlap(titleKey(a), titleKey(b));
}

const CV_CREDIT_RE = /\(CV:\s*([^)]+)\)/i;

function extractCvCredit(artist: string): string | null {
  const match = CV_CREDIT_RE.exec(artist);
  return match?.[1]?.trim() ?? null;
}

/** Drop parenthetical credits so token sets compare performer names only. */
function stripArtistParentheticals(artist: string): string {
  return artist
    .replace(/\(CV:[^)]*\)/gi, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeArtistName(artist: string): Set<string> {
  const stripped = stripArtistParentheticals(artist);
  const tokens = stripped.split(/[\s,]+/).filter((token) => token.length > 0);
  return new Set(tokens.map((token) => comparableKey(token)));
}

function artistTokenSetsMatch(a: string, b: string): boolean {
  const tokensA = tokenizeArtistName(a);
  const tokensB = tokenizeArtistName(b);
  if (tokensA.size === 0 || tokensB.size === 0 || tokensA.size !== tokensB.size) {
    return false;
  }
  for (const token of tokensA) {
    if (!tokensB.has(token)) {
      return false;
    }
  }
  return true;
}

const ARTIST_CREDIT_SEPARATOR_RE = /\s*(?:,|、|&|＆|×|\bx\b|\band\b|\bfeat\.?|\bft\.)\s*/i;

/** Word-order-insensitive key, so `Kana Asumi` and `Asumi Kana` compare equal. */
function artistNameKey(name: string): string {
  return comparableKey(name).split(' ').filter(Boolean).sort().join(' ');
}

function splitArtistNames(text: string): string[] {
  return text
    .split(ARTIST_CREDIT_SEPARATOR_RE)
    .map((name) => name.replace(/^\s*CV\s*[:：]\s*/i, '').trim())
    .filter(Boolean);
}

type RawArtistCredit = { outside: string; inside: string[] };

/** Top-level split, so separators inside "(CV: A & B)" stay with their credit. */
function rawArtistCredits(artist: string): RawArtistCredit[] {
  const credits: RawArtistCredit[] = [];
  let current: RawArtistCredit = { outside: '', inside: [] };
  const flush = (): void => {
    if (current.outside.trim() || current.inside.length > 0) {
      credits.push({ outside: current.outside.trim(), inside: current.inside });
    }
    current = { outside: '', inside: [] };
  };
  for (const part of artist.normalize('NFKC').split(/(\([^()]*\))/)) {
    if (part.startsWith('(') && part.endsWith(')')) {
      current.inside.push(...splitArtistNames(part.slice(1, -1)));
      continue;
    }
    const pieces = part.split(ARTIST_CREDIT_SEPARATOR_RE);
    current.outside += pieces[0];
    for (const piece of pieces.slice(1)) {
      flush();
      current.outside = piece;
    }
  }
  flush();
  return credits;
}

/**
 * One name set per performer: the outside name plus any parenthesised names, e.g.
 * `Popura Taneshima (CV: Kana Asumi)` → {popura taneshima, kana asumi}. MAL's grouped
 * form `A, B, and C (X, Y and Z)` pairs the bracketed names with the credits in order.
 */
function artistCredits(artist: string): Set<string>[] {
  const raw = rawArtistCredits(artist);
  const last = raw[raw.length - 1];
  const grouped =
    raw.length > 1 &&
    last !== undefined &&
    last.inside.length === raw.length &&
    raw.slice(0, -1).every((credit) => credit.inside.length === 0);
  return raw
    .map((credit, index) => {
      const inside = grouped ? [last!.inside[index]!] : credit.inside;
      return new Set([credit.outside, ...inside].map(artistNameKey).filter(Boolean));
    })
    .filter((names) => names.size > 0);
}

/** Every credit on each side shares a name with some credit on the other side. */
function artistCreditsMatch(a: string, b: string): boolean {
  const creditsA = artistCredits(a);
  const creditsB = artistCredits(b);
  if (creditsA.length === 0 || creditsB.length === 0) {
    return false;
  }
  const covered = (from: Set<string>[], into: Set<string>[]): boolean =>
    from.every((credit) => into.some((other) => [...credit].some((name) => other.has(name))));
  return covered(creditsA, creditsB) && covered(creditsB, creditsA);
}

/** A band with a parenthesized cast list is not an alias for a single cast member. */
export function samePerformerCredits(a: string, b: string): boolean {
  const primary = (text: string): string => {
    const credits = rawArtistCredits(text);
    return credits.length === 1 && credits[0].inside.length > 1 ? credits[0].outside : text;
  };
  return artistCreditsMatch(primary(a), primary(b));
}

/** Looser artist match: substring, CV credits, token-set, and per-performer credit lists. */
export function artistsRoughlyMatch(a: string, b: string): boolean {
  if (keysOverlap(quoteKey(a), quoteKey(b))) {
    return true;
  }
  const cvA = extractCvCredit(a);
  const cvB = extractCvCredit(b);
  if (cvA && cvB && keysOverlap(quoteKey(cvA), quoteKey(cvB))) {
    return true;
  }
  if (artistTokenSetsMatch(a, b)) {
    return true;
  }
  if (cvA && artistTokenSetsMatch(cvA, b)) {
    return true;
  }
  if (cvB && artistTokenSetsMatch(cvB, a)) {
    return true;
  }
  return artistCreditsMatch(a, b);
}

/**
 * MAL/Tenrai theme strings often bundle alternate titles in parentheses, e.g.
 * `Kanade (奏（かなで）)`. AniPlaylist may store each language separately.
 */
type ParentheticalRange = {
  start: number;
  end: number;
  depth: number;
};

function collectParentheticalRanges(value: string): ParentheticalRange[] {
  const stack: Array<{ character: '(' | '（'; index: number }> = [];
  const ranges: ParentheticalRange[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === '(' || character === '（') {
      stack.push({ character, index });
      continue;
    }
    if (character !== ')' && character !== '）') {
      continue;
    }
    // Half- and full-width brackets pair with each other: MAL has e.g. `Golden Day (ゴールデン・デイ）`.
    const opener = stack[stack.length - 1];
    if (!opener) {
      continue;
    }
    stack.pop();
    ranges.push({
      start: opener.index,
      end: index + 1,
      depth: stack.length,
    });
  }
  return ranges.sort((left, right) => left.start - right.start || right.end - left.end);
}

function removeTopLevelParentheticals(
  value: string,
  ranges: readonly ParentheticalRange[],
): string {
  let cursor = 0;
  let base = '';
  for (const range of ranges) {
    if (range.depth !== 0) {
      continue;
    }
    base += `${value.slice(cursor, range.start)} `;
    cursor = range.end;
  }
  return `${base}${value.slice(cursor)}`.replace(/\s+/g, ' ').trim();
}

/** Recording labels are not translations. Ignore only broadcast edits. */
export function recordingQualifier(title: string): string {
  const normalized = title.normalize('NFKC').toLowerCase()
    .replace(/\b(?:tv|anime|short|full|op|ed|opening|ending)\s*(?:size|version|ver|edit)\b|\b(?:saishuu|final)\s+(?:hanashi|episode)\s+ver(?:sion)?\b/g, '');
  const ranges = collectParentheticalRanges(normalized);
  const parts = ranges.filter((range) => range.depth === 0)
    .map(({ start, end }) => normalized.slice(start + 1, end - 1).trim());
  const base = removeTopLevelParentheticals(normalized, ranges);
  parts.push(...(base.match(/(?:\[|~|〜|\s[-–—]\s*)[^()[\]~〜]*(?=\]|~|〜|$)/gu) ?? []));
  return parts.filter((part) =>
    /(?:\b(?:ver(?:sion)?|mix|remix|cover|instrumental|acoustic|live|off vocal|edition|arrange(?:ment)?|solo)\b|^(?:feat|ft)\b|バージョン|版)/iu.test(part),
  ).join(' ').replace(/\bversion\b/g, 'ver').replace(/[^\p{L}\p{N}]/gu, '');
}

export function collectTitleMatchCandidates(title: string): string[] {
  const trimmed = title.trim();
  if (!trimmed) {
    return [];
  }

  const out = new Set<string>([trimmed]);
  const ranges = collectParentheticalRanges(trimmed);
  for (const range of ranges) {
    const inner = trimmed.slice(range.start + 1, range.end - 1).trim();
    if (inner) {
      out.add(inner);
    }
  }

  // Repeatedly remove complete trailing aliases while preserving earlier
  // qualifiers such as `(feat. Kana Adachi)`.
  let prefix = trimmed;
  while (true) {
    const trailingRanges = collectParentheticalRanges(prefix).filter(
      (range) => range.depth === 0 && !prefix.slice(range.end).trim(),
    );
    const trailingRange = trailingRanges[trailingRanges.length - 1];
    if (!trailingRange) {
      break;
    }
    prefix = prefix.slice(0, trailingRange.start).trim();
    if (prefix) {
      out.add(prefix);
    }
  }

  const base = removeTopLevelParentheticals(trimmed, ranges);
  if (base) {
    out.add(base);
  }

  return [...out];
}

export function recordingTitleCandidates(title: string): string[] {
  const qualifier = recordingQualifier(title);
  return collectTitleMatchCandidates(title).filter((candidate) => recordingQualifier(candidate) === qualifier);
}

export function titlesRoughlyMatchAny(
  left: readonly string[],
  right: readonly string[],
): boolean {
  for (const a of left) {
    for (const b of right) {
      if (titlesRoughlyMatch(a, b)) {
        return true;
      }
    }
  }
  return false;
}

/** Exact title match after romanization fold — used to skip artist for cross-source pairs. */
export function titlesMatchStrongly(a: string, b: string): boolean {
  return titleKey(a) === titleKey(b);
}

export function titlesMatchStronglyAny(
  hitTitles: readonly string[],
  malTitleVariants: readonly string[],
): boolean {
  for (const hitTitle of hitTitles) {
    for (const malTitle of malTitleVariants) {
      if (titlesMatchStrongly(hitTitle, malTitle)) {
        return true;
      }
    }
  }
  return false;
}

/** Avoid pairing unrelated songs that only share a short substring (e.g. `Zero` vs `Zero Centimeter`). */
function titlesCloseEnoughForArtistPairing(
  hitTitles: readonly string[],
  malTitleVariants: readonly string[],
): boolean {
  for (const hitTitle of hitTitles) {
    for (const malTitle of malTitleVariants) {
      if (titlesMatchStrongly(hitTitle, malTitle)) {
        return true;
      }
      const nh = titleKey(hitTitle);
      const nm = titleKey(malTitle);
      if (!nh || !nm) {
        continue;
      }
      const shorter = nh.length <= nm.length ? nh : nm;
      const longer = nh.length > nm.length ? nh : nm;
      if (longer.includes(shorter) && shorter.length >= longer.length * 0.6) {
        return true;
      }
    }
  }
  return false;
}

export function artistsRoughlyMatchAny(
  hitArtists: readonly AniplaylistArtist[],
  malArtist: string | null,
): boolean {
  if (!malArtist) {
    return true;
  }
  for (const artist of hitArtists) {
    for (const name of artist.names ?? []) {
      if (artistsRoughlyMatch(name, malArtist)) {
        return true;
      }
    }
  }
  return false;
}

/** Same recording across anime entries or OP/ED roles, with artist confirmation. */
export function themeRecordingMatchesAniplaylistHit(
  theme: Pick<MalThemeMatchInput, 'title' | 'artist'>,
  hit: Pick<AniplaylistHit, 'titles' | 'artists'>,
): boolean {
  if (!theme.artist) {
    return false;
  }
  return (
    titlesMatchStronglyAny(hit.titles, recordingTitleCandidates(theme.title)) &&
    artistsRoughlyMatchAny(hit.artists ?? [], theme.artist)
  );
}

export type MalThemeMatchInput = {
  type: string;
  title: string;
  artist: string | null;
};

/** Shared MAL ↔ AniPlaylist hit match used by merge and cluster selection. */
export function malThemeMatchesAniplaylistHit(
  mal: MalThemeMatchInput,
  hit: Pick<AniplaylistHit, 'song_type' | 'song_key' | 'titles' | 'artists'>,
): boolean {
  const aniType = normalizeAniplaylistThemeType(hit.song_type, hit.song_key);
  if (!aniType || mal.type !== aniType) {
    return false;
  }

  const malTitleVariants = recordingTitleCandidates(mal.title);
  const compatible = hit.titles.filter((title) => recordingQualifier(title) === recordingQualifier(mal.title));
  const titleOk = compatible.some((hitTitle) =>
    malTitleVariants.some((malTitle) => titlesRoughlyMatch(hitTitle, malTitle)),
  );
  if (!titleOk) {
    return false;
  }

  // Same type + same song title (after romanization fold) is enough for MAL↔AniPlaylist.
  // Artist strings vary too much across sources (Oohara/Ohara, romaji vs 大原ゆい子).
  if (titlesMatchStronglyAny(hit.titles, malTitleVariants)) {
    return true;
  }

  if (!titlesCloseEnoughForArtistPairing(compatible, malTitleVariants)) {
    return false;
  }

  return artistsRoughlyMatchAny(hit.artists ?? [], mal.artist);
}
