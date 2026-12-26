import { describe, it, expect } from 'vitest';
import { boundaryAt, carryTiers, convertMarkers, dividerMove, readTiers, tierMap } from '../tiers';
import { seedAsDoneMerge } from '../queueMergeSort';
import { snapshotProgress, restoreProgress } from '../engine';
import { buildSaveFile, parseSaveFile } from '../storage';
import { snapshotSortVersion, appendVersionIfChanged, sortVersionDiffCounts } from '../sortVersions';
import { encodeShareLink, decodeShareLink } from '../share';
import { parseCsvRows, dedupRows } from '../csv';
import { buildCsv, buildMarkdown, buildText } from '../../components/ResultScreen';
import {
  bumpChartRows,
  bumpConnectionMovement,
  bumpItemsFromSortResults,
  buildBumpTimeline,
} from '../../tools/panels/bumpChartLogic';
import { tierBands, tierChanges, tierOrder } from '../../tools/panels/bumpTiers';

const items = Array.from({ length: 27 }, (_, i) => ({ id: `id${i}`, label: `Item ${i}` }));
const tiers = [
  { id: 'a', label: '10', count: 15 },
  { id: 'b', label: '9.5', count: 12 },
];
const state = { ...seedAsDoneMerge(items), tiers };
const progress = snapshotProgress(state);
const blob = { progress, items: state.items, undoRing: [] };
const ids = items.map((i) => i.id);
const moved = dividerMove(tiers, 1, -1);

describe('tiered saves', () => {
  it('changes membership without changing rank and undoes one divider step', () => {
    expect(boundaryAt(tiers, 14, 1)).toBe(1);
    expect(boundaryAt(tiers, 15, -1)).toBe(1);
    expect(boundaryAt(tiers, 13, 1)).toBe(-1);
    expect(moved.map((t) => t.count)).toEqual([14, 13]);
    expect(tierMap(ids, moved).get('id14')?.label).toBe('9.5');
    expect(restoreProgress({ ...state, tiers: moved }, progress).tiers).toEqual(tiers);
    expect(dividerMove(moved, 1, 1)).toEqual(tiers);
    const empty = [{ ...tiers[0]!, count: 0 }, tiers[1]!];
    expect(dividerMove(empty, 1, -1)).toBe(empty);
  });
  it('uses v6 for history, candidates and undo even if the current ranking is plain', () => {
    const plain = { ...progress, tiers: undefined };
    const version = snapshotSortVersion(blob, '2025-11-16T12:00:00Z')!;
    const versions = appendVersionIfChanged(
      [version],
      { ...blob, progress: { ...progress, tiers: moved } },
      new Date(),
    );
    expect(versions).toHaveLength(2);
    for (const test of [
      { ...blob, progress: plain, versions: [...versions] },
      { ...blob, progress: plain, undoRing: [progress] },
      { ...blob, progress: { ...progress, unplacedIds: ['candidate'] } },
    ]) {
      const file = buildSaveFile(test);
      expect(file.version).toBe(6);
      expect(buildSaveFile(parseSaveFile(file)).version).toBe(6);
    }
    expect(buildSaveFile({ ...blob, progress: plain }).version).toBe(4);
    expect(buildSaveFile({ ...blob, progress: { ...plain, unplacedIds: ['extra'] } }).version).toBe(
      5,
    );
    expect(() =>
      parseSaveFile({ ...buildSaveFile(blob), progress: { ...progress, tiers: tiers.slice(1) } }),
    ).toThrow(/counts/);
    expect(() => readTiers([tiers[0], tiers[0]])).toThrow();
    expect(() => readTiers([{ ...tiers[0], count: -1 }])).toThrow();
  });
  it('converts only selected markers, collapsing repeated labels', () => {
    const result = convertMarkers(
      ['A', 'm', 'B', 'n', 'C'],
      new Map([
        ['m', '9'],
        ['n', '9'],
      ]),
      '10',
    );
    expect(result.rankedIds).toEqual(['A', 'B', 'C']);
    expect(result.tiers.map((t) => t.count)).toEqual([1, 2]);
  });
  it('keeps existing memberships after hiding and adding at the boundary', () => {
    const hidden = carryTiers(state, { ...state, hidden: ['id1'] });
    expect(hidden.tiers?.map((t) => t.count)).toEqual([14, 12]);
    const inserted = carryTiers(state, {
      ...state,
      queue: [[...ids.slice(0, 15), 'new', ...ids.slice(15)]],
    });
    expect(inserted.tiers?.map((t) => t.count)).toEqual([15, 13]);
  });
  it('keeps candidates separate and labels intact in sharing and text exports', () => {
    const unplaced = [{ id: 'extra', label: 'Extra' }];
    expect(
      decodeShareLink(encodeShareLink(items, 'test', 'ranking', unplaced, tiers))?.tiers,
    ).toEqual(tiers);
    expect(
      decodeShareLink(encodeShareLink(items, 'test', 'template', [], tiers))?.tiers,
    ).toBeUndefined();
    expect(buildText(items, [], tiers)).toContain('9.5\nItem 15');
    expect(buildMarkdown(items, [], tiers)).toContain('## 9.5\n16. Item 15');
    const parsed = parseCsvRows(buildCsv(items, unplaced, tiers), 'test', false);
    const imported = dedupRows(parsed.rows).items;
    expect(imported[15]?.csvTier).toBe('9.5');
    expect(imported[27]?.csvCandidate).toBe(true);
    expect(parsed.extraColumns).toEqual([]);
  });
});

