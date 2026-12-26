import { TooltipButton } from './TooltipButton';
import { useMemo, useState } from 'react';
import type {
  SectionResortMethod,
  SlotResultsImportBatch,
} from '../lib/completedSortEditH';
import { sectionResortLabel } from '../lib/sectionResortShape';
import { SectionResortModal } from './SectionResortModal';
import type { Item, ItemId, SortState, SortVersion } from '../lib/types';
import { unplacedIdsOf } from '../lib/unplacedShape';
import { MoveToUnplacedModal } from './MoveToUnplacedModal';
import type { SortVersionMovementMode } from '../lib/sortVersions';
import { comparisonsRemaining, getRanking } from '../lib/engine';
import {
  activeRankingIds,
  hiddenSortIds,
  formatOrphanHiddenId,
  rankingSlotIds,
} from './listScreenH';
import { AddItemsModal } from './AddItemsModal';
import { CopyIcon, DownloadIcon } from './icons';
import { ItemThumb } from './ItemThumb';
import { TierEditor, tierRows, type TierEdit } from './TierEditor';
import { useRankLabel } from './TierRankSetting';
import { ShareLinkModal } from './ShareLinkModal';
import { SortVersionsModal } from './SortVersionsModal';

interface Props {
  state: SortState;
  onTierEdit?: TierEdit;
  /** Bumps when the AniList source DB changes (import, pull, etc.). */
  dbSyncRevision: number;
  /**
   * Active slot's display name. Passed through to the share-link
   * payload so the recipient sees a meaningful default slot name
   * after import (instead of the generic "Shared sort" fallback).
   */
  slotName?: string;
  /** Active slot id — excluded from Sort results import picker. */
  slotId?: string;
  onUnhide: (id: string) => void;
  onRestoreHidden: (id: string) => void;
  /** Permanently remove from hidden list and ranking (matches LIST tab Dismiss). */
  onForgetHidden: (id: string) => void;
  /**
   * Start over from scratch: re-init the sort with the same items but
   * no comparison history. Shows a confirm modal in App.tsx (unless the
   * user opted out of it). Distinct from deleting the slot — items
   * survive, only the ranking work is discarded.
   */
  onStartOver: () => void;
  /** Verify the visible final ranking in a new confirmation-engine slot. */
  onConfirmSort: () => void;
  /**
   * Add a single item via the AddItemsModal's Single tab. App.tsx
   * dispatches engine-aware: merge → singleton sublist (or transition
   * modal if merge is done); insertion → push to pending.
   */
  onAddOne: (item: Item) => void;
  /**
   * Add many items via the Multiple tab (pre-ranked checkbox unchecked).
   * Merge → N singleton sublists; insertion → push to pending FIFO;
   * completed sort → modify-vs-new-slot confirm (merge-done switches to
   * insertion mode when modifying the current slot).
   */
  onAddMany: (items: Item[]) => void;
  /**
   * Add many items via the Multiple tab with the "Treat as one
   * pre-ranked sublist" checkbox checked. Merge → appendPreRankedSublist
   * as one sublist; completed sort → modify-vs-new-slot confirm.
   * Undefined / hidden checkbox on insertion engine since pending is
   * FIFO either way.
   */
  onAddPreRanked?: (items: Item[]) => void;
  /** Results tab — multiple saved slots in one state update. */
  onAddSlotImports: (batches: SlotResultsImportBatch[]) => void;
  /** Recorded rankings, oldest first. */
  versions?: readonly SortVersion[];
  /** How the versions modal counts moves. */
  versionMovementMode?: SortVersionMovementMode;
  /** Records the current ranking as a version; omitted hides the button. */
  onSaveVersion?: () => void;
  /** The newest version is frozen and already matches the current ranking. */
  currentIsSavedVersion?: boolean;
  /** Runs before the versions list opens, so the live version is up to date. */
  onOpenVersions?: () => void;
  /** Right-click on Versions: the version history page. */
  onOpenVersionHistory?: () => void;
  /** Re-sort ranks `start..end` (0-based) in place; omitted hides the button. */
  onStartSectionResort?: (start: number, end: number, method: SectionResortMethod) => void;
  /** Abandon an in-progress section re-sort and restore the ranking from before it. */
  onCancelSectionResort?: () => void;
  /** Takes ranked items out of the ranking into the Unplaced section (one undo step). */
  onMoveToUnplaced?: (ids: ItemId[]) => void;
  /** Ranks an unplaced item through the normal insert comparisons. */
  onPlaceUnplaced?: (id: ItemId) => void;
  /** Moves a candidate to Hidden items. */
  onHideUnplaced?: (id: ItemId) => void;
  /** Add items straight into the Unplaced section, with no comparisons. */
  onAddAsUnplaced?: (items: Item[]) => void;
}


