import { useEffect, useRef, useState } from 'react';
import { useToolsPreferences } from '../../hooks/useToolsPreferences';
import { Modal } from '../../components/Modal';
import type { Archive, ActivityMedia } from '../../lib/importers/anilist/activityHistory';
import { group, metrics, scoreAt, sum, type Metric, type Options, type Row } from './count';
import { add, days, months } from './periods';
import { download, Poster, Select, tip, type Detail, type OpenMedia } from './details';

type Config = Options & { year: number; historical: boolean; compare: boolean; metric: Metric };
const categories = ['Genres', 'Tags', 'Studios', 'Formats'] as const;
function ranking(items: ActivityMedia[], kind: (typeof categories)[number]) {
  const mentions = items.flatMap(media => {
    const names = kind === 'Formats' ? [media.format || 'Unknown']
      : kind === 'Tags' ? media.tags : kind === 'Genres' ? media.genres : media.mainStudios;
    return (names ?? []).filter(Boolean).map(name => ({ name, media }));
  });
  return [...group(mentions, m => m.name)]
    .map(([name, matches]) => ({ name, matches }))
    .sort((a, b) => b.matches.length - a.matches.length);
}
function tagSlices(titles: ActivityMedia[], ranked: ReturnType<typeof ranking>) {
  const slices = ranked.slice(0, 20);
  const top = new Set(slices.map(slice => slice.name));
  const other = titles.filter(media => !media.tags?.some(name => top.has(name)))
    .map(media => ({ name: 'Other', media }));
  if (other.length) slices.push({ name: 'Other', matches: other });
  return slices;
}

