import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SourceDbSyncControls } from '../../hooks/useSourceDbSync';
import { ToolsSettingsMenu } from '../ToolsSettingsMenu';
import {
  _clearToolsPreferencesForTesting,
  loadToolsPreferences,
  saveToolsPreferences,
} from '../toolsPreferences';

const DB_SYNC: SourceDbSyncControls = {
  autosaveAvailable: false,
  cloudStatus: 'unavailable',
  cloudActionError: null,
  onCloudSignIn: vi.fn(),
  onCloudPickFolder: vi.fn(),
  onCloudSignOut: vi.fn(),
  dbPushingIds: new Set(),
  dbPullingIds: new Set(),
  sourceDbErrors: {},
  dbSyncRevision: 0,
  dbSyncChange: { kind: 'all' },
  bumpSourceDbDirty: vi.fn(),
  refreshDbSyncRevision: vi.fn(),
  onDbPushSource: vi.fn(),
  onDbPullSource: vi.fn(),
};

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
});

beforeEach(() => {
  localStorage.clear();
  _clearToolsPreferencesForTesting();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('ToolsSettingsMenu', () => {
  it('edits Weekly Calendar week start and time zone', async () => {
    await act(async () => {
      root.render(
        <ToolsSettingsMenu
          activeTool="weekly-calendar"
          historyBackGuard={false}
          onToggleHistoryBackGuard={vi.fn()}
          dbSync={DB_SYNC}
        />,
      );
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')?.click();
    });

    const section = container.querySelector('[data-tool-settings-section="weekly-calendar"]')!;
    const weekStart = section.querySelector('select');
    const timezone = container.querySelector<HTMLSelectElement>('[data-tool-settings-section="general"] select');
    expect(weekStart!.value).toBe('MONDAY');
    expect(timezone!.value).toBe('local');
    await act(async () => {
      weekStart!.value = 'SUNDAY';
      weekStart!.dispatchEvent(new Event('change', { bubbles: true }));
      timezone!.value = 'utc';
      timezone!.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(loadToolsPreferences()).toMatchObject({
      weeklyCalendarWeekStartDay: 'SUNDAY',
      weeklyCalendarTimezone: 'utc',
    });
    expect(timezone!.value).toBe('utc');
  });

  it('remembers collapsed tools independently and saves Activity Summary settings', async () => {
    localStorage.setItem('tools:activitySummary:v1', JSON.stringify({
      recovered: false, historical: true, medium: 'Manga', runs: 'Repeats',
    }));
    saveToolsPreferences({ weeklyCalendarTimezone: 'pacific' });
    await act(async () => {
      root.render(<ToolsSettingsMenu activeTool="activity-summary" historyBackGuard={false}
        onToggleHistoryBackGuard={vi.fn()} dbSync={DB_SYNC} />);
    });
    const gear = container.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!;
    const section = (id: string) => container.querySelector<HTMLElement>(`[data-tool-settings-section="${id}"]`)!;
    const toggle = () => section('activity-summary').querySelector('button')!.click();
    await act(async () => gear.click());
    await act(async () => {
      const week = section('activity-summary').querySelector('select');
      const chip = (group: string, choice: string) => Array.from(
        section('activity-summary').querySelectorAll<HTMLButtonElement>(
          `.filter-chip-range-row [role="group"][aria-label="${group}"] button`,
        ),
      ).find(button => button.textContent === choice)!;
      expect(chip('Media', 'Manga').getAttribute('aria-pressed')).toBe('true');
      expect(chip('Runs', 'Repeats').getAttribute('aria-pressed')).toBe('true');
      expect(chip('Score basis', 'Historical').getAttribute('aria-pressed')).toBe('true');
      expect(chip('Score basis', 'Historical').dataset.tooltip).toContain('end of the review period');
      expect(chip('Genre chart', 'Smooth').getAttribute('aria-pressed')).toBe('true');
      chip('Genre chart', 'Sharp').click();
      chip('Media', 'Anime').click();
      chip('Runs', 'First pass').click();
      chip('Score basis', 'Current').click();
      const checks = Array.from(section('activity-summary').querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
      expect(checks.map(input => input.checked)).toEqual([false, true]);
      expect(checks[0]!.closest('label')?.dataset.tooltip).toContain('archived activity');
      expect(checks[1]!.closest('label')?.dataset.tooltip).toContain('completion date');
      checks.forEach(input => input.click());
      const zone = section('general').querySelector('select');
      expect(zone!.value).toBe('pacific');
      expect(week!.options).toHaveLength(7);
      expect(Array.from(zone!.options).filter(o => !o.disabled).slice(0, 4).map(o => o.text)).toEqual(['Local', 'Eastern', 'Pacific', 'UTC']);
      week!.value = 'WEDNESDAY';
      week!.dispatchEvent(new Event('change', { bubbles: true }));
      zone!.value = 'Asia/Tokyo';
      zone!.dispatchEvent(new Event('change', { bubbles: true }));
      toggle();
    });
    expect(loadToolsPreferences()).toMatchObject({
      activityWeekStart: 3,
      activitySmoothGenres: false,
      activityMedium: 'Anime',
      activityRuns: 'First pass',
      activityIncludeRecovered: true,
      activityIncludeInferred: false,
      activityHistoricalScores: false,
      weeklyCalendarWeekStartDay: 'MONDAY', weeklyCalendarTimezone: 'Asia/Tokyo',
    });
    await act(async () => gear.click());
    await act(async () => gear.click());
    expect(section('activity-summary').querySelector('.tools-settings-body')?.hasAttribute('hidden')).toBe(true);
    expect(section('weekly-calendar').querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => toggle());
    expect(section('activity-summary').querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
  });

  it('explains and persists Best match by title', async () => {
    await act(async () => {
      root.render(
        <ToolsSettingsMenu
          activeTool="bump-chart"
          historyBackGuard={false}
          onToggleHistoryBackGuard={vi.fn()}
          dbSync={DB_SYNC}
        />,
      );
    });
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Settings"]')
        ?.click();
    });

    const toolSections = Array.from(
      container.querySelectorAll('.tools-settings-section > button[aria-expanded]'),
    );
    expect(toolSections.every(button => button.getAttribute('aria-expanded') === 'true')).toBe(true);
    expect(toolSections.every(button => button.matches('.settings-divider-toggle:not(.is-collapsed)'))).toBe(true);
    expect(toolSections.map(button => button.textContent?.trim())).toEqual([
      'General',
      'Seasonal Scores',
      'Activity Summary',
      'Weekly Calendar',
      'Shared Staff',
      'Bump Chart',
      'User Scores',
    ]);
    const settingsSections = Array.from(
      container.querySelectorAll<HTMLElement>('[data-tool-settings-section]'),
    );
    expect(
      settingsSections
        .filter((section) => section.classList.contains('active'))
        .map((section) => section.dataset.toolSettingsSection),
    ).toEqual(['general', 'bump-chart']);

    const findCheckbox = (label: string): HTMLInputElement | undefined =>
      Array.from(
        container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      ).find((input) => input.closest('label')?.textContent?.includes(label));

    const showRepeatsCheckbox = findCheckbox('Show repeats');
    const spanAiringCheckbox = findCheckbox('Span airing seasons');
    const showThemeSongsCheckbox = findCheckbox('Show theme songs');
    const unknownAiringDayCheckbox = findCheckbox('Unknown Airing Day column');
    expect(showRepeatsCheckbox?.checked).toBe(false);
    expect(spanAiringCheckbox?.checked).toBe(false);
    expect(showThemeSongsCheckbox?.checked).toBe(false);
    expect(unknownAiringDayCheckbox?.checked).toBe(false);

    await act(async () => {
      showRepeatsCheckbox?.click();
      spanAiringCheckbox?.click();
      showThemeSongsCheckbox?.click();
      unknownAiringDayCheckbox?.click();
    });
    expect(loadToolsPreferences()).toMatchObject({
      seasonalScoresShowRepeats: true,
      seasonalScoresSpanAiringSeasons: true,
      weeklyCalendarShowThemeSongs: true,
      weeklyCalendarShowUnscheduledColumn: true,
    });

    expect(container.textContent).toContain('Bump Chart');
    const checkbox = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ).find(
      (input) =>
        input.closest('label')?.textContent?.includes('Best match by title') ===
        true,
    );
    const label = checkbox?.closest('label');
    expect(checkbox?.checked).toBe(true);
    expect(label?.getAttribute('data-tooltip')).toContain('Exact logical IDs always match first');
    expect(
      container.querySelector('[aria-label="Best match by title help"]'),
    ).toBeNull();

    await act(async () => {
      checkbox?.click();
    });
    expect(loadToolsPreferences().bumpChartBestMatchByTitle).toBe(false);

    const bumpChartCheckboxes = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ).filter((input) =>
      [
        'Best match by title',
        'Include images in PNG exports',
        'Use MyAnimeList images in PNG exports',
      ].some((label) => input.closest('label')?.textContent?.includes(label)),
    );
    expect(
      bumpChartCheckboxes.map((input) => input.closest('label')?.textContent?.trim()),
    ).toEqual([
      'Best match by title',
      'Include images in PNG exports',
      'Use MyAnimeList images in PNG exports',
    ]);

    const includeImagesCheckbox = bumpChartCheckboxes[1];
    expect(includeImagesCheckbox?.checked).toBe(false);
    const malCheckbox = bumpChartCheckboxes[2];
    expect(malCheckbox?.checked).toBe(false);
    expect(malCheckbox?.disabled).toBe(true);

    await act(async () => {
      includeImagesCheckbox?.click();
    });
    expect(loadToolsPreferences().bumpChartIncludeExportImages).toBe(true);
    expect(malCheckbox?.disabled).toBe(false);

    await act(async () => {
      malCheckbox?.click();
    });
    expect(loadToolsPreferences().bumpChartMalExportImages).toBe(true);

    await act(async () => {
      includeImagesCheckbox?.click();
    });
    expect(malCheckbox?.disabled).toBe(true);
    expect(malCheckbox?.checked).toBe(true);
    expect(loadToolsPreferences().bumpChartMalExportImages).toBe(true);

    const styleGroup = container.querySelector('[aria-label="Bump chart style"]');
    expect(styleGroup?.closest('.filter-chip-range-row')?.textContent).toContain(
      'Chart style',
    );
    const styleButtons = Array.from(
      styleGroup?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    );
    expect(styleButtons.map((option) => option.textContent)).toEqual([
      'Full',
      'Simplified',
    ]);
    expect(styleButtons[0]?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      styleButtons[1]?.click();
    });
    expect(loadToolsPreferences().bumpChartStyle).toBe('simplified');
    expect(styleButtons[1]?.getAttribute('aria-pressed')).toBe('true');

    const databaseTab = Array.from(container.querySelectorAll('button')).find(
      (candidate) => candidate.textContent?.trim() === 'Database',
    );
    await act(async () => {
      databaseTab?.click();
    });
    expect(container.textContent).toContain('Advanced storage diagnostics');
  });

  it('fades every tool-specific section on tabs without their own settings', async () => {
    await act(async () => {
      root.render(
        <ToolsSettingsMenu
          activeTool="shared-credits"
          historyBackGuard={false}
          onToggleHistoryBackGuard={vi.fn()}
          dbSync={DB_SYNC}
        />,
      );
    });
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Settings"]')
        ?.click();
    });

    const settingsSections = Array.from(
      container.querySelectorAll<HTMLElement>('[data-tool-settings-section]'),
    );
    expect(settingsSections).toHaveLength(7);
    const general = container.querySelector('[data-tool-settings-section="general"]')!;
    expect(settingsSections.filter(section => section.classList.contains('active'))).toEqual([general]);
    expect(general.querySelector('.settings-anilist-display-prefs')).not.toBeNull();
    expect(general.textContent).toContain('Highlight stale cached data');
    expect(container.querySelector('.settings-footer')?.closest('.tools-settings-section')).toBeNull();
  });

  it('right-click on Fit to 0–100 resets the scale to the defaults, even with no fit', async () => {
    saveToolsPreferences({ scoreComparisonTargetMean: 55, scoreComparisonTargetStdDev: 22 });
    await act(async () => {
      root.render(
        <ToolsSettingsMenu
          activeTool="score-comparison"
          historyBackGuard={false}
          onToggleHistoryBackGuard={vi.fn()}
          dbSync={DB_SYNC}
        />,
      );
    });
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Settings"]')
        ?.click();
    });

    const fitButton = container.querySelector<HTMLButtonElement>('.tools-settings-fit-button');
    expect(fitButton?.getAttribute('aria-disabled')).toBe('true');
    expect(fitButton?.getAttribute('data-tooltip')).toContain('Right-click to reset');

    await act(async () => {
      fitButton?.click();
    });
    expect(loadToolsPreferences()).toMatchObject({
      scoreComparisonTargetMean: 55,
      scoreComparisonTargetStdDev: 22,
    });

    await act(async () => {
      fitButton?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(loadToolsPreferences()).toMatchObject({
      scoreComparisonTargetMean: 70,
      scoreComparisonTargetStdDev: 15,
    });
  });
});
