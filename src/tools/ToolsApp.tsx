import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AnilistDetailModalStack,
  useAnilistDetailModalStack,
} from '../components/AnilistDetailModalStack';
import { AppBannerStack } from '../components/AppBannerStack';
import { RemoveGlyph } from '../components/RemoveGlyph';
import { useDbNonPersistentBanner } from '../hooks/useDbNonPersistentBanner';
import { useSourceDbSync } from '../hooks/useSourceDbSync';
import { describeNonPersistentStorageBanner } from '../lib/db/opfs';
import { readSettings, updateSettings } from '../lib/storage';
import {
  applyAnimeToAnimeTheme,
  loadAnimeToAnimeTheme,
  saveAnimeToAnimeTheme,
  type AnimeToAnimeTheme,
} from '../animeToAnime/theme';
import { ToolsHeader } from './ToolsHeader';
import { ToolTabs, type ToolTab } from './ToolTabs';
import { useToolsPreferences } from '../hooks/useToolsPreferences';
import { configureToolsImportDirtyHook } from '../lib/importers/anilist/toolsImportContext';
import { useToolsChromeStickyTop } from './useToolsChromeStickyTop';
import { useAnilistApiWait } from './useAnilistApiWait';
import {
  loadActiveTool,
  saveActiveTool,
  type ToolId,
  type ToolPanelProps,
} from './toolTypes';
import { SharedCreditsPanel } from './panels/SharedCreditsPanel';
import { SharedStaffPanel } from './panels/SharedStaffPanel';
import { SeasonalScoresPanel } from './panels/SeasonalScoresPanel';
import { FranchiseScoresPanel } from './panels/FranchiseScoresPanel';
import { ActivitySummary } from './activity/ActivitySummary';
import { FavouritesPanel } from './panels/FavouritesPanel';
import { ReorderFavouritesPanel } from './panels/ReorderFavouritesPanel';
import { UpdateListEntryPanel } from './panels/UpdateListEntryPanel';
import { AdaptationScoresPanel } from './panels/AdaptationScoresPanel';
import { WeeklyCalendarPanel } from './panels/WeeklyCalendarPanel';
import { StatsPanel } from './panels/StatsPanel';
import { ScoreComparisonPanel } from './panels/ScoreComparisonPanel';
import { BumpChartPanel } from './panels/BumpChartPanel';
import type { ToolsMediaRelationsResponse } from '../lib/importers/anilist/toolsMediaRelationsApi';

const TOOL_TABS: ReadonlyArray<ToolTab<ToolId>> = [
  {
    id: 'shared-credits',
    category: 'Queries',
    label: 'Shared Credits',
    title: 'Find anime shared between voice actors or production staff.',
  },
  {
    id: 'shared-staff',
    category: 'Queries',
    label: 'Shared Staff',
    title: 'Compare studios, production staff, and voice actors across shows.',
  },
  {
    id: 'seasonal-scores',
    label: 'Seasonal Scores',
    title: "Chart a user's AniList anime scores across seasons.",
  },
  {
    id: 'franchise-scores',
    category: 'Queries',
    label: 'Franchise Scores',
    title: 'Walk franchise relations from seed shows and chart your scores.',
  },
  {
    id: 'adaptation-scores',
    category: 'Insights',
    label: 'Adaptation Scores',
    title: 'Map source and adaptation pairs across your anime and manga lists.',
  },
  {
    id: 'score-comparison',
    category: 'Insights',
    label: 'User Scores',
    title: "Compare several users' AniList scores side by side.",
  },
  {
    id: 'stats',
    category: 'Insights',
    label: 'Stats',
    title: 'Aggregate list statistics by voice actor, staff, genres, tags, or studios.',
  },
  {
    id: 'activity-summary',
    category: 'Insights',
    label: 'Activity Summary',
    title: 'Review a year, compare periods and explore archived AniList activity.',
  },
  {
    id: 'weekly-calendar',
    label: 'Weekly Calendar',
    title: "Chart shows from a user's watching list by weekday. Also shows songs for each show and their status on a given playlist (set in Spotify settings).",
  },
  {
    id: 'bump-chart',
    label: 'Bump Chart',
    title: 'Visualize how ranked items moved up, down, on, or off a list.',
  },
  {
    id: 'favourites',
    category: 'Insights',
    label: 'Favourites',
    title: 'Rank voice actors behind your favourite characters and staff.',
  },
  {
    id: 'reorder-favourites',
    category: 'Management',
    label: 'Reorder Favourites',
    title: 'Reorder AniList favourite lists locally and save back.',
  },
  {
    id: 'update-list-entry',
    category: 'Management',
    label: 'Update List Entry',
    title: "Patch one list entry's status, progress, score, or notes.",
  },
];

