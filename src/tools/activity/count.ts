import {
  interval,
  likelyMerge,
  type Archive,
  type Observation,
  type ActivityMedia,
} from '../../lib/importers/anilist/activityHistory';

export type Options = { zone: string; recovered: boolean; inferred: boolean };
export function clock(zone: string) {
  const fmt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    dateStyle: 'short',
    timeStyle: 'medium',
    hourCycle: 'h23',
  });
  return (seconds: number) => fmt.format(seconds * 1000);
}
export interface Row extends Observation {
  day: string;
  hour: number;
  repeat: boolean;
  done: boolean;
  unavailable: boolean;
  active: boolean;
  reason: string[];
  effective: string;
  units: number;
  inferred: number;
  evidence: Observation[];
  mergedInto?: number;
  corrected?: boolean;
  correction?: string;
  excluded?: boolean;
}
export const included = (r: Row) => r.active || r.units > 0;
export const metrics = ['Episodes', 'Minutes', 'Chapters', 'Completions', 'List events'] as const;
export type Metric = (typeof metrics)[number];
export function value(row: Row, metric: Metric): number {
  switch (metric) {
    case 'List events':
      return Number(row.active);
    case 'Completions':
      return Number(row.active && row.done);
    case 'Episodes':
      return row.media?.type === 'ANIME' ? row.units : 0;
    case 'Chapters':
      return row.media?.type === 'MANGA' ? row.units : 0;
    case 'Minutes':
      return value(row, 'Episodes') * (row.media?.minutes ?? 0);
  }
}
export function sum(rows: Row[], metric: Metric) {
  return rows.reduce((n, r) => n + value(r, metric), 0);
}
export function group<T, K>(rows: T[], fn: (row: T) => K) {
  const result = new Map<K, T[]>();
  for (const row of rows) {
    const key = fn(row);
    if (!result.has(key)) result.set(key, []);
    result.get(key)!.push(row);
  }
  return result;
}
function currentLists(a: Archive) {
  // Older archives stored both media types together. A later refresh
  // replaces only the list it actually read, even when that list is empty.
  const latest = (type: ActivityMedia['type']) =>
    a.scores.filter(s => s.source === 'AniList' || s.source === `AniList:${type}`)
      .sort((x, y) => y.observed - x.observed || y.source.length - x.source.length)[0];
  return { ANIME: latest('ANIME'), MANGA: latest('MANGA') };
}

