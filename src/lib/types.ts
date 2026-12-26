export type ItemId = string;

/**
 * Pointer to the upstream source an Item originated from. Absent on items
 * born via manual CSV / paste — those are implicitly `{ kind: 'manual' }`.
 *
 * The slot blob is the ranking authority; `source` is just a lookup key
 * into the per-source SQLite cache (e.g. `anilist.sqlite`) for richer
 * metadata at render time (cast, studios, tags) and for source-specific
 * filter chips on the LIST tab. Removing the cache file does NOT break
 * the slot — items still render via their denormalized `label` /
 * `imageUrl`; only the bonus metadata disappears.
 *
 * `kind` is the discriminator and is forward-extensible: future sources
 * (spotify / steam / igdb / ...) add their own variant + externalId
 * type without touching existing slots. The field is OPTIONAL so old
 * slots persisted before this type existed remain valid; readers
 * default `source === undefined` to `{ kind: 'manual' }` via
 * {@link getItemSourceKind}.
 */
import type { MediaTitleFields } from './importers/anilist/mediaDisplayLabel';
import type { PersonNameFields } from './importers/anilist/personDisplayLabel';
import type { AnilistMediaFormat } from './importers/anilist/types';

/** Enough metadata to re-render an AniList item label when display prefs change. */
export type AnilistItemLabelSource =
  | { kind: 'media'; titleFields: MediaTitleFields; format: AnilistMediaFormat | null }
  | { kind: 'person'; nameFields: PersonNameFields; fallbackLabel?: string }
  | { kind: 'character'; nameFields: PersonNameFields; fallbackLabel?: string }
  | { kind: 'studio'; label: string };

export type ItemSource =
  | { kind: 'manual' }
  | { kind: 'anilist'; externalId: number }
  // Character + staff favourites from AniList are tracked as their own
  // source kinds so the FilterBar can register distinct chip modules
  // for them — character-vs-media filters share no schema (genre /
  // mean_score / studio don't exist for characters), and routing
  // through the same 'anilist' module would force one giant union
  // chip-state instead of two focused ones. externalId is the
  // AniList CHARACTER.id / STAFF.id respectively.
  | { kind: 'anilist-character'; externalId: number }
  | { kind: 'anilist-staff'; externalId: number };

export interface Item {
  /** Staging only, consumed when importing a completed CSV ranking. */
  csvTier?: string;
  csvCandidate?: true;
  id: ItemId;
  label: string;
  url?: string;
  imageUrl?: string;
  /**
   * Last image supplied by AniList. A differing `imageUrl` is a user edit and
   * must not be replaced when cached source metadata refreshes.
   */
  anilistImageSource?: string;
  source?: ItemSource;
  /** All name/title variants for local search — independent of display mode. */
  searchTokens?: readonly string[];
  /** Re-label when AniList display preferences change. */
  anilistLabelSource?: AnilistItemLabelSource;
  /**
   * `automatic` distinguishes newly URL-matched imports from legacy saved
   * items during delayed hydration. `custom` pins an explicit user rename.
   */
  anilistLabelMode?: 'automatic' | 'custom';
  /** Automatic label's format-suffix choice, retained while the label is custom. */
  anilistLabelIncludesFormat?: boolean;
}

/**
 * Discriminator helper: treat missing `source` as manual. Use this at
 * every read site so callers don't have to keep the "absent === manual"
 * convention in their head.
 */
export function getItemSourceKind(item: Item): ItemSource['kind'] {
  return item.source?.kind ?? 'manual';
}

/** Merge-engine in-flight merge frame: two sublists being interleaved into `merged`. */
export interface MergeFrame {
  left: ItemId[];
  right: ItemId[];
  merged: ItemId[];
}

/**
 * Binary-insertion primitive frame. Shared between the insertion engine
 * (in `insertionSort.ts`) and the deferred manual-insert mini-sessions on the
 * merge engine (in `queueMergeSort.ts`). lo/hi are inclusive bounds into
 * the target `sorted[]` array. Persist the actual probe, which may differ
 * from the midpoint when binary search jitter is enabled.
 */
