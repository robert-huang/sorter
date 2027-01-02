import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { SlotResultsImportBatch } from '../lib/completedSortEditH';
import {
  getAuthState,
  listCloudSlots,
  pullSlot,
  repairCloudSlotMetadata,
  summarizeVersions,
  type CloudSlotMeta,
  type CloudVersionSummary,
} from '../lib/cloud';
import {
  applySlotImportEdits,
  applySlotImportItemOverride,
  classifyCloudSlotImport,
  cloudSlotImportId,
  effectiveSlotImportItems,
  listSlotImportEntries,
  listSlotImportEntriesFromStorage,
  slotImportOverlayKey,
  slotImportSourceLabel,
  slotImportStatusLabel,
  versionImportsForSlot,
  versionSummaryLabel,
  type SlotImportEntry,
  type SlotImportExcludedRows,
  type SlotImportOverlayMap,
  type SlotRankingImport,
} from '../lib/slotResultsImport';
import { formatSortVersionDate } from '../lib/sortVersions';
import {
  isStatePersistenceAvailable,
  readSettings,
  refreshSorterStorageFromIndexedDb,
  updateSettings,
} from '../lib/storage';
import { STATE_REVISION_KEY } from '../lib/stateStorageDb';
import type { Item, SlotsManifest, SortVersion } from '../lib/types';
import {
  CloudSlotSortControls,
  filterCloudSlotRows,
  persistCloudSlotSortPreference,
  readCloudSlotSortPreference,
  sortCloudSlotRows,
  type CloudSlotSortPreference,
} from './CloudSlotSortControls';
import { EditItemModal, type EditItemSavePayload } from './EditItemModal';
import { RemoveGlyph } from './RemoveGlyph';
import type { StagedGroupInput } from './StagedItemsPanel';

export type OrderedSlotImport = SlotRankingImport;

interface PreparedCloudImport extends OrderedSlotImport {
  asPreRanked: boolean;
}

/** Per-save picked version ids (version-picking variant). */
type VersionPicks = Readonly<Record<string, ReadonlySet<string>>>;
const NO_PICKS: ReadonlySet<string> = new Set();

/** Unloaded completed Drive file, with its stamped version summary when present. */
function cloudReadyLabel(versions: CloudVersionSummary | undefined): string {
  const summary = versions ? versionSummaryLabel(versions) : '';
  return summary ? `completed · ${summary} · ready to load` : 'completed · ready to load';
}

function toggleVersionPick(
  picks: VersionPicks,
  slotId: string,
  versionId: string,
  on: boolean,
): VersionPicks {
  const next = new Set(picks[slotId]);
  if (on) next.add(versionId);
  else next.delete(versionId);
  return { ...picks, [slotId]: next };
}

/** Checks every version of a save the first time it is selected; later manual picks stick. */
function withAllVersionsPicked(picks: VersionPicks, entry: SlotImportEntry): VersionPicks {
  if (picks[entry.meta.id] !== undefined || !entry.versions?.length) return picks;
  return { ...picks, [entry.meta.id]: new Set(entry.versions.map((v) => v.id)) };
}

/** Checked versions take precedence over the editable preview. */
function rankingImportsForEntry(
  entry: SlotImportEntry,
  picks: ReadonlySet<string> | undefined,
  source: string,
  slotName: string,
  items: Item[],
  includeCandidates: boolean,
  overrides: SlotImportOverlayMap,
  excluded: SlotImportExcludedRows,
): SlotRankingImport[] {
  if (picks?.size) {
    const imports = versionImportsForSlot(entry, picks, source, slotName);
    return includeCandidates
      ? imports
      : imports.map(({ unplacedItems: _unplaced, ...rest }) => rest);
  }
  if (items.length === 0) return [];
  const kept = new Set(items.map((i) => i.id));
  let offset = 0;
  const tiers = entry.tiers?.map((t) => {
    const count =
      entry.items?.slice(offset, offset + t.count).filter((item, index) => {
        const key = slotImportOverlayKey(entry.meta.id, offset + index);
        return (
          !excluded.has(key) && kept.has(applySlotImportItemOverride(item, overrides.get(key)).id)
        );
      }).length ?? 0;
    offset += t.count;
    return { ...t, count };
  });
  return [
    {
      source,
      slotName,
      items,
      ...(entry.tiers ? { tierSource: entry.meta.id, tiers } : {}),
      ...(includeCandidates && entry.unplacedItems ? { unplacedItems: entry.unplacedItems } : {}),
      createdAt: entry.defaultVersion?.createdAt ?? entry.meta.updatedAt,
      ...(entry.defaultVersion
        ? { versionId: entry.defaultVersion.id, versionName: entry.defaultVersion.name }
        : entry.versions ? { versions: entry.versions } : {}),
    },
  ];
}

/** History defaults to the newest saved version; START uses its radio selection. */
function useRankingPreview(importAsVersions: boolean) {
  const [overrides, setOverrides] = useState<SlotImportOverlayMap>(() => new Map());
  const [excluded, setExcluded] = useState<SlotImportExcludedRows>(() => new Set());
  const [choices, setChoices] = useState<Record<string, string>>({});
  const preview = useCallback((entry: SlotImportEntry): SlotImportEntry => {
    const defaultVersion = importAsVersions && entry.versions?.length
      ? entry.versions[entry.versions.length - 1] : undefined;
    const id = defaultVersion?.id ?? choices[entry.meta.id];
    if (!id) return entry;
    const [snapshot] = versionImportsForSlot(entry, new Set([id]), '', entry.meta.name);
    if (!snapshot) return entry;
    return {
      ...entry,
      defaultVersion,
      items: snapshot.items,
      itemCount: snapshot.items.length,
      tiers: snapshot.tiers,
      unplacedItems: snapshot.unplacedItems,
    };
  }, [choices, importAsVersions]);

  function choose(slotId: string, id: string) {
    // Preview edits refer to positions, which change when the ranking changes.
    const otherSlot = (key: string) => key.slice(0, key.lastIndexOf(':')) !== slotId;
    setOverrides((prev) => new Map([...prev].filter(([key]) => otherSlot(key))));
    setExcluded((prev) => new Set([...prev].filter(otherSlot)));
    setChoices((prev) => ({ ...prev, [slotId]: id }));
  }
  const sourceFor = useCallback((entry: SlotImportEntry, source: string) => {
    const version = entry.versions?.find((v) => v.id === choices[entry.meta.id]);
    return version ? `${source} · ${version.name || formatSortVersionDate(version.createdAt, true)}` : source;
  }, [choices]);
  return { overrides, setOverrides, excluded, setExcluded, choices, choose, preview, sourceFor };
}

function stageRanking(
  { source, items, tiers, unplacedItems }: SlotRankingImport,
  preRanked: boolean,
): StagedGroupInput[] {
  const candidates = candidateStagedGroup(source, unplacedItems, items);
  return [
    preRanked ? { kind: 'sublist', source, items, tiers } : { kind: 'flat', source, items },
    ...(candidates ? [candidates] : []),
  ];
}

