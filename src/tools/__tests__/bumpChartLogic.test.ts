import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '../../lib/types';
import {
  _clearAnilistDisplayPreferencesForTesting,
  saveAnilistDisplayPreferences,
} from '../../lib/importers/anilist/displayPreferences';
import {
  BUMP_CHART_COLORS,
  buildBumpConnections,
  buildBumpTimeline,
  isUnplacedOccurrence,
  isWithinCandidateGroup,
  candidateStackColors,
  bumpConnectionMovement,
  bumpRowCenterOffsets,
  bumpItemsFromSortResults,
  bumpItemsFromRows,
  dedupeBumpChartItems,
  displayBumpChartItems,
  hasCustomAnilistLabels,
  hydrateBumpChartItems,
  inheritBumpTimelineCustomImages,
  isFlatRunInterior,
  isFlatTimelineSegment,
  mergeFlatTimelineSegments,
  bumpChartRows,
  rankedThenUnplaced,
  type BumpChartItem,
} from '../panels/bumpChartLogic';
import { productionReads } from '../../lib/importers/anilist/readQueries';

function entry(
  label: string,
  logicalId?: string,
  id = logicalId ?? label.toLowerCase(),
): BumpChartItem {
  return { item: { id, label }, logicalId };
}

function sourcedEntry(
  label: string,
  externalId: number,
  logicalId = label.toLowerCase(),
): BumpChartItem {
  return {
    item: {
      id: `anilist-${externalId}`,
      label,
      source: { kind: 'anilist', externalId },
    },
    logicalId,
  };
}

