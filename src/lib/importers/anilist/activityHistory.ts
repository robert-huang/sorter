import type { AnilistImportContext } from './context';

export type Medium = 'ANIME' | 'MANGA';
export interface ActivityMedia {
  id: number;
  type: Medium;
  title: string;
  format?: string;
  length?: number;
  minutes?: number;
  cover?: string;
  average?: number; // Legacy weighted score, never a substitute for the mean.
  meanScore?: number;
  genres?: string[];
  tags?: string[]; // AniList relevance of at least 60%.
  studios?: string[]; // Legacy, includes supporting credits.
  mainStudios?: string[];
}

/** All timestamps are Unix seconds. Activity time and observation time are independent. */
export interface Observation {
  id: number;
  time: number;
  original?: string;
  observed: number;
  origin: 'live' | 'archive';
  source: string;
  status: string;
  progress: string | null;
  media: ActivityMedia | null;
  uncertain?: boolean;
}
export interface ScoreSnapshot {
  observed: number;
  source: string;
  /** AniList POINT_100. A zero explicitly records an unrated entry. */
  scores: Record<string, number>;
  completed?: Record<string, string>;
}

export function listSnapshot(type: Medium, now: number): ScoreSnapshot {
  return { source: `AniList:${type}`, observed: Math.floor(now / 1000), scores: {}, completed: {} };
}