/** A save's candidates as their own staged group; its candidates toggle turns it into a plain unranked group. */
function candidateStagedGroup(
  source: string,
  candidates: readonly Item[] | undefined,
  ranked: readonly Item[],
): StagedGroupInput | null {
  const rankedIds = new Set(ranked.map(({ id }) => id));
  const items = (candidates ?? []).filter(({ id }) => !rankedIds.has(id));
  return items.length === 0
    ? null
    : { kind: 'flat', source: `${source} · candidates`, items, unplaced: true };
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Button label when imports become versions: `Import 2 slots from Drive`, or with
 * specific versions checked, `Import 3 versions (2 slots) from browser`.
 */
export function versionImportLabel(
  slotCount: number,
  versionCount: number,
  source: 'browser' | 'Drive',
): string {
  if (slotCount === 0) return `Import from ${source}`;
  if (versionCount === slotCount) return `Import ${plural(slotCount, 'slot')} from ${source}`;
  return `Import ${plural(versionCount, 'version')} (${plural(slotCount, 'slot')}) from ${source}`;
}

const NEW_ORDER_IMPORT_TOOLTIP =
  'Left-click to import into the selected order. Right-click to append as a new order, keep this dialog open, and clear the selection.';

type SortResultsImportModeProps = {
  embedded?: boolean;
  /**
   * Active slot id — hidden from the picker so users do not import from
   * the sort they are currently editing (disk may lag in-memory state).
   */
  excludeSlotId?: string;
  /** Skip items already in the active sort (AddItemsModal path). */
  existingIds?: Set<string>;
  /** Hidden ids — still importable; add will reinsert. */
  hiddenRestoreIds?: Set<string>;
  /** Merge engine only — pre-ranked toggle is hidden when false. */
  showPreRankedToggle?: boolean;
  onDraftActivity?: () => void;
  /** Called after a successful add (modal closes itself). */
  onComplete?: () => void;
  /** Context-specific copy for embedded consumers outside the sorter. */
  embeddedHint?: string;
  /** Restrict consumers such as Reorder Favourites to one completed slot. */
  selectionMode?: 'multiple' | 'single';
  /** Replace the browser-save selection summary with sort and search controls. */
  showBrowserSortControls?: boolean;
  /** App-owned manifest; updates when the asynchronous storage boot completes. */
  browserSaveManifest?: SlotsManifest;
  /**
   * Ordered-import consumers only: saves with recorded versions list them as a
   * checklist, and checked versions import instead of the current ranking.
   */
  pickVersions?: boolean;
  /** With `pickVersions`: selecting a save checks all of its versions. */
  autoPickAllVersions?: boolean;
  /**
   * Imports become versions (Sort history): buttons count slots/versions instead of
   * items, and importing only clears the selection instead of closing the picker.
   */
  importAsVersions?: boolean;
} & (
  | {
      onAppendToStaged: (groups: StagedGroupInput[]) => void;
      onAddSlotImports?: never;
      onImportOrderedItems?: never;
      onImportOrderedItemsAsNewOrders?: never;
    }
  | {
      onAddSlotImports: (batches: SlotResultsImportBatch[]) => void;
      onAppendToStaged?: never;
      onImportOrderedItems?: never;
      onImportOrderedItemsAsNewOrders?: never;
    }
  | {
      onImportOrderedItems: (imports: OrderedSlotImport[]) => void;
      onImportOrderedItemsAsNewOrders?: (imports: OrderedSlotImport[]) => void;
      onAppendToStaged?: never;
      onAddSlotImports?: never;
    }
);

function buildImportBatches(
  entries: SlotImportEntry[],
  asPreRanked: Record<string, boolean>,
  existingIds: Set<string> | undefined,
  hiddenRestoreIds: Set<string> | undefined,
  showPreRankedToggle: boolean,
  overrides: SlotImportOverlayMap,
  excluded: SlotImportExcludedRows,
): SlotResultsImportBatch[] {
  const batches: SlotResultsImportBatch[] = [];
  for (const entry of entries) {
    if (!entry.items) continue;
    const items = effectiveSlotImportItems(
      entry.meta.id,
      entry.items,
      overrides,
      excluded,
      existingIds,
      hiddenRestoreIds,
    );
    if (items.length === 0) continue;
    const preRanked =
      showPreRankedToggle && (asPreRanked[entry.meta.id] ?? true);
    batches.push({ items, asPreRanked: preRanked });
  }
  return batches;
}

export function updateSortResultSelection(
  current: ReadonlySet<string>,
  id: string,
  selected: boolean,
  mode: 'multiple' | 'single',
): ReadonlySet<string> {
  if (mode === 'single') {
    return selected ? new Set([id]) : new Set();
  }
  const next = new Set(current);
  if (selected) next.add(id);
  else next.delete(id);
  return next;
}

export function SortResultsImportMode({
  embedded = false,
  excludeSlotId,
  existingIds,
  hiddenRestoreIds,
  showPreRankedToggle = true,
  onDraftActivity,
  onComplete,
  onAppendToStaged,
  onAddSlotImports,
  onImportOrderedItems,
  onImportOrderedItemsAsNewOrders,
  embeddedHint,
  selectionMode = 'multiple',
  showBrowserSortControls = false,
  browserSaveManifest,
  pickVersions: pickVersionsProp = false,
  autoPickAllVersions = false,
  importAsVersions = false,
}: SortResultsImportModeProps) {
  const pickVersions = pickVersionsProp && onImportOrderedItems !== undefined;
  const autoPick = pickVersions && autoPickAllVersions;
  const [versionPicks, setVersionPicks] = useState<VersionPicks>({});
  const [revision, setRevision] = useState(0);
  const [cloudOpen, setCloudOpen] = useState(
    () => readSettings().slotImportSource === 'drive',
  );
  // Only explicit switches are remembered; closing after a Drive import keeps Drive.
  const chooseImportSource = (source: 'browser' | 'drive'): void => {
    updateSettings({ slotImportSource: source });
    setCloudOpen(source === 'drive');
  };
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [asPreRanked, setAsPreRanked] = useState<Record<string, boolean>>({});
  const [includeCandidates, setIncludeCandidates] = useState<Record<string, boolean>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const { overrides, setOverrides, excluded, setExcluded, choices, choose, preview, sourceFor } =
    useRankingPreview(importAsVersions);
  const [editTarget, setEditTarget] = useState<{
    slotId: string;
    index: number;
    currentLabel: string;
    currentId: string;
    currentUrl: string | undefined;
    currentImageUrl: string | undefined;
    otherIds: Map<string, string>;
  } | null>(null);

  useEffect(() => {
    function onStorage(e: StorageEvent): void {
      if (e.key !== STATE_REVISION_KEY || !e.newValue) return;
      try {
        const change = JSON.parse(e.newValue) as { scope?: string };
        if (change.scope !== 'sorter') return;
      } catch {
        return;
      }
      void refreshSorterStorageFromIndexedDb().then(() => {
        setRevision((r) => r + 1);
      });
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Slot blobs can change under us (another tab completes a sort). Drop
  // preview edits so index-keyed overrides never land on wrong rows.
  useEffect(() => {
    setOverrides(new Map());
    setExcluded(new Set());
    setEditTarget(null);
  }, [revision]);

  const savedEntries = useMemo(
    () => {
      const options = excludeSlotId ? { excludeSlotId } : undefined;
      return browserSaveManifest
        ? listSlotImportEntries(browserSaveManifest, options)
        : listSlotImportEntriesFromStorage(options);
    },
    [browserSaveManifest, excludeSlotId, revision],
  );
  const entries = useMemo(() => savedEntries.map(preview), [savedEntries, preview]);
  const importable = useMemo(
    () => entries.filter((e) => e.status === 'importable'),
    [entries],
  );

  const selectedImportable = useMemo(
    () => importable.filter((e) => selected.has(e.meta.id)),
    [importable, selected],
  );

  const effectiveItemsForEntry = useCallback(
    (entry: SlotImportEntry, filterExisting = true): Item[] => {
      if (!entry.items) return [];
      return effectiveSlotImportItems(
        entry.meta.id,
        entry.items,
        overrides,
        excluded,
        filterExisting ? existingIds : undefined,
        filterExisting ? hiddenRestoreIds : undefined,
      );
    },
    [overrides, excluded, existingIds, hiddenRestoreIds],
  );

  const toggleSelected = useCallback((id: string, on: boolean) => {
    setSelected((prev) =>
      updateSortResultSelection(prev, id, on, selectionMode),
    );
    if (on) {
      setAsPreRanked((prev) =>
        prev[id] === undefined ? { ...prev, [id]: true } : prev,
      );
      const entry = autoPick ? importable.find((e) => e.meta.id === id) : undefined;
      if (entry) setVersionPicks((prev) => withAllVersionsPicked(prev, entry));
    }
    onDraftActivity?.();
  }, [onDraftActivity, selectionMode, autoPick, importable]);

  const selectAllImportable = useCallback(() => {
    setSelected(new Set(importable.map((e) => e.meta.id)));
    if (autoPick) {
      setVersionPicks((prev) => importable.reduce(withAllVersionsPicked, prev));
    }
    setAsPreRanked((prev) => {
      const next = { ...prev };
      for (const e of importable) {
        if (next[e.meta.id] === undefined) next[e.meta.id] = true;
      }
      return next;
    });
    onDraftActivity?.();
  }, [importable, onDraftActivity, autoPick]);

  const clearSelection = useCallback(() => {
    setSelected(new Set());
  }, []);

  const orderedImportsFor = useCallback(
    (entry: SlotImportEntry): SlotRankingImport[] =>
      rankingImportsForEntry(
        entry,
        pickVersions ? versionPicks[entry.meta.id] : undefined,
        sourceFor(entry, slotImportSourceLabel(entry.meta)),
        entry.meta.name,
        effectiveItemsForEntry(entry),
        includeCandidates[entry.meta.id] ?? true,
        overrides,
        excluded,
      ),
    [pickVersions, versionPicks, effectiveItemsForEntry, includeCandidates, overrides, excluded, sourceFor],
  );

  const addableCount = useMemo(() => {
    let total = 0;
    for (const entry of selectedImportable) {
      total += pickVersions
        ? orderedImportsFor(entry).reduce((n, imp) => n + imp.items.length, 0)
        : effectiveItemsForEntry(entry).length;
    }
    return total;
  }, [selectedImportable, effectiveItemsForEntry, orderedImportsFor, pickVersions]);

  const toggleVersion = useCallback(
    (slotId: string, versionId: string, on: boolean) => {
      setVersionPicks((prev) => toggleVersionPick(prev, slotId, versionId, on));
      if (on) toggleSelected(slotId, true);
      onDraftActivity?.();
    },
    [toggleSelected, onDraftActivity],
  );

  /**
   * Select a save. `allVersions` checks every version only the first time (manual
   * picks stick afterwards); `false` clears them so it imports the current ranking.
   */
  const selectWithVersions = useCallback(
    (entry: SlotImportEntry, allVersions: boolean) => {
      // Set picks first so toggleSelected's first-selection auto-pick sees them and skips.
      setVersionPicks((prev) =>
        allVersions
          ? withAllVersionsPicked(prev, entry)
          : { ...prev, [entry.meta.id]: new Set<string>() },
      );
      toggleSelected(entry.meta.id, true);
    },
    [toggleSelected],
  );

  function setSlotIncludeCandidates(id: string, value: boolean): void {
    setIncludeCandidates((prev) => ({ ...prev, [id]: value }));
  }

  function setSlotPreRanked(id: string, value: boolean): void {
    setAsPreRanked((prev) => ({ ...prev, [id]: value }));
    onDraftActivity?.();
  }

  const buildOtherIds = useCallback(
    (slotId: string, index: number, currentId: string): Map<string, string> => {
      const otherIds = new Map<string, string>();
      const sources: SlotImportEntry[] = [...selectedImportable];
      const currentEntry = entries.find((e) => e.meta.id === slotId);
      if (currentEntry && !sources.some((e) => e.meta.id === slotId)) {
        sources.push(currentEntry);
      }
      for (const entry of sources) {
        if (!entry.items) continue;
        entry.items.forEach((item, idx) => {
          const key = slotImportOverlayKey(entry.meta.id, idx);
          if (excluded.has(key)) return;
          const effective = applySlotImportItemOverride(
            item,
            overrides.get(key),
          );
          if (entry.meta.id === slotId && idx === index) return;
          if (effective.id === currentId) return;
          otherIds.set(effective.id, effective.label);
        });
      }
      return otherIds;
    },
    [selectedImportable, entries, overrides, excluded],
  );

  const openEdit = useCallback(
    (slotId: string, index: number) => {
      const entry = entries.find((e) => e.meta.id === slotId);
      if (!entry?.items?.[index]) return;
      const item = entry.items[index];
      const key = slotImportOverlayKey(slotId, index);
      const effective = applySlotImportItemOverride(item, overrides.get(key));
      setEditTarget({
        slotId,
        index,
        currentLabel: effective.label,
        currentId: effective.id,
        currentUrl: effective.url,
        currentImageUrl: effective.imageUrl,
        otherIds: buildOtherIds(slotId, index, effective.id),
      });
    },
    [entries, overrides, buildOtherIds],
  );

  const removePreviewItem = useCallback(
    (slotId: string, index: number) => {
      const key = slotImportOverlayKey(slotId, index);
      setExcluded((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      onDraftActivity?.();
    },
    [onDraftActivity],
  );

  const onEditSave = useCallback(
    (payload: EditItemSavePayload) => {
      if (!editTarget) return;
      const key = slotImportOverlayKey(editTarget.slotId, editTarget.index);
      const hasChange =
        payload.hydratedItem !== undefined ||
        (payload.label !== undefined &&
          payload.label !== editTarget.currentLabel) ||
        (payload.id !== undefined && payload.id !== editTarget.currentId) ||
        (payload.url !== undefined &&
          payload.url !== (editTarget.currentUrl ?? '')) ||
        (payload.imageUrl !== undefined &&
          payload.imageUrl !== (editTarget.currentImageUrl ?? ''));
      setOverrides((prev) => {
        const next = new Map(prev);
        const cur = next.get(key) ?? {};
        const updated = { ...cur };
        if (payload.hydratedItem !== undefined) {
          updated.replacement = payload.hydratedItem;
        }
        if (
          payload.label !== undefined &&
          payload.label !== editTarget.currentLabel
        ) {
          updated.label = payload.label;
        }
        if (payload.id !== undefined && payload.id !== editTarget.currentId) {
          updated.id = payload.id;
        }
        if (
          payload.url !== undefined &&
          payload.url !== (editTarget.currentUrl ?? '')
        ) {
          updated.url = payload.url;
        }
        if (
          payload.imageUrl !== undefined &&
          payload.imageUrl !== (editTarget.currentImageUrl ?? '')
        ) {
          updated.imageUrl = payload.imageUrl;
        }
        if (
          updated.replacement === undefined &&
          updated.label === undefined &&
          updated.id === undefined &&
          updated.url === undefined &&
          updated.imageUrl === undefined
        ) {
          next.delete(key);
        } else {
          next.set(key, updated);
        }
        return next;
      });
      if (hasChange) onDraftActivity?.();
      setEditTarget(null);
    },
    [editTarget, onDraftActivity],
  );

  const editStubItem: Item | null = editTarget
    ? {
        id: editTarget.currentId,
        label: editTarget.currentLabel,
        url: editTarget.currentUrl,
        imageUrl: editTarget.currentImageUrl,
      }
    : null;

  function handleAdd(asNewOrders = false): void {
    if (selectedImportable.length === 0 || addableCount === 0) return;

    if (onImportOrderedItems) {
      const importOrderedItems = asNewOrders
        ? onImportOrderedItemsAsNewOrders
        : onImportOrderedItems;
      if (!importOrderedItems) return;
      const imports = selectedImportable
        .flatMap(orderedImportsFor)
        .filter((entry) => entry.items.length > 0);
      if (imports.length > 0) {
        importOrderedItems(imports);
        setSelected(new Set());
        setExpandedId(null);
        setOverrides(new Map());
        setExcluded(new Set());
        setVersionPicks({});
      }
      if (!asNewOrders && !importAsVersions) onComplete?.();
      return;
    }

    if (onAppendToStaged) {
      const groups: StagedGroupInput[] = [];
      for (const entry of selectedImportable) {
        for (const ranking of orderedImportsFor(entry)) {
          groups.push(...stageRanking(ranking, asPreRanked[entry.meta.id] ?? true));
        }
      }
      if (groups.length > 0) {
        onAppendToStaged(groups);
        setSelected(new Set());
        setExpandedId(null);
        setOverrides(new Map());
        setExcluded(new Set());
      }
      onComplete?.();
      return;
    }

    const batches = buildImportBatches(
      selectedImportable,
      asPreRanked,
      existingIds,
      hiddenRestoreIds,
      showPreRankedToggle,
      overrides,
      excluded,
    );
    if (batches.length > 0) {
      onAddSlotImports!(batches);
      setOverrides(new Map());
      setExcluded(new Set());
    }
    onComplete?.();
  }

  const handleCloudImports = useCallback(
    (imports: PreparedCloudImport[], asNewOrders = false) => {
      if (imports.length === 0) return;
      if (onImportOrderedItems) {
        const importOrderedItems = asNewOrders
          ? onImportOrderedItemsAsNewOrders
          : onImportOrderedItems;
        if (!importOrderedItems) return;
        importOrderedItems(
          imports.map(({ asPreRanked: _asPreRanked, ...rest }) => rest),
        );
      } else if (onAppendToStaged) {
        onAppendToStaged(
          imports.flatMap((ranking) => stageRanking(ranking, ranking.asPreRanked)),
        );
      } else {
        onAddSlotImports!(
          imports.map(({ items, asPreRanked }) => ({ items, asPreRanked })),
        );
      }
      if (!asNewOrders && !importAsVersions) {
        setCloudOpen(false);
        onComplete?.();
      }
    },
    [
      onImportOrderedItems,
      onImportOrderedItemsAsNewOrders,
      onAppendToStaged,
      onAddSlotImports,
      onComplete,
      importAsVersions,
    ],
  );

  const addLabel = (() => {
    if (onImportOrderedItems && importAsVersions) {
      const versionCount = selectedImportable.reduce(
        (n, entry) => n + orderedImportsFor(entry).filter((imp) => imp.items.length > 0).length,
        0,
      );
      return versionImportLabel(selectedImportable.length, versionCount, 'browser');
    }
    if (onImportOrderedItems) {
      return `Import ranked items (${addableCount})`;
    }
    if (onAppendToStaged) {
      return `Add to staged (${addableCount} item${addableCount === 1 ? '' : 's'})`;
    }
    if (addableCount === 0) {
      return 'Add items';
    }
    if (showPreRankedToggle && selectedImportable.length > 0) {
      const modes = selectedImportable.map(
        (entry) => asPreRanked[entry.meta.id] ?? true,
      );
      const allPreRanked = modes.every(Boolean);
      const allSingletons = modes.every((mode) => !mode);
      if (allPreRanked) {
        const sublistLabel =
          selectedImportable.length === 1 ? 'sublist' : 'sublists';
        return `Add ${addableCount} as pre-ranked ${sublistLabel}`;
      }
      if (allSingletons) {
        return `Add ${addableCount} item${addableCount === 1 ? '' : 's'} (individual entries)`;
      }
    }
    return `Add ${addableCount} item${addableCount === 1 ? '' : 's'}`;
  })();

  const renderBrowserEntry = (entry: SlotImportEntry): ReactNode => (
    <SlotImportRow
      key={entry.meta.id}
      entry={entry}
      rankingId={choices[entry.meta.id]}
      onChooseRanking={onAppendToStaged ? (id) => {
        choose(entry.meta.id, id);
        toggleSelected(entry.meta.id, true);
      } : undefined}
      selected={selected.has(entry.meta.id)}
      expanded={expandedId === entry.meta.id}
      asPreRanked={asPreRanked[entry.meta.id] ?? true}
      showPreRankedToggle={showPreRankedToggle}
      existingIds={existingIds}
      hiddenRestoreIds={hiddenRestoreIds}
      overrides={overrides}
      excluded={excluded}
      selectionMode={selectionMode}
      onToggleSelect={(on) => toggleSelected(entry.meta.id, on)}
      onToggleExpand={() =>
        setExpandedId((id) => (id === entry.meta.id ? null : entry.meta.id))
      }
      onTogglePreRanked={(value) => setSlotPreRanked(entry.meta.id, value)}
      includeCandidates={includeCandidates[entry.meta.id] ?? true}
      onToggleIncludeCandidates={
        onAppendToStaged ? (value) => setSlotIncludeCandidates(entry.meta.id, value) : undefined
      }
      onEditItem={openEdit}
      onRemoveItem={removePreviewItem}
      versionPicks={pickVersions ? (versionPicks[entry.meta.id] ?? NO_PICKS) : undefined}
      onToggleVersion={(versionId, on) => toggleVersion(entry.meta.id, versionId, on)}
      onSelectWithVersions={(all) => selectWithVersions(entry, all)}
    />
  );

  const description = (
    <>
      {!embedded && (
        <>
          <h2>Sort results</h2>
          <p className="csv-hint">
            Import the current ranking or one saved version from each completed sort.
            Combine with clipboard, CSV, or AniList batches in the staged
            panel below. Expand a save to edit or remove items before adding.
            Uncheck “Treat as one pre-ranked sublist” on a save to queue each
            item as its own singleton.
          </p>
        </>
      )}
      {embedded && (
        <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
          {embeddedHint ??
            'Pick one or more completed saves. Items already in the active sort are skipped; hidden items will be reinserted. Expand a save to edit labels, URLs, or ids before adding.'}
          {!embeddedHint && showPreRankedToggle
            ? ' Uncheck “Treat as one pre-ranked sublist” on a save to queue each item as its own singleton.'
            : null}
        </p>
      )}
    </>
  );

  if (!isStatePersistenceAvailable()) {
    return (
      <div className={embedded ? 'sort-results-import-embedded' : 'page-section'}>
        {!embedded && <h2>Sort results</h2>}
        <p className="csv-hint">
          Persistent browser storage is unavailable. Download a slot JSON
          backup and use Load save file… instead.
        </p>
      </div>
    );
  }

  if (cloudOpen) {
    return (
      <div className={embedded ? 'sort-results-import-embedded' : 'page-section'}>
        {description}
        <CloudResultsPicker
          excludeSlotId={excludeSlotId}
          existingIds={existingIds}
          hiddenRestoreIds={hiddenRestoreIds}
          showPreRankedToggle={showPreRankedToggle}
          showCandidatesToggle={onAppendToStaged !== undefined}
          selectionMode={selectionMode}
          pickVersions={pickVersions}
          autoPickAllVersions={autoPick}
          importAsVersions={importAsVersions && onImportOrderedItems !== undefined}
          onDraftActivity={onDraftActivity}
          onBack={() => chooseImportSource('browser')}
          onImport={handleCloudImports}
          onImportAsNewOrders={
            onImportOrderedItemsAsNewOrders
              ? (imports) => handleCloudImports(imports, true)
              : undefined
          }
        />
      </div>
    );
  }

  return (
    <div
      className={[
        embedded ? 'sort-results-import-embedded' : 'page-section',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {description}

      <div className="sort-results-import-toolbar">
        <span className="sort-results-import-summary">
          Saved in this browser
        </span>
        <div className="sort-results-import-toolbar-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => chooseImportSource('drive')}
          >
            Google Drive…
          </button>
        </div>
      </div>

      {entries.length === 0 ? (
        <p className="csv-hint">No saved slots yet.</p>
      ) : showBrowserSortControls ? (
        <SortableBrowserSaveResults
          entries={entries}
          renderEntry={renderBrowserEntry}
        />
      ) : (
        <>
          <div className="sort-results-import-toolbar">
            <span className="sort-results-import-summary">
              {importable.length} importable · {selected.size} selected
            </span>
            <div className="sort-results-import-toolbar-actions">
              {selectionMode === 'multiple' && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={selectAllImportable}
                  disabled={importable.length === 0}
                >
                  Select all completed
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={clearSelection}
                disabled={selected.size === 0}
              >
                Clear
              </button>
            </div>
          </div>

          <ul className="sort-results-import-list" role="list">
            {entries.map(renderBrowserEntry)}
          </ul>
        </>
      )}

      <div className="sort-results-import-footer">
        <button
          type="button"
          className="btn primary"
          disabled={addableCount < 1}
          data-tooltip-help data-tooltip={
            onImportOrderedItemsAsNewOrders
              ? NEW_ORDER_IMPORT_TOOLTIP
              : undefined
          }
          onClick={() => handleAdd()}
          onContextMenu={
            onImportOrderedItemsAsNewOrders
              ? (event) => {
                  event.preventDefault();
                  handleAdd(true);
                }
              : undefined
          }
        >
          {addLabel}
        </button>
      </div>

      {editStubItem && editTarget && (
        <EditItemModal
          item={editStubItem}
          onCancel={() => setEditTarget(null)}
          onSave={onEditSave}
          allowEditId
          currentId={editTarget.currentId}
          otherIds={editTarget.otherIds}
        />
      )}
    </div>
  );
}

function SortableBrowserSaveResults({
  entries,
  renderEntry,
}: {
  entries: SlotImportEntry[];
  renderEntry: (entry: SlotImportEntry) => ReactNode;
}) {
  const [sortPreference, setSortPreference] =
    useState<CloudSlotSortPreference>(readCloudSlotSortPreference);
  const [searchQuery, setSearchQuery] = useState('');
  const metadata = (entry: SlotImportEntry) => ({
    displayName: entry.meta.name,
    updatedAt: entry.meta.updatedAt,
  });
  const displayedEntries = useMemo(
    () =>
      sortCloudSlotRows(
        filterCloudSlotRows(entries, metadata, searchQuery),
        metadata,
        sortPreference,
      ),
    [entries, searchQuery, sortPreference],
  );

  function changeSortPreference(preference: CloudSlotSortPreference): void {
    setSortPreference(preference);
    persistCloudSlotSortPreference(preference);
  }

  return (
    <>
      <CloudSlotSortControls
        preference={sortPreference}
        searchQuery={searchQuery}
        onChange={changeSortPreference}
        onSearchQueryChange={setSearchQuery}
        ariaLabel="Browser save sorting"
        searchAriaLabel="Search browser saves by name"
      />
      <ul className="sort-results-import-list" role="list">
        {displayedEntries.map(renderEntry)}
      </ul>
      {displayedEntries.length === 0 && (
        <p className="csv-hint">
          No browser saves match “{searchQuery.trim()}”.
        </p>
      )}
    </>
  );
}

type CloudPickerRow = {
  meta: CloudSlotMeta;
  phase: 'ready' | 'loading' | 'loaded' | 'in_progress' | 'failed';
  entry?: SlotImportEntry;
  error?: string;
  warning?: string;
};

function CloudResultsPicker({
  excludeSlotId,
  existingIds,
  hiddenRestoreIds,
  showPreRankedToggle,
  showCandidatesToggle,
  selectionMode,
  pickVersions,
  autoPickAllVersions,
  importAsVersions,
  onDraftActivity,
  onBack,
  onImport,
  onImportAsNewOrders,
}: {
  excludeSlotId?: string;
  existingIds?: Set<string>;
  hiddenRestoreIds?: Set<string>;
  showPreRankedToggle: boolean;
  showCandidatesToggle: boolean;
  selectionMode: 'multiple' | 'single';
  pickVersions: boolean;
  autoPickAllVersions: boolean;
  /** See `SortResultsImportMode`; the picker stays open, so importing clears its selection. */
  importAsVersions: boolean;
  onDraftActivity?: () => void;
  onBack: () => void;
  onImport: (imports: PreparedCloudImport[]) => void;
  onImportAsNewOrders?: (imports: PreparedCloudImport[]) => void;
}) {
  const [versionPicks, setVersionPicks] = useState<VersionPicks>({});
  const [savedRows, setRows] = useState<CloudPickerRow[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [authMessage, setAuthMessage] = useState<string | null>(null);
  const [sortPreference, setSortPreference] = useState<CloudSlotSortPreference>(
    readCloudSlotSortPreference,
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [asPreRanked, setAsPreRanked] = useState<Record<string, boolean>>({});
  const [includeCandidates, setIncludeCandidates] = useState<Record<string, boolean>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const { overrides, setOverrides, excluded, setExcluded, choices, choose, preview, sourceFor } =
    useRankingPreview(importAsVersions);
  const rows = useMemo(() => savedRows?.map((row) =>
    row.entry ? { ...row, entry: preview(row.entry) } : row,
  ) ?? null, [savedRows, preview]);
  const [editTarget, setEditTarget] = useState<{
    slotId: string;
    index: number;
    currentLabel: string;
    currentId: string;
    currentUrl: string | undefined;
    currentImageUrl: string | undefined;
    otherIds: Map<string, string>;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const auth = getAuthState();
    if (auth.status !== 'signed-in') {
      setAuthMessage('Sign in to Google Drive from Settings first.');
      setRows([]);
      return () => {
        cancelled = true;
      };
    }
    if (!auth.folderId) {
      setAuthMessage('Choose a Google Drive backup folder from Settings first.');
      setRows([]);
      return () => {
        cancelled = true;
      };
    }
    void listCloudSlots()
      .then((slots) => {
        if (cancelled) return;
        const visible = slots.filter(
          (slot) =>
            excludeSlotId === undefined || slot.sorterSlotId !== excludeSlotId,
        );
        setRows(
          visible.map((meta) => ({
            meta,
            phase: meta.done === false ? 'in_progress' : 'ready',
          })),
        );
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setListError(
          error instanceof Error ? error.message : 'Could not list Drive slots.',
        );
        setRows([]);
      });
    return () => {
      cancelled = true;
    };
  }, [excludeSlotId]);

  const sortedRows = useMemo(
    () =>
      rows === null
        ? null
        : sortCloudSlotRows(
            filterCloudSlotRows(rows, (row) => row.meta, searchQuery),
            (row) => row.meta,
            sortPreference,
          ),
    [rows, searchQuery, sortPreference],
  );

  function changeSortPreference(preference: CloudSlotSortPreference): void {
    setSortPreference(preference);
    persistCloudSlotSortPreference(preference);
  }

  const loadedEntries = useMemo(
    () =>
      (rows ?? [])
        .map((row) => row.entry)
        .filter((entry): entry is SlotImportEntry => entry !== undefined),
    [rows],
  );
  const selectedEntries = useMemo(
    () =>
      loadedEntries.filter(
        (entry) =>
          entry.status === 'importable' && selected.has(entry.meta.id),
      ),
    [loadedEntries, selected],
  );

  const effectiveItemsForEntry = useCallback(
    (entry: SlotImportEntry): Item[] => {
      if (!entry.items) return [];
      return effectiveSlotImportItems(
        entry.meta.id,
        entry.items,
        overrides,
        excluded,
        existingIds,
        hiddenRestoreIds,
      );
    },
    [overrides, excluded, existingIds, hiddenRestoreIds],
  );

  const rowNameFor = useCallback(
    (entry: SlotImportEntry): string => {
      const cloudId = entry.meta.id.slice('cloud:'.length);
      return rows?.find((row) => row.meta.cloudId === cloudId)?.meta.displayName ?? entry.meta.name;
    },
    [rows],
  );

  const orderedImportsFor = useCallback(
    (entry: SlotImportEntry): SlotRankingImport[] => {
      const name = rowNameFor(entry);
      return rankingImportsForEntry(
        entry,
        pickVersions ? versionPicks[entry.meta.id] : undefined,
        sourceFor(entry, `Cloud sort: ${name}`),
        name,
        effectiveItemsForEntry(entry),
        includeCandidates[entry.meta.id] ?? true,
        overrides,
        excluded,
      );
    },
    [rowNameFor, pickVersions, versionPicks, effectiveItemsForEntry, includeCandidates, overrides, excluded, sourceFor],
  );

  const addableCount = useMemo(
    () =>
      selectedEntries.reduce(
        (count, entry) =>
          count +
          orderedImportsFor(entry).reduce((n, imp) => n + imp.items.length, 0),
        0,
      ),
    [selectedEntries, orderedImportsFor],
  );

  const toggleSelected = useCallback(
    (id: string, on: boolean) => {
      setSelected((prev) =>
        updateSortResultSelection(prev, id, on, selectionMode),
      );
      if (on) {
        setAsPreRanked((prev) =>
          prev[id] === undefined ? { ...prev, [id]: true } : prev,
        );
        const entry = autoPickAllVersions
          ? loadedEntries.find((e) => e.meta.id === id)
          : undefined;
        if (entry) setVersionPicks((prev) => withAllVersionsPicked(prev, entry));
      }
      onDraftActivity?.();
    },
    [onDraftActivity, selectionMode, autoPickAllVersions, loadedEntries],
  );

  const loadCloudSlot = useCallback(
    async (meta: CloudSlotMeta) => {
      setRows((current) =>
        current?.map((row) =>
          row.meta.cloudId === meta.cloudId
            ? { ...row, phase: 'loading', error: undefined }
            : row,
        ) ?? null,
      );
      try {
        const pulled = await pullSlot(meta.cloudId);
        const bodyDone = pulled.blob.progress.done === true;
        const bodyVersions = summarizeVersions(pulled.blob.versions);
        let warning: string | undefined;
        try {
          await repairCloudSlotMetadata(meta.cloudId, meta, pulled.blob, meta.updatedAt);
        } catch (error: unknown) {
          const detail =
            error instanceof Error ? error.message : 'metadata update failed';
          warning = `Loaded, but completion metadata could not be updated: ${detail}`;
        }

        const entry = classifyCloudSlotImport(meta, pulled.blob);
        const id = cloudSlotImportId(meta.cloudId);
        setRows((current) =>
          current?.map((row) =>
            row.meta.cloudId === meta.cloudId
              ? {
                  ...row,
                  meta: { ...row.meta, done: bodyDone, versions: bodyVersions },
                  phase: bodyDone ? 'loaded' : 'in_progress',
                  entry,
                  warning,
                }
              : row,
          ) ?? null,
        );
        if (entry.status === 'importable') {
          // The freshly pulled entry is not in `loadedEntries` yet.
          if (autoPickAllVersions) {
            setVersionPicks((prev) => withAllVersionsPicked(prev, entry));
          }
          toggleSelected(id, true);
        }
      } catch (error: unknown) {
        setRows((current) =>
          current?.map((row) =>
            row.meta.cloudId === meta.cloudId
              ? {
                  ...row,
                  phase: 'failed',
                  error:
                    error instanceof Error
                      ? error.message
                      : 'Could not load this Drive slot.',
                }
              : row,
          ) ?? null,
        );
      }
    },
    [toggleSelected, autoPickAllVersions],
  );

  const buildOtherIds = useCallback(
    (slotId: string, index: number, currentId: string): Map<string, string> => {
      const otherIds = new Map<string, string>();
      for (const entry of loadedEntries) {
        if (!entry.items) continue;
        entry.items.forEach((item, itemIndex) => {
          const key = slotImportOverlayKey(entry.meta.id, itemIndex);
          if (excluded.has(key)) return;
          const effective = applySlotImportItemOverride(
            item,
            overrides.get(key),
          );
          if (entry.meta.id === slotId && itemIndex === index) return;
          if (effective.id === currentId) return;
          otherIds.set(effective.id, effective.label);
        });
      }
      return otherIds;
    },
    [loadedEntries, excluded, overrides],
  );

  const openEdit = useCallback(
    (slotId: string, index: number) => {
      const entry = loadedEntries.find((candidate) => candidate.meta.id === slotId);
      const item = entry?.items?.[index];
      if (!item) return;
      const effective = applySlotImportItemOverride(
        item,
        overrides.get(slotImportOverlayKey(slotId, index)),
      );
      setEditTarget({
        slotId,
        index,
        currentLabel: effective.label,
        currentId: effective.id,
        currentUrl: effective.url,
        currentImageUrl: effective.imageUrl,
        otherIds: buildOtherIds(slotId, index, effective.id),
      });
    },
    [loadedEntries, overrides, buildOtherIds],
  );

  const removePreviewItem = useCallback(
    (slotId: string, index: number) => {
      setExcluded((current) => {
        const next = new Set(current);
        next.add(slotImportOverlayKey(slotId, index));
        return next;
      });
      onDraftActivity?.();
    },
    [onDraftActivity],
  );

  const saveEdit = useCallback(
    (payload: EditItemSavePayload) => {
      if (!editTarget) return;
      const key = slotImportOverlayKey(editTarget.slotId, editTarget.index);
      setOverrides((current) => {
        const next = new Map(current);
        const updated = { ...(next.get(key) ?? {}) };
        if (payload.hydratedItem !== undefined) {
          updated.replacement = payload.hydratedItem;
        }
        if (payload.label !== undefined) updated.label = payload.label;
        if (payload.id !== undefined) updated.id = payload.id;
        if (payload.url !== undefined) updated.url = payload.url;
        if (payload.imageUrl !== undefined) updated.imageUrl = payload.imageUrl;
        next.set(key, updated);
        return next;
      });
      setEditTarget(null);
      onDraftActivity?.();
    },
    [editTarget, onDraftActivity],
  );

  const buildPreparedImports = useCallback(
    (): PreparedCloudImport[] =>
      selectedEntries.flatMap((entry) =>
        orderedImportsFor(entry)
          .filter((imp) => imp.items.length > 0)
          .map((imp) => ({
            ...imp,
            asPreRanked:
              showPreRankedToggle && (asPreRanked[entry.meta.id] ?? true),
          })),
      ),
    [selectedEntries, orderedImportsFor, showPreRankedToggle, asPreRanked],
  );

  const toggleVersion = useCallback(
    (slotId: string, versionId: string, on: boolean) => {
      setVersionPicks((prev) => toggleVersionPick(prev, slotId, versionId, on));
      if (on) toggleSelected(slotId, true);
      onDraftActivity?.();
    },
    [toggleSelected, onDraftActivity],
  );

  const clearPicked = useCallback(() => {
    setSelected(new Set());
    setExpandedId(null);
    setOverrides(new Map());
    setExcluded(new Set());
    setVersionPicks({});
  }, []);

  const submit = useCallback(() => {
    const imports = buildPreparedImports();
    onImport(imports);
    if (importAsVersions && imports.length > 0) clearPicked();
  }, [buildPreparedImports, onImport, importAsVersions, clearPicked]);

  const importLabel = importAsVersions
    ? versionImportLabel(
        selectedEntries.length,
        selectedEntries.reduce(
          (n, entry) => n + orderedImportsFor(entry).filter((imp) => imp.items.length > 0).length,
          0,
        ),
        'Drive',
      )
    : `Import from Drive (${addableCount})`;

  const editStubItem: Item | null = editTarget
    ? {
        id: editTarget.currentId,
        label: editTarget.currentLabel,
        url: editTarget.currentUrl,
        imageUrl: editTarget.currentImageUrl,
      }
    : null;

  return (
    <>
      <div className="sort-results-import-toolbar">
        <span className="sort-results-import-summary">Google Drive slots</span>
        <button type="button" className="btn btn-sm" onClick={onBack}>
          Back to browser saves
        </button>
      </div>
      <p className="csv-hint">
        Drive files are downloaded only when you choose Load. They are imported
        temporarily and are not copied into a browser save slot.
      </p>
      <CloudSlotSortControls
        preference={sortPreference}
        searchQuery={searchQuery}
        onChange={changeSortPreference}
        onSearchQueryChange={setSearchQuery}
      />
      {rows === null && <p className="csv-hint">Loading Google Drive…</p>}
      {authMessage && <p className="csv-hint">{authMessage}</p>}
      {listError && <p className="error-text">{listError}</p>}
      {rows?.length === 0 && !authMessage && !listError && (
        <p className="csv-hint">No sorter slots found in this Drive folder.</p>
      )}
      {sortedRows && sortedRows.length > 0 && (
        <ul className="sort-results-import-list" role="list">
          {sortedRows.map((row) => {
            if (row.entry && row.phase === 'loaded') {
              const id = row.entry.meta.id;
              return (
                <SlotImportRow
                  key={row.meta.cloudId}
                  entry={row.entry}
                  rankingId={choices[id]}
                  onChooseRanking={showCandidatesToggle ? (versionId) => {
                    choose(id, versionId);
                    toggleSelected(id, true);
                  } : undefined}
                  selected={selected.has(id)}
                  expanded={expandedId === id}
                  asPreRanked={asPreRanked[id] ?? true}
                  showPreRankedToggle={showPreRankedToggle}
                  existingIds={existingIds}
                  hiddenRestoreIds={hiddenRestoreIds}
                  overrides={overrides}
                  excluded={excluded}
                  selectionMode={selectionMode}
                  warning={row.warning}
                  onToggleSelect={(on) => toggleSelected(id, on)}
                  onToggleExpand={() =>
                    setExpandedId((current) => (current === id ? null : id))
                  }
                  onTogglePreRanked={(value) =>
                    setAsPreRanked((current) => ({
                      ...current,
                      [id]: value,
                    }))
                  }
                  includeCandidates={includeCandidates[id] ?? true}
                  onToggleIncludeCandidates={
                    showCandidatesToggle
                      ? (value) =>
                          setIncludeCandidates((current) => ({ ...current, [id]: value }))
                      : undefined
                  }
                  onEditItem={openEdit}
                  onRemoveItem={removePreviewItem}
                  versionPicks={pickVersions ? (versionPicks[id] ?? NO_PICKS) : undefined}
                  onToggleVersion={(versionId, on) => toggleVersion(id, versionId, on)}
                />
              );
            }
            const disabled =
              row.phase === 'loading' || row.phase === 'in_progress';
            const status =
              row.phase === 'loading'
                ? 'loading and validating…'
                : row.phase === 'in_progress'
                  ? 'in progress — not importable'
                  : row.phase === 'failed'
                    ? row.error ?? 'could not load'
                    : row.meta.done === true
                      ? cloudReadyLabel(row.meta.versions)
                      : 'legacy save · completion unknown';
            return (
              <li
                key={row.meta.cloudId}
                className={[
                  'sort-results-import-row',
                  disabled ? 'sort-results-import-row--disabled' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <div className="sort-results-import-row-main">
                  <div className="sort-results-import-row-body">
                    <div className="sort-results-import-row-title">
                      {row.meta.displayName}
                    </div>
                    <div className="sort-results-import-row-meta">{status}</div>
                  </div>
                  {!disabled && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void loadCloudSlot(row.meta)}
                    >
                      {row.meta.done === true ? 'Load' : 'Check & load'}
                    </button>
                  )}
                </div>
                {row.warning && <p className="error-text">{row.warning}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {rows && rows.length > 0 && sortedRows?.length === 0 && (
        <p className="csv-hint">No Drive slots match “{searchQuery.trim()}”.</p>
      )}
      <div className="sort-results-import-footer">
        <button
          type="button"
          className="btn primary"
          disabled={addableCount < 1}
          data-tooltip-help data-tooltip={onImportAsNewOrders ? NEW_ORDER_IMPORT_TOOLTIP : undefined}
          onClick={submit}
          onContextMenu={
            onImportAsNewOrders
              ? (event) => {
                  event.preventDefault();
                  const imports = buildPreparedImports();
                  if (imports.length > 0) {
                    onImportAsNewOrders(imports);
                    clearPicked();
                  }
                }
              : undefined
          }
        >
          {importLabel}
        </button>
      </div>
      {editTarget && editStubItem && (
        <EditItemModal
          item={editStubItem}
          allowEditId
          currentId={editTarget.currentId}
          otherIds={editTarget.otherIds}
          onCancel={() => setEditTarget(null)}
          onSave={saveEdit}
        />
      )}
    </>
  );
}

function SlotVersionChecklist({
  slotId,
  defaultLabel,
  versions,
  picks,
  onToggle,
}: {
  slotId: string;
  defaultLabel: string;
  versions: readonly SortVersion[];
  picks: ReadonlySet<string>;
  onToggle: (versionId: string, on: boolean) => void;
}) {
  const newestFirst = [...versions].reverse();
  return (
    <fieldset
      className="sort-results-import-versions"
      onClick={(e) => e.stopPropagation()}
    >
      <legend className="header-hint">
        {picks.size > 0
          ? `${picks.size} version${picks.size === 1 ? '' : 's'} selected — each imports in date order`
          : `No versions selected — importing the ${defaultLabel}`}
      </legend>
      {newestFirst.map((version) => {
        const inputId = `sort-import-version-${slotId}-${version.id}`;
        return (
          <div key={version.id} className="checkbox-row">
            <input
              id={inputId}
              type="checkbox"
              checked={picks.has(version.id)}
              onChange={(e) => onToggle(version.id, e.target.checked)}
            />
            <label htmlFor={inputId}>
              {version.name ? `${version.name} · ` : ''}
              {formatSortVersionDate(version.createdAt, true)} · {version.rankedIds.length} item
              {version.rankedIds.length === 1 ? '' : 's'}
            </label>
          </div>
        );
      })}
    </fieldset>
  );
}

function SlotImportRow({
  entry,
  rankingId,
  onChooseRanking,
  selected,
  expanded,
  asPreRanked,
  showPreRankedToggle,
  existingIds,
  hiddenRestoreIds,
  overrides,
  excluded,
  selectionMode,
  warning,
  onToggleSelect,
  onToggleExpand,
  onTogglePreRanked,
  includeCandidates,
  onToggleIncludeCandidates,
  onEditItem,
  onRemoveItem,
  versionPicks,
  onToggleVersion,
  onSelectWithVersions,
}: {
  entry: SlotImportEntry;
  rankingId?: string;
  onChooseRanking?: (id: string) => void;
  selected: boolean;
  expanded: boolean;
  asPreRanked: boolean;
  showPreRankedToggle: boolean;
  existingIds?: Set<string>;
  hiddenRestoreIds?: Set<string>;
  overrides: SlotImportOverlayMap;
  excluded: SlotImportExcludedRows;
  selectionMode: 'multiple' | 'single';
  warning?: string;
  onToggleSelect: (on: boolean) => void;
  onToggleExpand: () => void;
  onTogglePreRanked: (value: boolean) => void;
  includeCandidates: boolean;
  /** Only when adding to Start staging; other importers take the save as it is. */
  onToggleIncludeCandidates?: (value: boolean) => void;
  onEditItem: (slotId: string, index: number) => void;
  onRemoveItem: (slotId: string, index: number) => void;
  /** Set only in the version-picking variant. */
  versionPicks?: ReadonlySet<string>;
  onToggleVersion?: (versionId: string, on: boolean) => void;
  /** Left click selects (every version the first time); right click selects with none. */
  onSelectWithVersions?: (allVersions: boolean) => void;
}) {
  const importable = entry.status === 'importable';
  const radioName = useId();
  const slotId = entry.meta.id;
  const candidateCount = entry.unplacedItems?.length ?? 0;
  const showVersions =
    importable && versionPicks !== undefined && (entry.versions?.length ?? 0) > 0;
  const versionRowActions = showVersions && onSelectWithVersions !== undefined;
  const defaultLabel = entry.defaultVersion ? 'newest version' : 'current ranking';

  const previewRows = useMemo(() => {
    if (!entry.items) return [];
    return entry.items
      .map((item, index) => {
        const key = slotImportOverlayKey(slotId, index);
        if (excluded.has(key)) return null;
        const effective = applySlotImportItemOverride(
          item,
          overrides.get(key),
        );
        const willRestore = hiddenRestoreIds?.has(effective.id) === true;
        const skippedBySort =
          existingIds?.has(effective.id) === true && !willRestore;
        return { index, effective, skippedBySort, willRestore };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);
  }, [entry.items, slotId, overrides, excluded, existingIds, hiddenRestoreIds]);

  const dupCount = useMemo(() => {
    if (!entry.items || !existingIds) return 0;
    return applySlotImportEdits(slotId, entry.items, overrides, excluded).filter(
      (it) =>
        existingIds.has(it.id) && !hiddenRestoreIds?.has(it.id),
    ).length;
  }, [entry.items, slotId, overrides, excluded, existingIds, hiddenRestoreIds]);

  const restoreCount = useMemo(() => {
    if (!entry.items || !hiddenRestoreIds) return 0;
    return applySlotImportEdits(slotId, entry.items, overrides, excluded).filter(
      (it) => hiddenRestoreIds.has(it.id),
    ).length;
  }, [entry.items, slotId, overrides, excluded, hiddenRestoreIds]);

  function onRowClick(e: React.MouseEvent): void {
    if (!importable) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, input, label, a')) return;
    if (versionRowActions && !selected) {
      onSelectWithVersions!(true);
      return;
    }
    onToggleSelect(!selected);
  }

  function onRowContextMenu(e: React.MouseEvent): void {
    if (!importable || !versionRowActions) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, input, label, a')) return;
    e.preventDefault();
    onSelectWithVersions!(false);
  }

  function onRowKeyDown(e: React.KeyboardEvent): void {
    if (!importable) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onToggleSelect(!selected);
    }
  }

  return (
    <li
      className={[
        'sort-results-import-row',
        selected ? 'sort-results-import-row--selected' : '',
        !importable ? 'sort-results-import-row--disabled' : '',
        importable ? 'sort-results-import-row--clickable' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div
        className="sort-results-import-row-main"
        role={importable ? 'button' : undefined}
        tabIndex={importable ? 0 : undefined}
        onClick={onRowClick}
        onContextMenu={onRowContextMenu}
        onKeyDown={onRowKeyDown}
        data-tooltip-help data-tooltip={
          versionRowActions
            ? `Click to select (every version the first time) · right-click for the ${defaultLabel} only`
            : undefined
        }
      >
        <input
          type={selectionMode === 'single' ? 'radio' : 'checkbox'}
          name={selectionMode === 'single' ? 'sort-result-import' : undefined}
          checked={selected}
          disabled={!importable}
          onChange={(e) => onToggleSelect(e.target.checked)}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Select ${entry.meta.name}`}
        />
        <div className="sort-results-import-row-body">
          <div className="sort-results-import-row-title">{entry.meta.name}</div>
          <div className="sort-results-import-row-meta">
            {slotImportStatusLabel(entry)}
            {dupCount > 0 && (
              <span className="sort-results-import-dup-hint">
                {' '}
                · {dupCount} already in sort
              </span>
            )}
            {restoreCount > 0 && (
              <span className="sort-results-import-dup-hint">
                {' '}
                · {restoreCount} hidden — will reinsert
              </span>
            )}
          </div>
        </div>
        {importable && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand();
            }}
            aria-expanded={expanded}
          >
            {expanded ? 'Hide' : 'Preview'}
          </button>
        )}
      </div>

      {importable && onChooseRanking && !!entry.versions?.length && (selected || expanded) && (
        <fieldset className="sort-results-import-versions">
          <legend className="header-hint">Ranking to import</legend>
          <label className="checkbox-row">
            <input type="radio" name={radioName}
              checked={!entry.versions.some((v) => v.id === rankingId)}
              onChange={() => onChooseRanking('')} />
            Current ranking
          </label>
          <div style={{ maxHeight: '12rem', overflowY: 'auto' }}>
            {[...entry.versions].reverse().map((v) => (
              <label key={v.id} className="checkbox-row">
                <input type="radio" name={radioName} checked={rankingId === v.id}
                  onChange={() => onChooseRanking(v.id)} />
                {v.name ? `${v.name} · ` : ''}{formatSortVersionDate(v.createdAt, true)}
                {' · '}{plural(v.rankedIds.length, 'item')}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {importable && showPreRankedToggle && (selected || expanded) && (
        <div
          className="checkbox-row sort-results-import-mode-row"
          onClick={(e) => e.stopPropagation()}
        >
          <input
            id={`sort-import-preranked-${entry.meta.id}`}
            type="checkbox"
            checked={asPreRanked}
            onChange={(e) => onTogglePreRanked(e.target.checked)}
          />
          <label htmlFor={`sort-import-preranked-${entry.meta.id}`}>
            Treat as one pre-ranked sublist (preserve order)
          </label>
          <span className="header-hint">
            {asPreRanked
              ? 'Items merge as a single sorted sublist at the back of the queue.'
              : 'Each item becomes its own singleton sublist.'}
          </span>
        </div>
      )}

      {importable &&
        onToggleIncludeCandidates &&
        candidateCount > 0 &&
        (selected || expanded) && (
          <div
            className="checkbox-row sort-results-import-mode-row"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              id={`sort-import-candidates-${entry.meta.id}`}
              type="checkbox"
              checked={includeCandidates}
              onChange={(e) => onToggleIncludeCandidates(e.target.checked)}
            />
            <label htmlFor={`sort-import-candidates-${entry.meta.id}`}>
              Include candidates ({candidateCount})
            </label>
            <span className="header-hint">
              {includeCandidates
                ? 'Staged as their own candidates group; turn that off there to sort them as unranked items.'
                : 'Only the ranked items are imported.'}
            </span>
          </div>
        )}

      {warning && <p className="error-text">{warning}</p>}

      {showVersions && (selected || expanded) && (
        <SlotVersionChecklist
          slotId={slotId}
          defaultLabel={defaultLabel}
          versions={entry.versions!}
          picks={versionPicks!}
          onToggle={(versionId, on) => onToggleVersion?.(versionId, on)}
        />
      )}

      {importable && expanded && entry.items && (
        <ol className="sort-results-import-preview">
          {previewRows.map(({ index, effective, skippedBySort, willRestore }) => (
            <li
              key={`${slotId}:${index}`}
              className={[
                'sort-results-import-preview-item',
                skippedBySort ? 'sort-results-import-preview--dup' : '',
                willRestore ? 'sort-results-import-preview--restore' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              <span className="rank">{index + 1}.</span>
              <span className="sort-results-import-preview-label" title={effective.label}>
                {effective.label}
                {willRestore && (
                  <span className="sort-results-import-restore-hint">
                    {' '}
                    (hidden — will reinsert)
                  </span>
                )}
              </span>
              <span className="preview-item-actions">
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => onEditItem(slotId, index)}
                  title={`Edit "${effective.label}"`}
                  aria-label={`Edit ${effective.label}`}
                >
                  ✎
                </button>
                <button
                  type="button"
                  className="icon-btn danger"
                  onClick={() => onRemoveItem(slotId, index)}
                  title={`Remove "${effective.label}" from import`}
                  aria-label={`Remove ${effective.label}`}
                >
                  <RemoveGlyph />
                </button>
              </span>
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}