beforeEach(() => {
  _clearAnilistDisplayPreferencesForTesting();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('buildBumpConnections', () => {
  it('does not match a shared logical id with conflicting source identities', () => {
    const connections = buildBumpConnections(
      [sourcedEntry('Same', 1, 'shared')],
      [sourcedEntry('Same', 2, 'shared')],
    );

    expect(connections.map(({ kind }) => kind).sort()).toEqual([
      'added',
      'removed',
    ]);
  });

  it('matches saved logical ids in either direction with plain exact-name rows', () => {
    expect(
      buildBumpConnections([entry('Item', 'item')], [entry('Item')]),
    ).toMatchObject([{ kind: 'matched', leftIndex: 0, rightIndex: 0 }]);
    expect(
      buildBumpConnections([entry('Item')], [entry('Item', 'item')]),
    ).toMatchObject([{ kind: 'matched', leftIndex: 0, rightIndex: 0 }]);
  });

  it('matches plain rows by exact name and source rows by logical id', () => {
    expect(
      buildBumpConnections([entry('Item')], [entry('Item')]),
    ).toMatchObject([{ kind: 'matched', leftIndex: 0, rightIndex: 0 }]);
    expect(
      buildBumpConnections(
        [entry('Old label', 'anilist:1')],
        [entry('New label', 'anilist:1')],
      ),
    ).toMatchObject([{ kind: 'matched', leftIndex: 0, rightIndex: 0 }]);
  });

  it('matches the same AniList source when user-defined logical ids differ', () => {
    expect(
      buildBumpConnections(
        [sourcedEntry('Old title', 154587, 'user-id-before')],
        [sourcedEntry('New title', 154587, 'user-id-after')],
        { bestMatchByTitle: false },
      ),
    ).toMatchObject([
      {
        kind: 'matched',
        matchBasis: 'source-id',
        leftIndex: 0,
        rightIndex: 0,
      },
    ]);
  });

  it('does not name-match two different logical entities', () => {
    expect(
      buildBumpConnections(
        [entry('Same name', 'anilist-character:1')],
        [entry('Same name', 'anilist-character:2')],
      ).map((connection) => connection.kind),
    ).toEqual(['removed', 'added']);
  });

  it('infers an exact-title match between archived auto ids and AniList ids', () => {
    const connections = buildBumpConnections(
      [entry('Frieren', 'frieren')],
      [
        {
          item: {
            id: 'anilist:154587',
            label: 'Frieren',
            source: { kind: 'anilist', externalId: 154587 },
          },
          logicalId: 'anilist:154587',
        },
      ],
    );

    expect(connections).toMatchObject([
      {
        kind: 'matched',
        matchBasis: 'label',
        leftIndex: 0,
        rightIndex: 0,
      },
    ]);
  });

  it('disables every title fallback when best matching is off', () => {
    expect(
      buildBumpConnections(
        [entry('Same title', 'archived-id')],
        [entry('Same title', 'current-id')],
        { bestMatchByTitle: false },
      ).map((connection) => connection.kind),
    ).toEqual(['removed', 'added']);
  });

  it('leaves ambiguous exact-title candidates disconnected', () => {
    expect(
      buildBumpConnections(
        [entry('Shared title', 'left-a'), entry('Shared title', 'left-b')],
        [entry('Shared title', 'right-a')],
      ).map((connection) => connection.kind),
    ).toEqual(['removed', 'removed', 'added']);
  });

  it('uses AniList title variants only after exact displayed labels', () => {
    const archived = entry('Sousou no Frieren', 'archived-id');
    const current: BumpChartItem = {
      item: {
        id: 'anilist:154587',
        label: 'Frieren: Beyond Journey’s End',
        source: { kind: 'anilist', externalId: 154587 },
        searchTokens: [
          'Frieren: Beyond Journey’s End',
          'Sousou no Frieren',
          '葬送のフリーレン',
        ],
      },
      logicalId: 'anilist:154587',
    };

    expect(buildBumpConnections([archived], [current])).toMatchObject([
      {
        kind: 'matched',
        matchBasis: 'alternate-title',
        leftIndex: 0,
        rightIndex: 0,
      },
    ]);
  });

  it('normalizes whitespace, punctuation, and case for inferred label matches', () => {
    const archived = entry('  CURRENT—title  ', 'archived-id');
    const current = sourcedEntry('Current Title', 440, 'anilist:440');

    expect(buildBumpConnections([archived], [current])).toMatchObject([
      {
        kind: 'matched',
        matchBasis: 'label',
        leftIndex: 0,
        rightIndex: 0,
      },
    ]);
  });

  it('normalizes Japanese romanization when matching source search titles', () => {
    const archived = entry('  SHOUJO   Kakumei: Utena  ', 'archived-id');
    const current = sourcedEntry(
      'Shōjo Kakumei Utena',
      440,
      'anilist:440',
    );
    current.item.searchTokens = ['Shōjo Kakumei Utena'];

    expect(buildBumpConnections([archived], [current])).toMatchObject([
      {
        kind: 'matched',
        matchBasis: 'alternate-title',
        leftIndex: 0,
        rightIndex: 0,
      },
    ]);
  });

  it('matches a former primary title retained as a refreshed synonym', () => {
    const archived = entry('Former  Primary—Title', 'archived-id');
    const current: BumpChartItem = {
      item: {
        id: 'anilist:1',
        label: 'Current Title',
        source: { kind: 'anilist', externalId: 1 },
        searchTokens: ['Current Title', 'Former Primary Title'],
      },
      logicalId: 'anilist:1',
    };

    expect(buildBumpConnections([archived], [current])).toMatchObject([
      {
        kind: 'matched',
        matchBasis: 'alternate-title',
        leftIndex: 0,
        rightIndex: 0,
      },
    ]);
  });

  it('does not infer alternate-title matches across conflicting AniList ids', () => {
    const left: BumpChartItem = {
      item: {
        id: 'anilist:1',
        label: 'Shared alternate title',
        source: { kind: 'anilist', externalId: 1 },
      },
      logicalId: 'anilist:1',
    };
    const right: BumpChartItem = {
      item: {
        id: 'anilist:2',
        label: 'Different display title',
        source: { kind: 'anilist', externalId: 2 },
        searchTokens: ['Shared alternate title'],
      },
      logicalId: 'anilist:2',
    };

    expect(
      buildBumpConnections([left], [right]).map(
        (connection) => connection.kind,
      ),
    ).toEqual(['removed', 'added']);
  });

  it('shows removed and added items when side lengths differ', () => {
    const connections = buildBumpConnections(
      [entry('A'), entry('B'), entry('Dropped')],
      [entry('B'), entry('A'), entry('New'), entry('Also new')],
    );
    expect(connections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'matched', leftIndex: 0, rightIndex: 1 }),
        expect.objectContaining({ kind: 'matched', leftIndex: 1, rightIndex: 0 }),
        expect.objectContaining({ kind: 'removed', leftIndex: 2, rightIndex: null }),
        expect.objectContaining({ kind: 'added', leftIndex: null, rightIndex: 2 }),
        expect.objectContaining({ kind: 'added', leftIndex: null, rightIndex: 3 }),
      ]),
    );
  });

  it('reports positive movement for higher ranks and negative movement for lower ranks', () => {
    const connections = buildBumpConnections(
      [entry('A'), entry('B'), entry('C'), entry('Removed')],
      [entry('B'), entry('A'), entry('C'), entry('Added')],
    );

    expect(
      connections.map((connection) => [
        connection.kind,
        bumpConnectionMovement(connection),
      ]),
    ).toEqual([
      ['matched', -1],
      ['matched', 1],
      ['matched', 0],
      ['removed', null],
      ['added', null],
    ]);
  });

  it('uses different colors for connections adjacent on either side', () => {
    const connections = buildBumpConnections(
      [entry('1'), entry('2'), entry('3')],
      [entry('1'), entry('4'), entry('2')],
    );
    const movedTwo = connections.find(
      (connection) =>
        connection.leftIndex === 1 && connection.rightIndex === 2,
    );
    const addedFour = connections.find(
      (connection) =>
        connection.leftIndex === null && connection.rightIndex === 1,
    );
    expect(movedTwo?.colorIndex).not.toBe(addedFour?.colorIndex);

    for (const connection of connections) {
      for (const other of connections) {
        if (connection.key === other.key) continue;
        const adjacentLeft =
          connection.leftIndex != null &&
          other.leftIndex != null &&
          Math.abs(connection.leftIndex - other.leftIndex) === 1;
        const adjacentRight =
          connection.rightIndex != null &&
          other.rightIndex != null &&
          Math.abs(connection.rightIndex - other.rightIndex) === 1;
        if (adjacentLeft || adjacentRight) {
          expect(connection.colorIndex).not.toBe(other.colorIndex);
        }
      }
    }
  });

  it('provides twenty colors and distributes stable rows across the palette', () => {
    expect(BUMP_CHART_COLORS).toHaveLength(20);
    const ranked = Array.from({ length: 20 }, (_, index) =>
      entry(`Item ${index}`),
    );
    const colors = new Set(
      buildBumpConnections(ranked, ranked).map(
        (connection) => connection.colorIndex,
      ),
    );
    expect(colors.size).toBe(20);
  });
});

