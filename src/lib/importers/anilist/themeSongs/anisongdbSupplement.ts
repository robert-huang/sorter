import type { AnisongdbSearchHit } from './anisongdbApi';
import { isEpisodeOneEnding, parseAnisongdbSongType, previewUrlsForHit } from './anisongdbMatch';
import { recordingTitleCandidates, samePerformerCredits } from './themeSongMatching';
import { buildSpotifySearchUrl } from './spotifyLinks';
import { sameRecording, sortThemeSongRows } from './mergeThemeSongs';
import { themeSongRowKey } from './themeSongRowKey';
import type { MediaThemeSongRow } from './types';

export function anisongdbRows(mediaId: number, hits: AnisongdbSearchHit[]): MediaThemeSongRow[] {
  const rows = new Map<string, MediaThemeSongRow>();
  for (const hit of hits) {
    if (hit.linked_ids?.anilist !== mediaId || hit.isDub || hit.isRebroadcast ||
        !Number.isSafeInteger(hit.annSongId) || hit.annSongId <= 0) continue;
    const role = parseAnisongdbSongType(hit.songType);
    const title = hit.songName?.trim();
    if (!role || !title) continue;
    const key = `${role.type}:${hit.annSongId}`;
    const previous = rows.get(key);
    const artist = hit.songArtist?.trim() || null;
    const artistGroups = (hit.artists ?? [])
      .map(({ names }, index) => [...new Set([
        ...names.map((name) => name.trim()).filter(Boolean),
        ...(previous?.aniArtistGroups?.[index] ?? []),
      ])])
      .filter((group) => group.length);
    if (!artistGroups.length && previous?.aniArtistGroups) artistGroups.push(...previous.aniArtistGroups);
    const titles = [...new Set([title, ...(hit.songAltName ?? []), ...(previous?.aniTitles ?? [])])];
    const preview = previous?.anisongdb?.preview ?? previewUrlsForHit(hit);
    const isGroup = hit.artists?.length === 1 && hit.artists[0].type === 'group';
    rows.set(key, {
      type: role.type,
      sortOrder: role.sortOrder ?? previous?.sortOrder ?? rows.size,
      displayTitle: title,
      displayArtist: artist,
      anisongdb: { annSongId: hit.annSongId, titles, artist, artistGroups, isGroup, preview },
      aniTitles: titles,
      aniArtistGroups: artistGroups,
      aniArtists: artistGroups.flat(),
      spotifyUrl: buildSpotifySearchUrl(title, artist),
      spotifyTrackIds: [],
      spotifyIsrc: null,
      hasResolvableTrackId: false,
    });
  }
  return [...rows.values()];
}

export function supplementThemeSongs(
  primary: MediaThemeSongRow[],
  supplements: MediaThemeSongRow[],
): MediaThemeSongRow[] {
  const rows = [...primary];
  for (const incoming of supplements) {
    const matches = rows.filter((row) => row.type === incoming.type &&
      (themeSongRowKey(row) === themeSongRowKey(incoming) || sameRecording(row, incoming)));
    if (!matches.length) {
      rows.push(incoming);
    } else if (matches.length === 1 && incoming.anisongdb) {
      const row = matches[0];
      rows[rows.indexOf(row)] = { ...row, anisongdb: incoming.anisongdb };
    }
  }
  // A reused OP can supply a preview, but never change the ED's role or number.
  return sortThemeSongRows(rows.map((row) => {
    if (row.anisongdb || !isEpisodeOneEnding(row) || !row.displayArtist) return row;
    const titles = recordingTitleCandidates(row.displayTitle).map((title) => title.normalize('NFKC').toLowerCase());
    const openings = supplements.filter((op) => op.type === 'Opening' && op.anisongdb?.preview &&
      titles.includes(op.displayTitle.normalize('NFKC').toLowerCase()) &&
      op.displayArtist && samePerformerCredits(op.displayArtist, row.displayArtist!));
    return openings.length === 1 ? { ...row, anisongdb: openings[0].anisongdb } : row;
  }));
}
