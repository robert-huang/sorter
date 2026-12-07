import { useEffect, useState } from 'react';
import {
  loadToolsPreferences,
  saveToolsPreferences,
  subscribeToolsPreferences,
  type BumpChartCandidateLayout,
  type BumpChartStyle,
  type ToolsPreferences,
} from '../tools/toolsPreferences';

export function useToolsPreferences(): {
  prefs: ToolsPreferences;
  setProductionAllRoles: (enabled: boolean) => void;
  setBumpChartBestMatchByTitle: (enabled: boolean) => void;
  setBumpChartIncludeExportImages: (enabled: boolean) => void;
  setBumpChartMalExportImages: (enabled: boolean) => void;
  setBumpChartStyle: (style: BumpChartStyle) => void;
  setBumpChartCandidateLayout: (layout: BumpChartCandidateLayout) => void;
  setSeasonalScoresShowRepeats: (enabled: boolean) => void;
  setSeasonalScoresIncludeMalScores: (enabled: boolean) => void;
  setSeasonalScoresSpanAiringSeasons: (enabled: boolean) => void;
  setWeeklyCalendarShowUnscheduledColumn: (enabled: boolean) => void;
  setWeeklyCalendarShowThemeSongs: (enabled: boolean) => void;
  setWeeklyCalendarAllowPlaylistRemoval: (enabled: boolean) => void;
  setWeeklyCalendarWeekStartDay: (day: ToolsPreferences['weeklyCalendarWeekStartDay']) => void;
  setWeeklyCalendarTimezone: (timezone: ToolsPreferences['weeklyCalendarTimezone']) => void;
  setScoreComparisonRescale: (enabled: boolean) => void;
  setScoreComparisonTargetMean: (mean: number) => void;
  setScoreComparisonTargetStdDev: (stdDev: number) => void;
  setHighlightStaleCast: (enabled: boolean) => void;
} {
  const [prefs, setPrefs] = useState<ToolsPreferences>(() => loadToolsPreferences());

  useEffect(() => {
    return subscribeToolsPreferences(() => {
      setPrefs(loadToolsPreferences());
    });
  }, []);

  const setProductionAllRoles = (enabled: boolean): void => {
    saveToolsPreferences({ productionAllRoles: enabled });
  };

  const setBumpChartBestMatchByTitle = (enabled: boolean): void => {
    saveToolsPreferences({ bumpChartBestMatchByTitle: enabled });
  };

  const setBumpChartIncludeExportImages = (enabled: boolean): void => {
    saveToolsPreferences({ bumpChartIncludeExportImages: enabled });
  };

  const setBumpChartMalExportImages = (enabled: boolean): void => {
    saveToolsPreferences({ bumpChartMalExportImages: enabled });
  };

  const setBumpChartStyle = (style: BumpChartStyle): void => {
    saveToolsPreferences({ bumpChartStyle: style });
  };

  const setBumpChartCandidateLayout = (layout: BumpChartCandidateLayout): void => {
    saveToolsPreferences({ bumpChartCandidateLayout: layout });
  };

  const setSeasonalScoresShowRepeats = (enabled: boolean): void => {
    saveToolsPreferences({ seasonalScoresShowRepeats: enabled });
  };

  const setSeasonalScoresIncludeMalScores = (enabled: boolean): void => {
    saveToolsPreferences({ seasonalScoresIncludeMalScores: enabled });
  };

  const setSeasonalScoresSpanAiringSeasons = (enabled: boolean): void => {
    saveToolsPreferences({ seasonalScoresSpanAiringSeasons: enabled });
  };

  const setWeeklyCalendarShowUnscheduledColumn = (enabled: boolean): void => {
    saveToolsPreferences({ weeklyCalendarShowUnscheduledColumn: enabled });
  };

  const setWeeklyCalendarShowThemeSongs = (enabled: boolean): void => {
    saveToolsPreferences({ weeklyCalendarShowThemeSongs: enabled });
  };

  const setWeeklyCalendarAllowPlaylistRemoval = (enabled: boolean): void => {
    saveToolsPreferences({ weeklyCalendarAllowPlaylistRemoval: enabled });
  };

  const setWeeklyCalendarWeekStartDay = (
    day: ToolsPreferences['weeklyCalendarWeekStartDay'],
  ): void => {
    saveToolsPreferences({ weeklyCalendarWeekStartDay: day });
  };

  const setWeeklyCalendarTimezone = (
    timezone: ToolsPreferences['weeklyCalendarTimezone'],
  ): void => {
    saveToolsPreferences({ weeklyCalendarTimezone: timezone });
  };

  const setScoreComparisonRescale = (enabled: boolean): void => {
    saveToolsPreferences({ scoreComparisonRescale: enabled });
  };

  const setScoreComparisonTargetMean = (mean: number): void => {
    saveToolsPreferences({ scoreComparisonTargetMean: mean });
  };

  const setScoreComparisonTargetStdDev = (stdDev: number): void => {
    saveToolsPreferences({ scoreComparisonTargetStdDev: stdDev });
  };

  const setHighlightStaleCast = (enabled: boolean): void => {
    saveToolsPreferences({ highlightStaleCast: enabled });
  };

  return {
    prefs,
    setHighlightStaleCast,
    setScoreComparisonRescale,
    setScoreComparisonTargetMean,
    setScoreComparisonTargetStdDev,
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
    setWeeklyCalendarTimezone,
  };
}

/** Bumps when tools preferences change — panels use this to re-derive
 *  in-memory results without re-fetching. */
export function useToolsPreferencesRevision(): number {
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    return subscribeToolsPreferences(() => {
      setRevision((value) => value + 1);
    });
  }, []);

  return revision;
}