export function ToolsApp() {
  const dbSync = useSourceDbSync();
  const dbNonPersistentBanner = useDbNonPersistentBanner();
  useToolsChromeStickyTop();
  const [theme, setTheme] = useState<AnimeToAnimeTheme>(() =>
    loadAnimeToAnimeTheme(),
  );
  const [historyBackGuard, setHistoryBackGuard] = useState(
    () => !!readSettings().historyBackGuard,
  );
  const [activeTool, setActiveTool] = useState<ToolId>(() => loadActiveTool());
  const { prefs: { groupToolsByCategory } } = useToolsPreferences();
  const [bannerHost, setBannerHost] = useState<HTMLDivElement | null>(null);
  const detailModals = useAnilistDetailModalStack();
  const mediaRelationsRefreshRef = useRef<
    ((mediaId: number, response: ToolsMediaRelationsResponse) => void) | null
  >(null);

  const bindMediaRelationsRefreshHandler = useCallback(
    (
      handler: ((mediaId: number, response: ToolsMediaRelationsResponse) => void) | null,
    ) => {
      mediaRelationsRefreshRef.current = handler;
    },
    [],
  );

  const onToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: AnimeToAnimeTheme = prev === 'dark' ? 'light' : 'dark';
      applyAnimeToAnimeTheme(next);
      saveAnimeToAnimeTheme(next);
      return next;
    });
  }, []);

  const onTabChange = useCallback((id: ToolId) => {
    setActiveTool(id);
    saveActiveTool(id);
  }, []);

  const onOpenMedia = detailModals.openMedia;
  const onOpenStaff = detailModals.openStaff;

  const onToggleHistoryBackGuard = useCallback(() => {
    setHistoryBackGuard((prev) => {
      const next = !prev;
      updateSettings({ historyBackGuard: next });
      return next;
    });
  }, []);

  const panelProps: ToolPanelProps = useMemo(
    () => ({
      onOpenMedia,
      onOpenStaff,
      bindMediaRelationsRefreshHandler,
      dbSyncRevision: dbSync.dbSyncRevision,
      dbSyncChange: dbSync.dbSyncChange,
    }),
    [
      bindMediaRelationsRefreshHandler,
      dbSync.dbSyncChange,
      dbSync.dbSyncRevision,
      onOpenMedia,
      onOpenStaff,
    ],
  );

  useEffect(() => {
    configureToolsImportDirtyHook({
      onDirtyBumped: () => dbSync.refreshDbSyncRevision(),
    });
    return () => {
      configureToolsImportDirtyHook({});
    };
  }, [dbSync.refreshDbSyncRevision]);

  const { apiWait, apiWaitSecondsLeft } = useAnilistApiWait();

  const apiWaitBanner =
    apiWait &&
    apiWaitSecondsLeft !== null && (
      <div className="app-banner warn">
        <span>
          AniList rate limit — retrying in {apiWaitSecondsLeft}s (attempt {apiWait.attempt})
        </span>
      </div>
    );

  return (
    <div className="anime-to-anime-app tools-app">
      <AppBannerStack>
        {dbNonPersistentBanner.show && (
          <div className="app-banner warn">
            <span>
              {describeNonPersistentStorageBanner({
                reason: dbNonPersistentBanner.reason,
                context: 'sorter',
              })}
              {dbNonPersistentBanner.reason === 'other_tab' && (
                <>
                  {' '}
                  Pull from Drive (gear &rarr; Source databases &rarr; Pull) to load data
                  for this session without closing the other tab.
                </>
              )}
            </span>
            <button
              type="button"
              className="banner-dismiss"
              onClick={dbNonPersistentBanner.dismiss}
              aria-label="Dismiss non-persistent storage warning"
              title="Dismiss"
            >
              <RemoveGlyph size={12} />
            </button>
          </div>
        )}
        {apiWaitBanner}
        <div ref={setBannerHost} />
      </AppBannerStack>
      <ToolsHeader
        theme={theme}
        onToggleTheme={onToggleTheme}
        activeTool={activeTool}
        historyBackGuard={historyBackGuard}
        onToggleHistoryBackGuard={onToggleHistoryBackGuard}
        dbSync={dbSync}
      />
      <ToolTabs tabs={TOOL_TABS} grouped={groupToolsByCategory} activeTab={activeTool} onTabChange={onTabChange} />

      <main className="tools-main">
        {/* Each panel keeps its own state mounted while hidden so a tab
            switch doesn't discard in-progress results. */}
        <div hidden={activeTool !== 'shared-credits'}>
          <SharedCreditsPanel {...panelProps} />
        </div>
        <div hidden={activeTool !== 'shared-staff'}>
          <SharedStaffPanel {...panelProps} />
        </div>
        <div hidden={activeTool !== 'seasonal-scores'}>
          <SeasonalScoresPanel {...panelProps} />
        </div>
        <div hidden={activeTool !== 'weekly-calendar'}>
          <WeeklyCalendarPanel {...panelProps} />
        </div>
        {activeTool === 'activity-summary' && <ActivitySummary {...panelProps} />}
        <div hidden={activeTool !== 'franchise-scores'}>
          <FranchiseScoresPanel {...panelProps} />
        </div>
        <div hidden={activeTool !== 'adaptation-scores'}>
          <AdaptationScoresPanel {...panelProps} />
        </div>
        <div hidden={activeTool !== 'favourites'}>
          <FavouritesPanel {...panelProps} />
        </div>
        <div hidden={activeTool !== 'reorder-favourites'}>
          <ReorderFavouritesPanel {...panelProps} />
        </div>
        <div hidden={activeTool !== 'bump-chart'}>
          <BumpChartPanel {...panelProps} bannerHost={activeTool === 'bump-chart' ? bannerHost : null} />
        </div>
        <div hidden={activeTool !== 'update-list-entry'}>
          <UpdateListEntryPanel {...panelProps} />
        </div>
        <div hidden={activeTool !== 'score-comparison'}>
          <ScoreComparisonPanel {...panelProps} />
        </div>
        <div hidden={activeTool !== 'stats'}>
          <StatsPanel {...panelProps} />
        </div>
      </main>

      <AnilistDetailModalStack
        {...detailModals}
        onMediaRelationsRefreshed={(mediaId, response) => {
          mediaRelationsRefreshRef.current?.(mediaId, response);
        }}
      />
    </div>
  );
}
