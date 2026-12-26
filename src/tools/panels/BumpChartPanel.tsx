import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { RemoveGlyph } from '../../components/RemoveGlyph';
import {
  attachBumpChartTooltips,
  BUMP_CHART_ACTION_SELECTOR,
  BUMP_CHART_TOOLTIP_DELAY_MS,
} from './bumpChartTooltip';
import {
  AddItemsModal,
  type AddItemsModalTab,
} from '../../components/AddItemsModal';
import {
  EditItemModal,
  type EditItemSavePayload,
} from '../../components/EditItemModal';
import { DragScroll } from '../../components/DragScroll';
import { Modal } from '../../components/Modal';
import { reorderKeepingControlPosition } from '../../components/reorderScrollH';
import {
  StagedItemsPanel,
  type StagedGroup,
  type StagedRemovalMarkers,
} from '../../components/StagedItemsPanel';
import { AnilistMiddleClickLink } from '../../lib/importers/anilist/AnilistMiddleClickLink';
import { applyCachedAnilistItemEdit } from '../../lib/importers/anilist/anilistItemMaterialization';
import type { Item } from '../../lib/types';
import type { OrderedSlotImport } from '../../components/SortResultsImportMode';
import type { ToolPanelProps } from '../toolTypes';
import { useToolsPreferences } from '../../hooks/useToolsPreferences';
import type { BumpChartCandidateLayout, BumpChartStyle } from '../toolsPreferences';
import { useToolsDisplayLabelRevision } from '../useToolsDisplayLabelRevision';
import {
  BUMP_CHART_COLORS,
  isFlatRunInterior,
  mergeFlatTimelineSegments,
  bumpChartRows,
  isUnplacedOccurrence,
  isWithinCandidateGroup,
  candidateStackColors,
  carriedCandidateLineages,
  rankedThenUnplaced,
  type BumpChartRows,
  buildBumpTimeline,
  bumpConnectionMovement,
  bumpRowCenterOffsets,
  bumpItemsFromImportedItems,
  bumpItemsFromSortResults,
  dedupeBumpChartItems,
  displayBumpChartItems,
  hasCustomAnilistLabels,
  hydrateBumpChartItems,
  inheritBumpTimelineCustomImages,
  type BumpChartItem,
  type BumpConnection,
  type BumpTimeline,
  type BumpTimelineLineage,
  type BumpTimelineSegment,
} from './bumpChartLogic';
import {
  BUMP_CHART_SLOT_LIMIT,
  deleteSavedBumpChart,
  initializeBumpChartStorage,
  listSavedBumpCharts,
  refreshBumpChartStorage,
  loadActiveBumpChartWorkspace,
  loadSavedBumpChart,
  saveActiveBumpChartWorkspace,
  saveNamedBumpChart,
  type BumpChartColumnSnapshot,
  type BumpChartSideSnapshot,
  type BumpChartWorkspaceSnapshot,
  type SaveNamedBumpChartResult,
  type SavedBumpChartMeta,
} from './bumpChartStorage';
import {
  STATE_REVISION_KEY,
  getStateStorageStatus,
  getStateWriterId,
} from '../../lib/stateStorageDb';
import {
  loadCachedCanvasImage,
  type LoadedCanvasImage,
} from './bumpChartImageCache';
import {
  isAnilistCdnImageUrl,
  resolveBumpMalExportImage,
} from './bumpChartMalExportImages';
import { exportStandaloneBumpChartHtml } from './bumpChartHtmlExport';
import {
  slotVersionImports,
  takeBumpChartHandoff,
} from '../../lib/bumpChartHandoff';
import {
  BUMP_CHART_DEFAULT_ZOOM,
  BUMP_CHART_ZOOM_DEBOUNCE_MS,
  BUMP_CHART_ZOOM_IN_PATH,
  BUMP_CHART_ZOOM_OUT_PATH,
  stepBumpChartZoom,
  unscaleBumpChartForExport,
} from './bumpChartZoom';

type ChartSide = 'left' | 'right';

const BUMP_CHART_HOVER_DELAY_MS = 200;

/**
 * Lifts the focused lineage's cells, and the column cells holding them, above the
 * focus veil. Only these elements restyle on focus; restyling every cell to dim it
 * took hundreds of milliseconds on large charts. Returns the undo.
 */
function markFocusedCells(grid: HTMLElement, lineageKey: string): () => void {
  const cells = Array.from(
    grid.querySelectorAll<HTMLElement>('[data-bump-hover-lineage]'),
  )
    .filter((cell) => cell.dataset.bumpHoverLineage === lineageKey)
    .flatMap((cell) => {
      const columnCell = cell.closest<HTMLElement>('[data-bump-column-cell]');
      return columnCell ? [cell, columnCell] : [cell];
    });
  cells.forEach((cell) => cell.classList.add('is-focus'));
  return () => cells.forEach((cell) => cell.classList.remove('is-focus'));
}

/**
 * The PNG export reads focus from computed styles, which the veil doesn't change, so
 * it applies the HTML export's per-element `is-dimmed` / `is-active` classes while
 * it draws. Returns the undo.
 */
function applyExportFocusClasses(node: HTMLElement): () => void {
  const focusedKey = node.dataset.bumpFocusedLineage;
  if (focusedKey == null) return () => undefined;
  const changed: Array<[Element, string]> = [];
  const mark = (element: Element, className: string): void => {
    element.classList.add(className);
    changed.push([element, className]);
  };
  node
    .querySelectorAll('.bump-chart-svg:not(.bump-chart-focus-svg) .bump-chart-connection')
    .forEach((connection) => {
      const own = connection.getAttribute('data-bump-lineage') === focusedKey;
      mark(connection, own ? 'is-active' : 'is-dimmed');
    });
  node
    .querySelectorAll('.bump-chart-candidate-stack')
    .forEach((stack) => mark(stack, 'is-dimmed'));
  node
    .querySelectorAll('.bump-chart-label-cell, .bump-chart-timeline-cell')
    .forEach((cell) => {
      if (cell.getAttribute('data-bump-hover-lineage') !== focusedKey) {
        mark(cell, 'is-dimmed');
      }
    });
  return () => changed.forEach(([element, className]) => element.classList.remove(className));
}

type BumpStageGroup = {
  id: string;
  source: string;
  items: BumpChartItem[];
} & StagedRemovalMarkers;

type BumpSideDraft = {
  groups: BumpStageGroup[];
  preserveCustomLabels: boolean;
};

type BumpColumnDraft = {
  id: string;
  kind: 'previous' | 'current';
  name?: string;
  draft: BumpSideDraft;
};

type GeneratedBumpColumn = {
  id: string;
  kind: 'previous' | 'current';
  name?: string;
  items: BumpChartItem[];
  hiddenItemIds: Set<string>;
  preserveCustomLabels: boolean;
};

type GeneratedBumpChart = {
  columns: GeneratedBumpColumn[];
};

type EditTarget =
  | {
      scope: 'draft';
      columnId: string;
      groupId: string;
      index: number;
      item: Item;
    }
  | {
      scope: 'chart';
      columnId: string;
      index: number;
      item: Item;
    };

let nextStageId = 1;
let nextColumnId = 2;

function stageId(): string {
  const id = nextStageId;
  nextStageId += 1;
  return `bump-stage-${id}`;
}

/** One staged group for the ranked items and a second for the candidates, when there are any. */
function stageGroupsFor(
  source: string,
  items: readonly BumpChartItem[],
  markedItemIds?: ReadonlySet<string>,
): BumpStageGroup[] {
  const ranked = items.filter(({ unplaced }) => !unplaced);
  const candidates = items.filter(({ unplaced }) => unplaced);
  const marks = (group: readonly BumpChartItem[]) => {
    if (!markedItemIds) return {};
    const ids = new Set(group.filter(({ item }) => markedItemIds.has(item.id)).map(({ item }) => item.id));
    return { markedItemIds: ids };
  };
  return [
    ...(ranked.length > 0 ? [{ id: stageId(), source, items: ranked, ...marks(ranked) }] : []),
    ...(candidates.length > 0
      ? [{ id: stageId(), source, items: candidates, ...marks(candidates) }]
      : []),
  ];
}

function columnId(existingIds: ReadonlySet<string>): string {
  while (existingIds.has(`previous-${nextColumnId}`)) {
    nextColumnId += 1;
  }
  const id = `previous-${nextColumnId}`;
  nextColumnId += 1;
  return id;
}

type HydratedColumnImport = {
  source: string;
  slotName: string;
  items: BumpChartItem[];
};

/**
 * Places imports at the clicked column: the first fills it when empty, the rest become
 * new columns right after it. The trailing column must stay the single `current` one,
 * so inserting after it hands `current` to the last inserted column.
 */
function insertImportsAtColumn(
  columns: readonly BumpColumnDraft[],
  targetColumnId: string,
  imports: readonly HydratedColumnImport[],
): BumpColumnDraft[] {
  const index = columns.findIndex(({ id }) => id === targetColumnId);
  if (index < 0 || imports.length === 0) return [...columns];
  const target = columns[index]!;
  const fillTarget = target.draft.groups.length === 0;
  const filledTarget: BumpColumnDraft = fillTarget
    ? {
        ...target,
        name: target.name ?? imports[0]!.slotName,
        draft: {
          ...target.draft,
          groups: stageGroupsFor(imports[0]!.source, imports[0]!.items),
          preserveCustomLabels: true,
        },
      }
    : target;
  const usedIds = new Set(columns.map(({ id }) => id));
  const nextId = (): string => {
    const id = columnId(usedIds);
    usedIds.add(id);
    return id;
  };
  const inserted: BumpColumnDraft[] = (fillTarget ? imports.slice(1) : imports).map(
    (entry) => ({
      id: nextId(),
      kind: 'previous',
      name: entry.slotName,
      draft: {
        groups: stageGroupsFor(entry.source, entry.items),
        preserveCustomLabels: true,
      },
    }),
  );
  const segment = [filledTarget, ...inserted];
  if (target.kind === 'current' && inserted.length > 0) {
    segment[0] = { ...filledTarget, id: nextId(), kind: 'previous' };
    segment[segment.length - 1] = {
      ...segment[segment.length - 1]!,
      id: 'current',
      kind: 'current',
    };
  }
  const result = [...columns.slice(0, index), ...segment, ...columns.slice(index + 1)];
  const chartWasBlank = columns.every(({ draft }) => draft.groups.length === 0);
  return chartWasBlank && imports.length > 1
    ? dropEmptyCurrentAfterImport(result, segment)
    : result;
}

/**
 * On a blank chart, a multi-version import already supplies the newest order,
 * so the empty "current" column left after it is removed and the last column
 * takes its place. Charts with any loaded order are left as is.
 */
function dropEmptyCurrentAfterImport(
  columns: BumpColumnDraft[],
  segment: readonly BumpColumnDraft[],
): BumpColumnDraft[] {
  const current = columns.find(({ kind }) => kind === 'current');
  if (!current || current.draft.groups.length > 0 || segment.includes(current)) return columns;
  const remaining = columns.filter((column) => column !== current);
  const last = remaining[remaining.length - 1]!;
  remaining[remaining.length - 1] = { ...last, id: 'current', kind: 'current' };
  return remaining;
}

function emptyDraft(): BumpSideDraft {
  return { groups: [], preserveCustomLabels: false };
}

function defaultDraftColumns(): BumpColumnDraft[] {
  return [
    { id: 'previous-1', kind: 'previous', draft: emptyDraft() },
    { id: 'current', kind: 'current', draft: emptyDraft() },
  ];
}

function orderFallbackLabel(columnIndex: number, columnCount: number): string {
  if (columnIndex === columnCount - 1) return 'Current order';
  return columnCount === 2
    ? 'Previous order'
    : `Previous order ${columnIndex + 1}`;
}

function itemsInDraft(draft: BumpSideDraft): BumpChartItem[] {
  return rankedThenUnplaced(dedupeBumpChartItems(
    draft.groups.map((group) =>
      group.markedForRemoval
        ? []
        : group.items.filter(
            (entry) => !group.markedItemIds?.has(entry.item.id),
          ),
    ),
  ));
}

function draftToSnapshot(draft: BumpSideDraft): BumpChartSideSnapshot {
  const items: BumpChartItem[] = [];
  const hiddenItemIds: string[] = [];
  const seen = new Set<string>();
  draft.groups.forEach((group) => {
    group.items.forEach((entry) => {
      const id = entry.item.id;
      if (seen.has(id)) {
        return;
      }
      seen.add(id);
      items.push(entry);
      if (group.markedForRemoval || group.markedItemIds?.has(id)) {
        hiddenItemIds.push(id);
      }
    });
  });
  return {
    items: rankedThenUnplaced(items),
    hiddenItemIds,
    preserveCustomLabels: draft.preserveCustomLabels,
  };
}

function chartColumnToSnapshot(
  column: GeneratedBumpColumn,
): BumpChartColumnSnapshot {
  return {
    id: column.id,
    kind: column.kind,
    ...(column.name ? { name: column.name } : {}),
    items: column.items,
    hiddenItemIds: [...column.hiddenItemIds],
    preserveCustomLabels: column.preserveCustomLabels,
  };
}

function draftFromSnapshot(
  snapshot: BumpChartSideSnapshot,
  source: string,
): BumpSideDraft {
  return {
    groups: stageGroupsFor(source, snapshot.items, new Set(snapshot.hiddenItemIds)),
    preserveCustomLabels: snapshot.preserveCustomLabels,
  };
}

function chartFromSnapshot(
  workspace: BumpChartWorkspaceSnapshot,
): GeneratedBumpChart {
  return {
    columns: workspace.columns.map((column) => ({
      id: column.id,
      kind: column.kind,
      ...(column.name ? { name: column.name } : {}),
      items: column.items,
      hiddenItemIds: new Set(column.hiddenItemIds),
      preserveCustomLabels: column.preserveCustomLabels,
    })),
  };
}

function workspaceFromState(
  columns: readonly BumpColumnDraft[],
  chart: GeneratedBumpChart | null,
  bestMatchByTitle: boolean,
  lastImportTab: AddItemsModalTab,
  tierChangesOnly = false,
): BumpChartWorkspaceSnapshot {
  return {
    version: 2,
    view: chart ? 'chart' : 'staging',
    columns: chart
      ? chart.columns.map(chartColumnToSnapshot)
      : columns.map((column) => ({
          ...draftToSnapshot(column.draft),
          id: column.id,
          kind: column.kind,
          ...(column.name ? { name: column.name } : {}),
        })),
    bestMatchByTitle,
    ...(tierChangesOnly ? { tierChangesOnly } : {}),
    lastImportTab,
  };
}

export function applyBumpChartItemEdit(
  entry: BumpChartItem,
  payload: EditItemSavePayload,
): BumpChartItem {
  const item = applyCachedAnilistItemEdit(entry.item, payload);
  return {
    ...entry,
    item,
    logicalId: payload.id != null ? item.id : entry.logicalId,
  };
}

function otherItemIds(
  target: EditTarget,
  columns: readonly BumpColumnDraft[],
  chart: GeneratedBumpChart | null,
): Map<string, string> {
  const ids = new Map<string, string>();
  if (target.scope === 'draft') {
    const draft = columns.find(({ id }) => id === target.columnId)?.draft;
    if (!draft) return ids;
    draft.groups.forEach((group) => {
      group.items.forEach((entry, index) => {
        if (
          (group.id !== target.groupId || index !== target.index) &&
          entry.item.id !== target.item.id
        ) {
          ids.set(entry.item.id, entry.item.label);
        }
      });
    });
    return ids;
  }
  const entries =
    chart?.columns.find(({ id }) => id === target.columnId)?.items ?? [];
  entries.forEach((entry, index) => {
    if (index !== target.index && entry.item.id !== target.item.id) {
      ids.set(entry.item.id, entry.item.label);
    }
  });
  return ids;
}

function canOpenDetail(item: Item): boolean {
  return (
    item.source?.kind === 'anilist' ||
    item.source?.kind === 'anilist-staff'
  );
}

function openItemDetail(item: Item, panelProps: ToolPanelProps): void {
  if (item.source?.kind === 'anilist') {
    panelProps.onOpenMedia(item.source.externalId, item.label);
  } else if (item.source?.kind === 'anilist-staff') {
    panelProps.onOpenStaff(item.source.externalId, item.label);
  }
}

function InteractiveItemLabel({
  item,
  side,
  panelProps,
  onPrimaryClick,
}: {
  item: Item;
  side: ChartSide;
  panelProps: ToolPanelProps;
  onPrimaryClick?: () => void;
}) {
  // Without a left-click action the label pins its lineage like the rest of the row.
  const inert = !onPrimaryClick && !canOpenDetail(item);
  return (
    <AnilistMiddleClickLink
      url={item.url ?? null}
      className={`bump-chart-item-link bump-chart-item-link--${side}${
        inert ? ' bump-chart-item-link--inert' : ''
      }`}
      onPrimaryClick={
        onPrimaryClick ??
        (canOpenDetail(item)
          ? () => openItemDetail(item, panelProps)
          : undefined)
      }
      title={
        canOpenDetail(item)
          ? `${item.label} (middle-click to open source)`
          : item.label
      }
      data-bump-item-id={item.id}
    >
      {item.imageUrl && <img src={item.imageUrl} alt="" loading="lazy" />}
      <span className="bump-chart-label">{item.label}</span>
    </AnilistMiddleClickLink>
  );
}

/** Matches `bottom` on `.bump-chart-generate-row`. */
const FLOATING_ROW_BOTTOM_PX = 12;

/** Sticky action row that only draws its backdrop while stuck over content. */
function FloatingActionRow({ children, beside }: { children: ReactNode; beside?: ReactNode }) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [isFloating, setIsFloating] = useState(false);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    // The sentinel trails the row; once it is below the viewport the row is stuck.
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        const viewportBottom =
          entry.rootBounds?.bottom ?? window.innerHeight - FLOATING_ROW_BOTTOM_PX;
        setIsFloating(
          !entry.isIntersecting && entry.boundingClientRect.top >= viewportBottom,
        );
      },
      { rootMargin: `0px 0px -${FLOATING_ROW_BOTTOM_PX}px 0px` },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div
        className={`bump-chart-generate-row${isFloating ? ' is-floating' : ''}`}
      >
        <div className="bump-chart-generate-buttons">{children}</div>
        {beside}
      </div>
      <div ref={sentinelRef} aria-hidden="true" />
    </>
  );
}