describe('tier bands', () => {
  const column = (id: string, t: typeof tiers) => ({
    id,
    items: bumpItemsFromSortResults(items, [], t, 'slot'),
  });
  const columns = [column('before', tiers), column('after', moved), column('back', tiers)];
  it('breaks dividers at rank-only orders without assigning their items a tier', () => {
    const plain = { id: 'plain', items: bumpItemsFromSortResults(items) };
    const mixed = [columns[0]!, plain, columns[1]!, columns[2]!];
    const rows = bumpChartRows(mixed);
    expect(rows.tierSpans).toEqual([{ first: 0, last: 0 }, { first: 2, last: 3 }]);
    expect(rows.ranks?.[1]).toEqual(items.map((_, i) => i + 1));
    expect(bumpChartRows([plain]).tierHeaders).toBeUndefined();
    expect(tierChanges(mixed, buildBumpTimeline(mixed)).indexes).toEqual([[14], [14], [14], [14]]);
    const pair = mixed.slice(0, 2);
    expect(tierChanges(pair, buildBumpTimeline(pair)).timeline.lineages).toHaveLength(0);
  });
  it('pads bands, retains the raw rank and matches before filtering', () => {
    const rows = bumpChartRows(columns);
    expect(rows.tierHeaders?.get(16)).toBe('9.5');
    expect(rows.rowByColumn[0]?.[14]).toBe(15);
    expect(rows.rowByColumn[1]?.[14]).toBe(17);
    const filtered = tierChanges(columns, buildBumpTimeline(columns));
    expect(filtered.indexes).toEqual([[14], [14], [14]]);
    expect(filtered.timeline.lineages[0]?.itemIndexes).toEqual([0, 0, 0]);
    expect(bumpConnectionMovement(filtered.timeline.segments[0]!, rows)).toBe(0);
  });
  it('compares names rather than internal ids in both history and charts', () => {
    const recreated = tiers.map((t) => ({ ...t, id: 'new-' + t.id }));
    const before = snapshotSortVersion(blob, '2026-01-01T00:00:00Z')!;
    expect(appendVersionIfChanged([before], {
      ...blob, progress: { ...progress, tiers: recreated },
    }, new Date())).toEqual([before]);
    const same = [columns[0]!, column('recreated', recreated)];
    expect(tierBands(same)?.headers.size).toBe(2);
    expect(tierChanges(same, buildBumpTimeline(same)).timeline.lineages).toHaveLength(0);
    const renamed = tiers.map((t) => ({ ...t, label: 'new' + t.label }));
    expect(sortVersionDiffCounts(before, { ...before, tiers: renamed })).toEqual([
      { kind: 'tier', count: 27 },
    ]);
  });
  it('ignores missing scores, but includes changes across gaps', () => {
    const gap = { id: 'gap', items: [] };
    const renamed = column(
      'rename',
      tiers.map((t) => ({ ...t, label: 'new' + t.label })),
    );
    const same = [columns[0]!, gap, renamed];
    expect(tierChanges(same, buildBumpTimeline(same)).timeline.lineages).toHaveLength(27);
    const changed = [columns[0]!, gap, columns[1]!];
    expect(tierChanges(changed, buildBumpTimeline(changed)).indexes).toEqual([[14], [], [14]]);
  });
  it('uses ranks only for conflicting orders and keeps the tier filter independent', () => {
    const input = [columns[0]!, { id: 'gap', items: [] }, column('conflict', [...tiers].reverse())];
    expect(tierOrder(input).conflict).toEqual([
      { column: 2, above: '9.5', below: '10' },
      { column: 0, above: '10', below: '9.5' },
    ]);
    const rows = bumpChartRows(input);
    expect(rows.tierHeaders).toBeUndefined();
    expect(rows.rowByColumn[2]?.[14]).toBe(14);
    expect(tierChanges(input, buildBumpTimeline(input)).timeline.lineages).toHaveLength(24);
  });
  it('traces indirect conflicts to the versions that supplied each constraint', () => {
    const input = [['A', 'B'], ['B', 'C'], ['C', 'A']].map((labels, i) =>
      column(String(i), labels.map((label, j) => ({ label, id: label, count: j ? 26 : 1 }))));
    expect(tierOrder(input).conflict?.map((edge) => edge.column)).toEqual([2, 0, 1]);
  });
});