const sliceColors = ['#15b78e', '#7085ef', '#df9741', '#cc69a2', '#36a8ce', '#9b77d6', '#a2bb4e', '#e27763'];
export function CategoryPie({ kind, titles, open }: {
  kind: (typeof categories)[number]; titles: ActivityMedia[]; open: OpenMedia;
}) {
  const [active, highlight] = useState<number>();
  const [selected, select] = useState<number>();
  const heading = kind === 'Studios' ? 'Main studios' : kind;
  const items = ranking(titles, kind);
  const unit = kind === 'Tags' ? 'title matches' : kind === 'Formats' ? 'completed titles' : `${kind.slice(0, -1).toLowerCase()} mentions`;
  const limit = kind === 'Studios' ? 8 : items.length;
  const grouped = items.length > limit;
  const slices = kind === 'Tags' ? tagSlices(titles, items) : grouped ? items.slice(0, limit) : items;
  if (grouped)
    slices.push({ name: 'Other', matches: items.slice(limit).flatMap(item => item.matches) });
  const total = slices.reduce((sum, item) => sum + item.matches.length, 0);
  const detail = selected === undefined ? undefined : slices[selected];
  const matches = [...group(detail?.matches ?? [], m => m.media.id).values()];
  const byStudio = kind === 'Studios' && grouped && selected === limit;
  if (byStudio) {
    for (const entries of matches) entries.sort((a, b) => a.name.localeCompare(b.name));
  }
  matches.sort((a, b) => {
    const studioOrder = byStudio ? a[0]!.name.localeCompare(b[0]!.name) : 0;
    return studioOrder || a[0]!.media.title.localeCompare(b[0]!.media.title);
  });
  const point = (n: number) => {
    const angle = (n / total) * 2 * Math.PI;
    return `${100 + 98 * Math.sin(angle)} ${100 - 98 * Math.cos(angle)}`;
  };
  let offset = 0;
  const segments = slices.map(({ name, matches }, i) => {
    const n = matches.length;
    const start = offset;
    offset += n;
    // Two half-arcs also draw a complete circle when there is just one category.
    const path = `M100 100 L${point(start)} A98 98 0 0 1 ${point(start + n / 2)} A98 98 0 0 1 ${point(offset)} Z`;
    const label = kind === 'Tags' && name === 'Other' ? 'Other (no top tags)'
      : grouped && i === limit ? `Other (${items.length - limit} more)` : name;
    const hover = {
      ...tip(`${label}\n${n} of ${total} ${unit} · ${((100 * n) / total).toFixed(1)}%`),
      onMouseEnter: () => highlight(i),
      onMouseLeave: () => highlight(undefined),
      onClick: () => select(i),
    };
    const color = name === 'Unknown' || name === 'Other' ? '#8893a4'
      : sliceColors[i] ?? `hsl(${(i * 137.5) % 360} 65% 62%)`;
    return { name, n, path, hover, color };
  });
  return (
    <>
    <section>
      <h3>{heading}</h3>
      {!total ? <p>No {kind.toLowerCase()} recorded.</p> : (
        <div className="as-pie">
          <svg viewBox="0 0 200 200" aria-label={`${kind} by share of ${unit}`}>
            {segments.map(({ path, color, hover }, i) => (
              <path key={i} d={path} fill={color} stroke={color} strokeWidth=".55" strokeLinejoin="round" aria-hidden="true"
                opacity={active === undefined || active === i ? 1 : 0.42} {...hover} />
            ))}
          </svg>
          <div>
            {segments.map(({ name, n, color, hover }, i) => (
              <button type="button" key={i} {...hover} aria-haspopup="dialog"
                onFocus={() => highlight(i)} onBlur={() => highlight(undefined)}>
                <b aria-hidden="true" style={{ color }}>●</b>
                <span>{name}</span>
                <span>{n}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
    {detail && (
      <CategoryDetails label={`${heading} · ${detail.name}`} open={open}
        close={() => select(undefined)} items={matches.map(entries => {
          const media = entries[0]!.media;
          const note = kind === 'Tags' ? media.tags?.join(', ') || 'No tags at 60% or above'
            : byStudio ? entries.map(e => e.name).join(', ') : undefined;
          return { media, note };
        })} />
    )}
    </>
  );
}

type TitleListProps = { items: { media: ActivityMedia; note?: string }[]; open: OpenMedia };

function CategoryDetails({ label, close, items, open, children }: TitleListProps & {
  label: string; close: () => void; children?: React.ReactNode;
}) {
  return (
    <Modal label={label} className="modal-wide as-panel as-details" onClose={close}>
      <h3>{label} ({items.length} {items.length === 1 ? 'title' : 'titles'})</h3>
      {children}
      <TitleList items={items} open={open} />
    </Modal>
  );
}

function TitleList({ items, open }: TitleListProps) {
  if (!items.length) return <p>No matching titles.</p>;
  return (['ANIME', 'MANGA'] as const).map(type => {
    const list = items.filter(({ media }) => media.type === type);
    return list.length > 0 && (
      <div key={type}>
        <h4 className="as-media-heading">{type === 'ANIME' ? 'Anime' : 'Manga'} ({list.length})</h4>
        {list.map(({ media, note }) => (
          <div key={media.id} className="as-category-title">
            <Poster media={media} open={open} />
            {note && <small>{note}</small>}
          </div>
        ))}
      </div>
    );
  });
}

const scoreStep = 5;
const scoreLimits = Array.from({ length: 100 / scoreStep }, (_, i) => (i + 1) * scoreStep);
const scoreRange = (index: number) => `${index * scoreStep + 1}–${scoreLimits[index]}`;

function annual(rows: Row[], archive: Archive, c: Config, end: string) {
  const start = end.slice(0, 4) + '-01-01';
  const part = rows.filter((r) => r.day >= start && r.day <= end);
  const finish = part.filter((r) => r.active && r.done && r.media);
  const titles = [...new Map(finish.map((r) => [r.media!.id, r.media!])).values()];
  const scores = scoreAt(archive, end, c.zone, c.historical);
  const score = (m: ActivityMedia) => scores.get(m.id)?.score ?? 0;
  const rated = titles
    .filter(score)
    .sort((a, b) => score(b) - score(a) || a.title.localeCompare(b.title));
  const dateSet = (items: Row[]) => new Set(items.map((r) => r.day));
  const anime = dateSet(part.filter((r) => r.media?.type === 'ANIME'));
  const manga = dateSet(part.filter((r) => r.media?.type === 'MANGA'));
  const daily = group(
    part.filter((r) => r.active),
    (r) => r.day,
  );
  const busiest = [...daily].sort((a, b) => b[1].length - a[1].length)[0];
  let previous = '',
    streak = 0,
    longest = 0;
  for (const day of daily.keys()) {
    streak = previous && add(previous, 1) === day ? streak + 1 : 1;
    longest = Math.max(streak, longest);
    previous = day;
  }
  const elapsed = days(start, end) + 1;
  const mean = (type: string) => {
    const items = rated.filter((m) => m.type === type);
    return items.length ? +(items.reduce((n, m) => n + score(m), 0) / items.length).toFixed(2) : null;
  };
  const status = (word: string) =>
    group(
      part.filter((r) => r.active && r.status.startsWith(word) && r.media),
      (r) => r.media!.id,
    ).size;
  const stats = {
    'Active days': daily.size,
    Episodes: sum(part, 'Episodes'),
    Chapters: sum(part, 'Chapters'),
    Minutes: sum(part, 'Minutes'),
    'Anime days': anime.size,
    'Manga days': manga.size,
    'Both media': [...anime].filter((d) => manga.has(d)).length,
    'Consumption days': dateSet(part.filter((r) => r.units > 0)).size,
    'Longest streak': longest,
    'List events': sum(part, 'List events'),
    'Anime finished': titles.filter((m) => m.type === 'ANIME').length,
    'Manga finished': titles.filter((m) => m.type === 'MANGA').length,
    Paused: status('paused'),
    Dropped: status('dropped'),
    'Repeat finishes': finish.filter((r) => r.repeat).length,
    'Anime mean': mean('ANIME'),
    'Manga mean': mean('MANGA'),
    'Episodes/day': +(sum(part, 'Episodes') / elapsed).toFixed(2),
    'Chapters/day': +(sum(part, 'Chapters') / elapsed).toFixed(2),
    'Hours watched': +(sum(part, 'Minutes') / 60).toFixed(1),
  };
  const scoreGroups = scoreLimits.map(limit =>
    rated.filter(m => score(m) > limit - scoreStep && score(m) <= limit),
  );
  const differences = (['ANIME', 'MANGA'] as const).flatMap(type => {
    let largest: { media: ActivityMedia; personal: number; mean: number } | undefined;
    for (const media of rated) {
      if (media.type !== type || !media.meanScore) continue;
      const personal = score(media);
      if (!largest || Math.abs(personal - media.meanScore) > Math.abs(largest.personal - largest.mean)) {
        largest = { media, personal, mean: media.meanScore };
      }
    }
    return largest ? [largest] : [];
  });
  return {
    part,
    elapsed,
    stats,
    titles,
    rated,
    finish,
    score,
    differences,
    busiest,
    daysWithActivity: () => [...group(part, r => r.day)].map(([day, rows]) => ({
      label: day, start: day, end: day, rows,
    })),
    label: end.slice(0, 4),
    monthly: (metric: Metric) =>
      Array.from({ length: Number(end.slice(5, 7)) }, (_, i) =>
        sum(
          part.filter((r) => Number(r.day.slice(5, 7)) === i + 1),
          metric,
        ),
      ),
    scoreGroups,
    histogram: scoreGroups.map(items => items.length),
  };
}
type Year = ReturnType<typeof annual>;
type Stat = keyof Year['stats'];
const statSections = {
  Days: ['Active days', 'Consumption days', 'Anime days', 'Manga days', 'Both media', 'Longest streak'],
  'Anime & Manga': ['Episodes', 'Chapters', 'Minutes', 'Hours watched', 'Anime mean', 'Manga mean'],
  'List Activity': ['List events', 'Anime finished', 'Manga finished', 'Repeat finishes', 'Paused', 'Dropped'],
} satisfies Record<string, Stat[]>;
const imageSections = {
  Days: ['Active days', 'Consumption days', 'Both media', 'Longest streak'],
  'List Activity': ['List events', 'Repeat finishes', 'Paused', 'Dropped'],
  Anime: ['Anime days', 'Anime finished', 'Anime mean', 'Episodes', 'Minutes'],
  Manga: ['Manga days', 'Manga finished', 'Manga mean', 'Chapters', 'Chapters/day'],
} satisfies Record<string, Stat[]>;
const statLabel = (key: Stat) => key.replace(/\b[a-z]/g, letter => letter.toUpperCase());
const dayCounts = new Set<keyof Year['stats']>([
  'Active days', 'Anime days', 'Manga days', 'Both media', 'Consumption days',
]);
function statSuffix(year: Year, key: Stat) {
  if (dayCounts.has(key)) return `/${year.elapsed}`;
  if (key === 'Longest streak') return year.stats[key] === 1 ? ' day' : ' days';
  return year.stats[key] !== null && (key === 'Anime mean' || key === 'Manga mean') ? '%' : '';
}
const mint = '#64edc2',
  blue = '#8da7ff';
function delta(a: number | null, b: number | null) {
  if (a === null || b === null) return '';
  if (a === b) return '–';
  return `${a > b ? '+' : ''}${+(a - b).toFixed(2)}`;
}
function changeDirection(current: number | null, previous: number | null) {
  if (current === null || previous === null || current === previous) return 'neutral';
  return current > previous ? 'increase' : 'decrease';
}
const changeColors = { increase: '#8eb580', decrease: '#d18181', neutral: '#b2c6e5' };
function Card({
  title,
  year,
  prior,
  caption,
  metric,
  radar,
}: {
  title: string;
  year: Year;
  prior?: Year;
  caption: string;
  metric: Metric;
  radar: ReturnType<typeof genreRadar>;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#101d32';
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    function text(str: string, x: number, y: number, size: number, color: string, width: number) {
      ctx!.font = `600 ${size}px system-ui`;
      ctx!.fillStyle = color;
      ctx!.fillText(str, x, y, width);
    }
    text(title, 54, caption ? 86 : 109, 54, mint, 1330);
    if (caption) text(caption, 54, 132, 22, '#dae5fc', 1330);
    Object.entries(imageSections).forEach(([section, keys], column) => {
      const left = 54 + column * 338;
      const x = left + 22;
      const width = 274;
      ctx.fillStyle = '#1b2c46';
      ctx.beginPath();
      ctx.roundRect(left, 154, 318, 362, 22);
      ctx.fill();
      const daysKey = section === 'Anime' ? 'Anime days' : section === 'Manga' ? 'Manga days' : undefined;
      const firstLabelY = daysKey ? 225 : 192;
      if (daysKey) {
        text(section, x, 192, 25, mint, width);
        ctx.save();
        ctx.textAlign = 'right';
        let right = x + width;
        const count = year.stats[daysKey];
        if (prior) {
          const previous = prior.stats[daysKey];
          const change = delta(count, previous);
          text(change, right, 192, 15, changeColors[changeDirection(count, previous)], 46);
          right -= Math.min(46, ctx.measureText(change).width) + 7;
        }
        const suffix = `/${year.elapsed} days`;
        text(suffix, right, 192, 15, '#b2c6e5', 78);
        right -= Math.min(78, ctx.measureText(suffix).width) + 2;
        text(String(count), right, 192, 20, 'white', right - x - 100);
        ctx.restore();
      }
      const shown = keys.filter(k => k !== daysKey);
      shown.forEach((k, i) => {
        const y = firstLabelY + i * (461 - firstLabelY) / (shown.length - 1);
        text(statLabel(k), x, y, 18, '#b2c6e5', width);
        const value = year.stats[k]?.toLocaleString() ?? '—';
        const suffix = statSuffix(year, k);
        const change = prior ? delta(year.stats[k], prior.stats[k]) : '';
        ctx.font = '600 20px system-ui';
        const suffixWidth = suffix ? ctx.measureText(suffix).width + 3 : 0;
        const maxWidth = width - suffixWidth - (change ? 94 : 16);
        text(value, x, y + 30, 30, 'white', maxWidth);
        const end = x + Math.min(maxWidth, ctx.measureText(value).width);
        if (suffix) text(suffix, end + 3, y + 30, 20, '#b2c6e5', suffixWidth);
        if (prior && change) {
          const color = changeColors[changeDirection(year.stats[k], prior.stats[k])];
          text(change, end + suffixWidth + 9, y + 30, 19, color, 82);
        }
      });
    });
    text(`${metric} by month`, 54, 558, 24, 'white', 500);
    const current = year.monthly(metric),
      prev = prior?.monthly(metric) ?? [];
    const max = Math.max(1, ...current, ...prev);
    for (let i = 0; i < 12; i++)
      text(
        'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[i]!,
        54 + 118 * i,
        773,
        20,
        '#c7d7ef',
        70,
      );
    for (const [series, values, color, dash, x] of [
      [prior, prev, blue, [10, 6], 1100],
      [year, current, mint, [], 1260],
    ] as const) {
      if (!series) continue;
      ctx.strokeStyle = color;
      ctx.lineWidth = 5;
      ctx.setLineDash([...dash]);
      ctx.beginPath();
      ctx.moveTo(x, 550);
      ctx.lineTo(x + 58, 550);
      ctx.stroke();
      text(series.label, x + 70, 558, 23, color, 70);
      ctx.beginPath();
      values.forEach((n, j) => ctx.lineTo(72 + 118 * j, 731 - (142 * n) / max));
      ctx.stroke();
      values.forEach((n, j) => {
        ctx.beginPath();
        ctx.arc(72 + 118 * j, 731 - (142 * n) / max, 6, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      });
    }
    ctx.setLineDash([]);
    drawBreakdowns(ctx, radar, year, prior);
  }, [title, caption, year, prior, metric, radar]);
  return (
    <div className="as-review-image">
      <canvas width="1440" height="1440" ref={ref}
        aria-label={`${title} · ${metric} by month · ${year.label} solid mint${prior ? `, ${prior.label} dashed blue` : ''} · Genre shares and score distribution`} />
      <button
        onClick={() =>
          ref.current?.toBlob((b) => {
            if (b) download(`${title}.png`, b);
          })
        }
      >
        Download PNG
      </button>
    </div>
  );
}
const seriesColors = ['#df9741', '#7085ef', '#15b78e'] as const;

function drawBreakdowns(ctx: CanvasRenderingContext2D, radar: ReturnType<typeof genreRadar>, year: Year, prior?: Year) {
  ctx.save();
  ctx.fillStyle = '#354762';
  ctx.fillRect(54, 815, 1332, 2);
  ctx.font = '600 24px system-ui';
  ctx.fillStyle = 'white';
  ctx.fillText('Genres · % of completed titles', 54, 866);
  ctx.fillText('Score distribution · titles', 755, 866);
  ctx.font = '600 20px system-ui';
  for (const left of [54, 755]) {
    let x = left;
    radar.labels.forEach((label, i) => {
      if (!label || (i === 0 && left === 755)) return;
      ctx.fillStyle = seriesColors[i]!;
      ctx.beginPath();
      ctx.arc(x + 8, 901, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#dae5fc';
      ctx.fillText(label, x + 26, 908);
      x += 56 + ctx.measureText(label).width;
    });
  }

  ctx.save();
  ctx.translate(22, 934);
  ctx.scale(1.4, 1.4);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '600 12px system-ui';
  const { names, shares, at, curve, labelAt } = radar;
  if (names.length >= 3) {
    ctx.strokeStyle = '#354762';
    for (const r of [32.5, 65, 97.5, 130]) {
      ctx.beginPath();
      ctx.arc(250, 170, r, 0, 2 * Math.PI);
      ctx.stroke();
    }
    names.forEach((name, i) => {
      ctx.stroke(new Path2D(`M250 170 L${at(i, 136)}`));
      ctx.fillText(name, ...labelAt(name, i));
    });
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2;
    shares.forEach((values, i) => {
      if (values[0] === undefined) return;
      const path = new Path2D(curve(values));
      ctx.strokeStyle = ctx.fillStyle = seriesColors[i]!;
      ctx.globalAlpha = 0.2;
      ctx.fill(path);
      ctx.globalAlpha = 1;
      ctx.stroke(path);
    });
  } else {
    ctx.fillText(names.join(' · ') || 'No genre data', 250, 170);
  }
  ctx.restore();

  const peak = Math.max(...year.histogram, ...(prior?.histogram ?? []));
  ctx.textAlign = 'center';
  ctx.font = '600 18px system-ui';
  if (!peak) ctx.fillText('No rated titles', 1070, 1172);
  else {
    const tick = Math.ceil(peak / 4);
    const tickHeight = 94;
    for (let i = 0; i <= 4; i++) {
      const y = 1340 - i * tickHeight;
      ctx.fillStyle = '#354762';
      ctx.fillRect(804, y, 580, 2);
      ctx.fillStyle = '#c7d7ef';
      ctx.fillText(String(i * tick), 773, y + 6, 48);
    }
    const slot = 580 / scoreLimits.length;
    const bar = slot * (prior ? 0.38 : 0.65);
    year.histogram.forEach((count, i) => {
      const x = 804 + (i + 0.5) * slot;
      ctx.fillStyle = '#c7d7ef';
      ctx.save();
      ctx.translate(x, 1360);
      ctx.rotate(-Math.PI / 4);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(scoreLimits[i]), 0, 0);
      ctx.restore();
      if (prior) {
        ctx.fillStyle = seriesColors[1];
        ctx.fillRect(x - bar - 0.5, 1340, bar, -tickHeight * prior.histogram[i]! / tick);
      }
      ctx.fillStyle = seriesColors[2];
      ctx.fillRect(x + (prior ? 0.5 : -bar / 2), 1340, bar, -tickHeight * count / tick);
    });
  }
  ctx.restore();
}

function YearLegend({ year, prior, lifetime }: { year: Year; prior?: Year; lifetime?: boolean }) {
  return (
    <p className="as-controls as-year-legend" aria-label="Chart legend">
      {[lifetime && 'Lifetime', prior?.label, year.label].map((label, i) =>
        label && (
          <span key={label} data-series={i} tabIndex={lifetime || prior ? 0 : undefined}>
            <b aria-hidden="true" style={{ color: seriesColors[i] }}>●</b> {label}
          </span>
        ),
      )}
    </p>
  );
}

// Optical spacing for the full alphabetical layout, in SVG coordinates.
const genreOffsets: Record<string, [number, number]> = {
  Psychological: [-20, 7],
  Mystery: [-8, 2],
  Mecha: [8, 2],
  'Mahou Shoujo': [20, 7],
  Romance: [-5, -2],
  Horror: [5, -2],
  Supernatural: [-18, -3],
  Comedy: [7, -3],
  'Sci-Fi': [-6, 0],
  Fantasy: [4, 0],
};

function genreRadar(year: Year, prior: Year | undefined, lifetime: ActivityMedia[], smooth: boolean) {
  // Keep each axis in place even in years with no completions for that genre.
  const names = [...new Set(lifetime.flatMap(m => m.genres ?? []))]
    .filter(name => name !== 'Hentai').sort();
  const pools = [lifetime, prior?.titles ?? [], year.titles];
  const labels = ['Lifetime', prior?.label, year.label];
  const counts = pools.map(pool => names.map(name => pool.filter(m => m.genres?.includes(name)).length));
  const shares = counts.map((series, j) => series.map(count =>
    pools[j]!.length ? count / pools[j]!.length : undefined,
  ));
  const peak = Math.max(...shares.flat().map(share => share ?? 0)) || 1;
  const genreTip = (i: number) => tip([
    names[i],
    ...labels.flatMap((label, j) => {
      const share = shares[j]![i];
      if (!label) return [];
      const percent = share === undefined ? '—' : `${Math.round(100 * share)}%`;
      return [`${label}: ${percent} (${counts[j]![i]}/${pools[j]!.length})`];
    }),
    'Right-click to show full data',
  ].join('\n'));
  const step = 2 * Math.PI / Math.max(1, names.length);
  const labelAt = (n: string, i: number): [number, number] => {
    const side = Math.abs(Math.sin(i * step));
    const radius = side < 0.25 ? 159 : side < 0.45 ? 151
      : side < 0.68 ? 146 : 146 + side * side * Math.min(39, n.length * 3.5);
    const [dx, dy] = (names.length === 18 && genreOffsets[n]) || [0, 0];
    return [250 + Math.sin(i * step) * radius + dx, 170 - Math.cos(i * step) * radius + dy];
  };
  const at = (i: number, r: number, tangent = 0) => {
    const sin = Math.sin(i * step), cos = Math.cos(i * step);
    return `${250 + sin * r + cos * tangent},${170 - cos * r + sin * tangent}`;
  };
  // Tangents perpendicular to each spoke round the peaks without moving
  // the measured points or pulling a zero across the centre.
  const curve = (values: (number | undefined)[]) => {
    const radii = values.map(value => 130 * 0.95 * (value ?? 0) / peak);
    if (!smooth) return `M${radii.map((r, i) => at(i, r)).join(' L')} Z`;
    const handle = 4 / 3 * Math.tan(step / 4);
    return `M${at(0, radii[0]!)} ` + radii.map((r, i) => {
      const next = radii[(i + 1) % radii.length]!;
      return `C${at(i, r, r * handle)} ${at(i + 1, next, -next * handle)} ${at(i + 1, next)}`;
    }).join(' ') + ' Z';
  };
  return { names, pools, labels, counts, shares, peak, genreTip, step, labelAt, at, curve };
}

function Radar({ year, prior, radar, open }: {
  year: Year; prior?: Year; radar: ReturnType<typeof genreRadar>; open: OpenMedia;
}) {
  const { names, pools, labels, counts, shares, peak, genreTip, step, labelAt, at, curve } = radar;
  const [selection, show] = useState<{ genre: number; series?: number }>();
  const actions = (genre: number) => ({
    onClick: () => show({ genre }),
    onContextMenu: (event: React.MouseEvent) => {
      event.preventDefault();
      show({ genre, series: 0 });
    },
  });
  return (
    <section>
      <h3>Genres · % of completed titles</h3>
      <YearLegend year={year} prior={prior} lifetime />
      {names.length >= 3 && (
        <svg className="as-radar" viewBox="0 0 500 340" aria-label={`Largest genre share: ${Math.round(peak * 100)}%`}>
          <g fill="none" stroke="var(--border)">
            {[0.25, 0.5, 0.75, 1].map(t => (
              <circle key={t} cx="250" cy="170" r={130 * t} />
            ))}
            {names.map((name, i) => (
              <line key={name} x1="250" y1="170" x2={250 + Math.sin(i * step) * 136}
                y2={170 - Math.cos(i * step) * 136} strokeOpacity=".65" />
            ))}
          </g>
          {pools.map(
            (pool, j) =>
              pool.length > 0 && (
                <path
                  key={j}
                  data-series={j}
                  fillOpacity=".2"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  stroke={seriesColors[j]}
                  fill={seriesColors[j]}
                  d={curve(shares[j]!)}
                />
              ),
          )}
          {names.map((n, i) => {
            const label = labelAt(n, i).join(',');
            return (
              <g key={n} tabIndex={0} {...genreTip(i)} data-tooltip-help={undefined}
                role="button" aria-haspopup="dialog" {...actions(i)}
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    show({ genre: i });
                  }
                }}>
                <path fill="transparent" d={`M250 170 L${at(i - 0.5, 137)} A137 137 0 0 1 ${at(i + 0.5, 137)} Z`} />
                <path fill="none" stroke="transparent" strokeWidth="12" d={`M${at(i, 136)} L${label}`} />
                <text textAnchor="middle" dominantBaseline="middle" transform={`translate(${label})`}>
                  {n}
                </text>
              </g>
            );
          })}
        </svg>
      )}
      {names.length < 3 && names.map((name, i) => (
        <button type="button" key={name} {...genreTip(i)} aria-haspopup="dialog" {...actions(i)}>{name}</button>
      ))}
      {selection && (
        <CategoryDetails label={`Genres · ${names[selection.genre]}`} open={open} close={() => show(undefined)}
          items={(selection.series === undefined ? year.titles : pools[selection.series]!)
            .filter(media => media.genres?.includes(names[selection.genre]!))
            .sort((a, b) => a.title.localeCompare(b.title))
            .map(media => ({ media }))}>
          {selection.series !== undefined && (
            <div className="as-controls">
              {labels.map((label, series) => label && (
                <button key={label} type="button" aria-pressed={selection.series === series}
                  onClick={() => show({ ...selection, series })}>
                  {label} ({counts[series]![selection.genre]})
                </button>
              ))}
            </div>
          )}
        </CategoryDetails>
      )}
    </section>
  );
}
export function Review({
  archive,
  rows,
  config: c,
  today,
  patch,
  open,
  inspect,
}: {
  archive: Archive;
  rows: Row[];
  config: Config;
  today: string;
  patch: (p: Partial<Config>) => void;
  open: OpenMedia;
  inspect: (periods: Detail[], index: number) => void;
}) {
  const end = Math.min(c.year, Number(today.slice(0, 4))) + '-12-31';
  const cutoff = end < today ? end : today;
  const y = annual(rows, archive, c, cutoff);
  const canCompare = rows.some(row => row.day < `${y.label}-01-01`);
  const p = canCompare && c.compare ? annual(rows, archive, c, months(cutoff, -12)) : undefined;
  const title = `${archive.name}’s ${cutoff.slice(0, 4)} in Review`;
  const lifetime = [
    ...new Map(rows.filter((r) => r.done && r.media).map((r) => [r.media!.id, r.media!])).values(),
  ];
  const years = [
    ...new Set([Number(today.slice(0, 4)), c.year, ...rows.map((r) => Number(r.day.slice(0, 4)))]),
  ].sort((a, b) => b - a);
  const { prefs: { activitySmoothGenres } } = useToolsPreferences();
  const radar = genreRadar(y, p, lifetime, activitySmoothGenres);
  const caption = cutoff < end ? `Through ${cutoff}` : '';
  const top = Math.max(1, ...y.histogram, ...(p?.histogram ?? []));
  const [bucket, setBucket] = useState<{ index: number; previous: boolean }>();
  const selectedYear = bucket?.previous && p ? p : y;
  return (
    <>
      <div className="as-controls as-review-controls">
        <Select
          label="Year"
          options={years.map(String)}
          value={String(c.year)}
          onChange={(v) => patch({ year: Number(v) })}
        />
        <Select label="Monthly chart" options={metrics} value={c.metric} onChange={(metric) => patch({ metric })} />
        {canCompare && (
          <label className="as-compare-year">
            <input type="checkbox" checked={c.compare} onChange={() => patch({ compare: !c.compare })} />
            Compare previous year
          </label>
        )}
      </div>
      <Card title={title} year={y} prior={p} caption={caption} metric={c.metric} radar={radar} />
      {Object.entries(statSections).map(([section, keys]) => (
        <section className="as-stats" key={section}>
          <h3>{section}</h3>
          {keys.map(k => {
            const daily = k === 'Episodes' ? 'Episodes/day' : k === 'Chapters' ? 'Chapters/day' : undefined;
            return (
              <div key={k}>
                {statLabel(k)}
                <strong>
                  {y.stats[k] ?? '—'}<small>{statSuffix(y, k)}</small>{' '}
                  {p && <small data-change={changeDirection(y.stats[k], p.stats[k])}>{delta(y.stats[k], p.stats[k])}</small>}
                </strong>
                {daily && (
                  <small className="as-daily">
                    {y.stats[daily]}/day{' '}
                    {p && <span data-change={changeDirection(y.stats[daily], p.stats[daily])}>{delta(y.stats[daily], p.stats[daily])}</span>}
                  </small>
                )}
              </div>
            );
          })}
        </section>
      ))}
      {y.busiest && (
        <button type="button" className="as-day-link" aria-haspopup="dialog"
          onClick={() => {
            const periods = y.daysWithActivity();
            inspect(periods, periods.findIndex(d => d.start === y.busiest![0]));
          }}>
          Busiest day: <span>{y.busiest[0]} · {y.busiest[1].length} events</span>
        </button>
      )}
      <div className="as-grid">
        {(['ANIME', 'MANGA'] as const).map((type) => {
          const finished = y.finish.filter((r) => r.media?.type === type);
          return (
            <section key={type}>
              <h3>Top five · {type.toLowerCase()}</h3>
              {y.rated
                .filter((m) => m.type === type)
                .slice(0, 5)
                .map((m) => (
                  <div className="as-controls as-ranked-title" key={m.id}>
                    <b>{y.score(m)}</b>
                    <Poster media={m} open={open} />
                  </div>
                ))}
              {finished.length > 0 && (
                <div className="as-card-footer">
                  {[finished[0]!, finished[finished.length - 1]!].map((row, i) => (
                    <div key={i}>
                      <span>{i === 0 ? 'First' : 'Last'}</span>
                      <Poster inline media={row.media!} open={open} />
                      <time dateTime={row.day}>{row.day}</time>
                    </div>
                  ))}
                </div>
              )}
            </section>
          );
        })}
        <Radar year={y} prior={p} radar={radar} open={open} />
        <section>
          <h3>Score distribution</h3>
          <YearLegend year={y} prior={p} />
          <div className="as-hist">
            {y.histogram.map((n, i) => (
              <button
                key={i}
                type="button"
                aria-haspopup="dialog"
                onClick={event => setBucket({
                  index: i,
                  previous: !!p && (event.target instanceof Element && event.target.getAttribute('data-series') === '1'
                    || (!n && !!p.histogram[i])),
                })}
                {...tip(
                  `${scoreRange(i)}${p ? ` · ${p.label}: ${p.histogram[i]}` : ''} · ${y.label}: ${n}`,
                )}
              >
                {p && <i data-series="1" style={{ height: `${(p.histogram[i]! / top) * 90}%`, background: seriesColors[1] }} />}
                <i data-series="2" style={{ height: `${(n / top) * 90}%`, background: seriesColors[2] }} />
                <small>{scoreLimits[i]}</small>
              </button>
            ))}
          </div>
          {bucket && (
            <Modal label={`Score distribution · ${scoreRange(bucket.index)}`} className="modal-wide as-panel as-details"
              onClose={() => setBucket(undefined)}>
              <h3>Score distribution · {scoreRange(bucket.index)}</h3>
              <div className="as-controls">
                {[p, y].map(year => year && (
                  <button key={year.label} type="button" aria-pressed={year === selectedYear}
                    onClick={() => setBucket({ ...bucket, previous: year === p })}>
                    {year.label} ({year.histogram[bucket.index]})
                  </button>
                ))}
              </div>
              <TitleList open={open} items={selectedYear.scoreGroups[bucket.index]!.map(media => ({
                media, note: `${selectedYear.score(media)}/100`,
              }))} />
            </Modal>
          )}
          {y.differences.length > 0 && (
            <div className="as-card-footer">
              <strong>Largest differences from the community mean</strong>
              {y.differences.map(({ media, personal, mean }) => (
                <div key={media.type}>
                  <span>{media.type === 'ANIME' ? 'Anime' : 'Manga'}</span>
                  <Poster inline media={media} open={open} />
                  <span>{personal} vs {mean} ({delta(personal, mean)})</span>
                </div>
              ))}
            </div>
          )}
        </section>
        {categories.map((k) => <CategoryPie key={k} kind={k} titles={y.titles} open={open} />)}
      </div>
    </>
  );
}
