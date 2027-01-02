import type { Item } from '../../types';
import { favouriteAsItemToItem, mediaRowToItem, personRowToItem } from './anilistItemMaterialization';
import type { AnilistImportContext } from './context';
import { persistFavouriteEntitiesCheckpoint } from './favourites';
import { persistMediaGraphCheckpoint } from './importer';
import { mapCharacterRow, mapMediaRow, mapStaffRow } from './mappers';
import { parseAnilistEntityUrl } from './parseAnilistEntityUrl';
import { buildEntitySearchQuery } from './queries';
import { rowToCharacterRow, rowToMediaRow, rowToStaffRow } from './readQueries';
import type {
  AnilistCharacterGql, AnilistFavouriteStudioNode, AnilistFavouriteType, AnilistMediaGql,
  AnilistStaffGql, CharacterRow, MediaRow, StaffRow,
} from './types';

export type SearchHit = { item: Item; detail: string };
type Search = { type: AnilistFavouriteType; value: string | number };

export function parseEntitySearch(type: AnilistFavouriteType, input: string): Search {
  const text = input.trim();
  const url = parseAnilistEntityUrl(text);
  const id = url?.externalId ?? (/^#?\d+$/.test(text) ? Number(text.replace(/^#/, '')) : null);
  if (id !== null) {
    if (id < 1 || id > 2147483647) throw new Error('Enter a valid AniList ID.');
    return { type: url?.kind ?? type, value: id };
  }
  if (/^(https?:\/\/|(?:www\.)?anilist\.co\/)/i.test(text)) {
    throw new Error('Paste an AniList anime, manga, character, staff or studio URL.');
  }
  // Quoting a numeric title (e.g. "86") distinguishes it from a media ID.
  return { type, value: text.replace(/^"(.+)"$/, '$1') };
}

function mediaHit(row: MediaRow): SearchHit {
  return {
    item: mediaRowToItem(row, false),
    detail: [row.format ?? row.type, row.start_year ?? row.season_year, `#${row.id}`].filter(Boolean).join(' · '),
  };
}

function personHit(row: CharacterRow | StaffRow): SearchHit {
  const kind = 'language_v2' in row ? row.language_v2 || 'Staff' : 'Character';
  return { item: personRowToItem(row), detail: [kind, row.name_native, `#${row.id}`].filter(Boolean).join(' · ') };
}

function studioHit({ id, name }: AnilistFavouriteStudioNode): SearchHit {
  return {
    item: favouriteAsItemToItem({
      externalId: id, label: name, imageUrl: null, searchTokens: [name],
      anilistLabelSource: { kind: 'studio', label: name },
    }, 'STUDIOS', false),
    detail: `Studio · #${id}`,
  };
}

const mediaColumns = ['title_romaji', 'title_english', 'title_native', 'synonyms_json'];
const sources = {
  ANIME: { table: 'media', columns: mediaColumns },
  MANGA: { table: 'media', columns: mediaColumns },
  CHARACTERS: { table: 'character', columns: ['name_full', 'name_native', 'name_alternatives_json'] },
  STAFF: { table: 'staff', columns: ['name_full', 'name_native'] },
  STUDIOS: { table: 'studio', columns: ['name'] },
};

export async function searchCachedEntities(ctx: AnilistImportContext, { type, value }: Search) {
  const { table, columns } = sources[type];
  const byId = typeof value === 'number';
  const where = byId ? 'id = ?' : columns.map(c => `instr(lower(${c}), lower(?)) > 0`).join(' OR ');
  const params: (string | number)[] = byId ? [value] : columns.map(() => value);
  if (table === 'media') params.push(type);
  const rows = await ctx.db.exec(
    `SELECT * FROM ${table} WHERE (${where}) ${table === 'media' ? 'AND type = ?' : ''}
     ORDER BY ${table === 'studio' ? 'name COLLATE NOCASE' : 'favourites DESC'}, id LIMIT 15`,
    params,
  );
  return rows.map(row => {
    if (type === 'STUDIOS') return studioHit({ id: Number(row.id), name: String(row.name) });
    if (type === 'CHARACTERS') return personHit(rowToCharacterRow(row));
    if (type === 'STAFF') return personHit(rowToStaffRow(row));
    return mediaHit(rowToMediaRow(row));
  });
}

export async function searchRemoteEntities(ctx: AnilistImportContext, { type, value }: Search) {
  async function fetchNodes<T>() {
    const response = await ctx.executeQuery<{ Page: { results: (T | null)[] } }>(
      buildEntitySearchQuery(type, typeof value === 'number'), { value },
    );
    return (response?.Page?.results ?? []).filter((node): node is T => node != null);
  }
  const now = ctx.now();
  let hits: SearchHit[];
  let persist: () => Promise<void>;
  if (type === 'ANIME' || type === 'MANGA') {
    const media = (await fetchNodes<AnilistMediaGql>()).filter(m => m.type === type);
    hits = media.map(m => mediaHit(mapMediaRow(m, now)));
    persist = () => persistMediaGraphCheckpoint(ctx, media);
  } else {
    const nodes = await fetchNodes<AnilistCharacterGql | AnilistStaffGql | AnilistFavouriteStudioNode>();
    hits = nodes.map(node => {
      if (type === 'STUDIOS') return studioHit(node as AnilistFavouriteStudioNode);
      return personHit(type === 'CHARACTERS'
        ? mapCharacterRow(node as AnilistCharacterGql, now)
        : mapStaffRow(node as AnilistStaffGql, now));
    });
    persist = () => persistFavouriteEntitiesCheckpoint(ctx, type, nodes.map(node => ({ node })));
  }
  return { hits, persist };
}
