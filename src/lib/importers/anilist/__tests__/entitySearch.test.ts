import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeAnilistImportContext } from '../context';
import { parseEntitySearch, type SearchHit } from '../entitySearch';
import { runEntitySearch } from '../runners';
import { makeTestAnilistImportContext, openTestAnilistDb, seedMediaRow } from './testAnilistDb';

vi.mock('../context', async original => ({
  ...await original<typeof import('../context')>(),
  makeAnilistImportContext: vi.fn(),
}));

let db: Awaited<ReturnType<typeof openTestAnilistDb>>;
const executeQuery = vi.fn();
beforeEach(async () => {
  db = await openTestAnilistDb();
  vi.mocked(makeAnilistImportContext).mockReturnValue(makeTestAnilistImportContext(db, { executeQuery }));
});
afterEach(() => {
  db.close();
  vi.resetAllMocks();
  localStorage.clear();
});

it('distinguishes numeric titles, IDs and links', () => {
  expect(parseEntitySearch('ANIME', '"86"').value).toBe('86');
  expect(parseEntitySearch('ANIME', '86').value).toBe(86);
  expect(parseEntitySearch('ANIME', 'anilist.co/staff/96870/Name')).toEqual({ type: 'STAFF', value: 96870 });
  expect(() => parseEntitySearch('STAFF', 'https://anilist.co/user/robert')).toThrow();
});

it.each([
  ['ANIME', { type: 'ANIME', title: { romaji: 'Alpha' }, synonyms: ['Alias'] }, 'Alias', 'anilist:7'],
  ['MANGA', { type: 'MANGA', title: { english: 'Beta' } }, 'beta', 'anilist:7'],
  ['STAFF', { name: { full: 'Cora', native: 'コーラ' } }, 'コーラ', 'anilist-staff:7'],
  ['CHARACTERS', { name: { full: 'Dave', alternative: ['Nickname'] } }, 'nick', 'anilist-character:7'],
  ['STUDIOS', { name: 'Echo Animation' }, 'echo', 'anilist-studios:7'],
] as const)('caches %s results with the same identity as list imports', async (type, node, alias, id) => {
  const signal = new AbortController().signal;
  executeQuery.mockResolvedValue({ Page: { results: [{ id: 7, ...node }] } });
  let rows: SearchHit[] = [];
  const show = (hits: SearchHit[]) => { rows = hits; };
  await runEntitySearch(type, '7', false, signal, show);
  expect(rows[0]?.item.id).toBe(id);
  const first = rows[0]!.item;
  await runEntitySearch(type, '7', false, signal, show);
  expect(executeQuery).toHaveBeenCalledTimes(1);
  expect(rows[0]?.item).toEqual(first);
  executeQuery.mockResolvedValue({ Page: { results: [] } });
  await runEntitySearch(type, alias, false, signal, show);
  expect(rows[0]?.item).toEqual(first);
});

it('uses local results until explicitly asked, then merges by ID with fresh data first', async () => {
  for (let id = 1; id <= 5; id++) seedMediaRow(db, id, 'ANIME', `Title ${id}`);
  seedMediaRow(db, 8, 'MANGA', 'Title 8');
  const signal = new AbortController().signal;
  const show = vi.fn();
  await runEntitySearch('ANIME', 'title', false, signal, show);
  expect(executeQuery).not.toHaveBeenCalled();
  executeQuery.mockResolvedValue({ Page: { results: [
    { id: 3, type: 'ANIME', title: { english: 'Title updated' } },
    { id: 6, type: 'ANIME', title: { english: 'Title 6' } },
  ] } });
  await runEntitySearch('ANIME', 'title', true, signal, show);
  const hits = show.mock.lastCall![0] as SearchHit[];
  expect(hits.map(hit => hit.item.label)).toEqual([
    'Title updated', 'Title 6', 'Title 1', 'Title 2', 'Title 4', 'Title 5',
  ]);
});

it('does not publish or cache a late response after the query changed', async () => {
  const controller = new AbortController();
  const show = vi.fn();
  executeQuery.mockImplementation(async () => {
    controller.abort();
    return { Page: { results: [{ id: 7, name: 'Stale' }] } };
  });
  await runEntitySearch('STUDIOS', 'stale', false, controller.signal, show);
  expect(show.mock.calls).toEqual([[[]]]);
  expect(db.selectObjects('SELECT * FROM studio')).toEqual([]);
});