export interface InsertFrame {
  insertingId: ItemId;
  lo: number;
  hi: number;
  probe: number;
}

/**
 * Merge-engine manual-insert frame: wraps an InsertFrame with the queue
 * sublist it targets, so a user-triggered Insert mini-session can splice
 * the inserting item into the right sublist when it resolves.
 *
 * "Manual" distinguishes this from the auto-insert frame (also binary
 * insertion, but triggered automatically by `advance()` when the next
 * queue pair is skewed enough for binary insertion to beat the full
 * merge). Both share the same `binaryInsertion` primitive — the
 * difference is just who triggers them and whether they're cancelable.
 */
export interface ManualInsertFrame {
  insertingId: ItemId;
  targetQueueIndex: number;
  frame: InsertFrame;
}

/**
 * Merge-engine auto-insert frame: a batch of items being binary-inserted
 * into the `target` sublist (which was popped from the queue). When all
 * items have landed, `target` is pushed back to the queue and the merge
 * engine advances to the next pair.
 *
 * `pendingInserts` drains FIFO from the smaller side's visible items in
 * their input order, which is also the rank order — so we can narrow the
 * next insert's lower bound to (lastInsertedPosition + 1) for rank-aware
 * bound tightening.
 */
export interface AutoInsertFrame {
  /** The larger side popped from the queue; grows as items land. */
  target: ItemId[];
  /** FIFO of items still to insert, in original (rank) order. */
  pendingInserts: ItemId[];
  /**
   * Full smaller-sublist order at auto-insert start (visible ids only).
   * Used by LIST to show the whole batch with inserting / queued / done
   * markers instead of a shrinking remainder list.
   */
  sourceSublist: ItemId[];
  /** Currently-in-flight binary-insertion frame, or null between inserts. */
  frame: InsertFrame | null;
  /**
   * Position of the most-recently-landed item in `target`, used to
   * narrow the next insert's `lo` bound (rank-aware: the next item
   * ranks AFTER the previous one in user-expressed order). Null before
   * the first insert lands. With `alternatingBounds`, only best-side
   * landings update it.
   */
  lastInsertedPosition: number | null;
  /**
   * True when `pendingInserts` alternates best/worst remaining endpoints
   * of `sourceSublist`. Absent on legacy saved frames, which drain in
   * rank order with a lower bound only.
   */
  alternatingBounds?: boolean;
  /**
   * Worst-side landed id bounding every remaining insert from above.
   * Tracked by id because best-side landings shift its index.
   */
  upperAnchorId?: ItemId | null;
}

/** Fields shared between MergeProgress and InsertionProgress. */
interface SortProgressBase {
  /** Only on the undo frame for a finish. Never infer ownership from ranking equality. */
  completionUndo?: { addedId?: string; frozenLiveId?: string };
  tiers?: import('./tiers').Tier[];
  /** Ranked population before a temporary insertion or re-sort. */
  tierOrder?: ItemId[];
  /** Temporary engine tokens, in boundary order. Never part of the item catalogue. */
  tierGaps?: ItemId[];
  comparisons: number;
  done: boolean;
  hidden: ItemId[];
  /**
   * Estimated comparison budget for this round, including work already
   * credited when more items are added mid-sort.
   * Adding items to a finished ranking starts a new round without
   * resetting the slot's lifetime `comparisons` counter.
   */
  totalComparisonsEverNeeded: number;
  /** Set while a finished ranking re-sorts one contiguous range in place; see `SectionResort`. */
  section?: SectionResort;
  /**
   * Items kept with the sort but not ranked yet, in the order they were added. Not
   * hidden and not queued for comparisons. Absent when empty; read through
   * `unplacedIdsOf`. (Not the pre-v4 `unplaced` merge field, now `toBeInserted`.)
   */
  unplacedIds?: ItemId[];
}