describe('buildBumpTimeline', () => {
  it('keeps one lineage and color across three or more columns', () => {
    const timeline = buildBumpTimeline([
      { id: 'oldest', items: [entry('A', 'anilist:1'), entry('B')] },
      { id: 'previous', items: [entry('B'), entry('A', 'anilist:1')] },
      { id: 'current', items: [entry('A', 'anilist:1'), entry('B')] },
    ]);
    const lineage = timeline.lineages.find(
      ({ key }) => key === 'logical:anilist:1',
    );

    expect(lineage).toMatchObject({
      itemIndexes: [0, 1, 0],
      gaps: [],
    });
    expect(
      timeline.segments
        .filter(({ lineageKey }) => lineageKey === lineage?.key)
        .map(({ colorIndex }) => colorIndex),
    ).toEqual([lineage?.colorIndex, lineage?.colorIndex]);
  });

  it('keeps repeated logical identities in each column as separate lineages', () => {
    const duplicateEntries = [
      entry('First occurrence', 'anilist:4447', 'first-occurrence'),
      entry('Second occurrence', 'anilist:4447', 'second-occurrence'),
    ];
    const timeline = buildBumpTimeline([
      { id: 'one', items: duplicateEntries },
      { id: 'two', items: duplicateEntries },
      { id: 'three', items: duplicateEntries },
      { id: 'four', items: duplicateEntries },
    ]);
    const segmentKeys = timeline.segments.map(({ key }) => key);

    expect(timeline.lineages).toHaveLength(2);
    expect(
      timeline.lineages.map(({ itemIndexes }) => itemIndexes),
    ).toEqual([
      [0, 0, 0, 0],
      [1, 1, 1, 1],
    ]);
    expect(timeline.lineageByOccurrence.size).toBe(8);
    expect(new Set(segmentKeys).size).toBe(segmentKeys.length);
  });

  it('does not lose a label when a logical identity occurs twice in one column', () => {
    const timeline = buildBumpTimeline([
      {
        id: 'one',
        items: [entry('Only before', 'anilist:4447', 'before')],
      },
      {
        id: 'two',
        items: [
          entry('Upper duplicate', 'anilist:4447', 'upper'),
          entry('Lower duplicate', 'anilist:4447', 'lower'),
        ],
      },
      {
        id: 'three',
        items: [entry('Only after', 'anilist:4447', 'after')],
      },
    ]);

    const upperLineage = timeline.lineageByOccurrence.get('1:0');
    const lowerLineage = timeline.lineageByOccurrence.get('1:1');
    expect(upperLineage?.key).not.toBe(lowerLineage?.key);
    expect(upperLineage?.itemIndexes).toEqual([0, 0, 0]);
    expect(lowerLineage?.itemIndexes).toEqual([null, 1, null]);
    expect(timeline.lineageByOccurrence.size).toBe(4);
  });

  it('records an entry, exit, and reappearance gap for one lineage', () => {
    const timeline = buildBumpTimeline([
      { id: 'one', items: [entry('A', 'anilist:1')] },
      { id: 'two', items: [] },
      { id: 'three', items: [entry('A renamed', 'anilist:1')] },
    ]);
    const lineage = timeline.lineages.find(
      ({ key }) => key === 'logical:anilist:1',
    );

    expect(lineage?.itemIndexes).toEqual([0, null, 0]);
    expect(lineage?.gaps).toEqual([
      {
        fromColumnIndex: 0,
        toColumnIndex: 2,
        fromItemIndex: 0,
        toItemIndex: 0,
      },
    ]);
    expect(
      timeline.segments.map(({ kind, pairIndex, lineageKey }) => ({
        kind,
        pairIndex,
        lineageKey,
      })),
    ).toEqual([
      { kind: 'removed', pairIndex: 0, lineageKey: lineage?.key },
      { kind: 'added', pairIndex: 1, lineageKey: lineage?.key },
    ]);
  });

  it('keeps one lineage across a gap when only the AniList source id is stable', () => {
    const timeline = buildBumpTimeline(
      [
        {
          id: 'one',
          items: [sourcedEntry('Old title', 1, 'custom-before')],
        },
        { id: 'two', items: [] },
        {
          id: 'three',
          items: [sourcedEntry('New title', 1, 'custom-after')],
        },
      ],
      { bestMatchByTitle: false },
    );

    expect(timeline.lineages).toHaveLength(1);
    expect(timeline.lineages[0]?.itemIndexes).toEqual([0, null, 0]);
  });

  it('never merges conflicting source identities with the same title', () => {
    const timeline = buildBumpTimeline([
      { id: 'one', items: [entry('Same', 'anilist:1')] },
      { id: 'two', items: [] },
      { id: 'three', items: [entry('Same', 'anilist:2')] },
    ]);

    expect(timeline.lineages).toHaveLength(2);
    expect(timeline.lineages.map(({ key }) => key).sort()).toEqual([
      'logical:anilist:1',
      'logical:anilist:2',
    ]);
  });

  it('does not transitively merge conflicting sources through a manual item', () => {
    const timeline = buildBumpTimeline([
      { id: 'one', items: [sourcedEntry('Same', 1, 'shared')] },
      { id: 'two', items: [entry('Same', 'shared')] },
      { id: 'three', items: [sourcedEntry('Same', 2, 'shared')] },
    ]);

    expect(timeline.lineages).toHaveLength(2);
    expect(
      timeline.segments
        .filter(({ pairIndex }) => pairIndex === 1)
        .map(({ kind }) => kind)
        .sort(),
    ).toEqual(['added', 'removed']);
  });

  it('bridges a unique alternate title across missing columns', () => {
    const archived = entry('Sousou no Frieren');
    const current: BumpChartItem = {
      item: {
        id: 'anilist:154587',
        label: 'Frieren: Beyond Journey’s End',
        source: { kind: 'anilist', externalId: 154587 },
        searchTokens: ['Sousou no Frieren'],
      },
      logicalId: 'anilist:154587',
    };
    const timeline = buildBumpTimeline([
      { id: 'one', items: [archived] },
      { id: 'two', items: [] },
      { id: 'three', items: [current] },
    ]);

    expect(timeline.lineages).toHaveLength(1);
    expect(timeline.lineages[0]?.itemIndexes).toEqual([0, null, 0]);
  });

  it('assigns different colors to lineages adjacent in any column', () => {
    const timeline = buildBumpTimeline([
      { id: 'one', items: [entry('A', 'a'), entry('B', 'b')] },
      { id: 'two', items: [entry('B', 'b'), entry('A', 'a')] },
      {
        id: 'three',
        items: [entry('A', 'a'), entry('C', 'c'), entry('B', 'b')],
      },
    ]);
    const colors = new Map(
      timeline.lineages.map(({ key, colorIndex }) => [key, colorIndex]),
    );

    expect(colors.get('logical:a')).not.toBe(colors.get('logical:b'));
    expect(colors.get('logical:a')).not.toBe(colors.get('logical:c'));
    expect(colors.get('logical:b')).not.toBe(colors.get('logical:c'));
  });
});

