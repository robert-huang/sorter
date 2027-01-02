import { useState } from 'react';
import Papa from 'papaparse';
import { Modal } from '../../components/Modal';
import {
  interval,
  type ActivityMedia,
  type Correction,
} from '../../lib/importers/anilist/activityHistory';
import type { ToolPanelProps } from '../toolTypes';
import { clock, group, included, sum, type Row } from './count';
import type { Range } from './periods';

export type OpenMedia = ToolPanelProps['onOpenMedia'];
export type Detail = Range & { label: string; rows: Row[] };
export type Inspect = (periods: Detail[], index: number) => void;
export function download(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
const metricHelp = 'Episodes and Chapters count progress. Minutes uses known episode runtimes.\nCompletions counts finished runs. List events counts updates, including plans and pauses.';
const selectHelp = {
  Year: 'Choose the calendar year to review. The current year includes activity through today.',
  'Monthly chart': metricHelp,
  Metric: metricHelp,
  'Group by': 'Choose how much time each point or bar represents. For example, Week adds up activity for each week.',
  'Reset every': 'Off shows one continuous timeline. Choose a period to overlay each one from its start.\nFor example, group by Month and reset every Year to compare years month by month.',
  Chart: 'Line and Bars show totals for each interval. Cumulative shows a running total that starts over for each period.',
  Status: 'Show all updates or only one AniList action, such as completing a title or logging an episode.',
  Source: 'Live shows updates retrieved from AniList. Archive shows updates recovered from saved history. All sources includes both.',
};

export function Select<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: keyof typeof selectHelp;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <label className="as-select" data-tooltip-help data-tooltip={selectHelp[label]}>
      {label}
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    </label>
  );
}
export function Poster({ media, open, inline = false }: { media: ActivityMedia; open: OpenMedia; inline?: boolean }) {
  return (
    <a
      className={inline ? undefined : 'as-poster'}
      {...(inline ? {} : tip(media.title))}
      target="_blank"
      rel="noreferrer"
      href={`https://anilist.co/${media.type.toLowerCase()}/${media.id}`}
      onClick={(e) => {
        if (!e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          open(media.id, media.title);
        }
      }}
    >
      {!inline && media.cover && <img src={media.cover} loading="lazy" alt="" />}
      <span>{media.title}</span>
    </a>
  );
}
export function summary(rows: Row[]) {
  const titles = new Set(
    rows
      .filter(included)
      .map((r) => r.media?.id)
      .filter(Boolean),
  ).size;
  const inferred = rows.reduce((n, r) => n + r.inferred, 0);
  return `${titles} titles · ${sum(rows, 'Episodes')} episodes · ${sum(rows, 'Minutes')} min · ${sum(rows, 'Chapters')} chapters\n${sum(rows, 'Completions')} completions · ${sum(rows, 'List events')} events · ${inferred} inferred units`;
}
export const tip = (text: string) => ({
  'data-tooltip-help': true,
  'data-tooltip-focus': true,
  'data-tooltip': text,
  'aria-label': text,
});
function eventLabel(r: Row) {
  const status = r.status.replace(/ (episode|chapter)$/i, '');
  const action = /^plans to (watch|read)$/i.test(status)
    ? 'Added to planning'
    : status.charAt(0).toUpperCase() + status.slice(1);
  const progress = r.effective || r.correction || r.progress;
  if (!progress) return action;
  const unit = r.media ? (r.media.type === 'ANIME' ? 'Episode' : 'Chapter')
    : /episode/i.test(r.status) ? 'Episode' : /chapter/i.test(r.status) ? 'Chapter' : 'Unit';
  return `${action} · ${unit}${/[–,-]/.test(progress) ? 's' : ''} ${progress}${r.inferred ? ' (inferred)' : ''}`;
}