/**
 * Frozen context around a section re-sort. The engine only sees the range's
 * items; these ids keep their ranks and are spliced back around the result
 * (`before + sorted section + tailPlaceholders + after`) when it finishes.
 * Hidden frozen ids stay in `hidden` and keep their placeholder here.
 */
export interface SectionResort {
  before: ItemId[];
  after: ItemId[];
  /** Ids already hidden inside the range at the start, in their original order. */
  tailPlaceholders: ItemId[];
  /** Finished `queue[0]` and `hidden` at the start, used by Cancel. */
  originalOrder: ItemId[];
  originalHidden: ItemId[];
  /** Finished `toBeInserted` at the start; restored on splice and Cancel. Absent in older saves. */
  originalToBeInserted?: ItemId[];
  priorComparisons: number;
  priorTotalComparisonsEverNeeded: number;
  /** 1-based visible ranks the range covered at the start, for labels. */
  startRank: number;
  endRank: number;
}

/**
 * Merge-engine progress slice. The original SortProgress shape, plus
 * fields for the exile + deferred-Insert + auto-insert mechanics.
 */
export interface MergeProgress extends SortProgressBase {
  engine: 'merge';
  queue: ItemId[][];
  current: MergeFrame | null;
  /**
   * Items that were hidden during an in-flight merge and got swept up
   * at merge-close time. They live here until the user explicitly
   * inserts them (or Forgets them) — see queueMergeSort.manualInsert
   * and queueMergeSort.forgetItem.
   */
  toBeInserted: ItemId[];
  /**
   * FIFO of items the user clicked Insert on while a merge was still
   * running. Drain between merge boundaries.
   */
  pendingManualInserts: ItemId[];
  /**
   * The currently-running manual-insert mini-session (user-triggered),
   * or null. Invariant: (current && currentManualInsert) is never
   * true. Invariant: (currentAutoInsert && currentManualInsert) is
   * never true.
   */
  currentManualInsert: ManualInsertFrame | null;
  /**
   * The currently-running auto-insert frame (engine-triggered when
   * `advance()` decides a popped pair is skewed enough for binary
   * insertion to beat the full merge), or null. Invariant:
   * (current && currentAutoInsert) is never true.
   */
  currentAutoInsert: AutoInsertFrame | null;
}

/**
 * Insertion-engine progress slice. `sorted` is treated as frozen (no
 * re-ranking within a session); `pending` drains FIFO via binary insert.
 */
export interface InsertionProgress extends SortProgressBase {
  engine: 'insertion';
  /** Locked-in order from the seed rank, best→worst. */
  sorted: ItemId[];
  /** New items still to insert, FIFO. */
  pending: ItemId[];
  /** The currently-running binary-insertion frame, or null between items. */
  current: InsertFrame | null;
  /**
   * OPTIONAL rank-aware tightening metadata. Parallel array to `pending`:
   * equal consecutive values mark a ranked RUN (e.g. items from one
   * pre-ranked sublist seeded via `seedInsertionFromSublists`). Run metadata
   * permits lower-bound tightening and, for new alternating runs, a landed
   * upper bound as well.
   *
   * Absent ⇒ no tightening (every pending item is its own run / full
   * range), which is exactly the pre-v4-additive behavior. This is why
   * the field is optional and needs no SaveFile version bump: old blobs
   * (and the flat / add-items entry points) simply omit it and fall back
   * to full-range inserts. A missing or stale entry only ever WIDENS the
   * search, so it can never produce a wrong ranking.
   */
  pendingRunIds?: number[];
  /**
   * Run id of the item currently in flight (`current`) or, between
   * frames, of the most-recently-placed item — so `drainPending` can
   * tell whether the next pending item continues the active run. Null /
   * absent when there's no active run context.
   */
  activeRunId?: number | null;
  /**
   * Position in `sorted` where the active run's most-recent item landed.
   * The next same-run insert starts its binary search at
   * `activeRunAnchor + 1`. Null / absent ⇒ the active item is the first
   * of its run (or there's no tightening) ⇒ full-range search.
   */
  activeRunAnchor?: number | null;
  /**
   * New 3+-item runs alternate best/worst remaining endpoints and advance
   * both search bounds. Missing/false preserves the pending order and bound
   * behavior already stored by an older save.
   */
  activeRunAlternatingBounds?: boolean;
  /**
   * Current landed worst-side endpoint of an active 3+-item ranked run.
   * Stored by id because later splices continually shift its numeric index.
   *
   * Optional for save compatibility. Missing/null preserves legacy
   * lower-bound-only search behavior.
   */
  activeRunUpperAnchorId?: ItemId | null;
  /**
   * Full item order of the active run at the moment that run starts.
   * LIST uses this to keep the current sublist together and mark already
   * inserted rows as done, matching merge auto-insert. Optional so older
   * saves can derive the still-pending portion from `pendingRunIds`.
   */
  activeRunSourceIds?: ItemId[];
}