describe('bump chart imports', () => {
  it('flattens staged groups in order and keeps the first duplicate', () => {
    expect(
      dedupeBumpChartItems([
        [entry('A'), entry('B')],
        [entry('B'), entry('C')],
      ]).map((item) => item.item.label),
    ).toEqual(['A', 'B', 'C']);
  });

  it('reuses CSV deduplication and AniList URL source matching', () => {
    const items = bumpItemsFromRows([
      {
        label: 'Show',
        url: 'https://anilist.co/anime/123',
        sourceName: 'before',
        sourceRow: 1,
      },
      {
        label: 'Show duplicate',
        url: 'https://anilist.co/anime/123',
        sourceName: 'before',
        sourceRow: 2,
      },
      {
        label: 'Other',
        sourceName: 'before',
        sourceRow: 3,
      },
      {
        label: 'Other',
        sourceName: 'before',
        sourceRow: 4,
      },
    ]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      logicalId: 'anilist:123',
      item: {
        id: 'anilist:123',
        source: { kind: 'anilist', externalId: 123 },
      },
    });
  });

  it('defaults custom hydrated labels to AniList names unless preservation is enabled', () => {
    saveAnilistDisplayPreferences({ mediaTitleMode: 'english' });
    const item: Item = {
      id: 'anilist:1',
      label: 'My custom title',
      source: { kind: 'anilist', externalId: 1 },
      anilistLabelMode: 'custom',
      anilistLabelIncludesFormat: false,
      anilistLabelSource: {
        kind: 'media',
        titleFields: {
          id: 1,
          title_english: 'English title',
          title_romaji: 'Romaji title',
          title_native: 'Native title',
        },
        format: 'TV',
      },
    };
    const imported = [{ item, logicalId: item.id }];

    expect(hasCustomAnilistLabels(imported)).toBe(true);
    expect(displayBumpChartItems(imported, false)[0]!.item.label).toBe(
      'English title',
    );
    expect(displayBumpChartItems(imported, true)[0]!.item.label).toBe(
      'My custom title',
    );
    expect(
      buildBumpConnections(imported, [entry('My custom title', 'archived-id')]),
    ).toMatchObject([
      {
        kind: 'matched',
        matchBasis: 'label',
        leftIndex: 0,
        rightIndex: 0,
      },
    ]);
    expect(
      displayBumpChartItems(
        [{ item: { ...item, anilistLabelIncludesFormat: true }, logicalId: item.id }],
        false,
      )[0]!.item.label,
    ).toBe('English title (TV)');
  });

  it('hydrates legacy character slots and treats known native names as automatic', async () => {
    saveAnilistDisplayPreferences({ characterNameMode: 'full' });
    vi.spyOn(productionReads, 'getMediaByIds').mockResolvedValue([]);
    vi.spyOn(productionReads, 'getCharactersByIds').mockResolvedValue([
      {
        id: 127118,
        name_full: 'Sakura Yamauchi',
        name_native: '山内桜良',
        name_alternatives_json: null,
        name_alternatives_spoiler_json: null,
        image: null,
        gender: null,
        favourites: null,
      },
    ]);
    vi.spyOn(productionReads, 'getStaffByIds').mockResolvedValue([]);
    const imported = bumpItemsFromSortResults([
      {
        id: 'anilist-character:127118',
        label: '山内桜良',
        source: { kind: 'anilist-character', externalId: 127118 },
      },
    ]);

    const hydrated = await hydrateBumpChartItems(imported);

    expect(hydrated[0]!.item.label).toBe('Sakura Yamauchi');
    expect(hydrated[0]!.item.anilistLabelMode).toBeUndefined();
    expect(hydrated[0]!.item.anilistLabelSource).toMatchObject({
      kind: 'character',
      nameFields: { name_full: 'Sakura Yamauchi', name_native: '山内桜良' },
    });
    expect(hasCustomAnilistLabels(hydrated)).toBe(false);

    saveAnilistDisplayPreferences({ characterNameMode: 'native' });
    expect(displayBumpChartItems(hydrated, true)[0]!.item.label).toBe('山内桜良');
  });

  it('refreshes metadata for already-hydrated source items without changing logical identity', async () => {
    saveAnilistDisplayPreferences({ mediaTitleMode: 'english' });
    vi.spyOn(productionReads, 'getMediaByIds').mockResolvedValue([
      {
        id: 123,
        type: 'ANIME',
        title_english: 'Updated English',
        title_romaji: 'Updated Romaji',
        title_native: '更新',
        cover_image: null,
        format: 'TV',
        status: null,
        episodes: null,
        chapters: null,
        start_year: null,
        start_month: null,
        start_day: null,
        end_year: null,
        end_month: null,
        end_day: null,
        season: null,
        season_year: null,
        mean_score: null,
        favourites: null,
        country_of_origin: null,
        genres_json: null,
        synonyms_json: JSON.stringify(['Archived English']),
        fetched_at: 2,
        updated_at: 2,
      },
    ]);
    const imported = bumpItemsFromSortResults([
      {
        id: 'anilist:123',
        label: 'Archived English',
        source: { kind: 'anilist', externalId: 123 },
        searchTokens: ['Archived English'],
        anilistLabelSource: {
          kind: 'media',
          titleFields: {
            id: 123,
            title_english: 'Archived English',
            title_romaji: 'Archived Romaji',
            title_native: '旧題',
          },
          format: 'TV',
        },
      },
    ]);

    const hydrated = await hydrateBumpChartItems(imported);

    expect(hydrated[0]).toMatchObject({
      logicalId: 'anilist:123',
      item: {
        id: 'anilist:123',
        label: 'Updated English',
        searchTokens: [
          'Updated Romaji',
          'Updated English',
          '更新',
          'Archived English',
        ],
      },
    });
  });

  it('identifies unmatched legacy character labels as custom after hydration', async () => {
    vi.spyOn(productionReads, 'getMediaByIds').mockResolvedValue([]);
    vi.spyOn(productionReads, 'getCharactersByIds').mockResolvedValue([
      {
        id: 1,
        name_full: 'Full Name',
        name_native: '原名',
        name_alternatives_json: null,
        name_alternatives_spoiler_json: null,
        image: null,
        gender: null,
        favourites: null,
      },
    ]);
    vi.spyOn(productionReads, 'getStaffByIds').mockResolvedValue([]);
    const imported = bumpItemsFromSortResults([
      {
        id: 'anilist-character:1',
        label: 'My custom name',
        source: { kind: 'anilist-character', externalId: 1 },
      },
    ]);

    const hydrated = await hydrateBumpChartItems(imported);

    expect(hydrated[0]!.item.label).toBe('My custom name');
    expect(hydrated[0]!.item.anilistLabelMode).toBe('custom');
    expect(hasCustomAnilistLabels(hydrated)).toBe(true);
    expect(displayBumpChartItems(hydrated, false)[0]!.item.label).toBe(
      'Full Name',
    );
  });

  it('hydrates legacy staff slots with person name preferences', async () => {
    saveAnilistDisplayPreferences({ personNameMode: 'full' });
    vi.spyOn(productionReads, 'getMediaByIds').mockResolvedValue([]);
    vi.spyOn(productionReads, 'getCharactersByIds').mockResolvedValue([]);
    vi.spyOn(productionReads, 'getStaffByIds').mockResolvedValue([
      {
        id: 2,
        name_full: 'Kana Hanazawa',
        name_native: '花澤香菜',
        image: null,
        gender: null,
        language_v2: 'Japanese',
        favourites: null,
      },
    ]);
    const imported = bumpItemsFromSortResults([
      {
        id: 'anilist-staff:2',
        label: '花澤香菜',
        source: { kind: 'anilist-staff', externalId: 2 },
      },
    ]);

    const hydrated = await hydrateBumpChartItems(imported);

    expect(hydrated[0]!.item.label).toBe('Kana Hanazawa');
    expect(hydrated[0]!.item.anilistLabelSource?.kind).toBe('person');
    expect(hydrated[0]!.item.anilistLabelMode).toBeUndefined();
  });

  it('hydrates source-less studio ids and distinguishes canonical from custom labels', async () => {
    vi.spyOn(productionReads, 'getStudiosByIds').mockResolvedValue([
      { id: 10, name: 'Madhouse' },
      { id: 11, name: 'Sunrise' },
    ]);
    const imported = bumpItemsFromSortResults([
      { id: 'anilist-studios:10', label: 'Madhouse' },
      { id: 'anilist-studios:11', label: 'My favourite studio' },
    ]);

    const hydrated = await hydrateBumpChartItems(imported);

    expect(hydrated[0]).toMatchObject({
      logicalId: 'anilist-studios:10',
      item: {
        label: 'Madhouse',
        anilistLabelSource: { kind: 'studio', label: 'Madhouse' },
      },
    });
    expect(hydrated[0]!.item.anilistLabelMode).toBeUndefined();
    expect(hydrated[1]!.item.anilistLabelMode).toBe('custom');
    expect(hasCustomAnilistLabels(hydrated)).toBe(true);
    expect(displayBumpChartItems(hydrated, false)[1]!.item.label).toBe('Sunrise');
  });
});