export function reconcile(a: Archive, opts: Options): Row[] {
  const local = clock(opts.zone);
  const scans = [...a.scans]
    .sort((a, b) => b.observed - a.observed)
    .map((s) => ({ ...s, ids: new Set(s.ids) }));
  const fixes = new Map(a.corrections.map((c) => [c.id, c]));
  const lists = currentLists(a);
  const completed = new Map<number, string>();
  for (const s of [...a.scores].sort((a, b) => a.observed - b.observed)) {
    for (const [id, day] of Object.entries(s.completed ?? {})) completed.set(Number(id), day);
  }
  const media = new Map<number, ActivityMedia>();
  for (const e of [...a.events].sort((a, b) => a.observed - b.observed)) {
    if (e.media) media.set(e.media.id, { ...media.get(e.media.id), ...e.media });
  }
  const rows: Row[] = [];
  for (const [id, evidence] of group(a.events, (e) => e.id)) {
    evidence.sort(
      (a, b) => Number(b.origin === 'live') - Number(a.origin === 'live') || b.observed - a.observed,
    );
    const e = evidence[0]!,
      fix = fixes.get(id);
    const stamp = local(e.time);
    const scan = scans.find(
      (s) =>
        (!s.mediaId || s.mediaId === e.media?.id) &&
        s.after < e.time &&
        e.time < s.before &&
        s.observed >= e.observed,
    );
    const unavailable = !!scan && !scan.ids.has(id);
    const fallback = evidence.find((o) => o.media)?.media;
    const m = fallback ? media.get(fallback.id)! : null;
    const reason: string[] = [];
    if (!e.media) reason.push('Missing media');
    const list = m && lists[m.type];
    if (m && list && !(m.id in list.scores)) reason.push('Not on current list');
    if (unavailable) reason.push('Unavailable in latest scan');
    if (e.uncertain) reason.push('Disputed progress');
    if (
      evidence.some(
        (o) =>
          o.progress !== e.progress || o.status !== e.status || (o.media && m && o.media.id !== m.id),
      )
    )
      reason.push('Observations differ');
    rows.push({
      ...e,
      media: m,
      evidence,
      reason,
      day: stamp.slice(0, 10),
      hour: Number(stamp.slice(11, 13)),
      active: !fix?.excluded && (opts.recovered || (e.origin === 'live' && !unavailable)),
      excluded: fix?.excluded,
      corrected: !!fix?.progress,
      correction: fix?.progress,
      effective: fix?.progress ?? e.progress ?? '',
      repeat: /^(rewatched|reread)/i.test(e.status),
      done: /^(completed|rewatched|reread)$/i.test(e.status),
      unavailable,
      units: 0,
      inferred: 0,
    });
  }
  rows.sort((x, y) => x.time - y.time || x.id - y.id);
  const bulk = new Set<Row>();
  const finishes = rows.filter((r) => r.active && r.done);
  for (let i = 0; i < finishes.length; i++) {
    if (i >= 4 && finishes[i]!.time - finishes[i - 4]!.time <= 300) {
      for (let j = i - 4; j <= i; j++) bulk.add(finishes[j]!);
    }
  }
  for (const events of group(
    rows.filter((r) => r.active && r.media),
    (r) => r.media!.id,
  ).values()) {
    let high = 0,
      repeat = false,
      finished = false,
      conflict = false;
    let credited: [number, number][] = [];
    for (const [i, r] of events.entries()) {
      const m = r.media!;
      if (!r.done && !/episode|chapter/i.test(r.status)) continue;
      if (repeat !== r.repeat || (finished && r.repeat && !r.done)) {
        repeat = r.repeat;
        high = 0;
        credited = [];
        finished = false;
        conflict = false;
      }
      if (finished) {
        conflict = true;
        r.reason.push('Progress after completion');
      }
      if (r.done) {
        const date = completed.get(m.id);
        // A consolidated range immediately followed by a completion is
        // evidence of one update, not proof of another consumed unit.
        const previous = events[i - 1];
        const simultaneous =
          previous &&
          previous.repeat === repeat &&
          previous.progress?.includes('-') &&
          r.time - previous.time <= 1 &&
          high &&
          m.length &&
          high < m.length;
        if (simultaneous) r.reason.push('Completion coincides with progress range');
        const mismatch = !repeat && date && Math.abs(Date.parse(date) - Date.parse(r.day)) > 86400000;
        if (bulk.has(r)) r.reason.push('Possible bulk backfill');
        if (mismatch) r.reason.push('Completion date differs');
        if (!m.length) r.reason.push('Unknown length');
        if (
          opts.inferred &&
          !conflict &&
          !simultaneous &&
          !bulk.has(r) &&
          !mismatch &&
          m.length &&
          high < m.length
        ) {
          r.inferred = r.units = m.length - high;
          r.effective = span(high + 1, m.length);
          credited.push([high + 1, m.length]);
        }
        finished = true;
        continue;
      }
      const range = interval(r.effective);
      if (!range) {
        conflict = true;
        r.reason.push('Unknown progress');
        continue;
      }
      if (range.end < high || (m.length && range.end > m.length)) {
        conflict = true;
        r.reason.push('Possible reset or correction');
      }
      if (!conflict && (r.origin === 'archive' || r.unavailable)) {
        for (let j = i + 1; j < events.length; j++) {
          const next = events[j]!;
          if (
            next.time - r.time >= 86400 ||
            next.done ||
            next.repeat !== r.repeat ||
            !/episode|chapter/i.test(next.status) ||
            (interval(next.effective)?.start ?? 0) < range.start
          )
            break;
          if (!r.corrected && !next.corrected && likelyMerge(r, next)) {
            r.active = false;
            r.mergedInto = next.id;
            r.reason.push(`Timing evidence for #${next.id}`);
            break;
          }
        }
      }
      // Subtract previously credited intervals without expanding long chapter ranges.
      let pieces: [number, number][] = [[range.start, range.end]];
      for (const [x, y] of credited) {
        const rest: typeof pieces = [];
        for (const [l, h] of pieces) {
          if (x > h || y < l) rest.push([l, h]);
          else {
            if (x > l) rest.push([l, x - 1]);
            if (y < h) rest.push([y + 1, h]);
          }
        }
        pieces = rest;
      }
      credited.push(...pieces);
      high = Math.max(high, range.end);
      r.units = pieces.reduce((n, [x, y]) => n + y - x + 1, 0);
      r.effective = pieces.map(([x, y]) => span(x, y)).join(', ');
    }
  }
  return rows;
}
function span(x: number, y: number) {
  return x === y ? String(x) : `${x}–${y}`;
}

export function scoreAt(a: Archive, end: string, zone: string, historical: boolean) {
  const local = clock(zone);
  const scores = new Map<number, { score: number; date: string }>();
  const lists = currentLists(a);
  const types = new Map<number, ActivityMedia['type']>();
  if (!historical && lists.ANIME !== lists.MANGA)
    for (const e of a.events) if (e.media) types.set(e.media.id, e.media.type);
  const snapshots = historical ? [...a.scores] : [...new Set(Object.values(lists))];
  for (const s of snapshots.sort((a, b) => a!.observed - b!.observed)) {
    if (!s) continue;
    const date = local(s.observed).slice(0, 10);
    if (historical && date > end) continue;
    for (const [id, score] of Object.entries(s.scores)) {
      const type = types.get(Number(id));
      if (type && lists[type] !== s) continue;
      scores.set(Number(id), { score, date });
    }
  }
  if (historical) {
    // A recorded zero means explicitly unrated, not missing evidence.
    for (const [id, current] of scoreAt(a, end, zone, false)) {
      if (!scores.has(id) && current.score > 0) scores.set(id, current);
    }
  }
  return scores;
}