import { tierMap, type Tier } from '../lib/tiers';
function groupedText(rows: string[], tiers?: Tier[], md = false) {
  if (!tiers) return rows.join('\n');
  let at = 0;
  return tiers
    .map((t) => {
      const group = rows.slice(at, at + t.count);
      at += t.count;
      return [md ? `## ${t.label}` : t.label, ...group].join('\n');
    })
    .join('\n\n');
}
/** Ranked rows, then candidate rows marked by a fourth `candidate` cell. */
export function buildCsv(items: Item[], candidates: readonly Item[] = [], tiers?: Tier[]): string {
  const escape = (v: string | undefined): string => {
    if (v === undefined) return '';
    if (/[",\n]/.test(v)) {
      return `"${v.replace(/"/g, '""')}"`;
    }
    return v;
  };
  const row = (it: Item): string => `${escape(it.label)},${escape(it.url)},${escape(it.imageUrl)}`;
  if (tiers) {
    const map = tierMap(
      items.map((i) => i.id),
      tiers,
    );
    return [
      ...items.map((i) => `${row(i)},,${escape(map.get(i.id)?.label)}`),
      ...candidates.map((i) => `${row(i)},candidate,`),
    ].join('\n');
  }
  return [...items.map(row), ...candidates.map((it) => `${row(it)},candidate`)].join('\n');
}

/** The ranking as a numbered Markdown list, then any candidates as a bulleted section. */
export function buildMarkdown(
  items: Item[],
  candidates: readonly Item[] = [],
  tiers?: Tier[],
): string {
  const ranked = groupedText(
    items.map((it, i) => `${i + 1}. ${it.label}`),
    tiers,
    true,
  );
  if (candidates.length === 0) return ranked;
  return `${ranked}\n\n**Candidates**\n${candidates.map((it) => `- ${it.label}`).join('\n')}`;
}

/** One label per line, then any candidates under a "Candidates" line. */
export function buildText(items: Item[], candidates: readonly Item[] = [], tiers?: Tier[]): string {
  const ranked = groupedText(
    items.map((it) => it.label),
    tiers,
  );
  if (candidates.length === 0) return ranked;
  return `${ranked}\n\nCandidates\n${candidates.map((it) => it.label).join('\n')}`;
}

function downloadText(text: string, filename: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function CopyButton({
  label,
  copied,
  onClick,
}: {
  label: string;
  copied: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className="btn result-export-btn"
      onClick={onClick}
      aria-label={`Copy as ${label}`}
      title={`Copy as ${label}`}
    >
      {copied ? (
        '✓ Copied'
      ) : (
        <>
          <CopyIcon size={14} />
          {label}
        </>
      )}
    </button>
  );
}

export function ResultScreen({
  onTierEdit,
  state,
  slotName,
  slotId,
  dbSyncRevision,
  onUnhide,
  onRestoreHidden,
  onForgetHidden,
  onStartOver,
  onConfirmSort,
  onAddOne,
  onAddMany,
  onAddPreRanked,
  onAddSlotImports,
  versions = [],
  versionMovementMode,
  onSaveVersion,
  currentIsSavedVersion = false,
  onOpenVersions,
  onOpenVersionHistory,
  onStartSectionResort,
  onCancelSectionResort,
  onMoveToUnplaced,
  onPlaceUnplaced,
  onHideUnplaced,
  onAddAsUnplaced,
}: Props) {
  const [copied, setCopied] = useState<'csv' | 'md' | 'txt' | null>(null);
  const [moveUnplacedOpen, setMoveUnplacedOpen] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [showCandidates, setShowCandidates] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [sectionOpen, setSectionOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const rankLabel = useRankLabel(state.tiers);

  // existingIds powers AddItemsModal de-dup hints. Only ids in ranking
  // slots / in-flight inserts count — not stale catalog leftovers.
  const existingIds = useMemo(() => activeRankingIds(state), [state]);
  const hiddenRestoreIds = useMemo(() => hiddenSortIds(state), [state]);
  const rankingSlots = useMemo(() => rankingSlotIds(state), [state]);
  const unplaced = useMemo(() => unplacedIdsOf(state).map((id) => state.items[id]!), [state]);

  if (!state.done) {
    return (
      <div className="page">
        <div className="page-section" style={{ textAlign: 'center' }}>
          <h2>{state.section ? sectionResortLabel(state.section) : 'Sort not finished yet'}</h2>
          <p style={{ color: 'var(--text-muted)' }}>
            ~{comparisonsRemaining(state)} comparisons left · {state.comparisons} comparison
            {state.comparisons === 1 ? '' : 's'} made
          </p>
          {state.section && onCancelSectionResort && (
            <button className="btn" onClick={onCancelSectionResort}>
              Cancel re-sort
            </button>
          )}
        </div>
      </div>
    );
  }

  const ranking = getRanking(state)
    .map((id) => state.items[id])
    .filter(Boolean);
  const hiddenIds = state.hidden;

  const md = buildMarkdown(ranking, unplaced, state.tiers);
  const txt = buildText(ranking, unplaced, state.tiers);
  const csv = buildCsv(ranking, unplaced, state.tiers);

  async function copy(value: string, label: 'csv' | 'md' | 'txt'): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setCopied(null);
    }
  }

  return (
    <div className="page">
      <div className="page-section result-ranking-panel">
        <div className="result-header">
          <h2>Final ranking</h2>
          <div className="result-export">
            <button
              className="btn result-export-btn"
              onClick={() => downloadText(csv, `sorter-ranking.csv`, 'text/csv')}
              aria-label="Download CSV"
              title="Download CSV"
            >
              <DownloadIcon size={14} />
              CSV
            </button>
            <CopyButton label="Markdown" copied={copied === 'md'} onClick={() => copy(md, 'md')} />
            <CopyButton label="Text" copied={copied === 'txt'} onClick={() => copy(txt, 'txt')} />
            <CopyButton label="CSV" copied={copied === 'csv'} onClick={() => copy(csv, 'csv')} />
            <button
              className="btn"
              onClick={() => setShareOpen(true)}
              title="Generate a link recipients can open to import this ranking"
            >
              Share link
            </button>
            {onSaveVersion && (
              <TooltipButton
                className="btn"
                onClick={onSaveVersion}
                disabled={currentIsSavedVersion}
                data-tooltip-help data-tooltip={
                  currentIsSavedVersion
                    ? 'The current ranking is already a saved version'
                    : 'Keep the current ranking as a fixed version'
                }
              >
                Save version
              </TooltipButton>
            )}
            {versions.length > 0 && (
              <button
                className="btn"
                onClick={() => {
                  onOpenVersions?.();
                  setVersionsOpen(true);
                }}
                onContextMenu={(e) => {
                  if (!onOpenVersionHistory) return;
                  e.preventDefault();
                  onOpenVersionHistory();
                }}
                data-tooltip-help data-tooltip={
                  onOpenVersionHistory
                    ? 'Left-click to view saved rankings. Right-click to open version history to edit dates and import older copies.'
                    : 'Rankings saved when this sort finished or on Save version, plus the current one'
                }
              >
                Versions ({versions.length})
              </button>
            )}
          </div>
        </div>
        <ol className="result-list">
          {tierRows(
            ranking.map((it, i) => (
              <li key={it.id} className="result-row">
                <div className="rank-num">{rankLabel(i)}</div>
                <ItemThumb item={it} as="div" className="image-wrap" />
                <div className="label-cell">{it.label}</div>
                <div>
                  {it.url && (
                    <a href={it.url} target="_blank" rel="noopener noreferrer" title={it.url}>
                      🔗
                    </a>
                  )}
                </div>
              </li>
            )),
            state.tiers,
            undefined,
            'results',
          )}
        </ol>
      </div>

      {unplaced.length > 0 && (
        <div className="page-section result-hidden-section">
          <button
            className="result-hidden-toggle"
            aria-expanded={showCandidates}
            onClick={() => setShowCandidates((v) => !v)}
          >
            {showCandidates ? '▾' : '▸'} {unplaced.length} candidate
            {unplaced.length === 1 ? '' : 's'} for future placement
          </button>
          {showCandidates && (
            <ul className="result-list result-hidden-list">
              {unplaced.map((it) => (
                <li key={it.id} className="result-row">
                  <div className="rank-num" style={{ color: 'var(--text-faint)' }}>
                    —
                  </div>
                  <ItemThumb item={it} as="div" className="image-wrap" />
                  <div className="label-cell">{it.label}</div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {onPlaceUnplaced && (
                      <button
                        className="btn"
                        onClick={() => onPlaceUnplaced(it.id)}
                        title="Rank this item with insert comparisons"
                      >
                        Place
                      </button>
                    )}
                    {onHideUnplaced && (
                      <button
                        className="btn danger"
                        onClick={() => onHideUnplaced(it.id)}
                        title="Move to removed items"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {hiddenIds.length > 0 && (
        <div className="page-section result-hidden-section">
          <button className="result-hidden-toggle" onClick={() => setShowHidden((v) => !v)}>
            {showHidden ? '▾' : '▸'} {hiddenIds.length} item
            {hiddenIds.length === 1 ? '' : 's'} removed during sorting
          </button>
          {showHidden && (
            <ul className="result-list result-hidden-list">
              {hiddenIds.map((id) => {
                const item = state.items[id];
                const label = item?.label ?? formatOrphanHiddenId(id);
                const inRanking = rankingSlots.has(id);
                const canRestore = !!item;
                return (
                  <li key={id} className="result-row">
                    <div className="rank-num" style={{ color: 'var(--text-faint)' }}>
                      —
                    </div>
                    <ItemThumb item={item ?? { id, label }} as="div" className="image-wrap" />
                    <div className="label-cell" style={{ textDecoration: 'line-through' }}>
                      {label}
                      {!canRestore && (
                        <span style={{ color: 'var(--text-faint)' }}>
                          {' '}
                          · metadata missing — dismiss only
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      {canRestore && (
                        <button
                          className="btn"
                          onClick={() => (inRanking ? onUnhide(id) : onRestoreHidden(id))}
                          title={
                            inRanking ? 'Show in final ranking again' : 'Queue for sorting again'
                          }
                        >
                          Restore
                        </button>
                      )}
                      <button
                        className="btn danger"
                        onClick={() => onForgetHidden(id)}
                        title={inRanking ? 'Remove from the sort entirely' : 'Clear from hidden'}
                      >
                        Dismiss
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <div className="result-bottom">
        <button className="btn" onClick={() => setAddOpen(true)}>
          + Add items
        </button>
        {onStartSectionResort && (
          <button
            className="btn"
            onClick={() => setSectionOpen(true)}
            disabled={ranking.length < 2}
            data-tooltip-help data-tooltip="Sort a range of ranks again in this slot; the rest of the list stays put"
          >
            Re-sort a section
          </button>
        )}
        <TierEditor
          tiers={state.tiers}
          ids={ranking.map((i) => i.id)}
          items={state.items}
          onEdit={onTierEdit}
        />
        {onMoveToUnplaced && (
          <button
            className="btn"
            onClick={() => setMoveUnplacedOpen(true)}
            disabled={ranking.length === 0}
            data-tooltip-help data-tooltip="Take items out of the ranking without removing them; place them again later"
          >
            Move items to candidate list
          </button>
        )}
        <button
          className="btn"
          onClick={onConfirmSort}
          data-tooltip-help data-tooltip="Start a new confirmation sort slot to verify this ranking from top to bottom."
        >
          Confirm sort
        </button>
        <button
          className="btn danger"
          onClick={onStartOver}
          data-tooltip-help data-tooltip="Discard all comparisons and re-queue the items as a fresh sort. Items keep their cards."
        >
          Start over
        </button>
      </div>

      {addOpen && (
        <AddItemsModal
          engine={state.engine}
          existingIds={existingIds}
          hiddenRestoreIds={hiddenRestoreIds}
          excludeSlotId={slotId}
          dbSyncRevision={dbSyncRevision}
          onCancel={() => setAddOpen(false)}
          onAddOne={(item) => {
            onAddOne(item);
            setAddOpen(false);
          }}
          onAddMany={(items) => {
            onAddMany(items);
            setAddOpen(false);
          }}
          onAddPreRanked={
            onAddPreRanked
              ? (items) => {
                  onAddPreRanked(items);
                  setAddOpen(false);
                }
              : undefined
          }
          onAddSlotImports={(batches) => {
            onAddSlotImports(batches);
            setAddOpen(false);
          }}
          onAddAsUnplaced={
            onAddAsUnplaced
              ? (items) => {
                  onAddAsUnplaced(items);
                  setAddOpen(false);
                }
              : undefined
          }
        />
      )}
      {moveUnplacedOpen && onMoveToUnplaced && (
        <MoveToUnplacedModal
          ranking={ranking}
          hidden={hiddenIds.flatMap((id) => (state.items[id] ? [state.items[id]!] : []))}
          onCancel={() => setMoveUnplacedOpen(false)}
          onMove={(ids) => {
            setMoveUnplacedOpen(false);
            onMoveToUnplaced(ids);
          }}
        />
      )}
      {sectionOpen && onStartSectionResort && (
        <SectionResortModal
          ranking={ranking}
          onCancel={() => setSectionOpen(false)}
          onStart={(start, end, method) => {
            setSectionOpen(false);
            onStartSectionResort(start, end, method);
          }}
        />
      )}
      {shareOpen && (
        <ShareLinkModal
          tiers={state.tiers}
          ranking={ranking}
          candidates={unplaced}
          slotName={slotName}
          onClose={() => setShareOpen(false)}
        />
      )}
      {versionsOpen && versions.length > 0 && (
        <SortVersionsModal
          versions={versions}
          movementMode={versionMovementMode}
          onClose={() => setVersionsOpen(false)}
        />
      )}
    </div>
  );
}