describe('inheritBumpTimelineCustomImages', () => {
  it('fills a matched lineage from its first custom image without replacing other custom images', () => {
    const automaticImage = 'https://s4.anilist.co/file/anilistcdn/automatic.jpg';
    const customImage = 'https://images.example.com/custom.jpg';
    const otherCustomImage = 'https://images.example.com/other-custom.jpg';
    const columns: BumpChartItem[][] = [
      [
        {
          ...entry('A', 'anilist-character:1'),
          item: {
            id: 'a-old',
            label: 'A',
            imageUrl: automaticImage,
            anilistImageSource: automaticImage,
          },
        },
        {
          ...entry('B', 'anilist-character:2'),
          item: {
            id: 'b-old',
            label: 'B',
            imageUrl: automaticImage,
            anilistImageSource: automaticImage,
          },
        },
      ],
      [
        {
          ...entry('A', 'anilist-character:1'),
          item: {
            id: 'a-middle',
            label: 'A',
            imageUrl: customImage,
            anilistImageSource: automaticImage,
          },
        },
        {
          ...entry('B', 'anilist-character:2'),
          item: {
            id: 'b-middle',
            label: 'B',
            imageUrl: automaticImage,
            anilistImageSource: automaticImage,
          },
        },
      ],
      [
        {
          ...entry('A', 'anilist-character:1'),
          item: {
            id: 'a-current',
            label: 'A',
            imageUrl: otherCustomImage,
            anilistImageSource: automaticImage,
          },
        },
        {
          ...entry('B', 'anilist-character:2'),
          item: {
            id: 'b-current',
            label: 'B',
          },
        },
      ],
    ];
    const timeline = buildBumpTimeline(
      columns.map((items, index) => ({ id: `${index}`, items })),
    );

    const displayed = inheritBumpTimelineCustomImages(columns, timeline);

    expect(displayed.map((items) => items[0]!.item.imageUrl)).toEqual([
      customImage,
      customImage,
      otherCustomImage,
    ]);
    expect(displayed.map((items) => items[1]!.item.imageUrl)).toEqual([
      automaticImage,
      automaticImage,
      undefined,
    ]);
  });
});