function Event({ row: r, zone }: { row: Row; zone: string }) {
  const time = clock(zone);
  const stamp = time(r.time);
  const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[Number(r.day.slice(5, 7)) - 1];
  const date = `${month} ${Number(r.day.slice(8))}, ${stamp.slice(11, 16)}`;
  return (
    <div className="as-event">
      <strong>
        {r.unavailable ? <span {...tip(stamp)}>{date}</span> : (
          <a {...tip(stamp)} href={`https://anilist.co/activity/${r.id}`} target="_blank" rel="noreferrer">
            {date}
          </a>
        )}
      </strong>
      {' · '}{eventLabel(r)}{r.corrected && ' · corrected'}
      {r.excluded ? ' · excluded' : !r.active ? ' · not counted as an event' : ''}
      <details>
        <summary>Details</summary>
        <div>
          {r.origin} · last seen {time(r.observed)} {r.reason.join(' · ')}
        </div>
        <div>Counted: {r.units} {r.inferred ? 'inferred' : 'explicit'} {r.units === 1 ? 'unit' : 'units'}</div>
        {r.evidence.map((e, i) => (
          <div key={i}>
            #{e.id} · {e.media?.title} · {e.source} · {time(e.observed)} · {e.original ?? time(e.time)} ·{' '}
            {e.status} {e.progress}
          </div>
        ))}
      </details>
    </div>
  );
}
export function PeriodModal({
  periods,
  index,
  change,
  close,
  open,
  log,
  zone,
}: {
  periods: Detail[];
  index: number;
  change: (i: number) => void;
  close: () => void;
  open: OpenMedia;
  log: (p: Detail) => void;
  zone: string;
}) {
  const d = periods[index]!;
  return (
    <Modal label="Period details" className="modal-wide as-panel as-details" onClose={close}>
      <div className="as-controls">
        <button aria-label="Previous period" disabled={!index} onClick={() => change(index - 1)}>
          ←
        </button>
        <strong>{d.label}</strong>
        <button
          aria-label="Next period"
          disabled={index === periods.length - 1}
          onClick={() => change(index + 1)}
        >
          →
        </button>
        <button onClick={() => log(d)}>View in Activity Log</button>
      </div>
      <p className="as-activity-summary">{summary(d.rows)}</p>
      {(['ANIME', 'MANGA', undefined] as const).map((type) => {
        const groups = group(
          d.rows.filter((r) => r.media?.type === type),
          (r) => r.media?.id,
        );
        return (
          groups.size > 0 && (
            <section key={type ?? 'other'}>
              <h3 className="as-media-heading">{type ?? 'Missing media'}</h3>
              {[...groups].map(([id, rows]) => {
                const m = rows[0]!.media;
                return (
                  <div key={id ?? 0} className="as-entry">
                    {m && <Poster media={m} open={open} />}
                    <details>
                      <summary>
                        {rows.map(eventLabel).join(' · ')}
                        {m?.type === 'ANIME' &&
                          (m.minutes ? ` · ${sum(rows, 'Minutes')} min` : ' · runtime unknown')}
                      </summary>
                      {rows.map((r) => (
                        <Event key={r.id} row={r} zone={zone} />
                      ))}
                    </details>
                  </div>
                );
              })}
            </section>
          )
        );
      })}
    </Modal>
  );
}

export function ActivityLog({
  rows,
  zone,
  open,
  correct,
  drill,
  clear,
}: {
  rows: Row[];
  zone: string;
  open: OpenMedia;
  correct: (c: Correction) => void;
  drill?: Detail;
  clear: () => void;
}) {
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('All sources');
  const [status, setStatus] = useState('All statuses');
  const [review, setReview] = useState(false);
  const [limit, setLimit] = useState(80);
  const ids = drill && new Set(drill.rows.map((r) => r.id));
  const filtered = rows.filter(
    (r) =>
      (!ids || ids.has(r.id)) &&
      (source === 'All sources' || source === r.origin) &&
      (status === 'All statuses' || status === r.status) &&
      (!review || r.reason.length) &&
      (r.media?.title ?? 'Missing media').toLowerCase().includes(search.toLowerCase()),
  );
  function csv() {
    const local = clock(zone);
    const text = Papa.unparse(
      filtered.map((r) => ({
        activity: r.id,
        media: r.media?.id,
        title: r.media?.title,
        time: local(r.time),
        zone,
        status: r.status,
        original: r.progress,
        effective: r.effective,
        explicit: r.units - r.inferred,
        inferred: r.inferred,
        minutes: sum([r], 'Minutes'),
        counted: r.active,
        repeat: r.repeat,
        source: r.source,
        lastSeen: local(r.observed),
        notes: r.reason.join('; '),
      })),
      { escapeFormulae: true },
    );
    download('activity.csv', new Blob([text], { type: 'text/csv;charset=utf-8' }));
  }
  return (
    <>
      <div className="as-controls">
        {drill && (
          <button className="as-drill-chip" onClick={clear} aria-label={`Clear filter: ${drill.label}`}>
            <span>{drill.label}</span>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M3 3L9 9M9 3L3 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        )}
        <input
          aria-label="Search media"
          placeholder="Search media"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Select
          label="Status"
          options={['All statuses', ...new Set(rows.map((r) => r.status))]}
          value={status}
          onChange={setStatus}
        />
        <Select
          label="Source"
          options={['All sources', 'live', 'archive']}
          value={source}
          onChange={setSource}
        />
        <label>
          <input type="checkbox" checked={review} onChange={() => setReview(!review)} /> Needs review
        </label>
        <button disabled={!filtered.length} onClick={csv}>
          Export CSV
        </button>
      </div>
      <p className="as-activity-summary">{summary(filtered)}</p>
      {filtered.slice(0, limit).map((r) => {
        const save = (excluded: boolean, progress?: string) =>
          correct({ id: r.id, excluded, progress, observed: Math.floor(Date.now() / 1000) });
        return (
          <div key={r.id} className="as-entry">
            {r.media ? <Poster media={r.media} open={open} /> : <span>Missing media</span>}
            <Event row={r} zone={zone} />
            <div className="as-entry-actions">
              <button onClick={() => save(!r.excluded, r.correction)}>
                {r.excluded ? 'Restore' : 'Exclude'}
              </button>
              {/chapter|episode/i.test(r.status) && (
                <button
                  onClick={() => {
                    const v = window.prompt(
                      'Progress (e.g. 4 or 4-9). Leave blank to restore original.',
                      r.progress ?? '',
                    );
                    if (v === null) return;
                    if (v && !interval(v))
                      return window.alert('Enter a positive number or increasing range.');
                    save(!!r.excluded, v || undefined);
                  }}
                >
                  Correct
                </button>
              )}
            </div>
          </div>
        );
      })}
      {filtered.length > limit && (
        <button onClick={() => setLimit(limit + 80)}>Show more ({filtered.length - limit})</button>
      )}
    </>
  );
}
