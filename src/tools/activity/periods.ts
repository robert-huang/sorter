import type { Archive } from '../../lib/importers/anilist/activityHistory';
import { clock, group, sum, type Metric, type Row } from './count';

export const groups = ['Day', 'Week', 'Month', 'Year'] as const;
export type Grain = (typeof groups)[number];
export type Reset = 'Off' | Exclude<Grain, 'Day'>;
export type Range = { start: string; end: string };
export type Bucket = Range & { x: number; rows: Row[]; known: boolean; partial: boolean };
export type Series = Range & { key: string; complete: boolean; buckets: Bucket[] };
export const shortcuts = [
  'This week',
  'Last week',
  'This month',
  'Last month',
  'This season',
  'Last season',
  'This year',
  'Last year',
  'Last 7 days',
  'Last 30 days',
  'Last 90 days',
  'Last 12 months',
  'Last 3 years',
  'Last 5 years',
  'All time',
];
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
// Date-only arithmetic uses UTC calendar coordinates, not 24-hour local timestamps.
export const add = (d: string, n: number) => iso(Date.parse(d) + n * 86400000);
export const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000;
export const weekday = (d: string) => new Date(d).getUTCDay();
export function months(d: string, n: number) {
  const t = new Date(d);
  const first = Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + n, 1);
  const last = Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + n + 1, 0);
  return iso(Math.min(last, first + (t.getUTCDate() - 1) * 86400000));
}
function floor(d: string, g: Grain, week: number) {
  if (g === 'Day') return d;
  if (g === 'Week') return add(d, -((weekday(d) - week + 7) % 7));
  return g === 'Year' ? d.slice(0, 4) + '-01-01' : d.slice(0, 7) + '-01';
}
function next(d: string, g: Grain) {
  return g === 'Day' ? add(d, 1) : g === 'Week' ? add(d, 7) : months(d, g === 'Month' ? 1 : 12);
}
export function quick(label: string, today: string, week: number, first: string): Range {
  if (label === 'All time') return { start: first, end: today };
  const n = Number(label.split(' ')[1]);
  if (n)
    return {
      start: label.endsWith('days')
        ? add(today, 1 - n)
        : add(months(today, label.endsWith('years') ? -12 * n : -n), 1),
      end: today,
    };
  const grain = label.endsWith('week') ? 'Week' : label.endsWith('year') ? 'Year' : 'Month';
  const season = label.endsWith('season');
  const date = floor(today, grain, week);
  const begin = season ? months(date, -((Number(date.slice(5, 7)) - 1) % 3)) : date;
  if (label.startsWith('This')) return { start: begin, end: today };
  return {
    start: grain === 'Week' ? add(begin, -7) : months(begin, season ? -3 : grain === 'Year' ? -12 : -1),
    end: add(begin, -1),
  };
}
export function coverage(a: Archive, zone: string) {
  const local = clock(zone);
  const ranges = a.scans
    .filter((s) => !s.mediaId)
    .map((s) => ({ start: local(s.after + 1).slice(0, 10), end: local(s.before - 1).slice(0, 10) }));
  return (d: string) => ranges.some((r) => r.start <= d && d <= r.end);
}
export function periods(
  rows: Row[],
  range: Range,
  grain: Grain,
  reset: Reset,
  week: number,
  covered: (d: string) => boolean,
) {
  const series: Series[] = [];
  const byDay = group(rows, (r) => r.day);
  const { start, end } = range;
  if (!start || !end || start > end || !Number.isFinite(days(start, end)) || days(start, end) > 36525)
    return series;
  for (let key = reset === 'Off' ? start : floor(start, reset, week); key <= end; ) {
    const until = reset === 'Off' ? add(end, 1) : next(key, reset);
    const lo = key < start ? start : key,
      hi = until > end ? end : add(until, -1);
    const buckets: Bucket[] = [];
    let index = 0;
    for (let base = floor(key, grain, week); base <= hi; index++) {
      const right = next(base, grain);
      const left = base < lo ? lo : base;
      const last = right > hi ? hi : add(right, -1);
      if (left <= last) {
        const items: Row[] = [];
        let known = true;
        for (let d = left; d <= last; d = add(d, 1)) {
          items.push(...(byDay.get(d) ?? []));
          if (!covered(d)) known = false;
        }
        const x =
          reset === 'Year' && grain === 'Day' ? days('2000-01-01', '2000' + base.slice(4)) : index;
        buckets.push({
          start: left,
          end: last,
          x,
          rows: items,
          known: known || items.length > 0,
          partial: !known || left !== base || right !== add(last, 1),
        });
      }
      base = right;
    }
    series.push({ key, start: lo, end: hi, complete: lo === key && hi === add(until, -1), buckets });
    key = until;
  }
  return series;
}
export function defaults(all: Series[]) {
  const full = all.filter((s) => s.complete);
  const partial = all.filter((s) => !s.complete);
  return (
    all.length <= 6 ? all : full.length ? [...full.slice(-3), ...partial.slice(-1)] : partial.slice(-16)
  ).map((s) => s.key);
}
export function points(s: Series, metric: Metric, cumulative: boolean) {
  let total = 0;
  const result = new Map<number, number>();
  for (const b of s.buckets) {
    if (!b.known) continue;
    const n = sum(b.rows, metric);
    total += n;
    result.set(b.x, cumulative ? total : n);
  }
  return result;
}
export type Baseline = 'Off' | 'Mean' | 'Median';
export function baselinePoints(series: Series[], metric: Metric, cumulative: boolean, mode: Baseline) {
  if (mode === 'Off' || series.filter(s => s.complete).length < 2) return new Map<number, number>();
  const values = new Map<number, number[]>();
  for (const s of series)
    if (s.complete)
      for (const [x, n] of points(s, metric, cumulative)) {
        if (!values.has(x)) values.set(x, []);
        values.get(x)!.push(n);
      }
  return new Map(
    [...values]
      .sort(([a], [b]) => a - b)
      .map(([x, a]) => {
        if (mode === 'Mean') return [x, a.reduce((sum, n) => sum + n, 0) / a.length] as const;
        a.sort((a, b) => a - b);
        const h = Math.floor(a.length / 2);
        return [x, (a[h]! + a[Math.floor((a.length - 1) / 2)]!) / 2] as const;
      }),
  );
}
