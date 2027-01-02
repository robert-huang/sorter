import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../../components/Modal';
import { TooltipButton } from '../../components/TooltipButton';
import { checkpoint, resolveActivityUser, scanActivity } from '../../lib/importers/anilist/activityApi';
import {
  emptyArchive,
  loadArchive,
  parseArchive,
  previewArchive,
  saveArchive,
  type Archive,
} from '../../lib/importers/anilist/activityHistory';
import { getToolsImportContext } from '../../lib/importers/anilist/toolsImportContext';
import {
  withLastAnilistUsername,
  writeLastAnilistUsername,
} from '../../lib/importers/anilist/lastUsername';
import { ToolUsernameField } from '../ToolUsernameField';
import { useToolsPreferences } from '../../hooks/useToolsPreferences';
import { loadToolsPreferences } from '../toolsPreferences';
import { resolveToolTimezone } from '../weeklyCalendarSettings';
import type { ToolPanelProps } from '../toolTypes';
import { clock, included, reconcile, type Options } from './count';
import { ActivityLog, download, PeriodModal, type Detail } from './details';
import { coverage, days, quick, shortcuts } from './periods';
import { Timeline, type Chart } from './Timeline';
import { Review } from './Review';
import './activity.css';

type Settings = Options &
  Chart & {
    username: string;
    account: number;
    tab: string;
    historical: boolean;
    year: number;
    compare: boolean;
  };
const key = 'tools:activitySummary:v1';
const tabHelp = {
  'Year in Review': 'See your yearly highlights, compare with the previous year and save a summary image.',
  Timeline: 'Explore activity over a date range by period, day, time of day or title.',
  'Activity Log': 'Browse individual AniList events in chronological order.',
};
function settings(): Settings {
  const { weeklyCalendarTimezone, activityWeekStart: week } = loadToolsPreferences();
  const zone = resolveToolTimezone(weeklyCalendarTimezone);
  const today = clock(zone)(Date.now() / 1000).slice(0, 10);
  const defaults: Settings = {
    username: withLastAnilistUsername(''),
    account: 0,
    zone,
    week,
    tab: 'Year in Review',
    recovered: true,
    inferred: true,
    year: Number(today.slice(0, 4)) - 1,
    historical: false,
    compare: true,
    ...quick('Last year', today, week, today),
    view: 'Activity',
    style: 'Line',
    baseline: 'Mean',
    reset: 'Off',
    grain: 'Month',
    metric: 'List events',
  };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(key) ?? '{}') };
  } catch {
    return defaults;
  }
}

