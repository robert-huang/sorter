import type { AnilistImportContext } from './context';
import { RESOLVE_USER_QUERY } from './queries';
import { ACTIVITY_QUERY } from './activityQuery';
import {
  emptyArchive,
  listSnapshot,
  recordScore,
  saveArchive,
  type Archive,
  type Medium,
  type Observation,
  type ScoreSnapshot,
} from './activityHistory';

interface RawEvent {
  id: number;
  userId: number;
  createdAt: number;
  status: string;
  progress: string | null;
  media: null | {
    id: number;
    type: Medium;
    title: { romaji: string; english?: string; native?: string };
    format?: string;
    episodes?: number;
    chapters?: number;
    duration?: number;
    coverImage?: { medium?: string };
    meanScore?: number | null;
    genres?: string[];
    tags?: { name: string; rank: number }[];
    studios?: { edges: { isMain: boolean | null; node: { name: string } }[] };
  };
}
export function liveObservation(e: RawEvent, observed: number): Observation {
  const m = e.media;
  return {
    id: e.id,
    time: e.createdAt,
    observed,
    origin: 'live',
    source: 'AniList',
    status: e.status,
    progress: e.progress ?? null,
    media: m && {
      id: m.id,
      type: m.type,
      title: m.title.romaji || m.title.english || m.title.native || `#${m.id}`,
      format: m.format || undefined,
      length: (m.type === 'ANIME' ? m.episodes : m.chapters) || undefined,
      minutes: m.duration || undefined,
      cover: m.coverImage?.medium || undefined,
      meanScore: m.meanScore || undefined,
      genres: m.genres ?? [],
      tags: m.tags?.filter((t) => t.rank >= 60).map((t) => t.name),
      // AniList ignores studios(isMain:true) when nested under ListActivity.
      mainStudios: m.studios?.edges
        ? [...new Set(m.studios.edges.filter(s => s.isMain === true).map(s => s.node.name))]
        : undefined,
    },
  };
}

export async function resolveActivityUser(ctx: AnilistImportContext, username: string) {
  const r = await ctx.executeQuery<{ User: { id: number; name: string } }>(RESOLVE_USER_QUERY, {
    username: username.trim(),
  });
  if (!r?.User?.id) throw Error('Could not resolve AniList user.');
  return r.User;
}

const LIST = `query ActivityList($userId:Int!, $type:MediaType!, $chunk:Int!) {
  MediaListCollection(userId:$userId,type:$type,chunk:$chunk,perChunk:500) {
    hasNextChunk lists { entries { mediaId score(format:POINT_100) completedAt { year month day } } }
  }
}`;
type Entry = {
  mediaId: number;
  score: number;
  completedAt?: { year: number; month: number; day: number };
};
type Collection = { MediaListCollection: { hasNextChunk: boolean; lists: { entries: Entry[] }[] } };
async function currentScores(ctx: AnilistImportContext, userId: number, signal: AbortSignal) {
  const result: ScoreSnapshot[] = [];
  for (const type of ['ANIME', 'MANGA'] as const) {
    const snapshot = listSnapshot(type, ctx.now());
    for (let chunk = 1; ; chunk++) {
      signal.throwIfAborted();
      const data = await ctx.executeQuery<Collection>(LIST, { userId, type, chunk });
      const collection = data?.MediaListCollection;
      if (!collection?.lists || typeof collection.hasNextChunk !== 'boolean')
        throw Error('Incomplete score snapshot.');
      for (const list of collection.lists)
        for (const e of list.entries) recordScore(snapshot, e.mediaId, e.score, e.completedAt);
      if (!collection.hasNextChunk) break;
    }
    result.push(snapshot);
  }
  return result;
}

interface Cursor {
  before: number;
  after: number;
  upper: number;
  page: number;
  ids: number[];
  pages: number;
}
export async function checkpoint(
  ctx: AnilistImportContext,
  account: number,
): Promise<Cursor | undefined> {
  const [row] = await ctx.db.exec('SELECT cursor FROM activity_checkpoint WHERE account=?', [account]);
  return row ? JSON.parse(String(row.cursor)) : undefined;
}

type Page = {
  Page: { pageInfo: { hasNextPage: boolean; currentPage: number }; activities: RawEvent[] };
};
export async function scanActivity(
  ctx: AnilistImportContext,
  archive: Archive,
  mode: 'full' | 'refresh' | 'resume',
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  const { account, name } = archive;
  const before = Math.floor(ctx.now() / 1000);
  // Only a contiguous, account-wide scan can move the high-water mark.
  let last = 0;
  for (const s of [...archive.scans].sort((a, b) => a.after - b.after)) {
    if (!s.mediaId && s.after <= last) last = Math.max(last, s.before);
  }
  const cursor: Cursor =
    mode === 'resume'
      ? (await checkpoint(ctx, account))!
      : {
          before,
          upper: before,
          after: mode === 'full' ? 0 : Math.max(0, Math.min(last, before) - 7 * 86400 - 1),
          ids: [],
          page: 1,
          pages: 0,
        };
  if (!cursor) throw Error('No interrupted scan for this account.');
  const seen = new Set(cursor.ids);
  async function persist() {
    cursor.ids = [...seen];
    await ctx.db.exec('INSERT OR REPLACE INTO activity_checkpoint(account,cursor) VALUES(?,?)', [
      account,
      JSON.stringify(cursor),
    ]);
  }
  await persist();
  while (cursor.page) {
    signal.throwIfAborted();
    progress(`Page ${cursor.pages + 1} · ${seen.size.toLocaleString()} activities`);
    const response = await ctx.executeQuery<Page>(ACTIVITY_QUERY, {
      userId: account,
      page: cursor.page,
      before: cursor.upper,
      after: cursor.after,
    });
    signal.throwIfAborted();
    const page = response?.Page;
    if (
      !page ||
      page.pageInfo?.currentPage !== cursor.page ||
      typeof page.pageInfo.hasNextPage !== 'boolean' ||
      !Array.isArray(page.activities) ||
      (page.pageInfo.hasNextPage && page.activities.length !== 50) ||
      page.activities.some(
        (e) =>
          !e?.id ||
          e.userId !== account ||
          !e.status ||
          !(e.createdAt > cursor.after && e.createdAt < cursor.upper),
      )
    ) {
      throw Error('Incomplete activity page. Resume to retry it.');
    }
    const rows = emptyArchive(account, name);
    const observed = Math.floor(ctx.now() / 1000);
    for (const event of page.activities) {
      if (!seen.has(event.id)) rows.events.push(liveObservation(event, observed));
      seen.add(event.id);
    }
    // Re-read the oldest second to avoid skipping ties. Only use offsets
    // when the entire page shares a timestamp, under a fixed upper bound.
    if (page.pageInfo.hasNextPage) {
      if (!rows.events.length) throw Error('Pagination stalled. Resume to retry this page.');
      const upper = Math.min(...page.activities.map((e) => e.createdAt)) + 1;
      cursor.page =
        upper === cursor.upper
          ? cursor.page + 1
          : page.activities.every((e) => e.createdAt === upper - 1)
            ? 2
            : 1;
      cursor.upper = upper;
    } else cursor.page = 0;
    await saveArchive(ctx, rows);
    cursor.pages++;
    await persist();
  }
  const finished = emptyArchive(account, name);
  progress('Reading current scores…');
  const scores = await currentScores(ctx, account, signal);
  signal.throwIfAborted();
  finished.scans.push({
    observed: Math.floor(ctx.now() / 1000),
    before: cursor.before,
    after: cursor.after,
    ids: [...seen],
  });
  await saveArchive(ctx, finished, true, undefined, scores);
}
