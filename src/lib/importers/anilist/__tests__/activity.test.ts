import { describe, expect, it, vi } from 'vitest';
import { getTestSqlite, openMemoryDb } from '../../../db/__tests__/testSqlite';
import { migrate, migrateTo } from '../../../db/migration-runner';
import { openDbFromBytes, serializeDb } from '../../../db/dbBytes';
import { pullMerge } from '../../../db/merge';
import { ANILIST_SOURCE_ID, anilistSourceDescriptor, ensureAnilistSourceRegistered } from '../anilistSource';
import { checkpoint, liveObservation, scanActivity } from '../activityApi';
import { ACTIVITY_QUERY } from '../activityQuery';
import {
  emptyArchive,
  loadArchive,
  parseArchive,
  saveArchive,
  type Observation,
} from '../activityHistory';
import { makeTestAnilistImportContext, openTestAnilistDb } from './testAnilistDb';
import { clock, reconcile, scoreAt, sum } from '../../../../tools/activity/count';
import { baselinePoints, defaults, periods, quick } from '../../../../tools/activity/periods';

const now = 1700000000;
const opts = { zone: 'America/Toronto', inferred: true, recovered: true };
function event(id: number, progress: string | null, status = 'read chapter'): Observation {
  return {
    id,
    origin: 'live',
    source: 'AniList',
    observed: now,
    time: now - 100 + id,
    media: { id: 12, type: 'MANGA', title: 'Title', length: 14 },
    progress,
    status,
  };
}
function archive(...events: Observation[]) {
  return { ...emptyArchive(1, 'test'), events };
}
const page = (activities: unknown[], hasNextPage = false) => ({
  Page: { pageInfo: { currentPage: 1, hasNextPage }, activities },
});
const empty = { MediaListCollection: { lists: [], hasNextChunk: false } };
const signal = new AbortController().signal;
describe('activity archive', () => {
  it('keeps 60% tags and excludes lower ranks even when cached locally', async () => {
    const row = liveObservation({
      id: 1, userId: 1, createdAt: now, status: 'completed', progress: null,
      media: { id: 12, type: 'MANGA', title: { romaji: 'Title' },
        tags: [{ name: 'Crafts', rank: 60 }, { name: 'Work', rank: 59 }] },
    }, now);
    const imported = parseArchive(JSON.stringify(archive(row)), 1).events[0]?.media;
    expect(imported?.tags).toEqual(['Crafts']);
    expect(imported).not.toHaveProperty('additionalTags');
    const db = await openTestAnilistDb();
    try {
      const ctx = makeTestAnilistImportContext(db);
      await saveArchive(ctx, archive(row));
      db.exec(`INSERT INTO media(id,type,fetched_at,updated_at) VALUES(12,'MANGA',1,1);
        INSERT INTO tag(name,fetched_at) VALUES('Crafts',1),('Work',1);
        INSERT INTO media_tag(media_id,tag_name,rank) VALUES(12,'Crafts',60),(12,'Work',59)`);
      expect((await loadArchive(ctx, 1, 'test')).events[0]?.media).toEqual(imported);
    } finally {
      db.close();
    }
  });
  it('requests and preserves the unweighted mean in new activity archives', () => {
    expect(ACTIVITY_QUERY).toContain('meanScore');
    expect(ACTIVITY_QUERY).not.toContain('averageScore');
    const row = liveObservation({
      id: 1, userId: 1, createdAt: now, status: 'completed', progress: null,
      media: { id: 12, type: 'MANGA', title: { romaji: 'Title' }, meanScore: 68 },
    }, now);
    expect(parseArchive(JSON.stringify(archive(row)), 1).events[0]?.media?.meanScore).toBe(68);
  });
  it('resolves legacy titles from local means without substituting weighted scores', async () => {
    const db = await openTestAnilistDb();
    try {
      const ctx = makeTestAnilistImportContext(db);
      const old = event(1, '1');
      old.media!.average = 61;
      const missing = event(2, '1');
      missing.media = { ...old.media!, id: 13 };
      await saveArchive(ctx, archive(old, missing));
      db.exec(`INSERT INTO media(id,type,mean_score,fetched_at,updated_at) VALUES(12,'MANGA',68,1,1)`);
      const rows = reconcile(await loadArchive(ctx, 1, 'test'), opts);
      expect(rows.find(r => r.id === 1)?.media?.meanScore).toBe(68);
      expect(rows.find(r => r.id === 2)?.media).toMatchObject({ average: 61 });
      expect(rows.find(r => r.id === 2)?.media?.meanScore).toBeUndefined();
    } finally {
      db.close();
    }
  });
  it('only counts explicit main animation credits, including co-productions', () => {
    const row = liveObservation({
      id: 1, userId: 1, createdAt: now, status: 'completed', progress: null,
      media: { id: 123, type: 'ANIME', title: { romaji: 'Example' }, studios: { edges: [
        { isMain: false, node: { name: 'Producer' } },
        { isMain: true, node: { name: 'Lead' } },
        { isMain: true, node: { name: 'Partner' } },
        { isMain: null, node: { name: 'Unknown role' } },
      ] } },
    }, now);
    expect(row.media?.mainStudios).toEqual(['Lead', 'Partner']);
  });
  it.each(['observed_at', 'updated_at'])('upgrades populated v15 with %s and preserves resume data', async (column) => {
    const db = await openMemoryDb();
    try {
      migrateTo(db, anilistSourceDescriptor, 15);
      const ctx = makeTestAnilistImportContext(db);
      const original = event(1, '1 - 3');
      await saveArchive(ctx, archive(original));
      db.exec(`INSERT INTO activity_checkpoint VALUES (1, '{"page":2}')`);
      if (column === 'observed_at') {
        db.exec('ALTER TABLE activity_history RENAME COLUMN updated_at TO observed_at');
        await expect(saveArchive(ctx, archive(event(2, '4')))).rejects.toThrow(/updated_at/);
      }
      migrate(db, anilistSourceDescriptor);
      expect(await checkpoint(ctx, 1)).toEqual({ page: 2 });
      expect((await loadArchive(ctx, 1, 'test')).events).toEqual([original]);
      const newer = { ...original, observed: now + 1 };
      await saveArchive(ctx, archive(newer, event(2, '4')));
      await saveArchive(ctx, archive(original));
      expect((await loadArchive(ctx, 1, 'test')).events).toEqual([newer, event(2, '4')]);
    } finally {
      db.close();
    }
  });

  it('keeps both populated devices, original evidence and corrections across repeated merges', async () => {
    ensureAnilistSourceRegistered();
    const sqlite = await getTestSqlite();
    const db = await openTestAnilistDb(),
      remote = await openTestAnilistDb();
    const ctx = makeTestAnilistImportContext(db);
    const a = archive(event(1, '1'), event(1, '1 - 3'));
    a.corrections.push({ id: 1, observed: now, excluded: true });
    const raw = JSON.stringify(a);
    expect(() => parseArchive(raw, 2)).toThrow();
    expect(() => parseArchive(raw.replace('"version":1', '"version":9'), 1)).toThrow();
    await saveArchive(ctx, parseArchive(raw, 1));
    await saveArchive(ctx, parseArchive(raw, 1));
    expect((await loadArchive(ctx, 1, 'test')).events).toHaveLength(2);
    const other = archive(event(2, '4'));
    other.corrections.push({ id: 1, observed: now + 1, excluded: false });
    await saveArchive(makeTestAnilistImportContext(remote), other);
    const bytes = serializeDb(sqlite, remote);
    let merged = serializeDb(sqlite, db);
    db.close();
    remote.close();
    for (let i = 0; i < 2; i++) merged = pullMerge(sqlite, merged, ANILIST_SOURCE_ID, bytes);
    const read = openDbFromBytes(sqlite, merged);
    const result = await loadArchive(makeTestAnilistImportContext(read), 1, 'test');
    expect(result.events).toHaveLength(3);
    expect(result.corrections).toEqual(other.corrections);
    read.close();
  });
  it('resumes timestamp ties, rejects incomplete pages, and only advances coverage after success', async () => {
    const db = await openTestAnilistDb();
    const events = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      userId: 1,
      createdAt: now - 10,
      media: null,
      status: 'completed',
    }));
    const executeQuery = vi
      .fn()
      .mockResolvedValueOnce(page(events, true))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        Page: {
          pageInfo: { currentPage: 2, hasNextPage: false },
          activities: [events[0], { ...events[0], id: 51 }],
        },
      })
      .mockResolvedValue(empty);
    const ctx = makeTestAnilistImportContext(db, { executeQuery });
    await expect(scanActivity(ctx, archive(), 'full', signal, vi.fn())).rejects.toThrow('Incomplete');
    expect((await checkpoint(ctx, 1))?.page).toBe(2);
    expect((await loadArchive(ctx, 1, 'test')).scans).toHaveLength(0);
    await scanActivity(ctx, archive(), 'resume', signal, vi.fn());
    const result = await loadArchive(ctx, 1, 'test');
    expect(result.scans[0]?.ids).toHaveLength(51);
    expect(result.events).toHaveLength(51);
    expect(await checkpoint(ctx, 1)).toBeUndefined();
    db.close();
  });
  it('uses imported high water minus seven days, never marks older events unavailable', async () => {
    const db = await openTestAnilistDb();
    const executeQuery = vi.fn().mockResolvedValueOnce(page([])).mockResolvedValue(empty);
    const ctx = makeTestAnilistImportContext(db, { executeQuery });
    const a = archive({ ...event(1, '1'), time: now - 900000, observed: now - 100 }, event(2, '2'));
    a.scans.push({ after: 0, before: now - 100, observed: now - 100, ids: [1] });
    await saveArchive(ctx, a);
    await scanActivity(ctx, await loadArchive(ctx, 1, 'test'), 'refresh', signal, vi.fn());
    expect(executeQuery.mock.calls[0]![1].after).toBe(now - 100 - 604801);
    const result = await loadArchive(ctx, 1, 'test');
    expect(reconcile(result, opts).map((r) => r.unavailable)).toEqual([false, true]);
    expect(result.events).toHaveLength(2);
    db.close();
  });
});
describe('progress', () => {
  it('credits a merged prefix once across midnight with an independent completion', () => {
    const a = archive(
      { ...event(1, '1 - 3'), origin: 'archive', time: 1653619382 },
      { ...event(2, '1 - 13'), time: 1653626679 },
      { ...event(3, null, 'completed'), time: 1653626680 },
    );
    for (const recovered of [true, false]) {
      const rows = reconcile(a, { ...opts, recovered });
      expect(rows.map((r) => r.units)).toEqual(recovered ? [3, 10, 0] : [0, 13, 0]);
      expect(rows.map((r) => r.day)).toEqual(['2022-05-26', '2022-05-27', '2022-05-27']);
      expect(sum(rows, 'List events')).toBe(2);
    }
  });
  it('credits single units, overlaps, completion tails and repeat runs independently', () => {
    const a = archive(
      event(1, '4'),
      event(2, '4 - 6'),
      event(6, null, 'completed'),
      event(7, '1 - 2', 'reread chapter'),
      event(8, null, 'paused reading'),
    );
    expect(reconcile(a, opts).map((r) => r.units)).toEqual([1, 2, 8, 2, 0]);
    expect(reconcile(a, { ...opts, inferred: false }).map((r) => r.units)).toEqual([1, 2, 0, 2, 0]);
  });
  it('replaces only the refreshed medium in a legacy combined list', () => {
    const a = archive(event(1, '1'), event(2, '1'));
    a.events[1]!.media = { id: 13, type: 'ANIME', title: 'Example' };
    a.scores.push(
      { observed: now, source: 'AniList', scores: { 12: 88, 13: 70 } },
      { observed: now + 1, source: 'AniList:ANIME', scores: {} },
    );
    const current = scoreAt(a, '2099-12-31', 'UTC', false);
    expect(current.get(12)?.score).toBe(88);
    expect(current.has(13)).toBe(false);
    expect(scoreAt(a, '2099-12-31', 'UTC', true).get(13)?.score).toBe(70);
  });
  it('uses current scores only for missing history, preserving explicit zeros and historical-only scores', () => {
    const a = archive();
    a.scores.push(
      { observed: now - 86400, source: 'archive', scores: { 1: 70, 2: 0, 3: 88 } },
      { observed: now, source: 'archive', scores: { 4: 50, 5: 80 } },
      { observed: now + 1, source: 'AniList:ANIME', scores: { 1: 90, 2: 85, 4: 77 } },
      { observed: now + 2, source: 'AniList:MANGA', scores: { 6: 92, 7: 0 } },
    );
    const scores = scoreAt(a, '2023-11-13', 'UTC', true);
    expect([...scores].map(([id, s]) => [id, s.score])).toEqual([[1, 70], [2, 0], [3, 88], [4, 77], [6, 92]]);
    expect(scores.get(4)?.date).toBe('2023-11-14');
  });
  it('does not infer bulk completions or date mismatches', () => {
    const a = archive(...Array.from({ length: 5 }, (_, i) => event(i + 1, null, 'completed')));
    expect(sum(reconcile(a, opts), 'Chapters')).toBe(0);
    a.events = a.events.slice(0, 1);
    a.scores.push({
      observed: now,
      source: 'AniList',
      scores: { 12: 88 },
      completed: { 12: '2019-05-01' },
    });
    expect(sum(reconcile(a, opts), 'Chapters')).toBe(0);
    expect(scoreAt(a, '2022-12-31', 'UTC', true).get(12)?.score).toBe(88);
    expect(scoreAt(a, '2022-12-31', 'UTC', false).get(12)?.score).toBe(88);
  });
});
describe('calendar periods', () => {
  it('clips weeks and defaults to three full periods and latest partial, without filling leap gaps', () => {
    const range = { start: '2023-01-01', end: '2024-12-31' };
    const weeks = periods([], range, 'Day', 'Week', 1, () => true);
    expect(weeks[0]?.buckets.map((b) => b.x)).toEqual([6]);
    expect(defaults(weeks)).toHaveLength(4);
    const years = periods([], range, 'Day', 'Year', 1, (d) => d !== '2024-03-03');
    expect(years[0]?.buckets[59]?.x).toBe(60);
    expect(years[1]?.buckets[59]?.start).toBe('2024-02-29');
    expect(years[1]?.buckets[62]?.known).toBe(false);
    const rows = reconcile(archive(event(1, '1 - 4')), opts);
    const sample = periods(rows, range, 'Month', 'Year', 1, (d) => d < '2024-11-01');
    expect(baselinePoints(sample, 'Chapters', false, 'Median').get(10)).toBe(4);
    expect(baselinePoints(sample, 'Chapters', false, 'Mean').get(10)).toBe(4);
    expect(periods([], range, 'Week', 'Year', 1, () => true)[0]?.buckets[0]?.end).toBe('2023-01-01');
  });
  it('uses all complete periods for the baseline, including zeroes but not partial weeks', () => {
    const rows = reconcile(archive(event(1, '1 - 9')), opts);
    const weeks = periods(rows, { start: '2023-11-06', end: '2023-11-28' }, 'Day', 'Week', 1, () => true);
    expect(baselinePoints(weeks, 'Chapters', false, 'Off').size).toBe(0);
    expect(baselinePoints(weeks.slice(2), 'Chapters', false, 'Mean').size).toBe(0);
    expect(baselinePoints(weeks.slice(0, 2), 'Chapters', false, 'Mean').get(1)).toBe(4.5);
    expect(baselinePoints(weeks, 'Chapters', false, 'Mean').get(1)).toBe(3);
    expect(baselinePoints(weeks, 'Chapters', false, 'Median').get(1)).toBe(0);
    expect(baselinePoints(weeks, 'Chapters', true, 'Mean').get(6)).toBe(3);
  });
  it('handles DST and independent quick ranges', () => {
    expect(clock(opts.zone)(Date.parse('2024-03-10T07:00:00Z') / 1000)).toContain('03:00');
    expect(quick('Last season', '2024-01-05', 1, '')).toEqual({
      start: '2023-10-01',
      end: '2023-12-31',
    });
    expect(quick('This month', '2024-02-29', 1, '')).toEqual({ start: '2024-02-01', end: '2024-02-29' });
  });
});
