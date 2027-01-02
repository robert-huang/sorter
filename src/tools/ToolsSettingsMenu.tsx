import { useEffect, useRef, useState } from 'react';
import { CloudBackupSection } from '../components/CloudBackupSection';
import { AnilistDisplayPreferencesPanel } from '../components/AnilistDisplayPreferencesPanel';
import { HistoryBackGuardSetting } from '../components/HistoryBackGuardSetting';
import { SettingsGitHubLink } from '../components/SettingsGitHubLink';
import { SourceDatabasesSection } from '../components/sourceDatabasesSection';
import { AnilistAccountsSection } from '../components/AnilistAccountsSection';
import { SpotifySection } from '../components/SpotifySection';
import { StorageDiagnosticsSection } from '../components/StorageDiagnosticsSection';
import type { SourceDbSyncControls } from '../hooks/useSourceDbSync';
import { useToolsPreferences } from '../hooks/useToolsPreferences';
import {
  useSelectedPlaylistName,
  useSpotifySignedIn,
} from '../hooks/useThemeSongPlaylistEditor';
import type { ToolId } from './toolTypes';
import type {
  WeeklyCalendarWeekStartDay,
} from './panels/weeklyCalendarLogic';
import {
  formatWeeklyCalendarWeekStartDay,
  TOOL_TIMEZONE_OPTIONS,
  WEEKLY_CALENDAR_WEEK_START_OPTIONS,
} from './weeklyCalendarSettings';
import { useScoreComparisonFit, type ScoreComparisonFit } from './scoreComparisonFitStore';
import {
  saveToolsPreferences,
  BUMP_CHART_CANDIDATE_LAYOUT_OPTIONS,
  BUMP_CHART_STYLE_OPTIONS,
  DEFAULT_SCORE_COMPARISON_TARGET_MEAN,
  DEFAULT_SCORE_COMPARISON_TARGET_STD_DEV,
} from './toolsPreferences';

function roundFitValue(value: number): number {
  return Math.round(value * 100) / 100;
}

const FIT_RESET_HINT = `Right-click to reset to the default (mean ${DEFAULT_SCORE_COMPARISON_TARGET_MEAN}, standard deviation ${DEFAULT_SCORE_COMPARISON_TARGET_STD_DEV}).`;

function fitButtonTitle(fit: ScoreComparisonFit | null): string {
  if (!fit) return `Needs the first user in User Scores to have at least two different scores in the filtered rows.\n\n${FIT_RESET_HINT}`;
  const { mean, stdDev } = fit.target;
  return `Sets the scale so ${fit.username}'s lowest and highest scores in the filtered rows land on 0 and 100 (mean ${roundFitValue(mean)}, standard deviation ${roundFitValue(stdDev)}).\n\nUses only the first user so everyone stays on one shared scale: a per-user fit would give each column its own scale and the columns would no longer be comparable. Other users can land a little outside 0–100.\n\n${FIT_RESET_HINT}`;
}

type SettingsTab = 'settings' | 'database';

const GEAR_TAB_LS_KEY = 'anime-tools:settings:lastTab';

function readPersistedTab(): SettingsTab {
  try {
    const raw = localStorage.getItem(GEAR_TAB_LS_KEY);
    if (raw === 'settings' || raw === 'database') {
      return raw;
    }
  } catch {
    /* ignore */
  }
  return 'settings';
}

function persistTab(tab: SettingsTab): void {
  try {
    localStorage.setItem(GEAR_TAB_LS_KEY, tab);
  } catch {
    /* ignore */
  }
}

/** Keeps the draft text locally so clearing the field doesn't snap back; only valid numbers save. */
function SettingsNumberInput({
  label,
  className,
  value,
  disabled,
  isValid,
  onCommit,
}: {
  label: string;
  className?: string;
  value: number;
  disabled: boolean;
  isValid: (value: number) => boolean;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((prev) => (Number(prev) === value ? prev : String(value)));
  }, [value]);
  return (
    <label className={['tools-settings-number', className].filter(Boolean).join(' ')}>
      {label}
      <input
        className="slot-search"
        type="number"
        value={text}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          const parsed = Number(e.target.value);
          if (e.target.value.trim() !== '' && isValid(parsed)) onCommit(parsed);
        }}
        onBlur={() => setText(String(value))}
      />
    </label>
  );
}

