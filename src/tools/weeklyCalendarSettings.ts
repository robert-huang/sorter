import type {
  WeeklyCalendarTimezone,
  WeeklyCalendarWeekStartDay,
} from './panels/weeklyCalendarLogic';

export const WEEKLY_CALENDAR_WEEK_START_OPTIONS: readonly WeeklyCalendarWeekStartDay[] = [
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
  'SUNDAY',
];

const zones = new Set([
  Intl.DateTimeFormat().resolvedOptions().timeZone,
  ...((Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] })
    .supportedValuesOf?.('timeZone') ?? []),
]);

export const TOOL_TIMEZONE_OPTIONS = [
  { value: 'local', label: 'Local' },
  { value: 'eastern', label: 'Eastern' },
  { value: 'pacific', label: 'Pacific' },
  { value: 'utc', label: 'UTC' },
  ...[...zones].filter(zone => zone !== 'UTC').sort().map(zone => ({ value: zone, label: zone })),
];

export function resolveToolTimezone(zone: string): string {
  switch (zone) {
    case 'local': return Intl.DateTimeFormat().resolvedOptions().timeZone;
    case 'eastern': return 'America/New_York';
    case 'pacific': return 'America/Los_Angeles';
    case 'utc': return 'UTC';
    default: return zone;
  }
}

export const DEFAULT_WEEKLY_CALENDAR_WEEK_START_DAY: WeeklyCalendarWeekStartDay = 'MONDAY';
export const DEFAULT_WEEKLY_CALENDAR_TIMEZONE: WeeklyCalendarTimezone = 'local';

export function isWeeklyCalendarWeekStartDay(value: unknown): value is WeeklyCalendarWeekStartDay {
  return WEEKLY_CALENDAR_WEEK_START_OPTIONS.includes(value as WeeklyCalendarWeekStartDay);
}

export function isWeeklyCalendarTimezone(value: unknown): value is WeeklyCalendarTimezone {
  return value === 'UTC' || TOOL_TIMEZONE_OPTIONS.some((option) => option.value === value);
}

/** `MONDAY` → `Monday`. */
export function formatWeeklyCalendarWeekStartDay(day: WeeklyCalendarWeekStartDay): string {
  return day[0] + day.slice(1).toLowerCase();
}
