import {
  classifySlotImport,
  slotImportSourceLabel,
  versionImportsForSlot,
  type SlotRankingImport,
} from './slotResultsImport';
import { readManifest, readSlotBlob } from './storage';

export const BUMP_CHART_HANDOFF_KEY = 'anime-tools-bump-chart-handoff';

/** A handoff older than this is left over from an abandoned navigation. */
const HANDOFF_MAX_AGE_MS = 10 * 60 * 1000;

type BumpChartHandoff = { slotId: string; queuedAt: number };

/** Session-scoped so only the tab that navigates to Tools picks it up. */
export function queueBumpChartHandoff(slotId: string): void {
  try {
    const handoff: BumpChartHandoff = { slotId, queuedAt: Date.now() };
    sessionStorage.setItem(BUMP_CHART_HANDOFF_KEY, JSON.stringify(handoff));
  } catch {
    /* ignore */
  }
}

/** Reads and clears the pending handoff; returns its slot id when still fresh. */
export function takeBumpChartHandoff(now = Date.now()): string | null {
  let raw: string | null;
  try {
    raw = sessionStorage.getItem(BUMP_CHART_HANDOFF_KEY);
    sessionStorage.removeItem(BUMP_CHART_HANDOFF_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BumpChartHandoff>;
    if (
      typeof parsed.slotId !== 'string' ||
      typeof parsed.queuedAt !== 'number' ||
      now - parsed.queuedAt > HANDOFF_MAX_AGE_MS
    ) {
      return null;
    }
    return parsed.slotId;
  } catch {
    return null;
  }
}

/** Every saved version of a completed slot, oldest first, as bump chart column imports. */
export function slotVersionImports(
  slotId: string,
): { slotName: string; imports: SlotRankingImport[] } | null {
  const meta = readManifest().slots.find((slot) => slot.id === slotId);
  if (!meta) return null;
  const entry = classifySlotImport(meta, readSlotBlob(slotId));
  if (entry.status !== 'importable' || !entry.versions?.length) return null;
  return {
    slotName: meta.name,
    imports: versionImportsForSlot(
      entry,
      new Set(entry.versions.map(({ id }) => id)),
      slotImportSourceLabel(meta),
      meta.name,
    ),
  };
}
