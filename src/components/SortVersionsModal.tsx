import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  DEFAULT_SORT_VERSION_MOVEMENT_MODE,
  diffSortVersions,
  formatSortVersionDate,
  sortVersionChangeTooltip,
  summarizeSortVersionDiff,
  type SortVersionMovementMode,
} from '../lib/sortVersions';
import type { SortVersion } from '../lib/types';
import { Modal } from './Modal';
import { tierMap } from '../lib/tiers';
import { tierRows } from './TierEditor';
import { useRankLabel } from './TierRankSetting';
interface Props {
  /** Oldest first, as stored. */
  versions: readonly SortVersion[];
  /** Shown in the heading when opened from outside the slot's own RESULT tab. */
  slotName?: string;
  movementMode?: SortVersionMovementMode;
  onClose: () => void;
}

function rankChangeLabel(delta: number | undefined, isNew: boolean): string {
  if (isNew) return 'new';
  if (!delta) return '';
  return delta > 0 ? `↑${delta}` : `↓${-delta}`;
}

/**
 * A version's full ranking with changes marked against its predecessor, plus removed items.
 * Rows always show each item's raw rank change. Under the movement mode, changes the
 * summary doesn't count as moves (items that only shifted to make room) are faded.
 */
export function VersionRanking({
  version,
  prev,
  mode = DEFAULT_SORT_VERSION_MOVEMENT_MODE,
}: {
  version: SortVersion;
  prev: SortVersion | null;
  mode?: SortVersionMovementMode;
}) {
  const { moves, movers, added, removed, renamed, placed, newCandidates, removedCandidates } =
    useMemo(() => {
      const diff = diffSortVersions(prev, version, 'raw');
      const counted = mode === 'raw' ? diff : diffSortVersions(prev, version, mode);
      return {
        moves: new Map(diff.moved.map((m) => [m.id, m.delta])),
        movers: new Set(counted.moved.map((m) => m.id)),
        added: new Set(diff.added),
        removed: diff.removed,
        renamed: new Set(diff.renamed),
        placed: new Set(diff.placed),
        newCandidates: new Set(diff.unplaced),
        removedCandidates: diff.unplacedRemoved,
      };
    }, [prev, version, mode]);
  const old = tierMap(prev?.rankedIds ?? [], prev?.tiers);
  const current = tierMap(version.rankedIds, version.tiers);
  const rankLabel = useRankLabel(version.tiers);
  const candidates = version.unplacedIds ?? [];
  return (
    <>
    <ol className="sort-version-ranking">
      {tierRows(version.rankedIds.map((id, i) => {
        const isNew = prev !== null && added.has(id);
        const change = rankChangeLabel(moves.get(id), isNew);
        const delta = moves.get(id) ?? 0;
        return (
          <li key={id} className="sort-version-ranking-row">
            <span className="rank-num">{rankLabel(i)}</span>
            <span className="sort-version-ranking-label">{version.items[id]?.label ?? id}</span>
            {old.has(id)&&current.has(id)&&old.get(id)?.label!==current.get(id)?.label&&<span>{old.get(id)?.label} → {current.get(id)?.label}</span>}
            {change && (
              <span
                className={`sort-version-change${delta > 0 ? ' up' : ''}${delta < 0 ? ' down' : ''}${isNew ? ' new' : ''}${delta && !movers.has(id) ? ' is-shift' : ''}`}
                data-tooltip-focus data-tooltip={delta && !movers.has(id) ? 'Shifted to make room for other moves' : undefined}
              >
                {change}
              </span>
            )}
            {placed.has(id) && (
              <span className="sort-version-change new" data-tooltip-focus data-tooltip="Placed from candidates">
                placed
              </span>
            )}
            {renamed.has(id) && (
              <span
                className="sort-version-change renamed"
                data-tooltip-focus data-tooltip={`Was "${prev?.items[id]?.label ?? id}"`}
              >
                renamed
              </span>
            )}
          </li>
        );
      }), version.tiers, undefined, 'results')}
    </ol>
    {candidates.length > 0 && (
      <ul className="sort-version-candidates" aria-label="Candidates in this version">
        {candidates.map((id) => {
          const was = prev?.rankedIds.indexOf(id) ?? -1;
          return (
            <li key={id} className="sort-version-ranking-row">
              <span className="rank-num">—</span>
              <span className="sort-version-ranking-label">{version.items[id]?.label ?? id}</span>
              {prev && newCandidates.has(id) && (
                <span className="sort-version-change candidate">
                  {was >= 0 ? `candidate (was #${was + 1})` : 'new candidate'}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    )}
    {prev && (removed.length > 0 || removedCandidates.length > 0) && (
      <ul className="sort-version-removed" aria-label="Removed since previous version">
        {removed.map((id) => (
          <li key={id} className="sort-version-ranking-row">
            <span className="rank-num">{prev.rankedIds.indexOf(id) + 1}</span>
            <span className="sort-version-ranking-label">{prev.items[id]?.label ?? id}</span>
            <span className="sort-version-change removed">removed</span>
          </li>
        ))}
        {removedCandidates.map((id) => (
          <li key={id} className="sort-version-ranking-row">
            <span className="rank-num">—</span>
            <span className="sort-version-ranking-label">{prev.items[id]?.label ?? id}</span>
            <span className="sort-version-change removed">removed candidate</span>
          </li>
        ))}
      </ul>
    )}
    </>
  );
}

/**
 * Scrolls the row for a newly expanded version to the top of its scroller. Runs after
 * render because collapsing the previously open row above can move the new one.
 * Rows mark themselves with `data-version-id` inside the returned container.
 */
export function useScrollToExpandedVersion<T extends HTMLElement>(
  expandedId: string | null,
): RefObject<T> {
  const containerRef = useRef<T>(null);
  useEffect(() => {
    if (!expandedId) return;
    const rows = containerRef.current?.querySelectorAll<HTMLElement>('[data-version-id]') ?? [];
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    Array.from(rows)
      .find((row) => row.dataset.versionId === expandedId)
      ?.scrollIntoView?.({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [expandedId]);
  return containerRef;
}

/** Read-only history of finished rankings, newest first, each diffed against its direct predecessor. */
export function SortVersionsModal({
  versions,
  slotName,
  movementMode = DEFAULT_SORT_VERSION_MOVEMENT_MODE,
  onClose,
}: Props) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const listRef = useScrollToExpandedVersion<HTMLUListElement>(expandedId);
  const rows = useMemo(
    () =>
      versions
        .map((version, i) => ({ version, prev: i > 0 ? versions[i - 1] : null }))
        .reverse(),
    [versions],
  );
  return (
    <Modal label="Sort versions" onClose={onClose} className="modal-wide">
      <h3>{slotName ? `Versions · ${slotName}` : 'Versions'}</h3>
      <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
        Versions are kept when this sort finishes with a different order and when you press
        Save version. The Current version follows edits to the finished ranking and updates
        when you stop editing, such as switching tabs or slots or leaving the page.
      </p>
      {rows.length === 0 && <p className="header-hint">No versions recorded yet.</p>}
      <ul className="sort-versions-list" ref={listRef}>
        {rows.map(({ version, prev }) => {
          const expanded = expandedId === version.id;
          const date = formatSortVersionDate(version.createdAt, true);
          const summary = summarizeSortVersionDiff(prev, version, movementMode);
          return (
            <li key={version.id} className="sort-versions-row" data-version-id={version.id}>
              <div className="sort-versions-row-head">
                <button
                  type="button"
                  className="sort-versions-toggle"
                  aria-expanded={expanded}
                  data-tooltip-wide data-tooltip={sortVersionChangeTooltip(prev, version, movementMode, 10)}
                  onClick={() => setExpandedId(expanded ? null : version.id)}
                >
                  <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
                  <span
                    className={`sort-versions-date${version.name ? ' is-named' : ''}`}
                    data-tooltip-focus data-tooltip={version.name ? `${version.name}\n\n${date}` : date}
                  >
                    {version.name || date}
                  </span>
                  <span className="sort-versions-summary">{summary}</span>
                  {version.live && <span className="sort-versions-current">Current</span>}
                  <span className="sort-versions-count">
                    {version.rankedIds.length} item{version.rankedIds.length === 1 ? '' : 's'}
                  </span>
                </button>
              </div>
              {expanded && (
                <VersionRanking version={version} prev={prev} mode={movementMode} />
              )}
            </li>
          );
        })}
      </ul>
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