function BumpStage({
  title,
  orderNumber,
  name,
  draft,
  onRename,
  onImport,
  onRemoveGroup,
  onRemoveItem,
  onEditItem,
  onOpenItemDetail,
  onTogglePreserveCustomLabels,
  onClearAll,
  headingActions,
}: {
  title: string;
  orderNumber: number;
  name?: string;
  draft: BumpSideDraft;
  onRename: (name: string | undefined) => void;
  onImport: () => void;
  onRemoveGroup: (groupId: string) => void;
  onRemoveItem: (groupId: string, index: number) => void;
  onEditItem: (groupId: string, index: number, item: Item) => void;
  onOpenItemDetail: (item: Item) => void;
  onTogglePreserveCustomLabels: () => void;
  onClearAll: () => void;
  headingActions?: ReactNode;
}) {
  const deduped = itemsInDraft(draft);
  const hasCustomLabels = hasCustomAnilistLabels(deduped);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(name ?? '');
  useEffect(() => {
    if (!editingName) setNameDraft(name ?? '');
  }, [editingName, name]);
  const commitName = (): void => {
    const nextName = nameDraft.trim();
    if (nextName !== (name ?? '')) {
      onRename(nextName || undefined);
    }
    setEditingName(false);
  };
  const stagedGroups: StagedGroup[] = draft.groups.map((group) => ({
    id: group.id,
    kind: 'sublist',
    source: group.source,
    tiers: stagedTierRuns(group.items),
    items: displayBumpChartItems(
      group.items,
      draft.preserveCustomLabels,
    ).map((entry) => entry.item),
    markedForRemoval: group.markedForRemoval,
    markedItemIds: group.markedItemIds,
    ...(group.items.length > 0 && group.items.every(({ unplaced }) => unplaced)
      ? { unplaced: true }
      : {}),
  }));

  return (
    <section className="tool-form-card bump-chart-import-card">
      <div className="bump-chart-import-heading">
        <div>
          <h3>
            {editingName ? (
              <input
                className="bump-chart-order-name-input"
                aria-label={`Name ${title}`}
                value={nameDraft}
                maxLength={200}
                autoFocus
                onChange={(event) => setNameDraft(event.target.value)}
                onBlur={commitName}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    event.currentTarget.blur();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setNameDraft(name ?? '');
                    setEditingName(false);
                  }
                }}
              />
            ) : (
              <button
                type="button"
                className="bump-chart-order-name-button"
                aria-label={`Rename ${title}`}
                title={`Rename ${title}`}
                onClick={() => setEditingName(true)}
              >
                {`${orderNumber}. ${name ?? title}`}
              </button>
            )}
          </h3>
          <p>Each import is appended in pre-ranked order.</p>
        </div>
        {headingActions && (
          <div className="bump-chart-import-heading-actions">
            {headingActions}
          </div>
        )}
        <button type="button" className="btn primary" onClick={onImport}>
          Import ranked items
        </button>
      </div>

      {hasCustomLabels && (
        <div className="bump-chart-import-action-row">
          <label
            className="checkbox-row bump-chart-preserve-labels"
            data-tooltip-help data-tooltip="When off, hydrated AniList items use the current display-language setting."
          >
            <input
              type="checkbox"
              checked={draft.preserveCustomLabels}
              onChange={onTogglePreserveCustomLabels}
            />
            Preserve custom labels
          </label>
        </div>
      )}

      <div className="bump-chart-staging-area">
        <div className="bump-chart-staging-heading">
          <div className="bump-chart-staging-title">Staging area</div>
          <span className="bump-chart-stage-count">
            {deduped.length} staged
          </span>
        </div>
        <StagedItemsPanel
          staged={stagedGroups}
          pending={[]}
          showStartControls={false}
          variant="bump-chart"
          ariaLabel={`${title} staged ranked lists`}
          emptyHint="No ranked lists staged yet."
          onClearAll={onClearAll}
          onToggleRemoveGroup={onRemoveGroup}
          onToggleRemoveItem={(groupId, _itemId, index) => {
            if (index != null) onRemoveItem(groupId, index);
          }}
          onEditItem={(groupId, _itemId, index) => {
            const entry =
              index == null
                ? undefined
                : draft.groups
                    .find((group) => group.id === groupId)
                    ?.items[index];
            if (entry && index != null) {
              onEditItem(groupId, index, entry.item);
            }
          }}
          onOpenItemDetail={onOpenItemDetail}
        />
      </div>
    </section>
  );
}

type ChartLayout = {
  width: number;
  height: number;
  columnXs: number[];
  centersByColumn: number[][];
  /** Centre line of each row's bottom border, redrawn above the focus veil. */
  rowSeparatorYs: number[];
  eventBoundsByColumn: Array<
    Array<{ left: number; right: number } | null>
  >;
  /** Each column's candidate group pill, end columns included. */
  candidateGroupBounds?: Array<{ left: number; right: number } | null>;
};

const BUMP_ENDPOINT_NODE_GUTTER = 12;
const BUMP_COMPACT_NODE_HALF_WIDTH = 21;
/** Period of the guide's `stroke-dasharray: 3 5`. */
const BUMP_GUIDE_DASH_PERIOD = 8;

/**
 * A row guide for the focus layer, split around the row's pills and event cards so
 * it doesn't cross them above the veil. Each piece starts on the dash period so
 * its dashes line up with the faded guide underneath.
 */
export function focusGuidePath(
  layout: ChartLayout,
  rowIndex: number,
  y: number,
  rows?: BumpChartRows,
): string {
  const start = layout.columnXs[0] ?? 0;
  const end = layout.columnXs[layout.columnXs.length - 1] ?? layout.width;
  const gaps = layout.columnXs
    .slice(1, -1)
    .flatMap((x, offset) => {
      const columnIndex = offset + 1;
      const itemIndex = rows ? rows.itemIndexByRow[columnIndex]?.[rowIndex] : rowIndex;
      if (itemIndex == null || layout.centersByColumn[columnIndex]?.[itemIndex] == null) {
        return [];
      }
      const bounds = layout.eventBoundsByColumn[columnIndex]?.[itemIndex];
      return [
        bounds ?? {
          left: x - BUMP_COMPACT_NODE_HALF_WIDTH,
          right: x + BUMP_COMPACT_NODE_HALF_WIDTH,
        },
      ];
    })
    .sort((a, b) => a.left - b.left);
  const pieces: string[] = [];
  let from = start;
  for (const gap of [...gaps, { left: end, right: end }]) {
    const snapped =
      start + Math.ceil((from - start) / BUMP_GUIDE_DASH_PERIOD) * BUMP_GUIDE_DASH_PERIOD;
    if (gap.left > snapped) pieces.push(`M ${snapped} ${y} H ${gap.left}`);
    from = Math.max(from, gap.right);
  }
  return pieces.join(' ');
}

/** Null for the empty row above the candidates. */
function rowCenterY(layout: ChartLayout, rows: BumpChartRows, rowIndex: number): number | null {
  for (let column = 0; column < layout.centersByColumn.length; column += 1) {
    const itemIndex = rows.itemIndexByRow[column]?.[rowIndex];
    const y = itemIndex == null ? undefined : layout.centersByColumn[column]?.[itemIndex];
    if (y != null) return y;
  }
  return null;
}

export function bumpTimelineColumnAnchorX(
  columnIndex: number,
  columnCount: number,
  rootLeft: number,
  cellRect: Pick<DOMRect, 'left' | 'right' | 'width'>,
): number {
  if (columnIndex === 0) {
    return cellRect.right - rootLeft + BUMP_ENDPOINT_NODE_GUTTER;
  }
  if (columnIndex === columnCount - 1) {
    return cellRect.left - rootLeft - BUMP_ENDPOINT_NODE_GUTTER;
  }
  return cellRect.left - rootLeft + cellRect.width / 2;
}

function sameLayout(a: ChartLayout | null, b: ChartLayout): boolean {
  return (
    a?.width === b.width &&
    a.height === b.height &&
    a.columnXs.length === b.columnXs.length &&
    a.centersByColumn.length === b.centersByColumn.length &&
    a.eventBoundsByColumn.length === b.eventBoundsByColumn.length &&
    a.columnXs.every((value, index) => value === b.columnXs[index]) &&
    a.rowSeparatorYs.length === b.rowSeparatorYs.length &&
    a.rowSeparatorYs.every((value, index) => value === b.rowSeparatorYs[index]) &&
    a.centersByColumn.every(
      (centers, columnIndex) =>
        centers.length === b.centersByColumn[columnIndex]?.length &&
        centers.every(
          (value, itemIndex) =>
            value === b.centersByColumn[columnIndex]?.[itemIndex],
        ),
    ) &&
    a.eventBoundsByColumn.every(
      (bounds, columnIndex) =>
        bounds.length === b.eventBoundsByColumn[columnIndex]?.length &&
        bounds.every((value, itemIndex) => {
          const other = b.eventBoundsByColumn[columnIndex]?.[itemIndex];
          return (
            value?.left === other?.left && value?.right === other?.right
          );
        }),
    ) &&
    (a.candidateGroupBounds?.length ?? 0) === (b.candidateGroupBounds?.length ?? 0) &&
    (a.candidateGroupBounds ?? []).every((value, columnIndex) => {
      const other = b.candidateGroupBounds?.[columnIndex];
      return value?.left === other?.left && value?.right === other?.right;
    })
  );
}

export function bumpTimelinePathEndpoints(
  leftAnchorX: number,
  rightAnchorX: number,
  leftEventBounds: { left: number; right: number } | null,
  rightEventBounds: { left: number; right: number } | null,
): { startX: number; endX: number } {
  return {
    startX: leftEventBounds?.right ?? leftAnchorX,
    endX: rightEventBounds?.left ?? rightAnchorX,
  };
}

export function bumpTimelinePathMidpoint(
  leftAnchorX: number,
  rightAnchorX: number,
  leftEventBounds: { left: number; right: number } | null,
  rightEventBounds: { left: number; right: number } | null,
  leftY: number,
  rightY: number,
): { x: number; y: number } {
  const { startX, endX } = bumpTimelinePathEndpoints(
    leftAnchorX,
    rightAnchorX,
    leftEventBounds,
    rightEventBounds,
  );
  return {
    x: (startX + endX) / 2,
    y: (leftY + rightY) / 2,
  };
}

function eventBounds(
  layout: ChartLayout,
  columnIndex: number,
  itemIndex: number,
): { left: number; right: number } | null {
  return layout.eventBoundsByColumn[columnIndex]?.[itemIndex] ?? null;
}

export function bumpChangePathEndpoints(
  kind: 'removed' | 'added',
  eventEdgeX: number,
  markerX: number,
): { startX: number; endX: number } {
  return kind === 'removed'
    ? { startX: eventEdgeX, endX: markerX }
    : { startX: markerX, endX: eventEdgeX };
}

function timelineMovementPath(
  connection: BumpTimelineSegment,
  layout: ChartLayout,
): string {
  const rightColumn = (connection.endPairIndex ?? connection.pairIndex) + 1;
  const leftX = layout.columnXs[connection.pairIndex] ?? 0;
  const rightX = layout.columnXs[rightColumn] ?? 0;
  const leftY =
    connection.leftIndex == null
      ? null
      : layout.centersByColumn[connection.pairIndex]?.[
          connection.leftIndex
        ] ?? 0;
  const rightY =
    connection.rightIndex == null
      ? null
      : layout.centersByColumn[rightColumn]?.[connection.rightIndex] ?? 0;
  if (connection.kind === 'removed') {
    const bounds = eventBounds(
      layout,
      connection.pairIndex,
      connection.leftIndex!,
    );
    const { startX, endX } = bumpChangePathEndpoints(
      connection.kind,
      bounds?.right ?? leftX,
      changeMarkerX(connection, layout),
    );
    return `M ${startX} ${leftY} L ${endX} ${leftY}`;
  }
  if (connection.kind === 'added') {
    const bounds = eventBounds(
      layout,
      connection.pairIndex + 1,
      connection.rightIndex!,
    );
    const { startX, endX } = bumpChangePathEndpoints(
      connection.kind,
      bounds?.left ?? rightX,
      changeMarkerX(connection, layout),
    );
    return `M ${startX} ${rightY} L ${endX} ${rightY}`;
  }
  const { startX, endX } = bumpTimelinePathEndpoints(
    leftX,
    rightX,
    eventBounds(layout, connection.pairIndex, connection.leftIndex!),
    eventBounds(layout, rightColumn, connection.rightIndex!),
  );
  if (leftY === rightY) return `M ${startX} ${leftY} H ${endX}`;
  const control = (endX - startX) * 0.42;
  return `M ${startX} ${leftY} C ${startX + control} ${leftY}, ${
    endX - control
  } ${rightY}, ${endX} ${rightY}`;
}

function changeMarkerX(
  connection: BumpTimelineSegment,
  layout: ChartLayout,
): number {
  if (connection.kind === 'removed') {
    const anchor = layout.columnXs[connection.pairIndex] ?? 0;
    const bounds = eventBounds(
      layout,
      connection.pairIndex,
      connection.leftIndex!,
    );
    return bounds ? bounds.right + 45 : anchor + 55;
  }
  const anchor = layout.columnXs[connection.pairIndex + 1] ?? 0;
  const bounds = eventBounds(
    layout,
    connection.pairIndex + 1,
    connection.rightIndex!,
  );
  return bounds ? bounds.left - 45 : anchor - 55;
}

function ChangeMarker({
  kind,
  x,
  y,
}: {
  kind: 'removed' | 'added';
  x: number;
  y: number;
}) {
  return (
    <g className={`bump-chart-change-marker bump-chart-change-marker--${kind}`}>
      <circle cx={x} cy={y} r="10" />
      {kind === 'added' ? (
        <>
          <line x1={x - 4.5} y1={y} x2={x + 4.5} y2={y} />
          <line x1={x} y1={y - 4.5} x2={x} y2={y + 4.5} />
        </>
      ) : (
        <>
          <line x1={x - 4} y1={y - 4} x2={x + 4} y2={y + 4} />
          <line x1={x + 4} y1={y - 4} x2={x - 4} y2={y + 4} />
        </>
      )}
    </g>
  );
}

function MovementBadge({
  movement,
  x,
  y,
  lineageKey,
  exportXs = [x],
}: {
  movement: number;
  x: number;
  y: number;
  lineageKey: string;
  /** Where PNG exports paint the badge: every corridor of a Simplified run. */
  exportXs?: readonly number[];
}) {
  const label = movementBadgeLabel(movement);
  let tone: 'positive' | 'negative' | 'neutral' = 'neutral';
  let scoreToneClass = '';
  if (movement > 0) {
    tone = 'positive';
    scoreToneClass = 'tool-score-tone--high';
  } else if (movement < 0) {
    tone = 'negative';
    scoreToneClass = 'tool-score-tone--low';
  }
  const width = movementBadgeWidth(label);
  return (
    <g
      className={[
        'bump-chart-movement-badge',
        `bump-chart-movement-badge--${tone}`,
        scoreToneClass,
      ]
        .filter(Boolean)
        .join(' ')}
      transform={`translate(${x} ${y})`}
      data-badge-label={label}
      data-badge-width={width}
      data-badge-x={exportXs.join(' ')}
      data-badge-y={y}
      data-bump-lineage={lineageKey}
      data-png-exclude="true"
      aria-hidden="true"
    >
      <rect x={-width / 2} y="-10" width={width} height="20" rx="10" />
      <text textAnchor="middle" dominantBaseline="central">
        {label}
      </text>
    </g>
  );
}


function movementBadgeLabel(movement: number): string {
  return movement > 0 ? `+${movement}` : `${movement}`;
}

function movementBadgeWidth(label: string): number {
  return Math.max(28, label.length * 7 + 12);
}

type FocusedMovementBadge = {
  key: string;
  lineageKey: string;
  movement: number;
  x: number;
  y: number;
  /** Set for a Simplified run badge: the span it may slide along to stay in view. */
  /** Set for a Simplified run badge: its first corridor midpoint, the leftmost it may float to. */
  runStartX?: number;
  /** Every corridor midpoint of the run, for PNG exports. */
  exportXs?: readonly number[];
};

/**
 * Places a run badge at `home` (the run's last corridor midpoint, where the line
 * moves on). While home is past the right edge, the badge waits `gap` inside that
 * edge, but not left of the run's first corridor; past the left edge it scrolls off.
 * e.g. home 5000, view 0–1260, gap 252 → 994: `----[0]--|`.
 */
export function floatingRunBadgeX(
  home: number,
  runStartX: number,
  visible: { left: number; right: number },
  halfWidth: number,
  gap: number,
): number {
  const waitX = visible.right - gap - halfWidth;
  return home <= waitX ? home : Math.max(waitX, runStartX);
}

/**
 * Badges of the focused lineage. Owns the scroll listener so floating run badges
 * re-render alone while the chart scrolls.
 */