/**
 * Confirmation-engine progress slice. Walk a pre-ranked list front-to-back:
 * each item is either confirmed as the next rank (left pick) or binary-
 * inserted into the confirmed prefix (right pick).
 */
export interface ConfirmationProgress extends SortProgressBase {
  engine: 'confirmation';
  /** Verified prefix, best→worst. Mutates when inserts land. */
  confirmed: ItemId[];
  /** Remaining items in original seed order (excludes `candidate`). */
  queue: ItemId[];
  /** Current right-card item during `phase === 'confirm'`, or null. */
  candidate: ItemId | null;
  phase: 'confirm' | 'insert';
  insertFrame: InsertFrame | null;
}

export type SortProgress = MergeProgress | InsertionProgress | ConfirmationProgress;

export type MergeState = MergeProgress & { items: Record<ItemId, Item> };
export type InsertionState = InsertionProgress & { items: Record<ItemId, Item> };
export type ConfirmationState = ConfirmationProgress & { items: Record<ItemId, Item> };
export type SortState = MergeState | InsertionState | ConfirmationState;

export type DedupReason =
  | 'duplicate-in-source'
  | 'duplicate-across-sources';

export interface DedupWarning {
  canonicalKey: ItemId;
  displayLabel: string;
  occurrences: Array<{
    sourceName: string;
    rowNumber: number;
    hadUrl: boolean;
    hadImage: boolean;
  }>;
  winningSource: string;
  winningRow: number;
  mergedFromSources: {
    url?: string;
    image?: string;
  };
  reason: DedupReason;
}

/**
 * Soft warning emitted by the CSV parser when a row has more than the
 * expected 3 non-empty cells. Almost always indicates an unquoted
 * comma inside one of the fields — e.g. a label like `"Foo, Bar, Baz"`
 * that was written without surrounding quotes parses as 3 cells, so
 * the URL slot ends up holding what should have been part of the
 * label and the image slot ends up holding what should have been the
 * URL. We deliberately do NOT block the import: the parsed columns
 * may still be a usable best-effort. ImportPreview surfaces these
 * warnings inline so the user can spot them and either:
 *  - re-export the source CSV with proper quoting, or
 *  - open the row in EditItemModal and copy the right substrings
 *    out of the original-row panel into the right fields.
 *
 * Carrying the full `rawCells` (not just the count) lets the modal
 * show the original row verbatim — once the session starts and the
 * RawRow is dropped, the user has no way to recover the lost data.
 */
export interface ExtraColumnsWarning {
  sourceName: string;
  /** 1-indexed row number within the source, AFTER any header skip — same
   *  numbering as `RawRow.sourceRow` so the user can correlate. */
  rowNumber: number;
  /** Number of NON-EMPTY cells parsed (always > 3 when this warning fires). */
  cellCount: number;
  /** All cells from the parsed row, including empty ones, in their
   *  original order. Used by EditItemModal to render the "Original row"
   *  panel for manual-fix copy/paste. */
  rawCells: string[];
  /** The cells that landed in the `label`/`url`/`imageUrl` slots,
   *  pre-split for the warning text. (Just `rawCells.slice(0,3)`,
   *  duplicated here for callers that don't want to re-derive.) */
  parsedAs: { label: string; url?: string; imageUrl?: string };
}