export function ActivitySummary({ onOpenMedia, dbSyncRevision }: ToolPanelProps) {
  const [form, set] = useState(settings);
  const { prefs: {
    weeklyCalendarTimezone,
    activityWeekStart: week,
    activityIncludeRecovered: recovered,
    activityIncludeInferred: inferred,
    activityHistoricalScores: historical,
    activityMedium: medium,
    activityRuns: runs,
  } } = useToolsPreferences();
  const zone = resolveToolTimezone(weeklyCalendarTimezone);
  const c = useMemo(() => ({ ...form, zone, week, recovered, inferred, historical }),
    [form, zone, week, recovered, inferred, historical]);
  const [archive, show] = useState<Archive>();
  const [loaded, setLoaded] = useState(false);
  const [confirmRescan, setConfirmRescan] = useState(false);
  const [pending, preview] = useState<{
    local: Archive;
    file: Archive;
    counts: ReturnType<typeof previewArchive>;
  }>();
  const [message, notify] = useState('');
  const [busy, setBusy] = useState(false);
  const [resume, setResume] = useState(false);
  const [detail, inspect] = useState<{ periods: Detail[]; index: number }>();
  const [drill, focus] = useState<Detail>();
  const abort = useRef<AbortController>();
  const patch = (p: Partial<Settings>) => set((prev) => ({ ...prev, ...p }));
  const today = clock(c.zone)(Date.now() / 1000).slice(0, 10);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify({
        ...c, zone: undefined, recovered: undefined, inferred: undefined, historical: undefined,
        medium: undefined, runs: undefined,
      }));
    } catch {
      /* Private mode */
    }
  }, [c]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (!c.account || busy) return;
    let skip = false;
    const ctx = getToolsImportContext();
    Promise.all([loadArchive(ctx, c.account, c.username), checkpoint(ctx, c.account)])
      .then(([a, cp]) => {
        if (!skip) {
          show(a);
          setResume(!!cp);
        }
      })
      .catch((e) => {
        if (!skip) notify(String(e));
      });
    return () => {
      skip = true;
    };
  }, [c.account, c.username, busy, dbSyncRevision]);
  async function run(
    fn: (ctx: ReturnType<typeof getToolsImportContext>, signal: AbortSignal) => Promise<string>,
  ) {
    setConfirmRescan(false);
    setBusy(true);
    notify('Working…');
    const controller = new AbortController();
    abort.current = controller;
    try {
      notify(await fn(getToolsImportContext(), controller.signal));
    } catch (e) {
      notify(controller.signal.aborted ? 'Stopped. Saved pages can be resumed.' : String(e));
    } finally {
      setBusy(false);
      abort.current = undefined;
    }
  }
  function start(mode: 'load' | 'refresh' | 'full' | 'resume' | 'preview', file?: File) {
    void run(async (ctx, signal) => {
      const user =
        (mode === 'resume' || mode === 'load') && c.account
          ? { id: c.account, name: c.username }
          : await resolveActivityUser(ctx, c.username);
      signal.throwIfAborted();
      if (mode === 'load') {
        patch({ account: user.id, username: user.name });
        writeLastAnilistUsername(user.name);
        setLoaded(true);
        focus(undefined);
        return '';
      }
      const a = await loadArchive(ctx, user.id, user.name);
      if (file) {
        const data = parseArchive(await file.text(), user.id);
        preview({ local: a, file: data, counts: previewArchive(a, data) });
        return '';
      }
      patch({ account: user.id, username: user.name });
      writeLastAnilistUsername(user.name);
      await scanActivity(ctx, a, mode === 'preview' ? 'refresh' : mode, signal, notify);
      return 'Activity and current scores updated.';
    });
  }
  const distinctIds = useMemo(() => new Set(archive?.events.map(e => e.id)).size, [archive]);
  const hasData = !!archive && (distinctIds > 0 || archive.scans.length > 0);
  const rows = useMemo(
    () => (loaded && archive ? reconcile(archive, c) : []),
    [loaded, archive, c.zone, c.inferred, c.recovered],
  );
  const filtered = useMemo(
    () =>
      rows.filter(
        (r) =>
          (medium === 'Both' || r.media?.type === medium.toUpperCase()) &&
          (runs === 'All runs' || r.repeat === (runs === 'Repeats')),
      ),
    [rows, medium, runs],
  );
  const dated = useMemo(
    () => (drill ? rows : filtered).filter((r) => r.day >= c.start && r.day <= c.end),
    [drill, rows, filtered, c.start, c.end],
  );
  useEffect(() => focus(undefined), [medium, runs]);
  const covered = useMemo(() => (archive ? coverage(archive, c.zone) : () => false), [archive, c.zone]);
  const review = c.tab === 'Year in Review';
  const last = Math.max(0, ...(archive?.scans ?? []).filter((s) => !s.mediaId).map((s) => s.before));
  return (
    <section className="tool-panel">
      <p className="tool-panel-lead">
        Explore your anime and manga activity over any date range, compare periods, and review yearly highlights.
      </p>
      <form
        className="tool-form-card"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && c.username.trim()) start('load');
        }}
      >
        <div className="tool-field-row tool-field-row-align-center">
          <ToolUsernameField
            label="User"
            disabled={busy}
            value={c.username}
            onChange={(username) => {
              patch({ username, account: 0 });
              show(undefined);
              setLoaded(false);
              setConfirmRescan(false);
              setResume(false);
              notify('');
              focus(undefined);
            }}
          />
          {hasData && (
            <small className="as-scan-stats"
              data-tooltip-help
              data-tooltip="Stored in your AniList database. To transfer via Drive, open Settings → Databases → AniList. Pull before pushing, then pull on the other device."
              tabIndex={0}
            >
              {distinctIds.toLocaleString()} distinct IDs ·{' '}
              {last
                ? `Scanned through ${clock(c.zone)(last)} · refresh overlaps 7 days`
                : 'No complete live scan'}{' '}
              · {c.zone}
            </small>
          )}
        </div>
        <div className="tool-actions">
          <TooltipButton type="submit" className="btn primary" disabled={busy || !c.username.trim()}
            data-tooltip-help data-tooltip="Show saved activity without scanning AniList.">
            Load
          </TooltipButton>
          <TooltipButton type="button" className="btn" disabled={busy || !c.username.trim()}
            data-tooltip-help data-tooltip={resume ? 'Continue the interrupted scan.' :
              'Fetch new activity with seven days of overlap. The first scan reads the full history.'}
            onClick={() => start(resume ? 'resume' : 'refresh')}>
            {resume ? 'Resume scan' : 'Refresh activity'}
          </TooltipButton>
          {busy && (
            <button type="button" className="btn" onClick={() => abort.current?.abort()}>
              Cancel
            </button>
          )}
          {!busy && (last > 0 || resume) && (
            <TooltipButton type="button" className="btn danger"
              data-tooltip-help data-tooltip="Scan the entire AniList activity history again. Click twice to confirm."
              onClick={() => confirmRescan ? start('full') : setConfirmRescan(true)}
              onMouseLeave={() => setConfirmRescan(false)}
              onBlur={() => setConfirmRescan(false)}>
              {confirmRescan ? 'Are you sure?' : 'Full rescan'}
            </TooltipButton>
          )}
          <div className="as-archive-actions">
          <label className="btn as-file">
            Import activity archive
            <input
              aria-label="Import activity archive"
              type="file"
              accept=".json"
              disabled={busy || !c.username.trim()}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) start('preview', file);
              }}
            />
          </label>
          {archive && hasData && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                download(
                  `${archive.name}-activity-history-v1.json`,
                  new Blob([JSON.stringify(archive)], { type: 'application/json' }),
                )
              }
            >
              Export archive
            </button>
          )}
          </div>
        </div>
        {message && (
          <p className="tool-status" role="status">
            {message}
          </p>
        )}
        {!hasData && !busy && (!c.account || archive) && (
          <p className="tool-status">
            {archive && 'No saved activity. '}Use {resume ? 'Resume scan' : 'Refresh activity'} or import an archive.
            The first scan can take several minutes.
          </p>
        )}
      </form>
      <div className="as-panel">
        {pending && (
          <Modal label="Import activity archive" onClose={() => preview(undefined)}>
            <h3>
              Import activity for {pending.local.name} · #{pending.local.account}
            </h3>
            <p>
              {pending.counts.added} new IDs · {pending.counts.matched} matched · {pending.counts.merged}{' '}
              likely merged · {pending.counts.conflicts} IDs with conflicting observations
            </p>
            {pending.file.scans.some((s) => !s.mediaId && s.after === 0) && (
              <p>
                Includes a full activity scan. Refresh only retrieves new activity plus seven days of
                overlap.
              </p>
            )}
            <p>
              {pending.file.scores.length} score snapshots ·{' '}
              {pending.file.events.filter((e) => !e.media).length} missing media ·{' '}
              {pending.file.corrections.length} corrections
            </p>
            <p>Original evidence is retained. This will not edit your list or favourites.</p>
            <div className="as-controls">
              <button onClick={() => preview(undefined)}>Cancel</button>
              <button
                onClick={() => {
                  preview(undefined);
                  void run(async (ctx) => {
                    const interrupted = await checkpoint(ctx, pending.local.account);
                    const superseded =
                      !!interrupted &&
                      pending.file.scans.some(
                        (s) => !s.mediaId && s.after === 0 && s.before >= interrupted.before,
                      );
                    await saveArchive(ctx, pending.file, superseded, pending.local);
                    patch({ account: pending.local.account, username: pending.local.name });
                    return 'Archive merged.';
                  });
                }}
              >
                Merge archive
              </button>
            </div>
          </Modal>
        )}
        {loaded && archive && hasData && (
          <>
            <div className="as-controls as-tabs">
              {Object.entries(tabHelp).map(([tab, help]) => (
                <button
                  key={tab}
                  data-tooltip-help
                  data-tooltip-focus
                  data-tooltip={help}
                  aria-pressed={tab === c.tab}
                  onClick={() => {
                    patch({ tab });
                    focus(undefined);
                  }}
                >
                  {tab}
                </button>
              ))}
              {!review && (
                <div className="as-date-range">
                  {(['start', 'end'] as const).map(k => (
                    <label key={k}>
                      {k === 'start' ? 'Start' : 'End'}
                      <input type="date" aria-label={k === 'start' ? 'Start date' : 'End date'}
                        value={c[k]} onChange={e => {
                          focus(undefined);
                          patch({ [k]: e.target.value });
                        }} />
                    </label>
                  ))}
                  <select
                    className="select-chevron"
                    aria-label="Quick dates"
                    data-tooltip-help
                    data-tooltip="Fill in the start and end dates without changing the chart settings. You can still edit either date."
                    value=""
                    onChange={(e) => {
                      focus(undefined);
                      patch(quick(e.target.value, today, c.week, rows[0]?.day ?? today));
                    }}
                  >
                    <option value="" disabled>Quick dates</option>
                    {shortcuts.map(q => <option key={q}>{q}</option>)}
                  </select>
                </div>
              )}
            </div>
            {review ? (
              <Review
                archive={archive}
                rows={rows.filter(included)}
                config={c}
                patch={patch}
                today={today}
                open={onOpenMedia}
                inspect={(periods, index) => inspect({ periods, index })}
              />
            ) : (
              <>
                {!c.start || !c.end || c.start > c.end || days(c.start, c.end) > 36525 ? (
                  <p>Choose a valid date range up to 100 years.</p>
                ) : c.tab === 'Timeline' ? (
                  <Timeline
                    rows={dated.filter(included)}
                    config={c}
                    patch={patch}
                    covered={covered}
                    open={onOpenMedia}
                    inspect={(periods, index) => inspect({ periods, index })}
                  />
                ) : (
                  <ActivityLog
                    rows={dated}
                    open={onOpenMedia}
                    zone={c.zone}
                    drill={drill}
                    clear={() => focus(undefined)}
                    correct={(fix) =>
                      void run(async (ctx) => {
                        const edit = emptyArchive(archive.account, archive.name);
                        edit.corrections.push(fix);
                        await saveArchive(ctx, edit);
                        return 'Local correction saved.';
                      })
                    }
                  />
                )}
              </>
            )}
            {detail && (
              <PeriodModal
                {...detail}
                zone={c.zone}
                open={onOpenMedia}
                close={() => inspect(undefined)}
                change={(index) => inspect({ ...detail, index })}
                log={(d) => {
                  focus(d);
                  inspect(undefined);
                  patch({
                    tab: 'Activity Log', start: d.start, end: d.end,
                  });
                }}
              />
            )}
          </>
        )}
      </div>
    </section>
  );
}