function FocusedMovementBadges({
  badges,
  scrollElement,
  scale,
  edgeGap,
}: {
  badges: readonly FocusedMovementBadge[];
  scrollElement: HTMLElement | null;
  scale: number;
  /** Chart-unit gap a waiting run badge keeps from the right edge. */
  edgeGap: number;
}) {
  const groupRef = useRef<SVGGElement>(null);
  const [visible, setVisible] = useState<{ left: number; right: number } | null>(null);
  const floats = badges.some(({ runStartX }) => runStartX != null);
  useLayoutEffect(() => {
    const svg = groupRef.current?.ownerSVGElement;
    if (!floats || !svg || !scrollElement) {
      setVisible(null);
      return;
    }
    // The SVG's offset inside the scroll content is fixed, so scroll events only need scrollLeft.
    const svgLeft =
      svg.getBoundingClientRect().left -
      scrollElement.getBoundingClientRect().left +
      scrollElement.scrollLeft;
    let frame = 0;
    const update = (): void => {
      frame = 0;
      const left = (scrollElement.scrollLeft - svgLeft) / scale;
      setVisible({ left, right: left + scrollElement.clientWidth / scale });
    };
    const schedule = (): void => {
      if (frame === 0) frame = requestAnimationFrame(update);
    };
    update();
    scrollElement.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      scrollElement.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [floats, scrollElement, scale, badges]);
  return (
    <g ref={groupRef}>
      {badges.map((badge) => {
        const x =
          badge.runStartX != null && visible
            ? floatingRunBadgeX(
                badge.x,
                badge.runStartX,
                visible,
                movementBadgeWidth(movementBadgeLabel(badge.movement)) / 2,
                edgeGap,
              )
            : badge.x;
        return (
          <MovementBadge
            // Chrome left a moved badge unpainted in the very wide SVG; a fresh element repaints.
            key={badge.runStartX != null ? `${badge.key}:${Math.round(x)}` : badge.key}
            movement={badge.movement}
            x={x}
            y={badge.y}
            exportXs={badge.exportXs}
            lineageKey={badge.lineageKey}
          />
        );
      })}
    </g>
  );
}

/** Half the average distance between version columns, e.g. columns 600 apart → 300. */
function halfColumnPitch(layout: ChartLayout): number {
  const { columnXs } = layout;
  if (columnXs.length < 2) return 0;
  return (columnXs[columnXs.length - 1]! - columnXs[0]!) / (columnXs.length - 1) / 2;
}

function pairBadgeMidpoint(
  layout: ChartLayout,
  segment: BumpTimelineSegment,
  pair: number,
  leftY: number,
  rightY: number,
): { x: number; y: number } {
  return bumpTimelinePathMidpoint(
    layout.columnXs[pair] ?? 0,
    layout.columnXs[pair + 1] ?? 0,
    eventBounds(layout, pair, segment.leftIndex!),
    eventBounds(layout, pair + 1, segment.rightIndex!),
    leftY,
    rightY,
  );
}

/** One badge per segment; a merged run's badge sits at its last corridor and may float along it. */
function focusedMovementBadges(
  segments: readonly BumpTimelineSegment[],
  layout: ChartLayout,
  rows?: BumpChartRows,
): FocusedMovementBadge[] {
  return segments.flatMap((segment) => {
    const movement = bumpConnectionMovement(segment, rows);
    if (movement == null) return [];
    const lastPair = segment.endPairIndex ?? segment.pairIndex;
    const leftY =
      segment.leftIndex == null
        ? null
        : layout.centersByColumn[segment.pairIndex]?.[segment.leftIndex];
    const rightY =
      segment.rightIndex == null
        ? null
        : layout.centersByColumn[lastPair + 1]?.[segment.rightIndex];
    if (leftY == null || rightY == null) return [];
    const midpoints = Array.from({ length: lastPair - segment.pairIndex + 1 }, (_, offset) =>
      pairBadgeMidpoint(layout, segment, segment.pairIndex + offset, leftY, rightY),
    );
    const first = midpoints[0]!;
    const last = midpoints[midpoints.length - 1]!;
    return [
      {
        key: `movement:${segment.key}`,
        lineageKey: segment.lineageKey,
        movement,
        x: last.x,
        y: first.y,
        runStartX: midpoints.length > 1 ? first.x : undefined,
        exportXs: midpoints.length > 1 ? midpoints.map(({ x }) => x) : undefined,
      },
    ];
  });
}

function cubicCoordinate(
  start: number,
  firstControl: number,
  secondControl: number,
  end: number,
  t: number,
): number {
  const remaining = 1 - t;
  return (
    remaining ** 3 * start +
    3 * remaining ** 2 * t * firstControl +
    3 * remaining * t ** 2 * secondControl +
    t ** 3 * end
  );
}

const INFERRED_MARKER_PREFERRED_POSITION = 0.95;
const INFERRED_MARKER_MIN_NODE_SEPARATION = 38;

export function inferredMatchMarkerPosition(
  width: number,
  leftY: number,
  rightY: number,
): { x: number; y: number; pathPosition: number; nodeSeparation: number } {
  const control = width * 0.42;
  const pointAt = (pathPosition: number): { x: number; y: number } => ({
    x: cubicCoordinate(
      0,
      control,
      width - control,
      width,
      pathPosition,
    ),
    y: cubicCoordinate(leftY, leftY, rightY, rightY, pathPosition),
  });
  const rightNode = { x: width, y: rightY };
  const separationAt = (pathPosition: number): number => {
    const point = pointAt(pathPosition);
    return Math.hypot(point.x - rightNode.x, point.y - rightNode.y);
  };

  let pathPosition = INFERRED_MARKER_PREFERRED_POSITION;
  if (
    separationAt(pathPosition) < INFERRED_MARKER_MIN_NODE_SEPARATION
  ) {
    let farther = 0;
    let nearer = pathPosition;
    for (let iteration = 0; iteration < 16; iteration += 1) {
      const candidate = (farther + nearer) / 2;
      if (
        separationAt(candidate) >= INFERRED_MARKER_MIN_NODE_SEPARATION
      ) {
        farther = candidate;
      } else {
        nearer = candidate;
      }
    }
    pathPosition = farther;
  }

  const point = pointAt(pathPosition);
  return {
    ...point,
    pathPosition,
    nodeSeparation: separationAt(pathPosition),
  };
}

function InferredMatchMarker({
  connection,
  startX,
  endX,
  leftY,
  rightY,
}: {
  connection: BumpConnection;
  startX: number;
  endX: number;
  leftY: number;
  rightY: number;
}) {
  const width = endX - startX;
  const { x: localX, y, pathPosition, nodeSeparation } =
    inferredMatchMarkerPosition(width, leftY, rightY);
  const x = startX + localX;
  const description =
    connection.matchBasis === 'alternate-title'
      ? 'Inferred match from an AniList title variant'
      : 'Inferred match from a normalized label';
  return (
    <g
      className="bump-chart-inferred-marker"
      role="img"
      aria-label={description}
      tabIndex={0}
      data-marker-x={x}
      data-marker-y={y}
      data-path-position={pathPosition}
      data-preferred-path-position={INFERRED_MARKER_PREFERRED_POSITION}
      data-node-separation={nodeSeparation}
    >
      <title>{description}</title>
      <circle
        className="bump-chart-inferred-marker-backdrop"
        cx={x}
        cy={y}
        r="9"
      />
      <g
        className="bump-chart-inferred-icon"
        transform={`translate(${x - 9} ${y - 9}) scale(0.75)`}
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="10" />
        <line x1="12" y1="16" x2="12" y2="12" />
        <line x1="12" y1="8" x2="12.01" y2="8" />
      </g>
    </g>
  );
}

/** Candidates have no rank. */
function rankText(rank: number | null): string {
  return rank == null ? '—' : `#${rank}`;
}

function rankAriaLabel(rank: number | null, item: Item): string {
  return rank == null ? `Edit candidate: ${item.label}` : `Edit rank ${rank}: ${item.label}`;
}

function BumpChartLabel({
  side,
  item,
  rank,
  lineageKey,
  panelProps,
  onFocus,
  onEdit,
}: {
  side: ChartSide;
  item: Item;
  rank: number | null;
  lineageKey: string | undefined;
  panelProps: ToolPanelProps;
  onFocus: (key: string | null) => void;
  onEdit: () => void;
}) {
  const rankButton = (
    <button
      type="button"
      className="bump-chart-rank"
      onClick={onEdit}
      title={`Edit ${rankText(rank)} ${item.label}`}
      aria-label={rankAriaLabel(rank, item)}
    >
      {rankText(rank)}
    </button>
  );
  return (
    <div
      className={[
        'bump-chart-label-cell',
        `bump-chart-label-cell--${side}`,
      ].join(' ')}
      data-bump-hover-lineage={lineageKey}
      data-bump-lineage={lineageKey}
      onMouseEnter={() => onFocus(lineageKey ?? null)}
      onMouseLeave={() => onFocus(null)}
    >
      {side === 'right' && rankButton}
      <InteractiveItemLabel
        item={item}
        side={side}
        panelProps={panelProps}
      />
      {side === 'left' && rankButton}
    </div>
  );
}

function TimelineOccurrenceCell({
  item,
  rank,
  columnIndex,
  itemIndex,
  lineageKey,
  color,
  isEntry,
  isDeparture,
  panelProps,
  onFocus,
  onEdit,
}: {
  item: Item;
  rank: number | null;
  columnIndex: number;
  itemIndex: number;
  lineageKey: string;
  color: string;
  isEntry: boolean;
  isDeparture: boolean;
  panelProps: ToolPanelProps;
  onFocus: (key: string | null) => void;
  onEdit: () => void;
}) {
  const event = isEntry || isDeparture;
  const style = {
    color,
    '--bump-lineage-color': color,
  } as CSSProperties;
  if (!event) {
    return (
      <div
        className="bump-chart-timeline-cell"
        data-bump-hover-lineage={lineageKey}
        style={style}
        onMouseEnter={() => onFocus(lineageKey)}
        onMouseLeave={() => onFocus(null)}
      >
        {/* The ring's edge pins the lineage; the link inside edits the item. */}
        <div
          className="bump-chart-compact-ring"
          data-bump-lineage={lineageKey}
          data-label={item.label}
        >
          <AnilistMiddleClickLink
            url={item.url ?? null}
            className="bump-chart-compact-node"
            aria-label={rankAriaLabel(rank, item)}
            data-label={item.label}
            role="button"
            tabIndex={0}
            onPrimaryClick={onEdit}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onEdit();
              }
            }}
          >
            {rankText(rank)}
          </AnilistMiddleClickLink>
        </div>
      </div>
    );
  }
  return (
    <div
      className={[
        'bump-chart-timeline-cell',
        'bump-chart-event-label',
      ].join(' ')}
      data-bump-event="true"
      data-column-index={columnIndex}
      data-item-index={itemIndex}
      data-bump-lineage={lineageKey}
      data-bump-hover-lineage={lineageKey}
      style={style}
      onMouseEnter={() => onFocus(lineageKey)}
      onMouseLeave={() => onFocus(null)}
    >
      <div className="bump-chart-event-node">
        <button
          type="button"
          className="bump-chart-rank"
          onClick={onEdit}
          title={`Edit ${rankText(rank)} ${item.label}`}
          aria-label={rankAriaLabel(rank, item)}
        >
          {rankText(rank)}
        </button>
        <InteractiveItemLabel
          item={item}
          side="right"
          panelProps={panelProps}
        />
      </div>
    </div>
  );
}

function drawCoverImage(
  context: CanvasRenderingContext2D,
  image: CanvasImageSource,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const sourceWidth =
    image instanceof HTMLImageElement
      ? image.naturalWidth
      : typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap
        ? image.width
        : width;
  const sourceHeight =
    image instanceof HTMLImageElement
      ? image.naturalHeight
      : typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap
        ? image.height
        : height;
  const scale = Math.max(width / sourceWidth, height / sourceHeight);
  const cropWidth = width / scale;
  const cropHeight = height / scale;
  context.drawImage(
    image,
    (sourceWidth - cropWidth) / 2,
    (sourceHeight - cropHeight) / 2,
    cropWidth,
    cropHeight,
    x,
    y,
    width,
    height,
  );
}

