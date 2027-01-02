import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { group, metrics, sum, type Metric, type Row } from './count';
import { Poster, Select, summary, tip, type Detail, type Inspect, type OpenMedia } from './details';
import {
  add,
  days,
  defaults,
  groups,
  baselinePoints,
  months,
  periods,
  points,
  weekday,
  type Baseline,
  type Grain,
  type Range,
  type Reset,
  type Series,
} from './periods';

export type Chart = Range & {
  baseline: Baseline;
  grain: Grain;
  reset: Reset;
  week: number;
  metric: Metric;
  view: string;
  style: string;
};
type Props = {
  rows: Row[];
  config: Chart;
  patch: (p: Partial<Chart>) => void;
  inspect: Inspect;
  open: OpenMedia;
  covered: (d: string) => boolean;
};
const colors = [
  '#377de8',
  '#ee8755',
  '#139e88',
  '#b36ed9',
  '#db5175',
  '#929f30',
  '#8972ee',
  '#bd8136',
  '#009ac4',
  '#bc529b',
  '#66ad49',
  '#df6350',
  '#797eae',
  '#13b8ad',
  '#ce9d20',
  '#a75e4e',
];
const labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const span = (r: Range) => (r.start === r.end ? r.start : `${r.start} – ${r.end}`);
const total = (s: Series, m: Metric) => s.buckets.reduce((n, b) => n + sum(b.rows, m), 0);
function PeriodPicker({ label, children, setHighlight }: {
  label: string;
  children: ReactNode;
  setHighlight: (key: string) => void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'hover' | 'pinned' | null>(null);
  const open = mode !== null;
  useLayoutEffect(() => {
    if (!open) {
      setHighlight('');
      return;
    }
    function place() {
      const rect = root.current!.getBoundingClientRect();
      const box = panel.current!;
      const below = window.innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const up = below < 300 && above > below;
      box.style.left = `${Math.min(0, window.innerWidth - rect.left - box.offsetWidth - 12)}px`;
      box.style.top = up ? 'auto' : '100%';
      box.style.bottom = up ? '100%' : 'auto';
      box.style.maxHeight = `${Math.min(window.innerHeight * 0.6, up ? above : below)}px`;
    }
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place);
    };
  }, [open, setHighlight]);
  useEffect(() => {
    if (!open) return;
    function dismiss(e: Event) {
      if (!root.current?.contains(e.target as Node)) setMode(null);
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (root.current?.contains(document.activeElement)) trigger.current?.focus();
      setMode(null);
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <div className="as-picker" ref={root}
      onPointerEnter={e => { if (e.pointerType === 'mouse' && !open) setMode('hover'); }}
      onPointerLeave={() => { if (mode === 'hover') setMode(null); }}>
      <button type="button" ref={trigger} aria-expanded={open} aria-controls={id}
        onClick={() => setMode(mode === 'pinned' ? null : 'pinned')}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> {label}
      </button>
      <div ref={panel} id={id} hidden={!open} className="as-picker-panel"
        onFocus={() => setMode('pinned')}>
        {children}
      </div>
    </div>
  );
}

function Activity({
  all,
  baseline,
  metric,
  style,
  inspect,
  patch,
  reset,
}: {
  all: Series[];
  baseline: Baseline;
  metric: Metric;
  style: string;
  inspect: Inspect;
  patch: Props['patch'];
  reset: Reset;
}) {
  const [selected, setSelected] = useState<string[]>();
  const [hidden, setHidden] = useState<string[]>([]);
  const [solo, setSolo] = useState('');
  const [highlight, setHighlight] = useState('');
  const [query, setQuery] = useState('');
  const keys = selected ?? defaults(all);
  const chosen = all.filter((s) => keys.includes(s.key));
  const visible = chosen.filter((s) => (solo ? s.key === solo : !hidden.includes(s.key)));
  const cumulative = style === 'Cumulative';
  const bars = style === 'Bars' && visible.length <= 4;
  const canCompare = all.filter(s => s.complete).length >= 2;
  const base = useMemo(() => baselinePoints(all, metric, cumulative, baseline), [all, metric, cumulative, baseline]);
  const data = visible.map((s) => points(s, metric, cumulative));
  const count = Math.max(1, ...all.map((s) => (s.buckets[s.buckets.length - 1]?.x ?? 0) + 1));
  const max = Math.max(1, ...base.values(), ...data.map((d) => Math.max(0, ...d.values())));
  const plot = useRef<HTMLDivElement>(null);
  const [panelWidth, setPanelWidth] = useState(740);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setPanelWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(plot.current!);
    return () => observer.disconnect();
  }, []);
  const width = Math.max(panelWidth, Math.min(18000, count * (bars ? 32 : 10)), 320);
  const step = (width - 80) / count;
  const x = (i: number) => 52 + step * (i + 0.5);
  const y = (v: number) => 254 - (v / max) * 224;
  function line(d: Map<number, number>) {
    let last = -2;
    return [...d]
      .map(([i, v]) => {
        const cmd = last === i - 1 ? 'L' : 'M';
        last = i;
        return `${cmd}${x(i)},${y(v)}`;
      })
      .join(' ');
  }
  const color = (s: Series) => colors[chosen.indexOf(s)]!;
  function pick(next?: string[]) {
    setSelected(next);
    setHidden([]);
    setSolo('');
  }
  const title = (s: Series) =>
    reset === 'Year'
      ? s.key.slice(0, 4)
      : reset === 'Month'
        ? s.key.slice(0, 7)
        : reset === 'Off'
          ? 'All dates'
          : s.key;
  const ticks = new Map<number, string>();
  for (const s of all)
    for (const b of s.buckets) {
      const d =
        reset === 'Week'
          ? labels[weekday(b.start)]!
          : reset === 'Month'
            ? String(b.x + 1)
            : reset === 'Year'
              ? b.start.slice(5)
              : b.start;
      if (!ticks.has(b.x)) ticks.set(b.x, d);
    }
  const periodLegend = (
    <div className="as-controls">
      {chosen.map((s) => (
        <span
          key={s.key}
          className="as-key"
          onMouseEnter={() => setHighlight(s.key)}
          onMouseLeave={() => setHighlight('')}
        >
          <button
            onFocus={() => setHighlight(s.key)}
            onBlur={() => setHighlight('')}
            aria-pressed={visible.includes(s)}
            onClick={() => {
              setSolo('');
              setHidden(hidden.includes(s.key) ? hidden.filter((k) => k !== s.key) : [...hidden, s.key]);
            }}
          >
            <b style={{ color: color(s) }}>●</b> {title(s)}
            {!s.complete ? ' *' : ''} · {total(s, metric)} {metric.toLowerCase()}
          </button>
          {chosen.length > 1 && (
            <button onClick={() => setSolo(solo === s.key ? '' : s.key)}>
              {solo === s.key ? 'Restore' : 'Solo'}
            </button>
          )}
        </span>
      ))}
      {base.size > 0 && (
        <span>
          <svg aria-hidden="true" width="30" height="12">
            <path d="M0 7 H30" stroke="var(--text-muted)" strokeDasharray="5 5" strokeWidth="2" />
          </svg>{' '}
          {baseline} of complete periods
        </span>
      )}
    </div>
  );
  return (
    <>
      <div className="as-controls">
        <Select
          label="Chart"
          options={['Line', 'Bars', 'Cumulative']}
          value={style}
          onChange={(style) => patch({ style })}
        />
        {reset !== 'Off' && (
          <PeriodPicker label={`Periods · ${visible.length} visible · ${chosen.length}/${all.length} selected`}
            setHighlight={setHighlight}>
            <div className="as-controls">
              <input
                aria-label="Search periods"
                placeholder="Search periods"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <button onClick={() => pick([])}>Clear</button>
              <button onClick={() => pick(all.slice(-1).map((s) => s.key))}>Latest</button>
              <button onClick={() => pick()}>Restore defaults</button>
              <button onClick={() => pick(all.slice(-16).map((s) => s.key))}>
                {all.length <= 16 ? 'Show all' : 'Latest 16'}
              </button>
            </div>
            {chosen.length >= 16 && (
              <p>16-period limit. Uncheck a period to add another. The baseline is separate.</p>
            )}
            <div className="as-options">
              {all
                .filter((s) => span(s).includes(query))
                .map((s) => (
                  <label key={s.key}>
                    <input
                      type="checkbox"
                      checked={keys.includes(s.key)}
                      disabled={chosen.length >= 16 && !keys.includes(s.key)}
                      onChange={() =>
                        pick(keys.includes(s.key) ? keys.filter((k) => k !== s.key) : [...keys, s.key])
                      }
                    />
                    {span(s)} {s.complete ? '' : '(partial)'} · {total(s, metric)} {metric.toLowerCase()}
                  </label>
                ))}
            </div>
            {periodLegend}
          </PeriodPicker>
        )}
        {canCompare && (
          <div className="as-select">
            Baseline
            <div className="filter-chip-segmented" role="group" aria-label="Baseline">
              {(['Off', 'Mean', 'Median'] as const).map(mode => (
                <button key={mode} type="button" aria-pressed={baseline === mode}
                  className={baseline === mode ? 'active' : ''}
                  {...tip(mode === 'Off' ? 'Hide the baseline' :
                    `${mode} at each position across all complete periods, including hidden ones. Missing values are skipped.`)}
                  aria-label={mode}
                  onClick={() => patch({ baseline: mode })}>
                  {mode}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {reset === 'Off' && periodLegend}
      {style === 'Bars' && !bars && <p>Showing lines for more than four visible periods.</p>}
      {bars && visible.length === 1 && <p>Solid: first pass · pale: repeats</p>}
      <div className="as-scroll" ref={plot}>
        <svg width={width} height="280" viewBox={`0 14 ${width} 280`} aria-label={`${metric} by period`}>
          {[0, 1, 2, 3, 4].map((i) => (
            <g key={i}>
              <text x="44" textAnchor="end" y={y((max * i) / 4) + 4}>
                {+((max * i) / 4).toFixed(1)}
              </text>
              <path stroke="var(--border)" d={`M52 ${y((max * i) / 4)} H${width - 20}`} />
            </g>
          ))}
          {[...ticks].map(
            ([i, label]) =>
              i % Math.ceil(90 / step) === 0 && (
                <text key={i} x={x(i)} textAnchor="middle" y="277">
                  {label}
                </text>
              ),
          )}
          {/* Wide hit targets sit behind every point so nearby lines never block clicks. */}
          {!bars && visible.map((s, j) => (
            <path key={s.key} d={line(data[j]!)} stroke="transparent" strokeWidth="12" fill="none"
              data-tooltip={`${title(s)}${s.complete ? '' : ' (partial)'} · ${total(s, metric)} ${metric.toLowerCase()}\n${span(s)}`}
              onMouseEnter={() => setHighlight(s.key)}
              onMouseLeave={() => setHighlight('')} />
          ))}
          <path className="as-series" pointerEvents="none" opacity={highlight ? 0.25 : 1}
            fill="none" stroke="var(--text-muted)" strokeDasharray="5 5" strokeWidth="2" d={line(base)} />
          {visible.map((s, j) => {
            const d = data[j]!,
              w = (step * 0.8) / visible.length;
            const detail = s.buckets.map((b) => ({
              ...b,
              label: `${title(s)} · ${span(b)}${b.partial ? ' (partial)' : ''}`,
            }));
            return (
              <g key={s.key} className="as-series" opacity={highlight && highlight !== s.key ? 0.2 : 1}
                fill={color(s)}
                onMouseEnter={() => setHighlight(s.key)}
                onMouseLeave={() => setHighlight('')}
                onFocus={() => setHighlight(s.key)}
                onBlur={() => setHighlight('')}>
                {!bars && <path d={line(d)} stroke={color(s)} strokeWidth={highlight === s.key ? 3 : 2}
                  pointerEvents="none" fill="none" />}
                {detail.map((b, i) => {
                  const v = d.get(b.x);
                  if (v === undefined) return null;
                  const left = x(b.x) - step * 0.4 + j * w;
                  const first =
                    visible.length === 1
                      ? sum(
                          b.rows.filter((r) => !r.repeat),
                          metric,
                        )
                      : v;
                  const click = () => inspect(detail, i);
                  return (
                    <g
                      key={b.x}
                      role="button"
                      tabIndex={0}
                      onClick={click}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          click();
                        }
                      }}
                      {...tip(
                        `${b.label}\n${summary(b.rows)}${cumulative ? `\nRunning total: ${v}` : ''}`,
                      )}
                    >
                      {bars ? (
                        <>
                          <rect x={left} y={y(v)} width={w} height={254 - y(v)} opacity=".38" />
                          <rect x={left} y={y(first)} width={w} height={254 - y(first)} />
                          <rect x={left} y={y(v) - 4} width={w} height={262 - y(v)} fill="transparent" />
                        </>
                      ) : (
                        <>
                          <circle cx={x(b.x)} cy={y(v)} r="3" />
                          <circle cx={x(b.x)} cy={y(v)} r="6" fill="transparent" />
                        </>
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      </div>
      <small>* Partial period · gaps indicate no coverage or no matching calendar date.</small>
    </>
  );
}

type BubbleCell = Detail & { known: boolean; col: number; row: number };

function Bubbles({ rows, config: c, covered, inspect }: Props) {
  const patterns = c.view === 'Patterns';
  const by = group(rows, (r) => (patterns ? `${weekday(r.day)}:${r.hour}` : r.day));
  const cells: BubbleCell[] = [];
  const offset = (weekday(c.start) - c.week + 7) % 7;
  const known = new Set<number>();
  for (let i = 0; i <= days(c.start, c.end); i++) {
    const date = add(c.start, i);
    if (covered(date)) known.add(weekday(date));
    if (!patterns)
      cells.push({
        label: date,
        start: date,
        end: date,
        rows: by.get(date) ?? [],
        known: covered(date),
        col: Math.floor((i + offset) / 7),
        row: (i + offset) % 7,
      });
  }
  if (patterns)
    for (let i = 0; i < 168; i++) {
      const row = Math.floor(i / 24),
        col = i % 24,
        d = (row + c.week) % 7;
      cells.push({
        start: c.start,
        end: c.end,
        label: `${labels[d]} ${col}:00`,
        rows: by.get(`${d}:${col}`) ?? [],
        known: known.has(d),
        row,
        col,
      });
    }
  return <BubbleGrid key={c.view} cells={cells} config={c} inspect={inspect} />;
}

function bubbleScale(max: number) {
  if (!max) return [];
  const ticks = [0.1, 0.4, 0.8].map(fraction => {
    const target = Math.max(1, max * fraction);
    const unit = 10 ** Math.floor(Math.log10(target));
    return unit * (target >= 5 * unit ? 5 : target >= 2 * unit ? 2 : 1);
  });
  return [...new Set([...ticks, max])];
}

function BubbleGrid({ cells, config: c, inspect }: Pick<Props, 'config' | 'inspect'> & { cells: BubbleCell[] }) {
  const patterns = c.view === 'Patterns';
  const [hover, setHover] = useState<number>();
  const [focus, setFocus] = useState<number>();
  const active = cells[hover ?? focus ?? -1];
  const values = useMemo(() => cells.map(b => sum(b.rows, c.metric)), [cells, c.metric]);
  const max = Math.max(0, ...values);
  const dot = (n: number) => {
    const size = `calc(var(--as-dot-size, 20px) * ${Math.sqrt(n / max)})`;
    return <i style={{ width: size, height: size, '--dot-opacity': 0.35 + 0.55 * n / max } as CSSProperties} />;
  };
  return (
    <div className={patterns ? 'as-patterns' : 'as-calendar'}>
      {patterns && (
        <p>Logging time in your selected timezone, not necessarily viewing or reading time.</p>
      )}
      <div className="as-scroll">
        <div className="as-bubbles" data-highlighting={active ? '' : undefined}>
          {labels.map((_, i) => (
            <small key={i} data-axis={active?.row === i ? '' : undefined} style={{ gridColumn: 1, gridRow: i + 2 }}>
              {labels[(c.week + i) % 7]}
            </small>
          ))}
          {cells.map((b, i) => {
            const n = values[i]!;
            return (
              <button
                key={i}
                data-peak={n && n === max ? '' : undefined}
                data-axis={active && (active.row === b.row || active.col === b.col) ? '' : undefined}
                data-active={active === b ? '' : undefined}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(undefined)}
                onFocus={e => { if (e.target.matches(':focus-visible')) setFocus(i); }}
                onBlur={() => setFocus(undefined)}
                style={{ gridColumn: b.col + 2, gridRow: b.row + 2 }}
                onClick={() => inspect(cells, i)}
                {...tip(`${b.label}\n${!b.known && !b.rows.length ? 'No coverage' : summary(b.rows)}`)}
              >
                {n ? dot(n) : b.known || b.rows.length ? <i className="as-zero" /> : '–'}
              </button>
            );
          })}
          {cells
            .filter((b) => (patterns ? b.row === 0 : b.row === 0 && b.col % 5 === 0))
            .map((b) => (
              <small key={b.col} data-axis={active?.col === b.col ? '' : undefined}
                style={{ gridColumn: b.col + 2, gridRow: 1, justifySelf: patterns ? 'center'
                  : b.col > 0 && b.col + 2 > cells[cells.length - 1]!.col ? 'end' : 'start' }}>
                {patterns ? b.col : b.start.slice(0, 7)}
              </small>
            ))}
        </div>
      </div>
      <div className="as-controls as-scale">
        {bubbleScale(max).map((n) => n === max ? (
          <button key={n} type="button" className="as-peak" aria-haspopup="dialog"
            aria-label={`Open maximum: ${n} ${c.metric.toLowerCase()}`}
            onClick={() => {
              const peaks = cells.filter((_, i) => values[i] === max);
              if (peaks.length === 1) inspect(cells, values.indexOf(max));
              else inspect(peaks, 0);
            }}>
            {dot(n)} {n.toLocaleString()}
          </button>
        ) : (
          <span key={n}>
            {dot(n)} {n.toLocaleString()}
          </span>
        ))}{' '}
        {c.metric} · ○ zero · – no coverage
      </div>
    </div>
  );
}
const mediaFilters = [
  ['Activity', '●'],
  ['Repeat', '↻'],
  ['Pause', '‖'],
  ['Completion', '✓'],
] as const;
type MediaFilter = (typeof mediaFilters)[number][0];

function mediaEventType(row: Row): MediaFilter {
  if (row.done) return 'Completion';
  if (row.status.startsWith('paused')) return 'Pause';
  return row.repeat ? 'Repeat' : 'Activity';
}

function mediaMarker(rows: Row[]) {
  const repeat = rows.some(r => r.repeat);
  const status = rows.some(r => r.done) ? '✓' : rows.some(r => r.status.startsWith('paused')) ? '‖' : '';
  return repeat ? `↻${status}` : status || '●';
}

function Media({ rows, config, open, inspect }: Props) {
  const [search, setSearch] = useState('');
  const [hidden, setHidden] = useState<MediaFilter[]>([]);
  const [limit, setLimit] = useState(70);
  const duration = days(config.start, config.end);
  const monthBreaks = useMemo(() => {
    if (!(duration > 0)) return undefined;
    const stops = [];
    for (let day = months(`${config.start.slice(0, 7)}-01`, 1); day <= config.end; day = months(day, 1)) {
      // The boundary falls halfway between the last and first day markers.
      const x = (100 * (days(config.start, day) - 0.5)) / duration;
      stops.push(`transparent ${x}%, var(--surface) ${x}% calc(${x}% + 2px), transparent 0`);
    }
    return stops.length ? `linear-gradient(to right, ${stops.join(', ')})` : undefined;
  }, [config.start, config.end, duration]);
  const titles = [
    ...group(
      rows.filter(r => r.media?.title.toLowerCase().includes(search.toLowerCase()) &&
        !hidden.includes(mediaEventType(r)) && !(r.repeat && hidden.includes('Repeat'))),
      (r) => r.media!.id,
    ).values(),
  ];
  return (
    <>
      <input
        aria-label="Search titles"
        placeholder="Search titles"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <p className="as-media-legend" role="group" aria-label="Filter media events">
        {mediaFilters.map(([type, icon]) => (
          <span key={type}>
            <button type="button" aria-pressed={!hidden.includes(type)}
              onClick={() => setHidden(prev => prev.includes(type)
                ? prev.filter(value => value !== type) : [...prev, type])}>
              <span aria-hidden="true">{icon}</span> {type}
            </button>
            {' · '}
          </span>
        ))}
        {span(config)}
      </p>
      <div className="as-media-tracks">
      {titles.slice(0, limit).map((items) => {
        const m = items[0]!.media!;
        const parts = [...group(items, (r) => r.day)].sort(([a], [b]) => a.localeCompare(b)).map(([day, rows]) => ({
          label: `${m.title} · ${day}`,
          start: day,
          end: day,
          rows,
        }));
        const positions = parts.map(p => duration ? 100 * days(config.start, p.start) / duration : 50);
        // Split overlapping hit areas halfway between dates, independent of the visible marker.
        const hitArea = (i: number) => {
          const x = positions[i]!;
          const before = i ? `min(14px, ${(x - positions[i - 1]!) / 2}%)` : '14px';
          const after = i + 1 < positions.length ? `min(14px, ${(positions[i + 1]! - x) / 2}%)` : '14px';
          return { left: `calc(${x}% - ${before})`, paddingLeft: before, paddingRight: after };
        };
        return (
          <div className="as-entry" key={m.id}>
            <Poster media={m} open={open} />
            <div className="as-track">
              <div className="as-track-range" style={{ backgroundImage: monthBreaks }}>
              {parts.map((p, i) => (
                <button
                  key={i}
                  {...tip(`${p.label}\n${summary(p.rows)}\n${p.rows.map((r) => r.status).join(', ')}`)}
                  style={hitArea(i)}
                  onClick={() => inspect(parts, i)}
                >
                  <span>{mediaMarker(p.rows)}</span>
                </button>
              ))}
              </div>
            </div>
            <button onClick={() => inspect([{ ...config, label: m.title, rows: items }], 0)}>
              {items.length} events
            </button>
          </div>
        );
      })}
      </div>
      {limit < titles.length && (
        <div className="as-controls as-media-pagination">
          <button type="button" onClick={() => setLimit(limit + 70)}>Show more</button>
          <button type="button" onClick={() => setLimit(titles.length)}>Show all</button>
        </div>
      )}
    </>
  );
}
const viewHelp = {
  Activity: 'Chart a metric over time and overlay periods to compare them.',
  Calendar: 'See activity by day. Larger dots mean higher values. Click a day for details.',
  Patterns: 'See when you log activity by weekday and hour. Click a dot for details.',
  Media: 'Follow each title over time. Click a marker to see that day’s events.',
};

export function Timeline(props: Props) {
  const { config: c, patch, rows, covered } = props;
  const all = useMemo(() => periods(rows, c, c.grain, c.reset, c.week, covered), [rows, c, covered]);
  const resets = (g: Grain): Reset[] => [
    'Off',
    ...(groups.slice(groups.indexOf(g) + 1) as Exclude<Grain, 'Day'>[]),
  ];
  return (
    <>
      <div className="as-controls">
        {Object.entries(viewHelp).map(([view, help]) => (
          <button key={view} data-tooltip-help data-tooltip-focus data-tooltip={help}
            aria-pressed={c.view === view} onClick={() => patch({ view })}>
            {view}
          </button>
        ))}
        {c.view !== 'Media' && (
          <Select
            label="Metric"
            options={metrics}
            value={c.metric}
            onChange={(metric) => patch({ metric })}
          />
        )}
        {c.view === 'Activity' && (
          <>
            <Select
              label="Group by"
              options={groups}
              value={c.grain}
              onChange={(grain) =>
                patch({ grain, reset: resets(grain).includes(c.reset) ? c.reset : 'Off' })
              }
            />
            <Select
              label="Reset every"
              options={resets(c.grain)}
              value={c.reset}
              onChange={(reset) => patch({ reset })}
            />
          </>
        )}
      </div>
      {c.view === 'Activity' ? (
        <Activity
          key={`${c.reset}${c.start}${c.end}${c.week}`}
          all={all}
          {...c}
          inspect={props.inspect}
          patch={patch}
        />
      ) : c.view === 'Media' ? (
        <Media {...props} />
      ) : (
        <Bubbles {...props} />
      )}
    </>
  );
}