/**
 * Emitted when a row was auto-repaired: commas split the line into 2–3
 * cells but none of the trailing cells looked like URLs, so we joined
 * them back into a single label. Advisory only — import proceeds with
 * the repaired label; ImportPreview surfaces these so the user can
 * verify before starting the session.
 */
export interface CommaInLabelWarning {
  sourceName: string;
  /** 1-indexed row number within the source, AFTER any header skip. */
  rowNumber: number;
  /** Non-empty cells that were joined (typically 2 or 3). */
  cellCount: number;
  /** Verbatim PapaParse cells for EditItemModal's original-row panel. */
  rawCells: string[];
  /** What naive CSV column mapping would have produced without repair. */
  naiveParsedAs: { label: string; url?: string; imageUrl?: string };
  /** The joined label actually imported. */
  repairedLabel: string;
}

/**
 * v1: original single-engine merge schema (no `engine` field on progress).
 * v2: engine-discriminated progress; introduced the original "Place"
 *     vocabulary (`pendingPlacements`, `currentPlacement`).
 * v3: renamed Place→ManualInsert on the wire (`pendingManualInserts`,
 *     `currentManualInsert`) and added `currentAutoInsert`.
 * v4: renamed `unplaced` → `toBeInserted` on merge progress for vocabulary
 *     consistency with the rest of the Insert-flavored API. Insertion
 *     progress later gained OPTIONAL rank-run fields (`pendingRunIds`,
 *     `activeRunId`, `activeRunAnchor`) for the insertion-mode partial-sort
 *     optimization. These are purely additive — old blobs omit them and
 *     fall back to full-range inserts, new blobs carry them — so they
 *     stay on v4 (no bump): a bump would make older builds reject the
 *     blob outright, whereas additive optional fields are forward- and
 *     backward-compatible.
 *
 * Loaders accept any version 1–6 but the upgrade path is shape-driven
 * and minimal: missing fields default-fill rather than getting
 * translated from their legacy names. See `upgradeProgress` in
 * storage.ts for the per-version acceptable-loss summary. On the next
 * write the blob is persisted as v4, or v5 when it has candidates.
 *
 * `versions` is likewise optional and additive (stays on v4). Older v4 files stored a
 * whole snapshot per version item; `normalizeSortVersions` repairs those on read.
 *
 * v6: tiers in progress, undo or version history take precedence over v4/v5.
 * v5: same shape as v4 plus `unplacedIds` (candidates) on progress and/or versions.
 *     Written only when there are candidates (`saveFileVersion`); otherwise v4.
 *     Unlike the additive fields above, v4 builds would load these files and drop
 *     the candidates on their next save, so the bump makes them refuse instead.
 */
export interface SaveFile {
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  createdAt: string;
  items: Record<ItemId, Item>;
  progress: SortProgress;
  undoRing: SortProgress[];
  versions?: StoredSortVersion[];
  /** Items some version ranks that `items` no longer has. */
  versionItems?: Record<ItemId, Item>;
}

/** An item as a version had it, so it still renders after the item is renamed or removed. */
export type SortVersionItem = Omit<Item, 'id'>;

/** What a saved version keeps per item: only fields the user chose (see `versionItemOverride`). */
export type SortVersionOverride = Partial<Pick<Item, 'label' | 'imageUrl' | 'url'>>;

/** On-disk version: items are rebuilt from the save's items plus these overrides. */
export type StoredSortVersion = Omit<SortVersion, 'items'> & {
  overrides?: Record<ItemId, SortVersionOverride>;
};

/**
 * Snapshot of a finished ranking. Frozen versions are recorded when the sort reaches done
 * or on Save version; the newest may instead be `live`, tracking edits to the finished sort.
 */