function canvasFont(style: CSSStyleDeclaration): string {
  return `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
}

function drawElementText(
  context: CanvasRenderingContext2D,
  element: HTMLElement,
  rootRect: DOMRect,
): void {
  const text = element.textContent ?? '';
  if (!text) return;
  const style = getComputedStyle(element);
  context.fillStyle = style.color;
  context.font = canvasFont(style);
  context.textBaseline = 'middle';

  const textNodes: Text[] = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    if (current instanceof Text && current.data.length > 0) {
      textNodes.push(current);
    }
    current = walker.nextNode();
  }
  if (textNodes.length === 0) {
    const rect = element.getBoundingClientRect();
    context.fillText(
      text,
      rect.left - rootRect.left,
      rect.top - rootRect.top + rect.height / 2,
    );
    return;
  }

  const lines = new Map<
    number,
    { text: string; left: number; top: number; bottom: number }
  >();
  for (const textNode of textNodes) {
    for (let index = 0; index < textNode.data.length; index += 1) {
      const range = document.createRange();
      range.setStart(textNode, index);
      range.setEnd(textNode, index + 1);
      const rect = range.getBoundingClientRect();
      const key = Math.round(rect.top * 2) / 2;
      const line = lines.get(key);
      if (line) {
        line.text += textNode.data[index];
        line.top = Math.min(line.top, rect.top);
        line.bottom = Math.max(line.bottom, rect.bottom);
      } else {
        lines.set(key, {
          text: textNode.data[index]!,
          left: rect.left,
          top: rect.top,
          bottom: rect.bottom,
        });
      }
    }
  }
  for (const line of lines.values()) {
    context.fillText(
      line.text,
      line.left - rootRect.left,
      (line.top + line.bottom) / 2 - rootRect.top,
    );
  }
}

function chartLabelOpacity(element: Element): number {
  const cell = element.closest<HTMLElement>(
    '.bump-chart-label-cell, .bump-chart-timeline-cell',
  );
  const cellOpacity = Number.parseFloat(
    cell ? getComputedStyle(cell).opacity : '1',
  );
  const elementOpacity =
    cell === element
      ? 1
      : Number.parseFloat(getComputedStyle(element).opacity);
  const eventNode = element.closest<HTMLElement>('.bump-chart-event-node');
  const eventNodeOpacity =
    eventNode == null || eventNode === element
      ? 1
      : Number.parseFloat(getComputedStyle(eventNode).opacity);
  return (
    (Number.isFinite(cellOpacity) ? cellOpacity : 1) *
    (Number.isFinite(eventNodeOpacity) ? eventNodeOpacity : 1) *
    (Number.isFinite(elementOpacity) ? elementOpacity : 1)
  );
}

type ExportChartPngOptions = {
  includeImages?: boolean;
  itemsById?: ReadonlyMap<string, Item>;
  useMalImages?: boolean;
  onImageProgress?: (completed: number, total: number) => void;
};

export type ExportChartPngResult = {
  failedMalImageItems: Item[];
  fuzzyMalImageItems: Item[];
};

type ResolvedExportImages = ExportChartPngResult & {
  loadedImages: Array<LoadedCanvasImage | null>;
};

async function resolveExportImages(
  imageElements: readonly HTMLImageElement[],
  options: ExportChartPngOptions,
): Promise<ResolvedExportImages> {
  let completed = 0;
  const total = imageElements.length;
  options.onImageProgress?.(completed, total);
  const resolutions = await Promise.all(
    imageElements.map(async (image) => {
      const src = image.currentSrc || image.src;
      let loaded: LoadedCanvasImage | null = null;
      let failedMalImageItem: Item | null = null;
      let fuzzyMalImageItem: Item | null = null;
      if (isAnilistCdnImageUrl(src)) {
        const itemId =
          image.closest<HTMLElement>('[data-bump-item-id]')?.dataset.bumpItemId;
        const item = itemId ? options.itemsById?.get(itemId) : undefined;
        if (options.useMalImages && item) {
          const fallback = await resolveBumpMalExportImage(item);
          if (fallback) {
            if (fallback.matchKind === 'fuzzy') {
              fuzzyMalImageItem = item;
            }
            loaded = await loadCachedCanvasImage(
              fallback.url,
              fallback.cacheKey,
              {
                refreshStaleSource: async () => {
                  const refreshed = await resolveBumpMalExportImage(item, {
                    forceRefresh: true,
                  });
                  if (refreshed?.matchKind === 'fuzzy') {
                    fuzzyMalImageItem = item;
                  }
                  return refreshed;
                },
              },
            );
          }
          if (!loaded) {
            failedMalImageItem = item;
          }
        }
      } else {
        loaded = await loadCachedCanvasImage(src);
      }
      completed += 1;
      options.onImageProgress?.(completed, total);
      return { loaded, failedMalImageItem, fuzzyMalImageItem };
    }),
  );
  const failedMalImageItems = new Map<string, Item>();
  const fuzzyMalImageItems = new Map<string, Item>();
  for (const { failedMalImageItem, fuzzyMalImageItem } of resolutions) {
    if (failedMalImageItem) {
      failedMalImageItems.set(failedMalImageItem.id, failedMalImageItem);
    }
    if (fuzzyMalImageItem) {
      fuzzyMalImageItems.set(fuzzyMalImageItem.id, fuzzyMalImageItem);
    }
  }
  return {
    loadedImages: resolutions.map(({ loaded }) => loaded),
    failedMalImageItems: [...failedMalImageItems.values()],
    fuzzyMalImageItems: [...fuzzyMalImageItems.values()],
  };
}

function prepareExportImageLayout(
  node: HTMLElement,
  imageElements: readonly HTMLImageElement[],
  loadedImages: readonly (LoadedCanvasImage | null)[],
): () => void {
  const rows = Array.from(
    node.querySelectorAll<HTMLElement>('.bump-chart-row'),
  );
  const rowStyles = rows.map((row) => ({
    row,
    height: row.style.height,
    minHeight: row.style.minHeight,
    maxHeight: row.style.maxHeight,
  }));
  for (const { row } of rowStyles) {
    const height = `${row.getBoundingClientRect().height}px`;
    row.style.height = height;
    row.style.minHeight = height;
    row.style.maxHeight = height;
  }

  const imageStyles = imageElements.map((image) => ({
    image,
    display: image.style.display,
  }));
  imageElements.forEach((image, index) => {
    if (!loadedImages[index]) {
      image.style.display = 'none';
    }
  });

  return () => {
    for (const { row, height, minHeight, maxHeight } of rowStyles) {
      row.style.height = height;
      row.style.minHeight = minHeight;
      row.style.maxHeight = maxHeight;
    }
    for (const { image, display } of imageStyles) {
      image.style.display = display;
    }
  };
}

export function bumpChartExportCanvasLayout(node: HTMLElement): {
  width: number;
  height: number;
  scale: number;
  canvasWidth: number;
  canvasHeight: number;
} {
  const rootRect = node.getBoundingClientRect();
  const width = Math.ceil(Math.max(rootRect.width, node.scrollWidth));
  const height = Math.ceil(Math.max(rootRect.height, node.scrollHeight));
  const maxCanvasSide = 32_767;
  const maxCanvasPixels = 100_000_000;
  const scale = Math.min(
    2,
    maxCanvasSide / Math.max(width, height),
    Math.sqrt(maxCanvasPixels / Math.max(1, width * height)),
  );
  if (!Number.isFinite(scale) || scale < 0.1) {
    throw new Error(
      'The complete timeline is too large to export as one usable PNG.',
    );
  }
  return {
    width,
    height,
    scale,
    canvasWidth: Math.max(1, Math.floor(width * scale)),
    canvasHeight: Math.max(1, Math.floor(height * scale)),
  };
}

async function renderChartPng(
  node: HTMLElement,
  imageElements: readonly HTMLImageElement[],
  loadedImages: readonly (LoadedCanvasImage | null)[],
): Promise<void> {
  const rootRect = node.getBoundingClientRect();
  const { width, height, scale, canvasWidth, canvasHeight } =
    bumpChartExportCanvasLayout(node);
  const canvas = document.createElement('canvas');
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Canvas export is unavailable.');
  }
  context.scale(scale, scale);

  const rootStyle = getComputedStyle(node);
  const backgroundColor =
    rootStyle.backgroundColor === 'rgba(0, 0, 0, 0)'
      ? getComputedStyle(document.body).backgroundColor
      : rootStyle.backgroundColor;
  context.fillStyle = backgroundColor;
  context.fillRect(0, 0, width, height);

  const orderNameRow = node.querySelector<HTMLElement>(
    '.bump-chart-order-name-row',
  );
  if (orderNameRow) {
    const rowRect = orderNameRow.getBoundingClientRect();
    const rowStyle = getComputedStyle(orderNameRow);
    context.fillStyle = rowStyle.backgroundColor;
    context.fillRect(
      0,
      rowRect.top - rootRect.top,
      width,
      rowRect.height,
    );
    const borderBottomWidth = Number.parseFloat(rowStyle.borderBottomWidth);
    if (borderBottomWidth > 0) {
      context.strokeStyle = rowStyle.borderBottomColor;
      context.lineWidth = borderBottomWidth;
      context.beginPath();
      const borderY =
        rowRect.bottom - rootRect.top - borderBottomWidth / 2;
      context.moveTo(0, borderY);
      context.lineTo(width, borderY);
      context.stroke();
    }
  }

  for (const row of node.querySelectorAll<HTMLElement>('.bump-chart-row')) {
    const rowRect = row.getBoundingClientRect();
    for (const center of row.querySelectorAll<HTMLElement>(
      '.bump-chart-center-cell',
    )) {
      const centerRect = center.getBoundingClientRect();
      context.fillStyle = getComputedStyle(center).backgroundColor;
      context.fillRect(
        centerRect.left - rootRect.left,
        rowRect.top - rootRect.top,
        centerRect.width,
        rowRect.height,
      );
    }
    const dividers = row.classList.contains('bump-chart-tier')
      ? row.querySelectorAll<HTMLElement>('.bump-chart-tier-name')
      : [row];
    for (const divider of dividers) {
      const style = getComputedStyle(divider);
      const thickness = Number.parseFloat(style.borderBottomWidth);
      if (!(thickness > 0)) continue;
      const rect = divider === row ? rowRect : divider.getBoundingClientRect();
      context.strokeStyle = style.borderBottomColor;
      context.lineWidth = thickness;
      context.beginPath();
      const borderY = rect.bottom - rootRect.top - thickness / 2;
      context.moveTo(rect.left - rootRect.left, borderY);
      context.lineTo(rect.right - rootRect.left, borderY);
      context.stroke();
    }
  }

  const svg = node.querySelector<SVGSVGElement>('.bump-chart-svg');
  if (svg) {
    const svgRect = svg.getBoundingClientRect();
    const offsetX = svgRect.left - rootRect.left;
    const offsetY = svgRect.top - rootRect.top;
    context.save();
    context.translate(offsetX, offsetY);
    for (const guide of svg.querySelectorAll<SVGLineElement>(
      '.bump-chart-guide',
    )) {
      context.strokeStyle = getComputedStyle(guide).stroke;
      context.globalAlpha = 0.45;
      context.lineWidth = 1;
      context.setLineDash([3, 5]);
      context.beginPath();
      context.moveTo(
        guide.x1.baseVal.value,
        guide.y1.baseVal.value,
      );
      context.lineTo(
        guide.x2.baseVal.value,
        guide.y2.baseVal.value,
      );
      context.stroke();
    }
    context.globalAlpha = 1;
    context.setLineDash([]);
    for (const stack of svg.querySelectorAll<SVGGElement>('.bump-chart-candidate-stack')) {
      const stackOpacity = Number(getComputedStyle(stack).opacity);
      context.save();
      context.globalAlpha = Number.isFinite(stackOpacity) ? stackOpacity : 1;
      for (const line of stack.querySelectorAll<SVGLineElement>(
        'line:not(.bump-chart-candidate-stack-hit)',
      )) {
        context.strokeStyle = line.getAttribute('stroke') ?? backgroundColor;
        context.lineWidth = Number(line.getAttribute('stroke-width')) || 3;
        context.beginPath();
        context.moveTo(line.x1.baseVal.value, line.y1.baseVal.value);
        context.lineTo(line.x2.baseVal.value, line.y2.baseVal.value);
        context.stroke();
      }
      context.restore();
    }
    for (const group of svg.querySelectorAll<SVGGElement>(
      '.bump-chart-connection',
    )) {
      const groupStyle = getComputedStyle(group);
      if (groupStyle.display === 'none') continue;
      const groupOpacity = Number(groupStyle.opacity);
      const color = groupStyle.color;
      context.save();
      context.globalAlpha = Number.isFinite(groupOpacity) ? groupOpacity : 1;
      const path = group.querySelector<SVGPathElement>('.bump-chart-path');
      const pathData = path?.getAttribute('d');
      const active =
        node.dataset.bumpFocusedLineage != null &&
        group.dataset.bumpLineage === node.dataset.bumpFocusedLineage;
      if (pathData) {
        context.strokeStyle = color;
        context.lineWidth = active ? 5 : 3;
        context.lineCap = 'round';
        context.stroke(new Path2D(pathData));
      }
      for (const circle of group.querySelectorAll<SVGCircleElement>(
        '.bump-chart-node, .bump-chart-change-marker circle',
      )) {
        const isNode = circle.matches('.bump-chart-node');
        const radius = isNode && active ? 8 : circle.r.baseVal.value;
        const groupAlpha = context.globalAlpha;
        context.globalAlpha = 1;
        context.fillStyle = backgroundColor;
        context.beginPath();
        context.arc(
          circle.cx.baseVal.value,
          circle.cy.baseVal.value,
          radius,
          0,
          Math.PI * 2,
        );
        context.fill();

        context.globalAlpha = groupAlpha;
        context.fillStyle = backgroundColor;
        context.strokeStyle = color;
        context.lineWidth = isNode ? (active ? 4 : 3) : 2.5;
        context.beginPath();
        context.arc(
          circle.cx.baseVal.value,
          circle.cy.baseVal.value,
          radius,
          0,
          Math.PI * 2,
        );
        context.fill();
        context.stroke();
      }
      for (const line of group.querySelectorAll<SVGLineElement>(
        '.bump-chart-change-marker line',
      )) {
        context.strokeStyle = color;
        context.lineWidth = 2.5;
        context.lineCap = 'round';
        context.beginPath();
        context.moveTo(line.x1.baseVal.value, line.y1.baseVal.value);
        context.lineTo(line.x2.baseVal.value, line.y2.baseVal.value);
        context.stroke();
      }
      const inferredMarker = group.querySelector<SVGGElement>(
        '.bump-chart-inferred-marker',
      );
      const markerX = Number(inferredMarker?.dataset.markerX);
      const markerY = Number(inferredMarker?.dataset.markerY);
      if (Number.isFinite(markerX) && Number.isFinite(markerY)) {
        context.fillStyle = backgroundColor;
        context.beginPath();
        context.arc(markerX, markerY, 9, 0, Math.PI * 2);
        context.fill();

        context.strokeStyle = color;
        context.lineWidth = 1.5;
        context.lineCap = 'round';
        context.beginPath();
        context.arc(markerX, markerY, 7.5, 0, Math.PI * 2);
        context.stroke();
        context.beginPath();
        context.moveTo(markerX, markerY);
        context.lineTo(markerX, markerY + 3);
        context.stroke();
        context.beginPath();
        context.moveTo(markerX, markerY - 3);
        context.lineTo(markerX + 0.01, markerY - 3);
        context.stroke();
      }
      context.restore();
    }
    for (const movementBadge of node.querySelectorAll<SVGGElement>(
      '.bump-chart-focus-svg .bump-chart-movement-badge',
    )) {
      const badgeRect =
        movementBadge.querySelector<SVGRectElement>('rect');
      const badgeText =
        movementBadge.querySelector<SVGTextElement>('text');
      const badgeXs = (movementBadge.dataset.badgeX ?? '').split(' ').map(Number);
      const badgeY = Number(movementBadge.dataset.badgeY);
      const badgeWidth = Number(movementBadge.dataset.badgeWidth);
      const badgeLabel = movementBadge.dataset.badgeLabel;
      if (
        !badgeRect ||
        !badgeText ||
        !badgeLabel ||
        !badgeXs.every(Number.isFinite) ||
        !Number.isFinite(badgeY) ||
        !Number.isFinite(badgeWidth)
      ) {
        continue;
      }
      const badgeStyle = getComputedStyle(movementBadge);
      const rectStyle = getComputedStyle(badgeRect);
      const textStyle = getComputedStyle(badgeText);
      for (const badgeX of badgeXs) {
        context.save();
        context.fillStyle = rectStyle.fill || backgroundColor;
        context.strokeStyle = rectStyle.stroke || badgeStyle.color;
        context.lineWidth = 1;
        context.beginPath();
        context.roundRect(badgeX - badgeWidth / 2, badgeY - 10, badgeWidth, 20, 10);
        context.fill();
        context.stroke();
        context.fillStyle = textStyle.fill || badgeStyle.color;
        context.font = `${textStyle.fontWeight} ${textStyle.fontSize} ${textStyle.fontFamily}`;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText(badgeLabel, badgeX, badgeY);
        context.restore();
      }
    }
    context.restore();
  }

  for (const eventNode of node.querySelectorAll<HTMLElement>(
    '.bump-chart-event-node',
  )) {
    const rect = eventNode.getBoundingClientRect();
    const style = getComputedStyle(eventNode);
    const eventLabel = eventNode.closest<HTMLElement>('.bump-chart-event-label');
    const computedEventLabelBackground = eventLabel
      ? getComputedStyle(eventLabel).backgroundColor
      : backgroundColor;
    const eventLabelBackground =
      computedEventLabelBackground === 'transparent' ||
      computedEventLabelBackground === 'rgba(0, 0, 0, 0)'
        ? backgroundColor
        : computedEventLabelBackground;
    // The web chart layers event cards above the SVG. Recreate that opaque
    // surface first so connected paths can continue underneath without
    // showing through transparent card contents.
    context.save();
    context.fillStyle = eventLabelBackground;
    context.beginPath();
    context.roundRect(
      rect.left - rootRect.left,
      rect.top - rootRect.top,
      rect.width,
      rect.height,
      9,
    );
    context.fill();
    context.restore();

    context.save();
    context.globalAlpha = chartLabelOpacity(eventNode);
    context.fillStyle = style.backgroundColor;
    context.strokeStyle = style.borderColor;
    context.lineWidth = Number.parseFloat(style.borderWidth) || 2;
    context.beginPath();
    context.roundRect(
      rect.left - rootRect.left,
      rect.top - rootRect.top,
      rect.width,
      rect.height,
      9,
    );
    context.fill();
    context.stroke();
    context.restore();
  }

  imageElements.forEach((image, index) => {
    const loaded = loadedImages[index];
    if (!loaded || inCandidateList(image)) return;
    const imageRect = image.getBoundingClientRect();
    context.save();
    context.globalAlpha = chartLabelOpacity(image);
    drawCoverImage(
      context,
      loaded.source,
      imageRect.left - rootRect.left,
      imageRect.top - rootRect.top,
      imageRect.width,
      imageRect.height,
    );
    context.restore();
  });

  for (const orderName of node.querySelectorAll<HTMLElement>(
    '.bump-chart-order-name, .bump-chart-tier-label',
  )) {
    drawElementText(context, orderName, rootRect);
  }
  for (const label of node.querySelectorAll<HTMLElement>(
    '.bump-chart-label',
  )) {
    if (inCandidateList(label)) continue;
    context.save();
    context.globalAlpha = chartLabelOpacity(label);
    drawElementText(context, label, rootRect);
    context.restore();
  }
  for (const rank of node.querySelectorAll<HTMLElement>('.bump-chart-rank')) {
    if (inCandidateList(rank)) continue;
    context.save();
    context.globalAlpha = chartLabelOpacity(rank);
    drawElementText(context, rank, rootRect);
    context.restore();
  }
  for (const marker of node.querySelectorAll<HTMLElement>(
    '.bump-chart-compact-ring, .bump-chart-candidate-group-summary',
  )) {
    const rect = marker.getBoundingClientRect();
    const style = getComputedStyle(marker);
    context.save();
    context.globalAlpha = chartLabelOpacity(marker);
    context.fillStyle = style.backgroundColor;
    context.strokeStyle = style.borderColor;
    context.lineWidth = Number.parseFloat(style.borderWidth) || 2;
    context.beginPath();
    context.roundRect(
      rect.left - rootRect.left,
      rect.top - rootRect.top,
      rect.width,
      rect.height,
      9,
    );
    context.fill();
    context.stroke();
    drawElementText(context, marker, rootRect);
    context.restore();
  }

  for (const bridge of node.querySelectorAll<SVGPathElement>(
    '.bump-chart-lineage-bridge',
  )) {
    const pathData = bridge.getAttribute('d');
    const bridgeSvg = bridge.ownerSVGElement;
    if (!pathData || !bridgeSvg) continue;
    const bridgeSvgRect = bridgeSvg.getBoundingClientRect();
    const style = getComputedStyle(bridge);
    const opacity = Number(style.opacity);
    if (Number.isFinite(opacity) && opacity <= 0) continue;
    context.save();
    context.translate(
      bridgeSvgRect.left - rootRect.left,
      bridgeSvgRect.top - rootRect.top,
    );
    context.strokeStyle = style.stroke || style.color;
    context.globalAlpha = Number.isFinite(opacity) ? opacity : 1;
    context.lineWidth = 3;
    context.lineCap = 'round';
    context.setLineDash([5, 7]);
    context.stroke(new Path2D(pathData));
    context.restore();
  }

  for (const marker of node.querySelectorAll<HTMLElement>('.bump-chart-tier-break')) {
    const rect = marker.getBoundingClientRect();
    const radius = rect.width / 2;
    context.fillStyle = getComputedStyle(marker).backgroundColor;
    context.beginPath();
    context.arc(rect.left - rootRect.left + radius, rect.top - rootRect.top + radius, radius, 0, 2 * Math.PI);
    context.fill();
    drawElementText(context, marker, rootRect);
  }
  context.strokeStyle = rootStyle.borderColor;
  context.lineWidth = 1;
  context.strokeRect(0.5, 0.5, width - 1, height - 1);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (value) =>
        value ? resolve(value) : reject(new Error('PNG encoding failed.')),
      'image/png',
    );
  });
  const downloadUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = 'bump-chart.png';
  link.click();
  URL.revokeObjectURL(downloadUrl);
}

export async function exportChartPng(
  node: HTMLElement,
  options: ExportChartPngOptions = {},
): Promise<ExportChartPngResult> {
  const imageElements = Array.from(
    node.querySelectorAll<HTMLImageElement>('.bump-chart-item-link img'),
  );
  const resolvedImages =
    options.includeImages === false
      ? {
          loadedImages: imageElements.map(() => null),
          failedMalImageItems: [],
          fuzzyMalImageItems: [],
        }
      : await resolveExportImages(imageElements, options);
  const restoreZoom = remeasuredAfter(unscaleBumpChartForExport(node));
  const restoreExportLayout = prepareExportImageLayout(
    node,
    imageElements,
    resolvedImages.loadedImages,
  );
  const restoreFocus = applyExportFocusClasses(node);
  try {
    await renderChartPng(node, imageElements, resolvedImages.loadedImages);
  } finally {
    restoreFocus();
    restoreExportLayout();
    restoreZoom();
    resolvedImages.loadedImages.forEach((loaded) => loaded?.dispose());
  }
  return {
    failedMalImageItems: resolvedImages.failedMalImageItems,
    fuzzyMalImageItems: resolvedImages.fuzzyMalImageItems,
  };
}

/**
 * Row heights round differently under CSS zoom, so lines measured while zoomed
 * drift from the unzoomed rows an export captures. Commits a fresh layout now
 * and again after `restore`.
 */
function remeasuredAfter(restore: () => void): () => void {
  const remeasure = (): void => {
    flushSync(() => window.dispatchEvent(new Event('resize')));
  };
  remeasure();
  return () => {
    restore();
    remeasure();
  };
}

import { stagedTierRuns, tierOrder, tierChanges } from './bumpTiers';
type RenderedTimelineColumn = {
  id: string;
  kind: 'previous' | 'current';
  name: string;
  items: readonly BumpChartItem[];
  matchingItems: readonly BumpChartItem[];
};

const CANDIDATE_STACK_STRIPE = 3;
/** Matches the Version history page's change-list cap. */
const CANDIDATE_STACK_TOOLTIP_MAX = 30;

/** PNG exports show a candidate group's pill, not its list. */
function inCandidateList(element: Element): boolean {
  return element.closest('.bump-chart-candidate-group-list') != null;
}

/**
 * One column's candidates on a grouped candidate row. A native disclosure, so
 * the list also opens in the standalone HTML export without app script.
 */
function CandidateGroup({
  columnId,
  firstIndex,
  sourceItems,
  displayItems,
  lineageAt,
  columnIndex,
  side,
  panelProps,
  onHoverFocus,
  onEdit,
}: {
  columnId: string;
  firstIndex: number;
  sourceItems: readonly BumpChartItem[];
  displayItems: ReturnType<typeof inheritBumpTimelineCustomImages>[number];
  lineageAt: (itemIndex: number) => string | undefined;
  columnIndex: number;
  /** End columns hug the chart side, like their labels. */
  side: 'left' | 'middle' | 'right';
  panelProps: ToolPanelProps;
  onHoverFocus: (key: string | null) => void;
  onEdit: (columnId: string, index: number, item: Item) => void;
}) {
  const candidates = displayItems.slice(firstIndex);
  return (
    <details
      className={`bump-chart-candidate-group bump-chart-candidate-group--${side}`}
    >
      <summary
        className="bump-chart-candidate-group-summary"
        data-bump-candidate-group={columnIndex}
      >
        {candidates.length} {candidates.length === 1 ? 'candidate' : 'candidates'}
      </summary>
      <div className="bump-chart-candidate-group-list">
        {candidates.map((entry, offset) => {
          const itemIndex = firstIndex + offset;
          return (
            <BumpChartLabel
              key={`${entry.item.id}:${itemIndex}`}
              side="right"
              item={entry.item}
              rank={null}
              lineageKey={lineageAt(itemIndex)}
              panelProps={panelProps}
              onFocus={onHoverFocus}
              onEdit={() =>
                onEdit(columnId, itemIndex, sourceItems[itemIndex]?.item ?? entry.item)
              }
            />
          );
        })}
      </div>
    </details>
  );
}

function TierBreak({ side, name }: { side: 'left' | 'right'; name: string }) {
  const hint = `${name} has no tier data. Only ranks are shown.`;
  return (
    <span
      className={`bump-chart-tier-break bump-chart-tier-break--${side}`}
      data-bump-tooltip={hint}
      role="img"
      aria-label={hint}
      tabIndex={0}
    >
      ?
    </span>
  );
}

/** One chart row. Memoized so hover focus changes skip the whole grid. */
const TimelineRow = memo(function TimelineRow({
  rowIndex,
  columns,
  displayItemsByColumn,
  timeline,
  gridTemplateColumns,
  panelProps,
  rowRefs,
  onHoverFocus,
  onEdit,
  simplified,
  rows,
}: {
  rowIndex: number;
  columns: readonly RenderedTimelineColumn[];
  displayItemsByColumn: ReturnType<typeof inheritBumpTimelineCustomImages>;
  timeline: BumpTimeline;
  gridTemplateColumns: string;
  panelProps: ToolPanelProps;
  rowRefs: React.MutableRefObject<Array<HTMLDivElement | null>>;
  onHoverFocus: (key: string | null) => void;
  onEdit: (columnId: string, index: number, item: Item) => void;
  simplified: boolean;
  rows: BumpChartRows;
}) {
  const heading = rows.tierHeaders?.get(rowIndex);
  if (heading)
    return (
      <div
        className="bump-chart-row bump-chart-tier"
        ref={(el) => {
          rowRefs.current[rowIndex] = el;
        }}
        style={{ gridTemplateColumns }}
      >
        {rows.tierSpans?.map(({ first, last }) => (
          <span
            key={first}
            className="bump-chart-tier-name"
            style={{ gridColumn: `${2 * first + 1} / ${2 * last + 2}` }}
          >
            <span className="bump-chart-tier-label">{heading}</span>
            {first > 0 && <TierBreak side="left" name={columns[first - 1]!.name} />}
            {last < columns.length - 1 && <TierBreak side="right" name={columns[last + 1]!.name} />}
          </span>
        ))}
      </div>
    );
  const lineageAt = (columnIndex: number, itemIndex: number) =>
    timeline.lineageByOccurrence.get(`${columnIndex}:${itemIndex}`);
  // A grouped candidate has no node of its own, so the ranked side names the item.
  const offRankedListAt = (lineage: BumpTimelineLineage, columnIndex: number): boolean => {
    const index = lineage.itemIndexes[columnIndex];
    return index == null || (rows.grouped && isUnplacedOccurrence(rows, columnIndex, index));
  };
  const lineageLabelAt = (
    lineage: BumpTimelineLineage,
    columnIndex: number,
  ): string | undefined => {
    const index = lineage.itemIndexes[columnIndex];
    return index == null ? undefined : displayItemsByColumn[columnIndex]?.[index]?.item.label;
  };
  return (
    <div
      key={`row:${rowIndex}`}
      ref={(element) => {
        rowRefs.current[rowIndex] = element;
      }}
      className={
        rows.bandStart != null && rowIndex === rows.bandStart - 1
          ? 'bump-chart-row bump-chart-row--candidates-gap'
          : 'bump-chart-row'
      }
      style={{ gridTemplateColumns }}
    >
      {columns.flatMap((column, columnIndex) => {
        const itemIndex = rows.itemIndexByRow[columnIndex]?.[rowIndex] ?? -1;
        const sourceEntry = column.items[itemIndex];
        const entry = displayItemsByColumn[columnIndex]?.[itemIndex];
        const lineage = lineageAt(columnIndex, itemIndex);
        const rank = isUnplacedOccurrence(rows, columnIndex, itemIndex) ? null : entry?.originalRank??itemIndex + 1;
        const candidateGroup = rows.grouped && rowIndex === rows.bandStart && entry != null;
        const renamed =
          lineage != null &&
          entry != null &&
          lineage.itemIndexes[columnIndex - 1] != null &&
          lineageLabelAt(lineage, columnIndex - 1) !== entry.item.label;
        const columnCell = candidateGroup ? (
          <div
            key={`column:${column.id}`}
            className={
              columnIndex === 0 || columnIndex === columns.length - 1
                ? 'bump-chart-endpoint-cell'
                : 'bump-chart-intermediate-cell'
            }
            data-bump-column-cell={columnIndex}
          >
            <CandidateGroup
              columnId={column.id}
              firstIndex={itemIndex}
              sourceItems={column.items}
              displayItems={displayItemsByColumn[columnIndex] ?? []}
              lineageAt={(index) => lineageAt(columnIndex, index)?.key}
              columnIndex={columnIndex}
              side={
                columnIndex === 0
                  ? 'left'
                  : columnIndex === columns.length - 1
                    ? 'right'
                    : 'middle'
              }
              panelProps={panelProps}
              onHoverFocus={onHoverFocus}
              onEdit={onEdit}
            />
          </div>
        ) : (
          <div
            key={`column:${column.id}`}
            className={[
              columnIndex === 0 || columnIndex === columns.length - 1
                ? 'bump-chart-endpoint-cell'
                : 'bump-chart-intermediate-cell',
              !entry ? 'bump-chart-label-cell--empty' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            data-bump-column-cell={columnIndex}
          >
            {entry &&
              (columnIndex === 0 ||
              columnIndex === columns.length - 1 ? (
                <BumpChartLabel
                  side={columnIndex === 0 ? 'left' : 'right'}
                  item={entry.item}
                  rank={rank}
                  lineageKey={lineage?.key}
                  panelProps={panelProps}
                  onFocus={onHoverFocus}
                  onEdit={() =>
                    onEdit(
                      column.id,
                      itemIndex,
                      sourceEntry?.item ?? entry.item,
                    )
                  }
                />
              ) : lineage &&
                (renamed ||
                  !(simplified && isFlatRunInterior(timeline, columnIndex, itemIndex, rows))) ? (
                <TimelineOccurrenceCell
                  item={entry.item}
                  rank={rank}
                  columnIndex={columnIndex}
                  itemIndex={itemIndex}
                  lineageKey={lineage.key}
                  color={BUMP_CHART_COLORS[lineage.colorIndex]!}
                  isEntry={offRankedListAt(lineage, columnIndex - 1) || renamed}
                  isDeparture={offRankedListAt(lineage, columnIndex + 1)}
                  panelProps={panelProps}
                  onFocus={onHoverFocus}
                  onEdit={() =>
                    onEdit(
                      column.id,
                      itemIndex,
                      sourceEntry?.item ?? entry.item,
                    )
                  }
                />
              ) : null)}
          </div>
        );
        return columnIndex === 0
          ? [columnCell]
          : [
              <div
                key={`corridor:${columnIndex}`}
                className="bump-chart-center-cell"
                aria-hidden="true"
              />,
              columnCell,
            ];
      })}
    </div>
  );
});

/** Every movement segment. Memoized so hover focus changes skip re-rendering them. */
const TimelineSegments = memo(function TimelineSegments({
  segments,
  layout,
  columnCount,
  latestLabelByLineage,
  onHoverFocus,
  oneBadgePerRun,
  rows,
}: {
  segments: readonly BumpTimelineSegment[];
  layout: ChartLayout;
  columnCount: number;
  latestLabelByLineage: ReadonlyMap<string, string>;
  onHoverFocus: (key: string | null) => void;
  oneBadgePerRun: boolean;
  rows: BumpChartRows;
}) {
  return (
    <>
      {segments.map((connection) => {
          const path = timelineMovementPath(connection, layout);
          const color = BUMP_CHART_COLORS[connection.colorIndex]!;
          const lastPairIndex = connection.endPairIndex ?? connection.pairIndex;
          const leftX = layout.columnXs[connection.pairIndex] ?? 0;
          const rightX = layout.columnXs[lastPairIndex + 1] ?? 0;
          const leftY =
            connection.leftIndex == null
              ? null
              : layout.centersByColumn[connection.pairIndex]?.[
                  connection.leftIndex
                ];
          const rightY =
            connection.rightIndex == null
              ? null
              : layout.centersByColumn[lastPairIndex + 1]?.[
                  connection.rightIndex
                ];
          const movement =
            leftY != null && rightY != null
              ? bumpConnectionMovement(connection, rows)
              : null;
          // One badge per pair, so a merged run still gets a badge in every corridor;
          // Simplified keeps only the last, where the line moves on, and the run start
          // so the HTML export can float it like the live chart.
          const badgeXs: number[] = [];
          if (movement != null && leftY != null && rightY != null) {
            for (let pair = connection.pairIndex; pair <= lastPairIndex; pair += 1) {
              badgeXs.push(
                bumpTimelinePathMidpoint(
                  layout.columnXs[pair] ?? 0,
                  layout.columnXs[pair + 1] ?? 0,
                  eventBounds(layout, pair, connection.leftIndex!),
                  eventBounds(layout, pair + 1, connection.rightIndex!),
                  leftY,
                  rightY,
                ).x,
              );
            }
          }
          const runStartX =
            oneBadgePerRun && badgeXs.length > 1 ? badgeXs[0] : undefined;
          if (runStartX != null) {
            badgeXs.splice(0, badgeXs.length - 1);
          }
          const movementBadge =
            movement == null || leftY == null || rightY == null
              ? null
              : { movement, xs: badgeXs.join(' '), y: (leftY + rightY) / 2 };
          return (
            <g
              key={connection.key}
              className={
                isWithinCandidateGroup(connection, rows)
                  ? 'bump-chart-connection bump-chart-connection--candidate-run'
                  : 'bump-chart-connection'
              }
              data-bump-lineage={connection.lineageKey}
              data-bump-movement={movementBadge?.movement}
              data-bump-badge-x={movementBadge?.xs}
              data-bump-badge-run-start={runStartX}
              data-bump-badge-y={movementBadge?.y}
              data-bump-tooltip={latestLabelByLineage.get(connection.lineageKey)}
              style={{ color }}
              onMouseEnter={() => onHoverFocus(connection.lineageKey)}
              onMouseLeave={() => onHoverFocus(null)}
            >
              <path
                className="bump-chart-path-hit"
                d={path}
                data-bump-lineage={connection.lineageKey}
              />
              <path
                className="bump-chart-path"
                d={path}
                data-bump-lineage={connection.lineageKey}
              />
              {leftY != null && connection.pairIndex === 0 && (
                <circle
                  className="bump-chart-node"
                  cx={leftX}
                  cy={leftY}
                  r="6"
                  data-bump-lineage={connection.lineageKey}
                />
              )}
              {rightY != null &&
                lastPairIndex + 1 === columnCount - 1 && (
                <circle
                  className="bump-chart-node"
                  cx={rightX}
                  cy={rightY}
                  r="6"
                  data-bump-lineage={connection.lineageKey}
                />
              )}
              {connection.kind === 'removed' && leftY != null && (
                <ChangeMarker
                  kind="removed"
                  x={changeMarkerX(connection, layout)}
                  y={leftY}
                />
              )}
              {connection.kind === 'added' && rightY != null && (
                <ChangeMarker
                  kind="added"
                  x={changeMarkerX(connection, layout)}
                  y={rightY}
                />
              )}
              {connection.matchBasis !== 'logical-id' &&
                connection.matchBasis !== 'source-id' &&
                connection.matchBasis != null &&
                leftY != null &&
                rightY != null && (
                  <InferredMatchMarker
                    connection={connection}
                    startX={
                      eventBounds(
                        layout,
                        connection.pairIndex,
                        connection.leftIndex!,
                      )?.right ?? leftX
                    }
                    endX={
                      eventBounds(
                        layout,
                        connection.pairIndex + 1,
                        connection.rightIndex!,
                      )?.left ?? rightX
                    }
                    leftY={leftY}
                    rightY={rightY}
                  />
                )}
            </g>
          );
      })}
    </>
  );
});

function BumpChart({
  filteredTimeline,columns,
  bestMatchByTitle,
  chartStyle,
  candidateLayout,
  panelProps,
  onEdit,
  chartRef,
}: {
  filteredTimeline?:BumpTimeline;
  columns: readonly RenderedTimelineColumn[];
  bestMatchByTitle: boolean;
  chartStyle: BumpChartStyle;
  candidateLayout: BumpChartCandidateLayout;
  panelProps: ToolPanelProps;
  onEdit: (columnId: string, index: number, item: Item) => void;
  chartRef: React.RefObject<HTMLDivElement>;
}) {
  const timeline = useMemo(
    () =>
      filteredTimeline ??
      buildBumpTimeline(
        columns.map((column) => ({
          id: column.id,
          items: column.matchingItems,
        })),
        { bestMatchByTitle },
      ),
    [bestMatchByTitle, columns, filteredTimeline],
  );
  const displayItemsByColumn = useMemo(
    () =>
      inheritBumpTimelineCustomImages(
        columns.map(({ items }) => items),
        timeline,
      ),
    [columns, timeline],
  );
  const rows = useMemo(
    () =>
      bumpChartRows(
        columns.map(({ matchingItems }) => ({ items: matchingItems })),
        candidateLayout,
      ),
    [candidateLayout, columns],
  );
  const renderedSegments = useMemo(
    () => mergeFlatTimelineSegments(timeline.segments, rows),
    [rows, timeline],
  );
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  const [layout, setLayout] = useState<ChartLayout | null>(null);
  const [zoom, setZoom] = useState<number>(BUMP_CHART_DEFAULT_ZOOM);
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(
    null,
  );
  const [viewportWidth, setViewportWidth] = useState<number | null>(null);
  const draggingRef = useRef(false);
  const hoverTimerRef = useRef<number | null>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const rowCount = rows.rowCount;
  const focusedKey = pinnedKey ?? hoveredKey;
  const lineagesWithGaps = timeline.lineages.filter(
    ({ gaps }) => gaps.length > 0,
  );
  const simplified = chartStyle === 'simplified';
  const focusedBadges = useMemo(
    () =>
      focusedKey == null || layout == null
        ? []
        : focusedMovementBadges(
            (simplified ? renderedSegments : timeline.segments).filter(
              ({ kind, lineageKey }) =>
                kind === 'matched' && lineageKey === focusedKey,
            ),
            layout,
            rows,
          ),
    [focusedKey, layout, renderedSegments, rows, simplified, timeline],
  );
  const focusedSegments = useMemo(
    () =>
      focusedKey == null
        ? []
        : renderedSegments.filter(({ lineageKey }) => lineageKey === focusedKey),
    [focusedKey, renderedSegments],
  );
  const guideLines = useMemo(
    () =>
      layout &&
      Array.from({ length: rowCount }, (_, index) => {
        const y = rowCenterY(layout, rows, index);
        return y == null ? null : (
          <line
            key={`guide:${index}`}
            className="bump-chart-guide"
            x1={layout.columnXs[0] ?? 0}
            y1={y}
            x2={layout.columnXs[layout.columnXs.length - 1] ?? layout.width}
            y2={y}
          />
        );
      }),
    [layout, rowCount, rows],
  );
  const candidateStacks = useMemo(() => {
    if (!layout || !rows.grouped) return null;
    return columns.slice(0, -1).map((_, pairIndex) => {
      const colors = candidateStackColors(timeline, rows, pairIndex);
      const leftIndex = rows.rankedCountByColumn[pairIndex]!;
      const y = layout.centersByColumn[pairIndex]?.[leftIndex];
      if (colors.length === 0 || y == null) return null;
      const x1 =
        layout.candidateGroupBounds?.[pairIndex]?.right ?? layout.columnXs[pairIndex] ?? 0;
      const x2 =
        layout.candidateGroupBounds?.[pairIndex + 1]?.left ??
        layout.columnXs[pairIndex + 1] ??
        0;
      const carried = carriedCandidateLineages(timeline, rows, pairIndex).map(
        ({ itemIndexes }) =>
          displayItemsByColumn[pairIndex + 1]?.[itemIndexes[pairIndex + 1]!]?.item.label ?? '',
      );
      const listed = carried.slice(0, CANDIDATE_STACK_TOOLTIP_MAX);
      const tooltip = [
        `${carried.length} ${carried.length === 1 ? 'candidate' : 'candidates'} carried over`,
        ...listed,
        ...(carried.length > listed.length ? [`…and ${carried.length - listed.length} more`] : []),
      ].join('\n');
      return (
        <g
          key={`candidate-stack:${pairIndex}`}
          className="bump-chart-candidate-stack"
          data-bump-tooltip={tooltip}
        >
          <line
            className="bump-chart-candidate-stack-hit"
            x1={x1}
            y1={y}
            x2={x2}
            y2={y}
            stroke="transparent"
            strokeWidth={Math.max(16, colors.length * CANDIDATE_STACK_STRIPE)}
          />
          {colors.map((colorIndex, stripe) => {
            const offset = (stripe - (colors.length - 1) / 2) * CANDIDATE_STACK_STRIPE;
            return (
              <line
                key={colorIndex}
                x1={x1}
                y1={y + offset}
                x2={x2}
                y2={y + offset}
                stroke={BUMP_CHART_COLORS[colorIndex]}
                strokeWidth={CANDIDATE_STACK_STRIPE}
              />
            );
          })}
        </g>
      );
    });
  }, [columns, displayItemsByColumn, layout, rows, timeline]);
  const focusGuideLines = useMemo(
    () =>
      layout &&
      Array.from({ length: rowCount }, (_, index) => {
        const y = rowCenterY(layout, rows, index);
        const d = y == null ? '' : focusGuidePath(layout, index, y, rows);
        return d ? (
          <path key={`focus-guide:${index}`} className="bump-chart-guide" d={d} />
        ) : null;
      }),
    [layout, rowCount, rows],
  );
  useEffect(() => {
    const grid = chartRef.current;
    return grid ? attachBumpChartTooltips(grid, BUMP_CHART_TOOLTIP_DELAY_MS) : undefined;
  }, [chartRef]);
  useEffect(() => {
    if (!rows.grouped) return undefined;
    const closeCandidateGroups = (event: PointerEvent): void => {
      const target = event.target;
      chartRef.current
        ?.querySelectorAll<HTMLDetailsElement>('.bump-chart-candidate-group[open]')
        .forEach((group) => {
          if (!(target instanceof Node) || !group.contains(target)) group.open = false;
        });
    };
    document.addEventListener('pointerdown', closeCandidateGroups);
    return () => document.removeEventListener('pointerdown', closeCandidateGroups);
  }, [chartRef, rows.grouped]);
  useLayoutEffect(() => {
    const grid = chartRef.current;
    if (focusedKey == null || grid == null) return undefined;
    return markFocusedCells(grid, focusedKey);
  }, [chartRef, focusedKey, columns]);
  const gridTemplateColumns = columns
    .flatMap((_, columnIndex) => [
      ...(columnIndex > 0 ? ['minmax(280px, 1fr)'] : []),
      columnIndex === 0 || columnIndex === columns.length - 1
        ? 'var(--bump-label-width)'
        : 'var(--bump-intermediate-width)',
    ])
    .map((value) =>
      value === 'minmax(280px, 1fr)'
        ? 'minmax(var(--bump-center-min-width), 1fr)'
        : value,
    )
    .join(' ');
  const minimumWidth = `calc(${[
    'var(--bump-label-width)',
    'var(--bump-label-width)',
    ...Array.from(
      { length: Math.max(0, columns.length - 1) },
      () => 'var(--bump-center-min-width)',
    ),
    ...Array.from(
      { length: Math.max(0, columns.length - 2) },
      () => 'var(--bump-intermediate-width)',
    ),
  ].join(' + ')})`;

  const latestLabelByLineage = useMemo(() => {
    const labels = new Map<string, string>();
    for (const lineage of timeline.lineages) {
      for (
        let columnIndex = lineage.itemIndexes.length - 1;
        columnIndex >= 0;
        columnIndex -= 1
      ) {
        const itemIndex = lineage.itemIndexes[columnIndex];
        const label =
          itemIndex == null
            ? undefined
            : displayItemsByColumn[columnIndex]?.[itemIndex]?.item.label;
        if (label) {
          labels.set(lineage.key, label);
          break;
        }
      }
    }
    return labels;
  }, [displayItemsByColumn, timeline]);

  // The parent passes a new closure every render; memoized rows need a stable one.
  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;
  const stableOnEdit = useCallback(
    (columnId: string, index: number, item: Item) =>
      onEditRef.current(columnId, index, item),
    [],
  );

  const clearPendingHover = useCallback((): void => {
    if (hoverTimerRef.current != null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const onHoverFocus = useCallback(
    (key: string | null): void => {
      clearPendingHover();
      if (draggingRef.current) {
        return;
      }
      if (key == null) {
        setHoveredKey(null);
        return;
      }
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        setHoveredKey(key);
      }, BUMP_CHART_HOVER_DELAY_MS);
    },
    [clearPendingHover],
  );

  const onDragChange = useCallback(
    (nextDragging: boolean): void => {
      draggingRef.current = nextDragging;
      if (nextDragging) {
        clearPendingHover();
      }
    },
    [clearPendingHover],
  );

  useEffect(() => () => clearPendingHover(), [clearPendingHover]);

  useEffect(() => {
    const onDocumentClick = (event: MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof Element) || !chartRef.current?.contains(target)) {
        return;
      }
      // Links, buttons and the candidate pill do their own action; anywhere else
      // on a lineage pins it.
      if (target.closest(BUMP_CHART_ACTION_SELECTOR)) return;
      const lineageElement =
        target.closest<HTMLElement>('[data-bump-lineage]');
      setPinnedKey(lineageElement?.dataset.bumpLineage ?? null);
    };
    document.addEventListener('click', onDocumentClick);
    return () => document.removeEventListener('click', onDocumentClick);
  }, [chartRef]);

  useEffect(() => {
    if (
      pinnedKey != null &&
      !timeline.lineages.some(({ key }) => key === pinnedKey)
    ) {
      setPinnedKey(null);
    }
  }, [pinnedKey, timeline.lineages]);

  useLayoutEffect(() => {
    const root = chartRef.current;
    if (!root || rowCount === 0) return;
    const measure = (): void => {
      // Client rects include the CSS zoom; the SVG lives inside it, so divide it back out.
      // Read the applied zoom: exports clear it before remeasuring.
      const scale =
        Number(root.closest<HTMLElement>('.bump-chart-zoom-scaler')?.style.zoom) || 1;
      const rootRect = root.getBoundingClientRect();
      // The SVGs are absolutely positioned, so their origin is inside the grid's border.
      const rootStyle = getComputedStyle(root);
      const originLeft =
        rootRect.left + (Number.parseFloat(rootStyle.borderLeftWidth) || 0) * scale;
      const originTop =
        rootRect.top + (Number.parseFloat(rootStyle.borderTopWidth) || 0) * scale;
      const offsetX = (x: number): number => (x - originLeft) / scale;
      const rowElements = rowRefs.current.slice(0, rowCount);
      const rowRects = rowElements.map((row) => {
        const rect = row?.getBoundingClientRect();
        return {
          top: ((rect?.top ?? originTop) - originTop) / scale,
          height: (rect?.height ?? 0) / scale,
        };
      });
      const centers = bumpRowCenterOffsets(0, rowRects);
      const firstRow = rowElements.find((r) => r?.querySelector('[data-bump-column-cell]'));
      if (!firstRow) return;
      const columnXs = columns.map((_, columnIndex) => {
        const cell = firstRow.querySelector<HTMLElement>(
          `[data-bump-column-cell="${columnIndex}"]`,
        );
        const rect = cell?.getBoundingClientRect();
        if (!rect) return 0;
        return bumpTimelineColumnAnchorX(columnIndex, columns.length, 0, {
          left: offsetX(rect.left),
          right: offsetX(rect.right),
          width: rect.width / scale,
        });
      });
      const centersByColumn = columns.map(({ items }, columnIndex) =>
        items.map((_, itemIndex) => centers[rows.rowByColumn[columnIndex]?.[itemIndex] ?? -1] ?? 0),
      );
      const eventBoundsByColumn: ChartLayout['eventBoundsByColumn'] = columns.map(
        ({ items }) => items.map(() => null),
      );
      // One pass over the event cells; a querySelector per item was quadratic on large charts.
      root.querySelectorAll<HTMLElement>('[data-bump-event]').forEach((event) => {
        const columnIndex = Number(event.dataset.columnIndex);
        const itemIndex = Number(event.dataset.itemIndex);
        const column = eventBoundsByColumn[columnIndex];
        if (!column || !(itemIndex in column)) return;
        const rect = event.getBoundingClientRect();
        column[itemIndex] = {
          left: offsetX(rect.left),
          right: offsetX(rect.right),
        };
      });
      // A middle column's candidate pill bounds every candidate it groups.
      const candidateGroupBounds: NonNullable<ChartLayout['candidateGroupBounds']> =
        columns.map(() => null);
      root
        .querySelectorAll<HTMLElement>('[data-bump-candidate-group]')
        .forEach((summary) => {
          const columnIndex = Number(summary.dataset.bumpCandidateGroup);
          const rect = summary.getBoundingClientRect();
          const bounds = { left: offsetX(rect.left), right: offsetX(rect.right) };
          if (columnIndex in candidateGroupBounds) candidateGroupBounds[columnIndex] = bounds;
          const column = eventBoundsByColumn[columnIndex];
          if (!column || columnIndex === 0 || columnIndex === columns.length - 1) return;
          for (
            let itemIndex = rows.rankedCountByColumn[columnIndex] ?? column.length;
            itemIndex < column.length;
            itemIndex += 1
          ) {
            column[itemIndex] = bounds;
          }
        });
      const next: ChartLayout = {
        width: rootRect.width / scale,
        // Avoid an earlier absolute SVG height keeping scrollHeight enlarged.
        height: rootRect.height / scale,
        columnXs,
        centersByColumn,
        rowSeparatorYs: rowRects
          .slice(0, -1)
          .map(({ top, height }) => top + height - 0.5),
        eventBoundsByColumn,
        candidateGroupBounds,
      };
      setLayout((current) => (sameLayout(current, next) ? current : next));
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(root);
    rowRefs.current.slice(0, rowCount).forEach((row) => {
      if (row) observer?.observe(row);
    });
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [chartRef, columns, rowCount, rows, zoom]);

  useLayoutEffect(() => {
    if (!scrollElement) return;
    const update = (): void => setViewportWidth(scrollElement.clientWidth);
    update();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(scrollElement);
    return () => observer?.disconnect();
  }, [scrollElement]);

  const scale = zoom / 100;
  const zoomed = scale !== 1 && viewportWidth != null;

  return (
    <>
      <DragScroll
        className="tool-chart-fullbleed bump-chart-fullbleed bump-chart-scroll"
        onDragChange={onDragChange}
        scrollRef={setScrollElement}
      >
        {/* CSS zoom like the HTML export: a scale() transform made faded lines render too bright in Windows Chrome. */}
        <div className={`bump-chart-zoom-sizer${zoomed ? ' is-zoomed' : ''}`}>
          <div
            className="bump-chart-zoom-scaler"
            style={zoomed ? { width: viewportWidth / scale, zoom: scale } : undefined}
          >
            <div
              className={`bump-chart-grid bump-chart-grid--timeline${focusedKey == null ? '' : ' has-focus'}`}
              ref={chartRef}
              style={{ minWidth: minimumWidth }}
              data-bump-pinned-lineage={pinnedKey ?? undefined}
              data-bump-focused-lineage={focusedKey ?? undefined}
            >
              <div
                className="bump-chart-order-name-row"
                style={{ gridTemplateColumns }}
                aria-label="Order names"
              >
                {columns.flatMap((column, columnIndex) => {
                  const nameCell = (
                    <div
                      key={`order-name:${column.id}`}
                      className="bump-chart-order-name-cell"
                      data-bump-order-id={column.id}
                      title={column.name}
                    >
                      <span className="bump-chart-order-name">
                        {rows.tierHeaders && !column.matchingItems.some(entry => entry.tier && !entry.unplaced)
                          ? `Rank only · ${column.name}`
                          : column.name}
                      </span>
                    </div>
                  );
                  return columnIndex === 0
                    ? [nameCell]
                    : [
                        <div
                          key={`order-name-corridor:${column.id}`}
                          className="bump-chart-order-name-corridor"
                          aria-hidden="true"
                        />,
                        nameCell,
                      ];
                })}
              </div>
              {Array.from({ length: rowCount }, (_, rowIndex) => (
                <TimelineRow
                  key={`row:${rowIndex}`}
                  rowIndex={rowIndex}
                  columns={columns}
                  displayItemsByColumn={displayItemsByColumn}
                  timeline={timeline}
                  gridTemplateColumns={gridTemplateColumns}
                  panelProps={panelProps}
                  rowRefs={rowRefs}
                  onHoverFocus={onHoverFocus}
                  onEdit={stableOnEdit}
                  simplified={simplified}
                  rows={rows}
                />
              ))}
              {layout && (
                <svg
                  className="bump-chart-svg"
                  viewBox={`0 0 ${layout.width} ${layout.height}`}
                  preserveAspectRatio="none"
                  aria-label="Rank movement timeline"
                  data-bump-badge-gap={halfColumnPitch(layout)}
                  style={{ width: layout.width, height: layout.height }}
                >
                  {guideLines}
                  {candidateStacks}
                  <TimelineSegments
                    segments={renderedSegments}
                    layout={layout}
                    columnCount={columns.length}
                    latestLabelByLineage={latestLabelByLineage}
                    onHoverFocus={onHoverFocus}
                    oneBadgePerRun={simplified}
                    rows={rows}
                  />
                </svg>
              )}
              {/* Focus fades in this one veil over the chart and redraws the focused
                  lineage above it, so the rest of the chart neither restyles nor repaints. */}
              {/* A span so `.bump-chart-row:last-of-type` still finds the last row. */}
              <span className="bump-chart-focus-veil" aria-hidden="true" />
              {layout && focusedKey != null && (
                <svg
                  className="bump-chart-svg bump-chart-focus-svg"
                  viewBox={`0 0 ${layout.width} ${layout.height}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  style={{ width: layout.width, height: layout.height }}
                >
                  {focusGuideLines}
                  {layout.rowSeparatorYs.map((y) => (
                    <line
                      key={`separator:${y}`}
                      className="bump-chart-focus-separator"
                      x1={0}
                      y1={y}
                      x2={layout.width}
                      y2={y}
                    />
                  ))}
                  <g className="bump-chart-focus-lines">
                    <TimelineSegments
                      segments={focusedSegments}
                      layout={layout}
                      columnCount={columns.length}
                      latestLabelByLineage={latestLabelByLineage}
                      onHoverFocus={onHoverFocus}
                      oneBadgePerRun={simplified}
                      rows={rows}
                    />
                  </g>
                  <FocusedMovementBadges
                    badges={focusedBadges}
                    scrollElement={scrollElement}
                    scale={zoom / 100}
                    edgeGap={halfColumnPitch(layout)}
                  />
                </svg>
              )}
              {layout && lineagesWithGaps.length > 0 && (
                <svg
                  className="bump-chart-svg bump-chart-bridge-svg"
                  viewBox={`0 0 ${layout.width} ${layout.height}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  style={{ width: layout.width, height: layout.height }}
                >
                  {lineagesWithGaps.flatMap((lineage) =>
                    lineage.gaps.map((gap) => {
                      const fromY =
                        layout.centersByColumn[gap.fromColumnIndex]?.[
                          gap.fromItemIndex
                        ] ?? 0;
                      const toY =
                        layout.centersByColumn[gap.toColumnIndex]?.[
                          gap.toItemIndex
                        ] ?? 0;
                      const fromBounds = eventBounds(
                        layout,
                        gap.fromColumnIndex,
                        gap.fromItemIndex,
                      );
                      const toBounds = eventBounds(
                        layout,
                        gap.toColumnIndex,
                        gap.toItemIndex,
                      );
                      return (
                        <path
                          key={`gap:${lineage.key}:${gap.fromColumnIndex}`}
                          className={[
                            'bump-chart-lineage-bridge',
                            focusedKey === lineage.key ? 'is-active' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          data-bump-lineage={lineage.key}
                          d={`M ${
                            fromBounds
                              ? fromBounds.right + 45
                              : (layout.columnXs[gap.fromColumnIndex] ?? 0) + 55
                          } ${fromY} L ${
                            toBounds
                              ? toBounds.left - 45
                              : (layout.columnXs[gap.toColumnIndex] ?? 0) - 55
                          } ${toY}`}
                          style={{
                            color: BUMP_CHART_COLORS[lineage.colorIndex],
                          }}
                        />
                      );
                    }),
                  )}
                </svg>
              )}
            </div>
          </div>
        </div>
      </DragScroll>
      <div className="bump-chart-zoom-dock">
        <BumpChartZoomControl zoom={zoom} onZoomChange={setZoom} />
      </div>
    </>
  );
}

function BumpChartZoomControl({
  zoom,
  onZoomChange,
}: {
  zoom: number;
  onZoomChange: (zoom: number) => void;
}) {
  // Steps update the label at once; the chart only re-renders once clicking pauses.
  const [pendingZoom, setPendingZoom] = useState<number | null>(null);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shownZoom = pendingZoom ?? zoom;

  const cancelPending = useCallback((): void => {
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = null;
  }, []);
  useEffect(() => cancelPending, [cancelPending]);

  const step = (direction: 1 | -1): void => {
    const next = stepBumpChartZoom(shownZoom, direction);
    setPendingZoom(next);
    cancelPending();
    commitTimer.current = setTimeout(() => {
      commitTimer.current = null;
      setPendingZoom(null);
      onZoomChange(next);
    }, BUMP_CHART_ZOOM_DEBOUNCE_MS);
  };

  const reset = (): void => {
    cancelPending();
    setPendingZoom(null);
    onZoomChange(BUMP_CHART_DEFAULT_ZOOM);
  };

  const zoomIcon = (path: string) => (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      <path d={path} />
    </svg>
  );
  return (
    <div className="bump-chart-zoom" role="group" aria-label="Chart zoom">
      <button
        type="button"
        className="btn bump-chart-zoom-step"
        title="Zoom out"
        aria-label="Zoom out"
        onClick={() => step(-1)}
      >
        {zoomIcon(BUMP_CHART_ZOOM_OUT_PATH)}
      </button>
      <button
        type="button"
        className="bump-chart-zoom-value"
        title="Reset zoom"
        onClick={reset}
      >
        {shownZoom}%
      </button>
      <button
        type="button"
        className="btn bump-chart-zoom-step"
        title="Zoom in"
        aria-label="Zoom in"
        onClick={() => step(1)}
      >
        {zoomIcon(BUMP_CHART_ZOOM_IN_PATH)}
      </button>
    </div>
  );
}

function VersionHandoffModal({
  versionCount,
  slotName,
  onReplace,
  onAppend,
  onCancel,
}: {
  versionCount: number;
  slotName: string;
  onReplace: () => void;
  onAppend: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal label="Import version history" onClose={onCancel}>
      <h3>The bump chart already has orders</h3>
      <p style={{ color: 'var(--text-muted)' }}>
        Importing {versionCount} version{versionCount === 1 ? '' : 's'} of
        &ldquo;{slotName}&rdquo;. Replace clears the current columns. Add after
        keeps them and adds each version as a new column at the end.
      </p>
      <div className="modal-actions">
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn" onClick={onAppend}>
          Add after
        </button>
        <button className="btn danger" onClick={onReplace}>
          Replace
        </button>
      </div>
    </Modal>
  );
}

function SaveBumpChartModal({
  onCancel,
  onSave,
}: {
  onCancel: () => void;
  onSave: (
    name: string,
    replaceId?: string,
  ) => Promise<SaveNamedBumpChartResult>;
}) {
  const [name, setName] = useState('');
  const [replace, setReplace] = useState<SavedBumpChartMeta | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);

  const commit = async (): Promise<void> => {
    setSaving(true);
    const result = await onSave(name, replace?.id);
    setSaving(false);
    if (result.status === 'exists') {
      setReplace(result.meta);
      setError(
        `A saved chart named “${result.meta.name}” already exists. Confirm to replace it.`,
      );
    } else if (result.status === 'limit') {
      setError(
        `You can save up to ${BUMP_CHART_SLOT_LIMIT} charts. Delete one before saving another.`,
      );
    } else if (result.status === 'error') {
      setError(result.error);
    }
  };

  return (
    <Modal label="Save Bump Chart" onClose={onCancel}>
      <h3>Save chart</h3>
      <label className="edit-item-field">
        <span className="edit-item-label">Chart name</span>
        <input
          autoFocus
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setReplace(null);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && name.trim()) {
              void commit();
            }
          }}
        />
      </label>
      {error && <p className="tool-error">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!name.trim() || saving}
          onClick={() => void commit()}
        >
          {replace ? 'Replace chart' : 'Save chart'}
        </button>
      </div>
    </Modal>
  );
}

const SAVED_BUMP_CHARTS_EXPANDED_KEY =
  'sorter:tools:bump-chart:saved-expanded:v1';

function loadSavedBumpChartsExpanded(): boolean {
  try {
    return localStorage.getItem(SAVED_BUMP_CHARTS_EXPANDED_KEY) !== 'collapsed';
  } catch {
    return true;
  }
}

function saveSavedBumpChartsExpanded(expanded: boolean): void {
  try {
    localStorage.setItem(
      SAVED_BUMP_CHARTS_EXPANDED_KEY,
      expanded ? 'expanded' : 'collapsed',
    );
  } catch {
    // Keep the in-memory preference when browser storage is unavailable.
  }
}

function savedBumpChartDimensions(id: string): {
  columnCount: number;
  rowCount: number;
} | null {
  const workspace = loadSavedBumpChart(id);
  if (!workspace) {
    return null;
  }
  return {
    columnCount: workspace.columns.length,
    rowCount: Math.max(
      0,
      ...workspace.columns.map((column) => {
        const hiddenItemIds = new Set(column.hiddenItemIds);
        return column.items.filter(
          ({ item }) => !hiddenItemIds.has(item.id),
        ).length;
      }),
    ),
  };
}

function SavedBumpCharts({
  slots,
  deletingId,
  onLoad,
  onStage,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  slots: readonly SavedBumpChartMeta[];
  deletingId: string | null;
  onLoad: (id: string) => void;
  onStage: (id: string) => void;
  onRequestDelete: (id: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(loadSavedBumpChartsExpanded);
  if (slots.length === 0) {
    return null;
  }
  const toggleExpanded = (): void => {
    const nextExpanded = !expanded;
    setExpanded(nextExpanded);
    saveSavedBumpChartsExpanded(nextExpanded);
  };
  return (
    <section
      className={`tool-form-card bump-chart-saved-charts${
        expanded ? '' : ' is-collapsed'
      }`}
    >
      <div className="bump-chart-saved-heading">
        <button
          type="button"
          className="bump-chart-saved-heading-toggle"
          aria-expanded={expanded}
          aria-controls="bump-chart-saved-list"
          aria-label={`${expanded ? 'Collapse' : 'Expand'} saved charts`}
          onClick={toggleExpanded}
        >
          <span className="staged-panel-caret" aria-hidden />
          <h3>Saved charts</h3>
          <span className="bump-chart-saved-count">{slots.length} saved</span>
        </button>
      </div>
      {expanded && (
        <div className="bump-chart-saved-list" id="bump-chart-saved-list">
          {slots.map((slot) => {
            const dimensions = savedBumpChartDimensions(slot.id);
            const title = dimensions
              ? `${dimensions.columnCount} ${
                  dimensions.columnCount === 1 ? 'column' : 'columns'
                } × ${dimensions.rowCount} ${
                  dimensions.rowCount === 1 ? 'row' : 'rows'
                }`
              : 'Chart dimensions unavailable';
            return (
              <div className="bump-chart-saved-row" key={slot.id}>
                <span className="bump-chart-saved-name">{slot.name}</span>
                <span
                  className="bump-chart-saved-dimensions"
                  title={title}
                  aria-label={title}
                >
                  {dimensions
                    ? `${dimensions.columnCount} × ${dimensions.rowCount}`
                    : '—'}
                </span>
                <span className="bump-chart-saved-date">
                  {new Date(slot.updatedAt).toLocaleString()}
                </span>
                {deletingId === slot.id ? (
                  <div className="bump-chart-saved-actions">
                    <button
                      type="button"
                      className="btn small"
                      onClick={onCancelDelete}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn small danger"
                      onClick={() => onConfirmDelete(slot.id)}
                    >
                      Confirm delete
                    </button>
                  </div>
                ) : (
                  <div className="bump-chart-saved-actions">
                    <button
                      type="button"
                      className="btn small primary"
                      data-tooltip-help data-tooltip="Left-click to render this chart. Right-click to load it into the staging area."
                      onClick={() => onLoad(slot.id)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        onStage(slot.id);
                      }}
                    >
                      Load
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => onRequestDelete(slot.id)}
                    >
                      Delete
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function BumpChartPanel(panelProps: ToolPanelProps & { bannerHost?: HTMLElement | null }) {
  const displayLabelRevision = useToolsDisplayLabelRevision();
  const {
    prefs: toolsPreferences,
    setBumpChartBestMatchByTitle,
  } = useToolsPreferences();
  const onOpenItemDetail = useCallback(
    (item: Item) => openItemDetail(item, panelProps),
    [panelProps.onOpenMedia, panelProps.onOpenStaff],
  );
  const [columns, setColumns] =
    useState<BumpColumnDraft[]>(defaultDraftColumns);
  const [importColumnId, setImportColumnId] = useState<string | null>(null);
  const [importTab, setImportTab] = useState<AddItemsModalTab>('single');
  const [tierChangesOnly, setTierChangesOnly] = useState(false);
  const [dismissedConflict, setDismissedConflict] = useState<string | null>(null);
  const [chart, setChart] = useState<GeneratedBumpChart | null>(null);
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null);
  const [pendingImports, setPendingImports] = useState(0);
  const [isGenerating, startGenerationTransition] = useTransition();
  const [importError, setImportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportingHtml, setExportingHtml] = useState(false);
  const [exportProgress, setExportProgress] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [failedMalExportLabels, setFailedMalExportLabels] = useState<string[]>(
    [],
  );
  const [fuzzyMalExportLabels, setFuzzyMalExportLabels] = useState<string[]>(
    [],
  );
  const [storageError, setStorageError] = useState<string | null>(null);
  const [savedCharts, setSavedCharts] = useState<SavedBumpChartMeta[]>([]);
  const [storageHydrated, setStorageHydrated] = useState(false);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [deletingSavedId, setDeletingSavedId] = useState<string | null>(null);
  const chartRef = useRef<HTMLDivElement>(null);
  const latestWorkspaceRef = useRef<BumpChartWorkspaceSnapshot | null>(null);
  const importTabTouchedBeforeHydration = useRef(false);
  const localWorkspaceRevisionRef = useRef(0);
  const stagingRevisionRef = useRef(0);
  const generationInFlightRef = useRef(false);
  const markWorkspaceMutation = useCallback((): void => {
    localWorkspaceRevisionRef.current += 1;
  }, []);
  if (
    storageHydrated ||
    localWorkspaceRevisionRef.current > 0 ||
    columns.some(({ draft }) => draft.groups.length > 0) ||
    chart !== null ||
    importTab !== 'single'
  ) {
    latestWorkspaceRef.current = workspaceFromState(
      columns,
      chart,
      toolsPreferences.bumpChartBestMatchByTitle,
      importTab,
      tierChangesOnly,
    );
  }

  useEffect(() => {
    let cancelled = false;
    const hydrationStartRevision = localWorkspaceRevisionRef.current;
    void initializeBumpChartStorage().then(() => {
      if (cancelled) return;
      const workspace = loadActiveBumpChartWorkspace();
      const localStateIsUnchanged =
        localWorkspaceRevisionRef.current === hydrationStartRevision;
      if (workspace && localStateIsUnchanged) {
        setTierChangesOnly(!!workspace.tierChangesOnly);
        const source =
          workspace.view === 'chart' ? 'From chart' : 'Cached chart';
        setColumns(
          workspace.columns.map((column) => ({
            id: column.id,
            kind: column.kind,
            ...(column.name ? { name: column.name } : {}),
            draft: draftFromSnapshot(column, source),
          })),
        );
        setChart(null);
        if (!importTabTouchedBeforeHydration.current) {
          setImportTab(workspace.lastImportTab);
        }
        if (
          workspace.bestMatchByTitle !==
          toolsPreferences.bumpChartBestMatchByTitle
        ) {
          setBumpChartBestMatchByTitle(workspace.bestMatchByTitle);
        }
      }
      setSavedCharts(listSavedBumpCharts());
      const status = getStateStorageStatus();
      setStorageError(
        status.persistent
          ? null
          : `Persistent storage is unavailable: ${status.error ?? 'unknown error'}. This tab is using memory-only mode.`,
      );
      setStorageHydrated(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!storageHydrated) return;
    const snapshot = workspaceFromState(
      columns,
      chart,
      toolsPreferences.bumpChartBestMatchByTitle,
      importTab,
      tierChangesOnly,
    );
    latestWorkspaceRef.current = snapshot;
    const timer = window.setTimeout(() => {
      void saveActiveBumpChartWorkspace(snapshot).then((result) => {
        setStorageError(result.ok ? null : result.error);
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [
    chart,
    columns,
    importTab,
    tierChangesOnly,
    storageHydrated,
    toolsPreferences.bumpChartBestMatchByTitle,
  ]);

  useEffect(
    () => () => {
      if (latestWorkspaceRef.current) {
        void saveActiveBumpChartWorkspace(latestWorkspaceRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    function onStorage(event: StorageEvent): void {
      if (event.key !== STATE_REVISION_KEY || !event.newValue) return;
      let revision:
        | { scope?: string; id?: string; source?: string }
        | undefined;
      try {
        revision = JSON.parse(event.newValue) as typeof revision;
      } catch {
        return;
      }
      if (
        revision?.scope !== 'bump' ||
        revision.source === getStateWriterId()
      ) {
        return;
      }
      // An open tab owns its active draft; cross-tab revisions only refresh
      // named charts and must not replace mounted React state.
      if (revision.id === 'active') return;
      void refreshBumpChartStorage().then(() => {
        setSavedCharts(listSavedBumpCharts());
      });
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const appendGroup = useCallback(
    async (
      targetColumnId: string,
      source: string,
      incoming: BumpChartItem[],
      suggestedName?: string,
    ): Promise<void> => {
      const stagingRevision = stagingRevisionRef.current;
      setPendingImports((count) => count + 1);
      setImportError(null);
      try {
        const hydrated = await hydrateBumpChartItems(incoming);
        if (hydrated.length === 0) {
          return;
        }
        if (stagingRevisionRef.current !== stagingRevision) {
          return;
        }
        markWorkspaceMutation();
        const importName = suggestedName?.trim();
        setColumns((current) =>
          current.map((column) =>
            column.id === targetColumnId
              ? {
                  ...column,
                  ...(column.name === undefined &&
                  column.draft.groups.length === 0 &&
                  importName
                    ? { name: importName }
                    : {}),
                  draft: {
                    ...column.draft,
                    groups: [...column.draft.groups, ...stageGroupsFor(source, hydrated)],
                  },
                }
              : column,
          ),
        );
      } catch (error) {
        setImportError(
          error instanceof Error ? error.message : 'Item import failed.',
        );
      } finally {
        setPendingImports((count) => Math.max(0, count - 1));
      }
    },
    [markWorkspaceMutation],
  );

  const appendImportsAsOrders = useCallback(
    async (imports: OrderedSlotImport[]): Promise<void> => {
      const stagingRevision = stagingRevisionRef.current;
      setPendingImports((count) => count + 1);
      setImportError(null);
      try {
        const hydratedImports = (
          await Promise.all(
            imports.map(async (entry) => ({
              ...entry,
              items: await hydrateBumpChartItems(
                bumpItemsFromSortResults(
                  entry.items,
                  entry.unplacedItems,
                  entry.tiers,
                  entry.tierSource,
                ),
              ),
            })),
          )
        ).filter((entry) => entry.items.length > 0);
        if (
          hydratedImports.length === 0 ||
          stagingRevisionRef.current !== stagingRevision
        ) {
          return;
        }
        markWorkspaceMutation();
        setColumns((current) =>
          hydratedImports.reduce<BumpColumnDraft[]>((next, entry) => {
            const currentColumn = next[next.length - 1]!;
            const promotedColumn: BumpColumnDraft = {
              ...currentColumn,
              id: columnId(new Set(next.map(({ id }) => id))),
              kind: 'previous',
            };
            return [
              ...next.slice(0, -1),
              promotedColumn,
              {
                id: 'current',
                kind: 'current',
                name: entry.versionName ?? entry.slotName,
                draft: {
                  groups: stageGroupsFor(entry.source, entry.items),
                  preserveCustomLabels: true,
                },
              },
            ];
          }, current),
        );
      } catch (error) {
        setImportError(
          error instanceof Error ? error.message : 'Item import failed.',
        );
      } finally {
        setPendingImports((count) => Math.max(0, count - 1));
      }
    },
    [markWorkspaceMutation],
  );

  const insertImportsAsColumns = useCallback(
    async (
      targetColumnId: string,
      imports: OrderedSlotImport[],
      replace = false,
    ): Promise<void> => {
      const stagingRevision = stagingRevisionRef.current;
      setPendingImports((count) => count + 1);
      setImportError(null);
      try {
        const hydratedImports = (
          await Promise.all(
            imports.map(async (entry) => ({
              source: entry.source,
              slotName: entry.versionName ?? entry.slotName,
              items: await hydrateBumpChartItems(
                bumpItemsFromSortResults(
                  entry.items,
                  entry.unplacedItems,
                  entry.tiers,
                  entry.tierSource,
                ),
              ),
            })),
          )
        ).filter((entry) => entry.items.length > 0);
        if (
          hydratedImports.length === 0 ||
          stagingRevisionRef.current !== stagingRevision
        ) {
          return;
        }
        markWorkspaceMutation();
        if (replace) setChart(null);
        setColumns((current) =>
          insertImportsAtColumn(
            replace ? defaultDraftColumns() : current,
            targetColumnId,
            hydratedImports,
          ),
        );
      } catch (error) {
        setImportError(
          error instanceof Error ? error.message : 'Item import failed.',
        );
      } finally {
        setPendingImports((count) => Math.max(0, count - 1));
      }
    },
    [markWorkspaceMutation],
  );

  const [versionHandoff, setVersionHandoff] = useState<{
    slotName: string;
    imports: OrderedSlotImport[];
  } | null>(null);
  const handoffCheckedRef = useRef(false);
  useEffect(() => {
    if (!storageHydrated || handoffCheckedRef.current) return;
    handoffCheckedRef.current = true;
    const slotId = takeBumpChartHandoff();
    if (!slotId) return;
    const handoff = slotVersionImports(slotId);
    if (!handoff) {
      setImportError('That sort has no saved versions to import.');
      return;
    }
    if (columns.some(({ draft }) => draft.groups.length > 0)) {
      setVersionHandoff(handoff);
      return;
    }
    void insertImportsAsColumns('previous-1', handoff.imports, true);
  }, [columns, insertImportsAsColumns, storageHydrated]);

  const closeImporter = (): void => setImportColumnId(null);

  const importCallbacks =
    importColumnId == null
      ? null
      : {
          onAddOne: (item: Item) => {
            void appendGroup(
              importColumnId,
              'Single item',
              bumpItemsFromImportedItems([item]),
            );
            closeImporter();
          },
          onAddMany: (items: Item[]) => {
            void appendGroup(
              importColumnId,
              'AniList selection',
              bumpItemsFromImportedItems(items),
            );
            closeImporter();
          },
          onAddPreRanked: (items: Item[]) => {
            void appendGroup(
              importColumnId,
              'Pasted / CSV list',
              bumpItemsFromImportedItems(items),
            );
            closeImporter();
          },
          onImportOrderedItems: (imports: OrderedSlotImport[]) => {
            // Picked versions are separate snapshots in time, so each becomes its own column.
            if (imports.some((entry) => entry.versionId !== undefined)) {
              void insertImportsAsColumns(importColumnId, imports);
              closeImporter();
              return;
            }
            void (async () => {
              for (const entry of imports) {
                await appendGroup(
                  importColumnId,
                  entry.source,
                  bumpItemsFromSortResults(
                    entry.items,
                    entry.unplacedItems,
                    entry.tiers,
                    entry.tierSource,
                  ),
                  entry.slotName,
                );
              }
            })();
            closeImporter();
          },
          onImportOrderedItemsAsNewOrders: (imports: OrderedSlotImport[]) => {
            void appendImportsAsOrders(imports);
          },
          onAddAsUnplaced: (items: Item[]) => {
            void appendGroup(
              importColumnId,
              'Candidates',
              bumpItemsFromImportedItems(items).map((entry) => ({
                ...entry,
                unplaced: true as const,
              })),
            );
            closeImporter();
          },
          unplacedHint: 'Staged as a candidate group, drawn unranked under the ranked items.',
        };

  const patchDraft = (
    targetColumnId: string,
    update: (draft: BumpSideDraft) => BumpSideDraft,
  ): void => {
    markWorkspaceMutation();
    setColumns((current) =>
      current.map((column) => {
        if (column.id !== targetColumnId) return column;
        const next = update(column.draft);
        return {
          ...column,
          draft: hasCustomAnilistLabels(itemsInDraft(next))
            ? next
            : { ...next, preserveCustomLabels: false },
        };
      }),
    );
  };

  const renameColumn = (
    targetColumnId: string,
    name: string | undefined,
  ): void => {
    markWorkspaceMutation();
    setColumns((current) =>
      current.map((column) =>
        column.id === targetColumnId
          ? { ...column, name }
          : column,
      ),
    );
  };

  const clearColumn = (targetColumnId: string): void => {
    markWorkspaceMutation();
    setColumns((current) =>
      current.map((column) =>
        column.id === targetColumnId
          ? { id: column.id, kind: column.kind, draft: emptyDraft() }
          : column,
      ),
    );
  };

  const toggleGroupRemoval = (targetColumnId: string, groupId: string): void => {
    patchDraft(targetColumnId, (draft) => ({
      ...draft,
      groups: draft.groups.map((group) =>
        group.id === groupId
          ? { ...group, markedForRemoval: !group.markedForRemoval }
          : group,
      ),
    }));
  };

  const toggleItemRemoval = (
    targetColumnId: string,
    groupId: string,
    index: number,
  ): void => {
    patchDraft(targetColumnId, (draft) => ({
      ...draft,
      groups: draft.groups.map((group) => {
        if (group.id !== groupId) return group;
        const itemId = group.items[index]?.item.id;
        if (!itemId) return group;
        const markedItemIds = new Set(group.markedItemIds);
        if (markedItemIds.has(itemId)) markedItemIds.delete(itemId);
        else markedItemIds.add(itemId);
        return { ...group, markedItemIds };
      }),
    }));
  };

  const draftItemsByColumn = new Map(
    columns.map((column) => [column.id, itemsInDraft(column.draft)]),
  );
  const fullColumns = useMemo(
    () =>
      chart?.columns.map((column) => ({
        column,
        visible: rankedThenUnplaced(
          column.items.flatMap((entry, sourceIndex) =>
            column.hiddenItemIds.has(entry.item.id)
              ? []
              : [{ entry, sourceIndex, unplaced: entry.unplaced }],
          ),
        ),
      })) ?? [],
    [chart],
  );
  const originals = useMemo(() => fullColumns.map(({ column, visible }) => ({
      id: column.id,
      items: visible.map((v) => v.entry),
    })), [fullColumns]);
  // Evaluate before filtering: hiding unchanged items must not change the chart layout mode.
  const conflict = useMemo(() => {
    const cycle = tierOrder(originals).conflict;
    if (!cycle) return null;
    const names = fullColumns.map(({ column }, i) =>
      column.name ?? orderFallbackLabel(i, fullColumns.length));
    const name = (i: number) => names.indexOf(names[i]!) === names.lastIndexOf(names[i]!)
      ? names[i] : `${names[i]} (column ${i + 1})`;
    const [first, ...rest] = cycle;
    if (first && rest.length && rest.every((edge) => edge.column === rest[0]?.column)) {
      return `${name(first.column)} places tier ${first.above} above ${first.below}, but ${name(rest[0]!.column)} places ${first.below} above ${first.above}.`;
    }
    return cycle.map(({ column, above, below }) => `${name(column)} ranks ${above} above ${below}`).join('; ') + '.';
  }, [originals, fullColumns]);
  const projection = useMemo(() => {
    if (!tierChangesOnly || !chart) return null;
    if (!originals.some((c) => c.items.some((i) => i.tier))) return null;
    return tierChanges(
      originals,
      buildBumpTimeline(originals, {
        bestMatchByTitle: toolsPreferences.bumpChartBestMatchByTitle,
      }),
    );
  }, [tierChangesOnly, chart, originals, toolsPreferences.bumpChartBestMatchByTitle]);
  const visibleChartColumns = useMemo(
    () =>
      !projection
        ? fullColumns
        : fullColumns.map(({ column, visible }, c) => ({
            column,
            visible: projection.indexes[c]!.map((i) => ({
              ...visible[i]!,
              entry: { ...visible[i]!.entry, originalRank: i + 1 },
            })),
          })),
    [fullColumns, projection],
  );
  const renderedChartColumns = useMemo(
    () =>
      visibleChartColumns.map(({ column, visible }, index, allColumns) => ({
        id: column.id,
        kind: column.kind,
        name: column.name ?? orderFallbackLabel(index, allColumns.length),
        matchingItems: visible.map(({ entry }) => conflict ? { ...entry, tier: undefined } : entry),
        items: displayBumpChartItems(
          visible.map(({ entry }) => entry),
          column.preserveCustomLabels,
        ),
      })),
    [displayLabelRevision, visibleChartColumns, conflict],
  );
  const currentDraftColumn = columns[columns.length - 1]!;

  const addCurrentOrder = (): void => {
    markWorkspaceMutation();
    setColumns((current) => {
      const currentColumn = current[current.length - 1]!;
      const promotedColumn: BumpColumnDraft = {
        ...currentColumn,
        id: columnId(new Set(current.map(({ id }) => id))),
        kind: 'previous',
      };
      return [
        ...current.slice(0, -1),
        promotedColumn,
        { id: 'current', kind: 'current', draft: emptyDraft() },
      ];
    });
  };

  const removePreviousOrder = (targetColumnId: string): void => {
    markWorkspaceMutation();
    setColumns((current) => {
      const previousCount = current.filter(
        ({ kind }) => kind === 'previous',
      ).length;
      return previousCount <= 1
        ? current
        : current.filter(({ id }) => id !== targetColumnId);
    });
  };

  const removeCurrentOrder = (): void => {
    markWorkspaceMutation();
    setColumns((current) => {
      if (current.length <= 2) {
        return current;
      }
      const nextCurrent = current[current.length - 2]!;
      return [
        ...current.slice(0, -2),
        { ...nextCurrent, id: 'current', kind: 'current' },
      ];
    });
  };

  const moveOrder = (
    targetColumnId: string,
    direction: -1 | 1,
  ): void => {
    markWorkspaceMutation();
    setColumns((current) => {
      const index = current.findIndex(({ id }) => id === targetColumnId);
      const targetIndex = index + direction;
      if (
        index < 0 ||
        targetIndex < 0 ||
        targetIndex >= current.length
      ) {
        return current;
      }
      const next = [...current];
      const source = next[index]!;
      const target = next[targetIndex]!;
      if (source.kind === target.kind) {
        [next[index], next[targetIndex]] = [target, source];
      } else {
        // Keep the final slot's stable `current` identity while moving the
        // staged order data and name across the previous/current boundary.
        next[index] = { ...source, name: target.name, draft: target.draft };
        next[targetIndex] = {
          ...target,
          name: source.name,
          draft: source.draft,
        };
      }
      return next;
    });
  };

  const moveOrderFromControl = (
    event: ReactMouseEvent<HTMLButtonElement>,
    targetColumnId: string,
    orderIndex: number,
    direction: -1 | 1,
  ): void => {
    const stagingView = event.currentTarget.closest<HTMLElement>(
      '.bump-chart-staging-view',
    );
    const targetIndex = orderIndex + direction;
    const resolveControl = (index: number): HTMLButtonElement | null =>
      stagingView?.querySelector<HTMLButtonElement>(
        `[data-bump-order-index="${index}"][data-bump-order-direction="${direction}"]`,
      ) ?? null;
    const resolveCard = (index: number): HTMLElement | null =>
      resolveControl(index)?.closest<HTMLElement>('.bump-chart-import-card') ??
      null;
    const sourceCard = event.currentTarget.closest<HTMLElement>(
      '.bump-chart-import-card',
    );
    const targetCard = resolveCard(targetIndex);
    reorderKeepingControlPosition(
      event.currentTarget,
      () => moveOrder(targetColumnId, direction),
      {
        resolveControl: () => resolveControl(targetIndex),
        animationPairs:
          sourceCard && targetCard
            ? [
                {
                  beforeElement: sourceCard,
                  resolveAfterElement: () => resolveCard(targetIndex),
                },
                {
                  beforeElement: targetCard,
                  resolveAfterElement: () => resolveCard(orderIndex),
                },
              ]
            : undefined,
      },
    );
  };

  const clearStaged = (): void => {
    setTierChangesOnly(false);
    stagingRevisionRef.current += 1;
    markWorkspaceMutation();
    setColumns(defaultDraftColumns());
    setImportColumnId(null);
    setImportError(null);
  };

  const generateChart = (): void => {
    if (generationInFlightRef.current) {
      return;
    }
    generationInFlightRef.current = true;
    markWorkspaceMutation();
    const nextChart: GeneratedBumpChart = {
      columns: columns.map((column) => {
        const snapshot = draftToSnapshot(column.draft);
        return {
          id: column.id,
          kind: column.kind,
          ...(column.name ? { name: column.name } : {}),
          items: snapshot.items,
          hiddenItemIds: new Set(snapshot.hiddenItemIds),
          preserveCustomLabels: snapshot.preserveCustomLabels,
        };
      }),
    };
    startGenerationTransition(() => {
      setDismissedConflict(null);
      setChart(nextChart);
      setColumns(defaultDraftColumns());
      setImportColumnId(null);
      setImportError(null);
      setExportError(null);
      setFailedMalExportLabels([]);
    });
  };

  useEffect(() => {
    if (chart || !isGenerating) {
      generationInFlightRef.current = false;
    }
  }, [chart, isGenerating]);

  const saveEdit = (payload: EditItemSavePayload): void => {
    if (!editTarget) {
      return;
    }
    const updated = applyCachedAnilistItemEdit(editTarget.item, payload);
    if (editTarget.scope === 'draft') {
      patchDraft(editTarget.columnId, (draft) => ({
        ...draft,
        groups: draft.groups.map((group) =>
          group.id === editTarget.groupId
            ? {
                ...group,
                markedItemIds: group.markedItemIds?.has(editTarget.item.id)
                  ? new Set(
                      [...group.markedItemIds].map((id) =>
                        id === editTarget.item.id ? updated.id : id,
                      ),
                    )
                  : group.markedItemIds,
                items: group.items.map((entry, index) =>
                  index === editTarget.index
                    ? applyBumpChartItemEdit(entry, payload)
                    : entry,
                ),
              }
            : group,
        ),
      }));
    } else {
      markWorkspaceMutation();
      setChart((current) => {
        if (!current) {
          return current;
        }
        return {
          ...current,
          columns: current.columns.map((column) =>
            column.id === editTarget.columnId
              ? {
                  ...column,
                  items: column.items.map((entry, index) =>
                    index === editTarget.index
                      ? applyBumpChartItemEdit(entry, payload)
                      : entry,
                  ),
                }
              : column,
          ),
        };
      });
    }
    setEditTarget(null);
  };

  const hideEditedChartItems = (): void => {
    if (editTarget?.scope !== 'chart') {
      return;
    }
    markWorkspaceMutation();
    setChart((current) => {
      if (!current) {
        return current;
      }
      const targetColumn = current.columns.find(
        ({ id }) => id === editTarget.columnId,
      );
      const entry = targetColumn?.items[editTarget.index];
      if (!entry) {
        return current;
      }
      return {
        ...current,
        columns: current.columns.map((column) => {
          if (column.id !== editTarget.columnId) return column;
          const hiddenItemIds = new Set(column.hiddenItemIds);
          hiddenItemIds.add(entry.item.id);
          return { ...column, hiddenItemIds };
        }),
      };
    });
    setEditTarget(null);
  };

  const clearChart = (): void => {
    if (!chart) {
      return;
    }
    markWorkspaceMutation();
    setColumns(
      chart.columns.map((column) => ({
        id: column.id,
        kind: column.kind,
        ...(column.name ? { name: column.name } : {}),
        draft: draftFromSnapshot(chartColumnToSnapshot(column), 'From chart'),
      })),
    );
    setChart(null);
    setExportError(null);
    setFailedMalExportLabels([]);
  };

  const loadNamedChart = (id: string): void => {
    const workspace = loadSavedBumpChart(id);
    if (!workspace) {
      setStorageError('The saved chart could not be loaded.');
      return;
    }
    markWorkspaceMutation();
    setColumns(defaultDraftColumns());
    setDismissedConflict(null);
    setChart(chartFromSnapshot(workspace));
    setTierChangesOnly(!!workspace.tierChangesOnly);
    setBumpChartBestMatchByTitle(workspace.bestMatchByTitle);
    setImportColumnId(null);
    setImportError(null);
    setExportError(null);
    setFailedMalExportLabels([]);
    setStorageError(null);
    setDeletingSavedId(null);
  };

  const stageNamedChart = (id: string): void => {
    const workspace = loadSavedBumpChart(id);
    if (!workspace) {
      setStorageError('The saved chart could not be loaded.');
      return;
    }
    const savedChartName =
      savedCharts.find((savedChart) => savedChart.id === id)?.name ??
      'Saved chart';
    markWorkspaceMutation();
    setColumns(
      workspace.columns.map((column) => ({
        id: column.id,
        kind: column.kind,
        ...(column.name ? { name: column.name } : {}),
        draft: draftFromSnapshot(column, savedChartName),
      })),
    );
    setChart(null);
    setTierChangesOnly(!!workspace.tierChangesOnly);
    setBumpChartBestMatchByTitle(workspace.bestMatchByTitle);
    setImportColumnId(null);
    setImportError(null);
    setExportError(null);
    setFailedMalExportLabels([]);
    setStorageError(null);
    setDeletingSavedId(null);
  };

  const saveCurrentChart = async (
    name: string,
    replaceId?: string,
  ): Promise<SaveNamedBumpChartResult> => {
    if (!chart) {
      return { status: 'error', error: 'There is no generated chart to save.' };
    }
    const result = await saveNamedBumpChart(
      name,
      workspaceFromState(
        columns,
        chart,
        toolsPreferences.bumpChartBestMatchByTitle,
        importTab,
        tierChangesOnly,
      ),
      replaceId,
    );
    if (result.status === 'saved') {
      setSavedCharts(listSavedBumpCharts());
      setSaveModalOpen(false);
      setStorageError(null);
    }
    return result;
  };

  const deleteNamedChart = (id: string): void => {
    void deleteSavedBumpChart(id).then((result) => {
    if (result.ok) {
      setSavedCharts(listSavedBumpCharts());
      setDeletingSavedId(null);
      setStorageError(null);
    } else {
      setStorageError(result.error);
    }
    });
  };

  const exportPng = async (): Promise<void> => {
    if (!chartRef.current) {
      return;
    }
    setExporting(true);
    setExportProgress(null);
    setExportError(null);
    setFailedMalExportLabels([]);
    setFuzzyMalExportLabels([]);
    try {
      const itemsById = new Map(
        renderedChartColumns
          .flatMap(({ items }) => items)
          .map((entry) => [entry.item.id, entry.item]),
      );
      const includeImages = toolsPreferences.bumpChartIncludeExportImages;
      const useMalImages =
        includeImages && toolsPreferences.bumpChartMalExportImages;
      const result = await exportChartPng(chartRef.current, {
        includeImages,
        itemsById,
        useMalImages,
        onImageProgress: useMalImages
          ? (completed, total) => {
              if (total > 0) {
                setExportProgress(`${completed}/${total}`);
              }
            }
          : undefined,
      });
      if (useMalImages) {
        setFailedMalExportLabels([
          ...new Set(result.failedMalImageItems.map(({ label }) => label)),
        ]);
        setFuzzyMalExportLabels([
          ...new Set(result.fuzzyMalImageItems.map(({ label }) => label)),
        ]);
      }
    } catch (error) {
      setExportError(
        error instanceof Error ? error.message : 'PNG export failed.',
      );
    } finally {
      setExporting(false);
      setExportProgress(null);
    }
  };

  const exportHtml = (): void => {
    if (!chartRef.current || exportingHtml) {
      return;
    }
    setExportingHtml(true);
    setExportError(null);
    const restoreZoom = remeasuredAfter(unscaleBumpChartForExport(chartRef.current));
    try {
      exportStandaloneBumpChartHtml(chartRef.current);
    } catch (error) {
      setExportError(
        error instanceof Error ? error.message : 'HTML export failed.',
      );
    } finally {
      restoreZoom();
      setExportingHtml(false);
    }
  };

  return (
    <section className="tool-panel bump-chart-panel">
      <p className="tool-panel-lead">
        Stage an ordered timeline of ranked lists, then generate a chart of
        items moving up, down, on, or off the ranking.
      </p>
      <p className="tool-panel-lead tool-panel-lead-secondary">
        Click an item&apos;s rank number in the generated chart to edit its
        label, URL, image, or ID, or to remove that node from the chart.
      </p>

      {!chart ? (
        <div
          className={`bump-chart-staging-view${
            isGenerating ? ' is-generating' : ''
          }`}
          aria-busy={isGenerating}
        >
          <SavedBumpCharts
            slots={savedCharts}
            deletingId={deletingSavedId}
            onLoad={loadNamedChart}
            onStage={stageNamedChart}
            onRequestDelete={setDeletingSavedId}
            onCancelDelete={() => setDeletingSavedId(null)}
            onConfirmDelete={deleteNamedChart}
          />
          <div className="bump-chart-import-grid bump-chart-import-grid--timeline">
            <div className="bump-chart-previous-stack">
              {columns.slice(0, -1).map((column, index, previousColumns) => (
                <BumpStage
                  key={column.id}
                  title={orderFallbackLabel(index, previousColumns.length + 1)}
                  orderNumber={index + 1}
                  name={column.name}
                  draft={column.draft}
                  onRename={(name) => renameColumn(column.id, name)}
                  onImport={() => setImportColumnId(column.id)}
                  onRemoveGroup={(groupId) =>
                    toggleGroupRemoval(column.id, groupId)
                  }
                  onRemoveItem={(groupId, itemIndex) =>
                    toggleItemRemoval(column.id, groupId, itemIndex)
                  }
                  onEditItem={(groupId, itemIndex, item) =>
                    setEditTarget({
                      scope: 'draft',
                      columnId: column.id,
                      groupId,
                      index: itemIndex,
                      item,
                    })
                  }
                  onOpenItemDetail={onOpenItemDetail}
                  onTogglePreserveCustomLabels={() =>
                    patchDraft(column.id, (draft) => ({
                      ...draft,
                      preserveCustomLabels: !draft.preserveCustomLabels,
                    }))
                  }
                  onClearAll={() => clearColumn(column.id)}
                  headingActions={
                    <div className="bump-chart-column-actions">
                      <button
                        type="button"
                        className="btn small"
                        disabled={index === 0}
                        onClick={(event) =>
                          moveOrderFromControl(event, column.id, index, -1)
                        }
                        aria-label={`Move Previous order ${index + 1} up`}
                        data-bump-order-index={index}
                        data-bump-order-direction="-1"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn small"
                        onClick={(event) =>
                          moveOrderFromControl(event, column.id, index, 1)
                        }
                        aria-label={`Move Previous order ${index + 1} down`}
                        data-bump-order-index={index}
                        data-bump-order-direction="1"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn small"
                        disabled={previousColumns.length === 1}
                        onClick={() => removePreviousOrder(column.id)}
                        aria-label={`Remove Previous order ${index + 1}`}
                      >
                        Remove
                      </button>
                    </div>
                  }
                />
              ))}
            </div>
            <div className="bump-chart-current-column">
              {currentDraftColumn && (
                <BumpStage
                  title="Current order"
                  orderNumber={columns.length}
                  name={currentDraftColumn.name}
                  draft={currentDraftColumn.draft}
                  onRename={(name) =>
                    renameColumn(currentDraftColumn.id, name)
                  }
                  onImport={() => setImportColumnId(currentDraftColumn.id)}
                  onRemoveGroup={(groupId) =>
                    toggleGroupRemoval(currentDraftColumn.id, groupId)
                  }
                  onRemoveItem={(groupId, itemIndex) =>
                    toggleItemRemoval(
                      currentDraftColumn.id,
                      groupId,
                      itemIndex,
                    )
                  }
                  onEditItem={(groupId, itemIndex, item) =>
                    setEditTarget({
                      scope: 'draft',
                      columnId: currentDraftColumn.id,
                      groupId,
                      index: itemIndex,
                      item,
                    })
                  }
                  onOpenItemDetail={onOpenItemDetail}
                  onTogglePreserveCustomLabels={() =>
                    patchDraft(currentDraftColumn.id, (draft) => ({
                      ...draft,
                      preserveCustomLabels: !draft.preserveCustomLabels,
                    }))
                  }
                  onClearAll={() => clearColumn(currentDraftColumn.id)}
                  headingActions={
                    <div className="bump-chart-column-actions">
                      <button
                        type="button"
                        className="btn small"
                        onClick={(event) =>
                          moveOrderFromControl(
                            event,
                            currentDraftColumn.id,
                            columns.length - 1,
                            -1,
                          )
                        }
                        aria-label="Move Current order up"
                        data-bump-order-index={columns.length - 1}
                        data-bump-order-direction="-1"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn small"
                        disabled
                        aria-label="Move Current order down"
                        data-bump-order-index={columns.length - 1}
                        data-bump-order-direction="1"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn small"
                        disabled={columns.length <= 2}
                        onClick={removeCurrentOrder}
                        aria-label="Remove Current order"
                      >
                        Remove
                      </button>
                    </div>
                  }
                />
              )}
              <button
                type="button"
                className="bump-chart-add-column"
                onClick={addCurrentOrder}
                aria-label="Add current order"
                title="Add current order"
              >
                <span className="bump-chart-add-column-symbol" aria-hidden="true">
                  +
                </span>
              </button>
            </div>
          </div>
          <FloatingActionRow
            beside={[...draftItemsByColumn.values()].some((items) => items.some((i) => i.tier)) && (
              <label
                className="bump-chart-tier-filter"
                data-tooltip-help
                data-tooltip-heading
                data-tooltip={'Show only items that changed tiers\nRank changes within a tier don’t count.\nAvailable when at least one staged ranking uses tiers.'}
              >
                <input
                  type="checkbox"
                  checked={tierChangesOnly}
                  onChange={(e) => {
                    markWorkspaceMutation();
                    setTierChangesOnly(e.target.checked);
                  }}
                />
                Only show tier changes
              </label>
            )}
          >
            <button
              type="button"
              className="btn"
              disabled={isGenerating}
              onClick={clearStaged}
            >
              Clear all staged
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={
                isGenerating ||
                pendingImports > 0 ||
                columns.some(
                  ({ id }) => (draftItemsByColumn.get(id)?.length ?? 0) === 0,
                )
              }
              onClick={generateChart}
            >
              {isGenerating
                ? 'Loading…'
                : pendingImports > 0
                  ? 'Preparing imports…'
                  : 'Generate chart'}
            </button>
          </FloatingActionRow>
          {importError && <p className="tool-error">{importError}</p>}
        </div>
      ) : (
        <>
          <div className="bump-chart-toolbar">
            <button
              type="button"
              className="btn"
              onClick={clearChart}
            >
              Return to staging
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setSaveModalOpen(true)}
            >
              Save chart…
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={exporting || exportingHtml}
              onClick={() => {
                void exportPng();
              }}
            >
              {exporting
                ? exportProgress
                  ? `Preparing images ${exportProgress}…`
                  : 'Exporting…'
                : 'Export PNG'}
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={exporting || exportingHtml}
              onClick={exportHtml}
            >
              {exportingHtml ? 'Exporting…' : 'Export interactive HTML'}
            </button>
          </div>
          {panelProps.bannerHost && conflict && dismissedConflict !== conflict && createPortal(
            <div className="app-banner warn" role="status">
              <span><strong>Showing ranks only.</strong> {conflict}</span>
              <button
                type="button"
                className="banner-dismiss"
                aria-label="Dismiss tier order warning"
                title="Dismiss"
                onClick={() => setDismissedConflict(conflict)}
              >
                <RemoveGlyph size={12} />
              </button>
            </div>,
            panelProps.bannerHost,
          )}
          {(failedMalExportLabels.length > 0 ||
            fuzzyMalExportLabels.length > 0) && (
            <div className="bump-chart-export-warning" role="status">
              <span>
                {failedMalExportLabels.length > 0 && (
                  <>
                    MAL images unavailable for:{' '}
                    {failedMalExportLabels.join(', ')}.
                  </>
                )}
                {fuzzyMalExportLabels.length > 0 && (
                  <>
                    {failedMalExportLabels.length > 0 && <br />}
                    Approximate MAL image matches used for:{' '}
                    {fuzzyMalExportLabels.join(', ')}. Verify these images.
                  </>
                )}
              </span>
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  setFailedMalExportLabels([]);
                  setFuzzyMalExportLabels([]);
                }}
                aria-label="Dismiss MAL image notice"
              >
                Dismiss
              </button>
            </div>
          )}
          {exportError && <p className="tool-error">{exportError}</p>}
          {projection && !projection.timeline.lineages.length ? <p>No items changed tiers.</p> : <BumpChart
            filteredTimeline={projection?.timeline}
            columns={renderedChartColumns}
            bestMatchByTitle={toolsPreferences.bumpChartBestMatchByTitle}
            chartStyle={toolsPreferences.bumpChartStyle}
            candidateLayout={toolsPreferences.bumpChartCandidateLayout}
            panelProps={panelProps}
            chartRef={chartRef}
            onEdit={(columnId, index, item) => {
              const sourceIndex = visibleChartColumns
                .find(({ column }) => column.id === columnId)
                ?.visible[index]?.sourceIndex;
              if (sourceIndex == null) {
                return;
              }
              setEditTarget({
                scope: 'chart',
                columnId,
                index: sourceIndex,
                item,
              });
            }}
          />}
        </>
      )}

      {storageError && <p className="tool-error">{storageError}</p>}

      {importColumnId && importCallbacks && (
        <AddItemsModal
          engine="merge"
          existingIds={new Set()}
          hiddenRestoreIds={new Set()}
          dbSyncRevision={panelProps.dbSyncRevision}
          forcePreRanked
          showBrowserSaveSortControls
          pickSortVersions
          initialTab={importTab}
          onTabChange={(tab) => {
            importTabTouchedBeforeHydration.current = true;
            markWorkspaceMutation();
            setImportTab(tab);
          }}
          onCancel={closeImporter}
          {...importCallbacks}
        />
      )}

      {editTarget && (
        <EditItemModal
          item={editTarget.item}
          currentId={editTarget.item.id}
          otherIds={otherItemIds(editTarget, columns, chart)}
          allowEditId
          onCancel={() => setEditTarget(null)}
          onSave={saveEdit}
          secondaryAction={
            editTarget.scope === 'chart'
              ? {
                  label: 'Remove',
                  onClick: hideEditedChartItems,
                  tone: 'danger',
                }
              : undefined
          }
        />
      )}

      {versionHandoff && (
        <VersionHandoffModal
          versionCount={versionHandoff.imports.length}
          slotName={versionHandoff.slotName}
          onCancel={() => setVersionHandoff(null)}
          onReplace={() => {
            void insertImportsAsColumns('previous-1', versionHandoff.imports, true);
            setVersionHandoff(null);
          }}
          onAppend={() => {
            setChart(null);
            void appendImportsAsOrders(versionHandoff.imports);
            setVersionHandoff(null);
          }}
        />
      )}
      {saveModalOpen && (
        <SaveBumpChartModal
          onCancel={() => setSaveModalOpen(false)}
          onSave={saveCurrentChart}
        />
      )}
    </section>
  );
}