export function recordScore(snapshot: ScoreSnapshot, id: number, score: number,
  date?: { year: number | null; month: number | null; day: number | null } | null) {
  if (id in snapshot.scores) return;
  snapshot.scores[id] = score ?? 0;
  if (date?.year && date.month && date.day) {
    snapshot.completed![id] = `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
  }
}

// Compare only consecutive live snapshots of this list. An A → B → A change
// must retain both dates for A. Imported evidence always keeps its original date.
export function captureScoreStatement(account: number, snapshot: ScoreSnapshot) {
  const payload = JSON.stringify(snapshot);
  return {
    sql: `INSERT INTO activity_history(account,kind,identity,updated_at,payload)
          SELECT ?, 'scores', ?, ?, ?
          WHERE json_remove(?, '$.observed') IS NOT (
            SELECT json_remove(payload, '$.observed') FROM activity_history
            WHERE account=? AND kind='scores' AND json_extract(payload, '$.source')=?
            ORDER BY updated_at DESC LIMIT 1
          )
          ON CONFLICT(account,kind,identity) DO UPDATE SET payload=excluded.payload`,
    params: [account, JSON.stringify([snapshot.source, snapshot.observed]), snapshot.observed,
      payload, payload, account, snapshot.source],
  };
}
export interface Coverage {
  mediaId?: number;
  observed: number;
  after: number;
  before: number;
  ids: number[];
}
export interface Correction {
  id: number;
  observed: number;
  excluded: boolean;
  progress?: string;
}
export interface Archive {
  version: 1;
  account: number;
  name: string;
  events: Observation[];
  scores: ScoreSnapshot[];
  scans: Coverage[];
  corrections: Correction[];
}
export function emptyArchive(account: number, name: string): Archive {
  return { version: 1, account, name, events: [], scores: [], scans: [], corrections: [] };
}

const positive = (v: number) => Number.isSafeInteger(v) && v > 0;
const time = (v: number) => positive(v) && v < 1e11;
const text = (v: unknown) => typeof v === 'string' && v.length > 0;
const range = /^\d{1,7}(?:\s*-\s*\d{1,7})?$/;
function validMedia(m: ActivityMedia) {
  return (
    positive(m.id) &&
    ['ANIME', 'MANGA'].includes(m.type) &&
    text(m.title) &&
    (m.format === undefined || text(m.format)) &&
    (m.cover === undefined ||
      (text(m.cover) && /^https:\/\/(?:[\w-]+\.)*anilist\.co\//i.test(m.cover))) &&
    [m.length, m.minutes, m.average].every((n) => n === undefined || positive(n)) &&
    (m.meanScore === undefined || (positive(m.meanScore) && m.meanScore <= 100)) &&
    [m.genres, m.tags, m.studios, m.mainStudios].every((a) => a === undefined || (Array.isArray(a) && a.every(text)))
  );
}
export function parseArchive(raw: string, account: number): Archive {
  const a = JSON.parse(raw) as Archive;
  if (!a || a.version !== 1 || !positive(a.account) || !text(a.name))
    throw Error('Invalid activity archive.');
  if (a.account !== account)
    throw Error(`Archive belongs to AniList user #${a.account}, not #${account}.`);
  const validRecords = (values: Record<string, unknown>, valid: (v: unknown) => boolean) =>
    values &&
    typeof values === 'object' &&
    !Array.isArray(values) &&
    Object.entries(values).every(([k, v]) => /^[1-9]\d*$/.test(k) && valid(v));
  if (
    ![a.events, a.scans, a.scores, a.corrections].every(Array.isArray) ||
    !a.events.every(
      (e) =>
        e &&
        positive(e.id) &&
        time(e.time) &&
        time(e.observed) &&
        text(e.status) &&
        text(e.source) &&
        ['live', 'archive'].includes(e.origin) &&
        (e.original === undefined || text(e.original)) &&
        (e.uncertain === undefined || typeof e.uncertain === 'boolean') &&
        (e.progress === null || typeof e.progress === 'string') &&
        (e.media === null || (e.media && validMedia(e.media))),
    ) ||
    !a.scores.every(
      (s) =>
        s &&
        time(s.observed) &&
        text(s.source) &&
        validRecords(s.scores, (v) => typeof v === 'number' && v >= 0 && v <= 100) &&
        (s.completed === undefined ||
          validRecords(s.completed, (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v))),
    ) ||
    !a.scans.every(
      (s) =>
        s &&
        time(s.observed) &&
        time(s.before) &&
        Number.isInteger(s.after) &&
        s.after >= 0 &&
        s.before > s.after &&
        (s.mediaId === undefined || positive(s.mediaId)) &&
        Array.isArray(s.ids) &&
        s.ids.every(positive),
    ) ||
    !a.corrections.every(
      (c) =>
        c &&
        positive(c.id) &&
        time(c.observed) &&
        typeof c.excluded === 'boolean' &&
        (c.progress === undefined || (text(c.progress) && interval(c.progress))),
    )
  ) {
    throw Error('Invalid activity, media, score or coverage data.');
  }
  const liveIds = new Set(a.events.filter((e) => e.origin === 'live').map((e) => e.id));
  if (a.scans.some((s) => s.ids.some((id) => !liveIds.has(id))))
    throw Error('Activity archive is missing scanned observations.');
  return a;
}

export async function loadArchive(ctx: AnilistImportContext, account: number, name: string) {
  const result = emptyArchive(account, name);
  const rows = await ctx.db.exec('SELECT kind,payload FROM activity_history WHERE account=?', [account]);
  for (const row of rows) {
    const key = row.kind as 'events' | 'scores' | 'scans' | 'corrections';
    result[key].push(JSON.parse(String(row.payload)));
  }
  // Older archives captured only the weighted score. Prefer a live mean
  // for the title, otherwise look it up locally without rescanning activity.
  const missingMeans = new Set<number>();
  const knownMeans = new Set<number>();
  for (const { media } of result.events) {
    if (media) (media.meanScore ? knownMeans : missingMeans).add(media.id);
  }
  for (const id of knownMeans) missingMeans.delete(id);
  if (missingMeans.size) {
    const cached = await ctx.db.exec(
      `SELECT id, mean_score FROM media WHERE mean_score BETWEEN 1 AND 100
       AND id IN (SELECT value FROM json_each(?))`,
      [JSON.stringify([...missingMeans])],
    );
    const means = new Map(cached.map(row => [Number(row.id), Number(row.mean_score)]));
    for (const { media } of result.events) {
      if (media && means.has(media.id)) media.meanScore = means.get(media.id);
    }
  }
  // Old observations only have names, not roles. Resolve them in one local
  // query without rewriting observations or rescanning the activity feed.
  const missing = new Set(result.events.flatMap(({ media }) =>
    media?.type === 'ANIME' && !media.mainStudios ? [media.id] : []));
  if (missing.size) {
    const credits = await ctx.db.exec(
      `SELECT ms.media_id, s.name FROM media_studio ms JOIN studio s ON s.id=ms.studio_id
       WHERE ms.is_main=1 AND ms.media_id IN (SELECT value FROM json_each(?))`,
      [JSON.stringify([...missing])],
    );
    const names = new Map<number, string[]>();
    for (const row of credits) {
      const id = Number(row.media_id);
      if (!names.has(id)) names.set(id, []);
      names.get(id)!.push(String(row.name));
    }
    for (const { media } of result.events) {
      if (media && !media.mainStudios && names.has(media.id)) media.mainStudios = names.get(media.id);
    }
  }
  return result;
}

/** Keep changed ranges, even if AniList reused the ID. Identical observations only update last seen. */
export function observationKey(e: Observation) {
  return JSON.stringify([e.id, e.origin, e.source, e.time, e.media?.id, e.status, e.progress]);
}

function records(archive: Archive) {
  const rows: [string, string, { observed: number }][] = [];
  for (const e of archive.events) rows.push(['events', observationKey(e), e]);
  for (const s of archive.scores) rows.push(['scores', JSON.stringify([s.source, s.observed]), s]);
  for (const s of archive.scans)
    rows.push(['scans', `${s.mediaId ?? 0}:${s.after}:${s.before}:${s.observed}`, s]);
  for (const c of archive.corrections) rows.push(['corrections', String(c.id), c]);
  return rows;
}
export async function saveArchive(
  ctx: AnilistImportContext,
  archive: Archive,
  clearCheckpoint = false,
  local?: Archive,
  liveScores: ScoreSnapshot[] = [],
) {
  const statements = liveScores.map(s => captureScoreStatement(archive.account, s));
  const known = new Map<string, number>();
  if (local) for (const [kind, key, record] of records(local)) known.set(kind + key, record.observed);
  for (const [kind, key, record] of records(archive)) {
    if ((known.get(kind + key) ?? 0) >= record.observed) continue;
    statements.push({
      sql: `INSERT INTO activity_history(account,kind,identity,updated_at,payload) VALUES(?,?,?,?,?)
            ON CONFLICT(account,kind,identity) DO UPDATE SET
              updated_at=excluded.updated_at,payload=excluded.payload
            WHERE excluded.updated_at > activity_history.updated_at`,
      params: [archive.account, kind, key, record.observed, JSON.stringify(record)],
    });
  }
  if (clearCheckpoint)
    statements.push({
      sql: 'DELETE FROM activity_checkpoint WHERE account=?',
      params: [archive.account],
    });
  if (!statements.length) return;
  await ctx.db.execBatch(statements);
  await ctx.onDirtyIncrement?.();
}

export function previewArchive(local: Archive, incoming: Archive) {
  const existing = new Map(local.events.map((e) => [e.id, e]));
  const seen = new Map<number, Observation>();
  const conflicts = new Set<number>();
  const incomingIds = new Set(incoming.events.map((e) => e.id));
  const all = [...local.events, ...incoming.events].sort((a, b) => a.observed - b.observed);
  const byMedia = new Map<number, Observation[]>();
  for (const row of all) {
    const other = seen.get(row.id);
    if (
      other &&
      (other.media?.id !== row.media?.id ||
        other.status !== row.status ||
        other.progress !== row.progress)
    )
      conflicts.add(row.id);
    if (other?.origin !== 'live' || row.origin === 'live') seen.set(row.id, row);
  }
  for (const row of seen.values()) {
    if (!row.media) continue;
    const list = byMedia.get(row.media.id) ?? [];
    list.push(row);
    byMedia.set(row.media.id, list);
  }
  let matched = 0,
    merged = 0;
  for (const id of incomingIds) {
    const e = seen.get(id)!;
    if (existing.has(id)) matched++;
    if (
      e.origin === 'archive' &&
      e.media &&
      (byMedia.get(e.media.id) ?? []).some((next) => likelyMerge(e, next))
    )
      merged++;
  }
  return {
    added: incomingIds.size - matched,
    matched,
    merged,
    conflicts: [...conflicts].filter((id) => incomingIds.has(id)).length,
  };
}

export function interval(value: string | null) {
  if (!value || !range.test(value)) return null;
  const [first, last] = value.split('-').map(Number);
  const start = first!,
    end = last ?? start;
  return end >= start && start > 0 ? { start, end } : null;
}

export function likelyMerge(a: Observation, b: Observation) {
  const x = interval(a.progress),
    y = interval(b.progress);
  return (
    a.id !== b.id &&
    a.media?.id === b.media?.id &&
    a.status === b.status &&
    /episode|chapter/i.test(a.status) &&
    b.time >= a.time &&
    b.time - a.time < 86400 &&
    !!x &&
    !!y &&
    y.start <= x.start &&
    y.end > x.end
  );
}