export interface SortVersion {
  tiers?: import('./tiers').Tier[];
  id: string;
  createdAt: string;
  /** Best→worst. */
  rankedIds: ItemId[];
  /** The sort's unplaced items at the time, in order; absent when there were none. */
  unplacedIds?: ItemId[];
  /** Every ranked and unplaced id. */
  items: Record<ItemId, SortVersionItem>;
  /** Only ever on the newest version: updated in place instead of appended. */
  live?: true;
  /** User-chosen name, e.g. "Winter 2026"; displays fall back to the date when absent. */
  name?: string;
}

/**
 * Lightweight per-slot metadata stored in the slots manifest. The full
 * session payload (items / progress / undo ring) lives under a separate
 * per-slot key so the manifest stays cheap to read on boot.
 */
export interface SlotMeta {
  id: string;          // short opaque id (e.g. 8 base36 chars)
  name: string;
  createdAt: string;   // ISO timestamp
  updatedAt: string;   // ISO timestamp; bumped on every autosave write
  /** Visible (non-hidden) item count — excludes removed/hidden items. */
  totalItems: number;
  comparisons: number;
  done: boolean;
  /** Recorded versions in the slot's blob; absent until the slot's next write. */
  versionCount?: number;
  /**
   * When true, this slot is excluded from `createSlot`'s eviction loop
   * — it won't be auto-deleted to make room for a new slot. The user
   * can still delete it manually via the trashcan. Defaults to false
   * (unpinned); stored as `undefined` on old slots so the absence is
   * indistinguishable from false. Toggle via the per-row pin button in
   * the LIST tab or the gear menu.
   */
  pinned?: boolean;
  /**
   * Position among pinned slots, ascending (pin A, B, C shows A B C). Set to one past
   * the highest on pin and cleared on unpin, so re-pinning moves a slot to the end.
   * Pinned slots from before this field are backfilled in recency order on startup.
   */
  pinOrder?: number;
  /**
   * Cloud-backup fields (tier 0b). All optional; absence on existing
   * slots is indistinguishable from "not opted in" — no migration code
   * needed, same pattern as `pinned?`.
   *
   * cloudOptIn:      user has chosen to back this slot up to cloud.
   * cloudId:         provider-specific id of the cloud-side blob (Drive
   *                  file id). Slot↔file binding is by id, not by
   *                  filename, so a Drive-side rename doesn't break it.
   * cloudPushedAt:   local ISO timestamp of the most-recent local↔cloud
   *                  sync from this device — bumped on Push (we just
   *                  uploaded our copy) AND on Pull (we just downloaded
   *                  the cloud's copy, so local now matches cloud).
   *                  Compared against `updatedAt` to drive the 3-state
   *                  sync indicator: `updatedAt > cloudPushedAt` ⇒ pending.
   * cloudUpdatedAt:  ISO timestamp the cloud copy reports as its own
   *                  last-modified time (from Drive's `modifiedTime`).
   * cloudEtag:       opaque etag the provider returned with the last
   *                  Push or Pull. Used by the pre-Push stale-cache
   *                  check: if the current cloud etag differs from this
   *                  one, somebody else (or another device) changed the
   *                  cloud copy in between and we warn before clobbering.
   *
   * Populated by `setCloud*` helpers in storage.ts; never touched by
   * autosave's normal write path.
   */
  cloudOptIn?: boolean;
  cloudId?: string;
  cloudPushedAt?: string;
  cloudUpdatedAt?: string;
  cloudEtag?: string;
}

/**
 * Manifest stored at LOCAL_KEY. Holds the ordered list of slots and a
 * pointer to the currently-active slot. `activeId === null` means there is
 * no live session — the user is on the START screen with the slot list
 * showing past sessions to resume.
 */
export interface SlotsManifest {
  version: 1;
  activeId: string | null;
  slots: SlotMeta[];
}

// ---------- helpers ----------

/** Discriminate at runtime; useful where TS can't narrow. */
export function isInsertionState(state: SortState): state is InsertionState {
  return state.engine === 'insertion';
}

export function isConfirmationState(state: SortState): state is ConfirmationState {
  return state.engine === 'confirmation';
}

export function isMergeState(state: SortState): state is MergeState {
  return state.engine === 'merge';
}