function WeekStartField({ week, onWeek }: {
  week: WeeklyCalendarWeekStartDay;
  onWeek: (day: WeeklyCalendarWeekStartDay) => void;
}) {
  return (
    <label className="settings-item tool-field tool-field-label-row tools-settings-weekly-field">
      <span className="tool-field-label">Week starts on</span>
      <select className="settings-spotify-select select-chevron" value={week}
        onChange={(e) => onWeek(e.target.value as WeeklyCalendarWeekStartDay)}>
        {WEEKLY_CALENDAR_WEEK_START_OPTIONS.map((day) => (
          <option key={day} value={day}>{formatWeeklyCalendarWeekStartDay(day)}</option>
        ))}
      </select>
    </label>
  );
}

function ActivityChoice<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: Record<T, string>;
  onChange: (choice: T) => void;
}) {
  return (
    <div className="filter-chip-range-row">
      <span>{label}</span>
      <div className="filter-chip-segmented" role="group" aria-label={label}>
        {(Object.keys(options) as T[]).map(choice => (
          <button key={choice} type="button" className={choice === value ? 'active' : ''}
            aria-pressed={choice === value} data-tooltip-help data-tooltip={options[choice]}
            onClick={() => onChange(choice)}>
            {choice}
          </button>
        ))}
      </div>
    </div>
  );
}

function ToolSection({ id, activeTool, name, hint, children }: {
  id: ToolId | 'general';
  activeTool: ToolId;
  name: string;
  hint?: string;
  children: React.ReactNode;
}) {
  const key = `anime-tools:settings:collapsed:${id}`;
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(key) === 'true';
    } catch {
      return false;
    }
  });
  function toggle() {
    setCollapsed(!collapsed);
    try {
      localStorage.setItem(key, String(!collapsed));
    } catch {
      // Keep the menu usable when storage is unavailable.
    }
  }
  const contentId = `tools-settings-${id}`;
  return (
    <div className={`tools-settings-section${activeTool === id || id === 'general' ? ' active' : ''}`}
      data-tool-settings-section={id}>
      <button
        type="button"
        className={`settings-divider-toggle${collapsed ? ' is-collapsed' : ''}`}
        aria-expanded={!collapsed}
        aria-controls={contentId}
        data-tooltip-help={hint ? true : undefined}
        data-tooltip={hint}
        onClick={toggle}
      >
        {name}
      </button>
      <div className="tools-settings-body" id={contentId} hidden={collapsed}>{children}</div>
    </div>
  );
}

interface Props {
  activeTool: ToolId;
  historyBackGuard: boolean;
  onToggleHistoryBackGuard: () => void;
  dbSync: SourceDbSyncControls;
}