describe('bump chart row geometry', () => {
  it('centers nodes in each measured row instead of assuming fixed heights', () => {
    expect(
      bumpRowCenterOffsets(100, [
        { top: 100, height: 64 },
        { top: 164, height: 104 },
        { top: 268, height: 64 },
      ]),
    ).toEqual([32, 116, 200]);
  });
});

describe('flat timeline runs', () => {
  // A holds #1 for three columns then drops; B rises; C holds #3 throughout.
  const timeline = buildBumpTimeline([
    { id: 'one', items: [entry('A', 'id:A'), entry('B', 'id:B'), entry('C', 'id:C')] },
    { id: 'two', items: [entry('A', 'id:A'), entry('B', 'id:B'), entry('C', 'id:C')] },
    { id: 'three', items: [entry('A', 'id:A'), entry('B', 'id:B'), entry('C', 'id:C')] },
    { id: 'four', items: [entry('B', 'id:B'), entry('A', 'id:A'), entry('C', 'id:C')] },
    { id: 'five', items: [entry('B', 'id:B'), entry('A', 'id:A'), entry('C', 'id:C')] },
  ]);
  const lineageKey = (label: string) =>
    timeline.lineageByOccurrence.get(
      `0:${['A', 'B', 'C'].indexOf(label)}`,
    )!.key;

  it('merges consecutive unchanged segments of a lineage into one span', () => {
    const merged = mergeFlatTimelineSegments(timeline.segments);
    const spans = (label: string) =>
      merged
        .filter((segment) => segment.lineageKey === lineageKey(label))
        .map(({ pairIndex, endPairIndex }) => [pairIndex, endPairIndex]);

    expect(spans('A')).toEqual([
      [0, 1],
      [2, undefined],
      [3, 3],
    ]);
    expect(spans('C')).toEqual([[0, 3]]);
    expect(merged).toHaveLength(timeline.segments.length - 5);
  });

  it('does not mutate the input segments', () => {
    mergeFlatTimelineSegments(timeline.segments);

    expect(
      timeline.segments.every(({ endPairIndex }) => endPairIndex == null),
    ).toBe(true);
  });

  it('keeps title-inferred matches as separate segments', () => {
    const inferred = timeline.segments.map((segment) => ({
      ...segment,
      matchBasis: 'label' as const,
    }));

    expect(mergeFlatTimelineSegments(inferred)).toHaveLength(inferred.length);
  });

  it('marks only occurrences with the same rank on both sides as run interiors', () => {
    expect([0, 1, 2, 3, 4].map((column) => isFlatRunInterior(timeline, column, 0))).toEqual([
      false,
      true,
      false,
      false,
      false,
    ]);
    expect([0, 1, 2, 3, 4].map((column) => isFlatRunInterior(timeline, column, 2))).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
  });
});