export function ToolsSettingsMenu({
  activeTool,
  historyBackGuard,
  onToggleHistoryBackGuard,
  dbSync,
}: Props) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<SettingsTab>(() => readPersistedTab());
  const wrapRef = useRef<HTMLDivElement>(null);
  const {
    prefs: toolsPrefs,
    setProductionAllRoles,
    setBumpChartBestMatchByTitle,
    setBumpChartIncludeExportImages,
    setBumpChartMalExportImages,
    setBumpChartStyle,
    setBumpChartCandidateLayout,
    setSeasonalScoresShowRepeats,
    setSeasonalScoresIncludeMalScores,
    setSeasonalScoresSpanAiringSeasons,
    setWeeklyCalendarShowUnscheduledColumn,
    setWeeklyCalendarShowThemeSongs,
    setWeeklyCalendarAllowPlaylistRemoval,
    setWeeklyCalendarWeekStartDay,
    setCalendarTimezone,
    setScoreComparisonRescale,
    setScoreComparisonTargetMean,
    setScoreComparisonTargetStdDev,
    setHighlightStaleCast,
  } = useToolsPreferences();
  const selectedPlaylistName = useSelectedPlaylistName();
  const spotifySignedIn = useSpotifySignedIn();
  const playlistRemovalDisabledReason = !toolsPrefs.weeklyCalendarShowThemeSongs
    ? 'Turn on Show theme songs first.'
    : !spotifySignedIn
      ? 'Sign in to Spotify first.'
      : !selectedPlaylistName
        ? 'Select a Spotify playlist first.'
        : null;
  const playlistRemovalTitle = [
    'Shift+right-click a green theme-song dot, then Shift+right-click it again to confirm, to remove that song from your Spotify playlist. Moving the mouse away cancels. Also applies in media detail modals.',
    playlistRemovalDisabledReason,
  ]
    .filter(Boolean)
    .join('\n\n');
  const scoreComparisonFit = useScoreComparisonFit();

  function selectTab(next: SettingsTab): void {
    setTab(next);
    persistTab(next);
  }

  useEffect(() => {
    if (!open) {
      return;
    }
    function onPointerDown(e: MouseEvent): void {
      const target = e.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (wrapRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    }
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  return (
    <div className="settings-wrap" ref={wrapRef}>
      <button
        type="button"
        className="toolbar-button gear"
        onClick={() => setOpen((v) => !v)}
        aria-label="Settings"
        title="Settings"
        aria-expanded={open}
      >
        ⚙
      </button>
      {open && (
        <div className="settings-popover anime-to-anime-settings-popover">
          <div className="settings-tabs" role="tablist" aria-label="Settings tabs">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'settings'}
              className={`settings-tab${tab === 'settings' ? ' active' : ''}`}
              onClick={() => selectTab('settings')}
            >
              Settings
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'database'}
              className={`settings-tab${tab === 'database' ? ' active' : ''}`}
              onClick={() => selectTab('database')}
            >
              Database
            </button>
          </div>

          <div className="settings-tab-body" role="tabpanel">
            {tab === 'settings' && (
              <div className="settings-tab-scroll">
                <ToolSection id="general" activeTool={activeTool} name="General">
                  <AnilistDisplayPreferencesPanel standalone />
                  <label className="settings-item tool-field tool-field-label-row tools-settings-weekly-field"
                    data-tooltip-help data-tooltip="Applies to Weekly Calendar and Activity Summary.">
                    <span className="tool-field-label">Time zone</span>
                    <select className="settings-spotify-select select-chevron" value={toolsPrefs.weeklyCalendarTimezone}
                      onChange={(e) => setCalendarTimezone(e.target.value)}>
                      {TOOL_TIMEZONE_OPTIONS.map(({ value, label }) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </select>
                  </label>
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip={'Colour names whose cached AniList data is older than 90 days:\n\n• Shows with stale cast in Stats and Shared Staff.\n• Staff / VAs with stale credits in Favourites and Shared Credits.\n• Franchise entries with stale relations in Franchise Scores.'}
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.highlightStaleCast}
                      onChange={(e) => setHighlightStaleCast(e.target.checked)}
                    />
                    Highlight stale cached data (&gt;90 days)
                  </label>
                  <label className="settings-item checkbox" data-tooltip-help
                    data-tooltip="Each category remembers its last tool. Click the active tab, use the arrow or right-click a category to choose another tool.">
                    <input type="checkbox" checked={toolsPrefs.groupToolsByCategory}
                      onChange={e => saveToolsPreferences({ groupToolsByCategory: e.target.checked })} />
                    Group tools by category
                  </label>
                </ToolSection>
                <ToolSection
                  id="seasonal-scores" activeTool={activeTool} name="Seasonal Scores"
                  hint={'Add mal:username to include a public MyAnimeList list. MAL shows fill their season slots; scores are ignored unless Include MAL scores is on.\n\nShows already on an AniList list are matched by MAL id instead of being added twice.'}
                >
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip="Show repeated watch counts as ×n and count the entry n times for average ratings."
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.seasonalScoresShowRepeats}
                      onChange={(e) =>
                        setSeasonalScoresShowRepeats(e.target.checked)
                      }
                    />
                    Show repeats
                  </label>
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip="Place shows in every season column their broadcast dates overlap (ongoing shows extend through today)."
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.seasonalScoresSpanAiringSeasons}
                      onChange={(e) =>
                        setSeasonalScoresSpanAiringSeasons(e.target.checked)
                      }
                    />
                    Span airing seasons
                  </label>
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip="Count mal: users' scores and statuses in averages, counts and score hovers. When off, their shows are only placed in season slots."
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.seasonalScoresIncludeMalScores}
                      onChange={(e) => setSeasonalScoresIncludeMalScores(e.target.checked)}
                    />
                    Include MAL scores
                  </label>
                </ToolSection>
                <ToolSection id="activity-summary" activeTool={activeTool} name="Activity Summary">
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip="Count archived activity that no longer appears on AniList."
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.activityIncludeRecovered}
                      onChange={(e) => saveToolsPreferences({ activityIncludeRecovered: e.target.checked })}
                    />
                    Include recovered activity
                  </label>
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip={'Estimate unlogged episodes or chapters when you finish a title.\nFor example, if you logged episode 10 of 12 and then marked the show complete, count the last two episodes on the completion date.'}
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.activityIncludeInferred}
                      onChange={(e) => saveToolsPreferences({ activityIncludeInferred: e.target.checked })}
                    />
                    Include inferred progress
                  </label>
                  <WeekStartField
                    week={WEEKLY_CALENDAR_WEEK_START_OPTIONS[(toolsPrefs.activityWeekStart + 6) % 7]!}
                    onWeek={(day) => saveToolsPreferences({
                      activityWeekStart: (WEEKLY_CALENDAR_WEEK_START_OPTIONS.indexOf(day) + 1) % 7,
                    })}
                  />
                  <ActivityChoice label="Score basis"
                    value={toolsPrefs.activityHistoricalScores ? 'Historical' : 'Current'}
                    options={{
                      Current: 'Use your latest AniList ratings.',
                      Historical: 'Use the last score saved for each title by the end of the review period, or your current rating if there’s no record. Titles marked unrated stay unrated.',
                    }}
                    onChange={choice => saveToolsPreferences({ activityHistoricalScores: choice === 'Historical' })}
                  />
                  <ActivityChoice label="Genre chart"
                    value={toolsPrefs.activitySmoothGenres ? 'Smooth' : 'Sharp'}
                    options={{
                      Sharp: 'Connect genre percentages with straight lines.',
                      Smooth: 'Connect genre percentages with rounded curves.',
                    }}
                    onChange={choice => saveToolsPreferences({ activitySmoothGenres: choice === 'Smooth' })}
                  />
                  <ActivityChoice label="Media" value={toolsPrefs.activityMedium}
                    options={{
                      Both: 'Show anime and manga in Timeline and Activity Log.',
                      Anime: 'Show only anime in Timeline and Activity Log.',
                      Manga: 'Show only manga in Timeline and Activity Log.',
                    }}
                    onChange={activityMedium => saveToolsPreferences({ activityMedium })}
                  />
                  <ActivityChoice label="Runs" value={toolsPrefs.activityRuns}
                    options={{
                      'All runs': 'Include first passes and repeats in Timeline and Activity Log.',
                      'First pass': 'Exclude rewatches and rereads.',
                      Repeats: 'Show only updates marked as rewatches or rereads.',
                    }}
                    onChange={activityRuns => saveToolsPreferences({ activityRuns })}
                  />
                </ToolSection>
                <ToolSection id="weekly-calendar" activeTool={activeTool} name="Weekly Calendar">
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip="Load and display cached theme songs for shows in Weekly Calendar."
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.weeklyCalendarShowThemeSongs}
                      onChange={(e) =>
                        setWeeklyCalendarShowThemeSongs(e.target.checked)
                      }
                    />
                    Show theme songs
                  </label>
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip={playlistRemovalTitle}
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.weeklyCalendarAllowPlaylistRemoval}
                      disabled={playlistRemovalDisabledReason != null}
                      onChange={(e) =>
                        setWeeklyCalendarAllowPlaylistRemoval(e.target.checked)
                      }
                    />
                    Allow Shift+right-click remove from playlist
                  </label>
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip="Show entries whose airing weekday cannot be determined in an extra Unknown column."
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.weeklyCalendarShowUnscheduledColumn}
                      onChange={(e) =>
                        setWeeklyCalendarShowUnscheduledColumn(e.target.checked)
                      }
                    />
                    Unknown Airing Day column
                  </label>
                  <WeekStartField
                    week={toolsPrefs.weeklyCalendarWeekStartDay}
                    onWeek={setWeeklyCalendarWeekStartDay}
                  />
                </ToolSection>
                <ToolSection id="shared-staff" activeTool={activeTool} name="Shared Staff">
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip="When off, the Shared Staff compare chart hides non-core production credits (e.g. Storyboard, Production Assistant) and only lists key roles like Director, Music, and Script."
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.productionAllRoles}
                      onChange={(e) => setProductionAllRoles(e.target.checked)}
                    />
                    Show all production roles
                  </label>
                </ToolSection>
                <ToolSection id="bump-chart" activeTool={activeTool} name="Bump Chart">
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip="Exact logical IDs always match first.&#10;&#10;When enabled, remaining rows match only when an exact stored label (including a custom label) or AniList title-language variant identifies one unique pair.&#10;&#10;Ambiguous titles and conflicting AniList IDs stay disconnected.&#10;&#10;The info icon marks inferred lines."
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.bumpChartBestMatchByTitle}
                      onChange={(e) =>
                        setBumpChartBestMatchByTitle(e.target.checked)
                      }
                    />
                    Best match by title
                  </label>
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip="When enabled, available item images are included in Bump Chart PNG exports."
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.bumpChartIncludeExportImages}
                      onChange={(e) =>
                        setBumpChartIncludeExportImages(e.target.checked)
                      }
                    />
                    Include images in PNG exports
                  </label>
                  <label
                    className="settings-item checkbox"
                    data-tooltip-help data-tooltip={
                      toolsPrefs.bumpChartIncludeExportImages
                        ? 'When enabled, PNG exports try to replace unavailable AniList covers with verified MyAnimeList images. Live chart images are unchanged.'
                        : 'Turn on Include images in PNG exports to use MyAnimeList fallback images.'
                    }
                  >
                    <input
                      type="checkbox"
                      checked={toolsPrefs.bumpChartMalExportImages}
                      disabled={!toolsPrefs.bumpChartIncludeExportImages}
                      onChange={(e) =>
                        setBumpChartMalExportImages(e.target.checked)
                      }
                    />
                    Use MyAnimeList images in PNG exports
                  </label>
                  <div className="filter-chip-range-row">
                    <span>Chart style</span>
                    <div
                      className="filter-chip-segmented"
                      role="group"
                      aria-label="Bump chart style"
                    >
                      {BUMP_CHART_STYLE_OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          className={toolsPrefs.bumpChartStyle === option.value ? 'active' : ''}
                          aria-pressed={toolsPrefs.bumpChartStyle === option.value}
                          data-tooltip-help data-tooltip={option.title}
                          onClick={() => setBumpChartStyle(option.value)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="filter-chip-range-row">
                    <span>Candidates</span>
                    <div
                      className="filter-chip-segmented"
                      role="group"
                      aria-label="Bump chart candidate layout"
                    >
                      {BUMP_CHART_CANDIDATE_LAYOUT_OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          className={
                            toolsPrefs.bumpChartCandidateLayout === option.value ? 'active' : ''
                          }
                          aria-pressed={toolsPrefs.bumpChartCandidateLayout === option.value}
                          data-tooltip-help data-tooltip={option.title}
                          onClick={() => setBumpChartCandidateLayout(option.value)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </ToolSection>
                <ToolSection id="score-comparison" activeTool={activeTool} name="User Scores">
                  <div
                    className="settings-item checkbox tools-settings-score-scale"
                    data-tooltip-help data-tooltip-focus data-tooltip="When on, normalized scores are shown on this scale (mean + z × std dev) instead of as raw z-scores."
                  >
                    <input
                      type="checkbox"
                      aria-label="Rescale normalized scores"
                      checked={toolsPrefs.scoreComparisonRescale}
                      onChange={(e) => setScoreComparisonRescale(e.target.checked)}
                    />
                    <SettingsNumberInput
                      label="Mean"
                      value={toolsPrefs.scoreComparisonTargetMean}
                      disabled={!toolsPrefs.scoreComparisonRescale}
                      isValid={Number.isFinite}
                      onCommit={setScoreComparisonTargetMean}
                    />
                    <SettingsNumberInput
                      label="Std Dev"
                      className="tools-settings-number"
                      value={toolsPrefs.scoreComparisonTargetStdDev}
                      disabled={!toolsPrefs.scoreComparisonRescale}
                      isValid={(n) => Number.isFinite(n) && n > 0}
                      onCommit={setScoreComparisonTargetStdDev}
                    />
                    <button
                      type="button"
                      className="tools-settings-fit-button"
                      // aria-disabled, not disabled: disabled buttons don't receive the right-click reset.
                      aria-disabled={!scoreComparisonFit}
                      data-tooltip-help data-tooltip={fitButtonTitle(scoreComparisonFit)}
                      onClick={() => {
                        if (!scoreComparisonFit) return;
                        const { mean, stdDev } = scoreComparisonFit.target;
                        setScoreComparisonRescale(true);
                        setScoreComparisonTargetMean(roundFitValue(mean));
                        setScoreComparisonTargetStdDev(roundFitValue(stdDev));
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setScoreComparisonTargetMean(DEFAULT_SCORE_COMPARISON_TARGET_MEAN);
                        setScoreComparisonTargetStdDev(DEFAULT_SCORE_COMPARISON_TARGET_STD_DEV);
                      }}
                    >
                      Fit to 0–100
                    </button>
                  </div>
                </ToolSection>
              </div>
            )}

            {tab === 'database' && (
              <div className="settings-tab-scroll">
                {dbSync.cloudStatus === 'unavailable' ? (
                  <>
                    <div className="settings-status">
                      Database sync needs autosave enabled. Open the app from a http(s) origin to
                      enable it.
                    </div>
                    <AnilistAccountsSection />
                    <div className="settings-divider" />
                    <SpotifySection />
                  </>
                ) : (
                  <>
                    {dbSync.cloudStatus !== 'ready' && (
                      <>
                        <CloudBackupSection
                          status={dbSync.cloudStatus}
                          showBrowse={false}
                          onSignIn={() => {
                            setOpen(false);
                            dbSync.onCloudSignIn();
                          }}
                          onPickFolder={() => {
                            setOpen(false);
                            dbSync.onCloudPickFolder();
                          }}
                          onSignOut={() => {
                            setOpen(false);
                            dbSync.onCloudSignOut();
                          }}
                        />
                        {dbSync.cloudActionError && (
                          <div className="settings-source-db-error" role="alert">
                            {dbSync.cloudActionError}
                          </div>
                        )}
                        <div className="settings-divider" />
                      </>
                    )}
                    <SourceDatabasesSection
                      cloudStatus={dbSync.cloudStatus}
                      pushingIds={dbSync.dbPushingIds}
                      pullingIds={dbSync.dbPullingIds}
                      sourceDbErrors={dbSync.sourceDbErrors}
                      syncRevision={dbSync.dbSyncRevision}
                      onPushSource={dbSync.onDbPushSource}
                      onPullSource={dbSync.onDbPullSource}
                    />
                    {dbSync.cloudStatus === 'ready' && (
                      <>
                        <div className="settings-divider" />
                        <CloudBackupSection
                          status={dbSync.cloudStatus}
                          folderName={dbSync.cloudFolderName}
                          showBrowse={false}
                          onSignIn={dbSync.onCloudSignIn}
                          onPickFolder={() => {
                            setOpen(false);
                            dbSync.onCloudPickFolder();
                          }}
                          onSignOut={() => {
                            setOpen(false);
                            dbSync.onCloudSignOut();
                          }}
                        />
                      </>
                    )}
                    <div className="settings-divider" />
                    <AnilistAccountsSection />
                    <div className="settings-divider" />
                    <SpotifySection />
                  </>
                )}
                <div className="settings-divider" />
                <StorageDiagnosticsSection />
              </div>
            )}
          </div>

          <div className="settings-footer">
            <div className="settings-divider" />
            <HistoryBackGuardSetting
              enabled={historyBackGuard}
              onToggle={onToggleHistoryBackGuard}
            />
            <div className="settings-status settings-footer-meta">
              <span>
                Autosave: {dbSync.autosaveAvailable ? 'on' : 'disabled (file:// origin)'}
              </span>
              <SettingsGitHubLink />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