describe('candidates band', () => {
  const candidate = (label: string): BumpChartItem => ({ ...entry(label, label), unplaced: true });
  const columns = [
    { id: 'old', items: [entry('A', 'A'), entry('B', 'B'), entry('C', 'C'), candidate('D')] },
    { id: 'new', items: [entry('A', 'A'), candidate('B'), candidate('C')] },
  ];

  it('ends every column of candidates on the last row, below one empty row', () => {
    const rows = bumpChartRows(columns, 'rows');
    expect(rows.bandStart).toBe(4);
    expect(rows.grouped).toBe(false);
    expect(rows.rowCount).toBe(6);
    expect(rows.rowByColumn).toEqual([
      [0, 1, 2, 5],
      [0, 4, 5],
    ]);
    expect(rows.itemIndexByRow[0]).toEqual([0, 1, 2, null, null, 3]);
    expect(rows.itemIndexByRow[1]).toEqual([0, null, null, null, 1, 2]);
  });

  it('puts every candidate of a column on one shared last row when grouped', () => {
    const rows = bumpChartRows(columns);
    expect(rows).toMatchObject({ rowCount: 5, bandStart: 4, grouped: true });
    expect(rows.rowByColumn).toEqual([
      [0, 1, 2, 4],
      [0, 4, 4],
    ]);
    expect(rows.itemIndexByRow[1]).toEqual([0, null, null, null, 1]);
    expect(isUnplacedOccurrence(rows, 1, 2)).toBe(true);

    const within = buildBumpTimeline(columns).segments.map((segment) => [
      segment.lineageKey,
      isWithinCandidateGroup(segment, rows),
    ]);
    expect(within).toEqual(
      expect.arrayContaining([
        ['logical:A', false],
        ['logical:B', false],
        ['logical:C', false],
        ['logical:D', true],
      ]),
    );
    expect(
      buildBumpTimeline(columns).segments.some((segment) =>
        isWithinCandidateGroup(segment, bumpChartRows(columns, 'rows')),
      ),
    ).toBe(false);
  });

  it('stacks the colours of candidates that stay between two groups', () => {
    const stay = [
      { id: 'a', items: [entry('A', 'A'), candidate('B'), candidate('C'), candidate('D')] },
      { id: 'b', items: [entry('A', 'A'), candidate('C'), candidate('B')] },
      { id: 'c', items: [entry('A', 'A'), entry('B', 'B'), candidate('E')] },
    ];
    const timeline = buildBumpTimeline(stay);
    const rows = bumpChartRows(stay);
    const colorOf = (label: string) =>
      timeline.lineages.find(({ key }) => key === `logical:${label}`)!.colorIndex;
    expect(candidateStackColors(timeline, rows, 0)).toEqual(
      [...new Set([colorOf('B'), colorOf('C')])],
    );
    expect(candidateStackColors(timeline, rows, 0, 1)).toHaveLength(1);
    expect(candidateStackColors(timeline, rows, 1)).toEqual([]);
    expect(candidateStackColors(timeline, bumpChartRows(stay, 'rows'), 0)).toEqual([]);
  });

  it('adds no band without candidates', () => {
    const rows = bumpChartRows([{ items: [entry('A', 'A'), entry('B', 'B')] }]);
    expect(rows).toMatchObject({ rowCount: 2, bandStart: null });
  });

  it('gives no movement into, out of or within the band', () => {
    const rows = bumpChartRows(columns);
    const timeline = buildBumpTimeline(columns);
    const movementOf = (label: string) =>
      timeline.segments
        .filter((segment) => segment.lineageKey === `logical:${label}`)
        .map((segment) => bumpConnectionMovement(segment, rows));
    expect(movementOf('A')).toEqual([0]);
    expect(movementOf('B')).toEqual([null]);
    expect(movementOf('C')).toEqual([null]);
  });

  it('treats a candidate as flat only when it stays on the same band row', () => {
    const flatColumns = [
      { id: 'a', items: [entry('A', 'A'), candidate('B')] },
      { id: 'b', items: [entry('A', 'A'), entry('C', 'C'), candidate('B')] },
      { id: 'c', items: [entry('A', 'A'), entry('C', 'C'), candidate('B')] },
    ];
    const rows = bumpChartRows(flatColumns);
    const timeline = buildBumpTimeline(flatColumns);
    const b = timeline.segments.filter(({ lineageKey }) => lineageKey === 'logical:B');
    expect(b.map((segment) => isFlatTimelineSegment(segment, rows))).toEqual([true, true]);
    expect(isFlatRunInterior(timeline, 1, 2, rows)).toBe(true);
    const [run] = mergeFlatTimelineSegments(b, rows);
    expect(run).toMatchObject({ pairIndex: 0, endPairIndex: 1, leftIndex: 1, rightIndex: 2 });

    const mixed = [
      { id: 'a', items: [entry('A', 'A'), entry('B', 'B')] },
      { id: 'b', items: [entry('A', 'A'), candidate('B')] },
    ];
    const mixedRows = bumpChartRows(mixed);
    const bSegment = buildBumpTimeline(mixed).segments.find(
      ({ lineageKey }) => lineageKey === 'logical:B',
    )!;
    expect(bSegment.leftIndex).toBe(bSegment.rightIndex);
    expect(isFlatTimelineSegment(bSegment, mixedRows)).toBe(false);
  });

  it('flags candidates from sort results and keeps ranked first', () => {
    const items = bumpItemsFromSortResults(
      [{ id: 'a', label: 'A' }],
      [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
    );
    expect(items.map(({ item, unplaced }) => [item.id, unplaced ?? false])).toEqual([
      ['a', false],
      ['b', true],
    ]);
    expect(
      rankedThenUnplaced([{ id: 1, unplaced: true as const }, { id: 2 }]).map(({ id }) => id),
    ).toEqual([2, 1]);
  });
});
