import type { BumpChartItem } from './bumpChartLogic';
import {
  BUMP_MANIFEST_BACKUP_KEY,
  BUMP_WORKSPACE_STORE,
  STATE_METADATA_STORE,
  commitStateChanges,
  initializeStateStorage,
  readAllStateEntries,
  readStateRecord,
  stateStorageRecordKeys,
  type StateStorageChange,
} from '../../lib/stateStorageDb';
import {
  isBumpChartMeta,
  isBumpChartColumnSnapshot,
  isBumpChartWorkspace,
  isLegacyBumpChartManifest,
  isLegacyBumpChartSideSnapshot,
  isLegacyBumpChartWorkspace,
} from '../../lib/stateStorageValidation';
export const BUMP_CHART_SLOT_LIMIT = 50;

export type BumpChartImportTab =
  | 'single'
  | 'multiple'
  | 'anilist'
  | 'sortresults';

export type BumpChartSideSnapshot = {
  items: BumpChartItem[];
  hiddenItemIds: string[];
  preserveCustomLabels: boolean;
};

export type BumpChartColumnSnapshot = BumpChartSideSnapshot & {
  id: string;
  kind: 'previous' | 'current';
  name?: string;
};

export type BumpChartWorkspaceSnapshot = {
  tierChangesOnly?: boolean;
  version: 2;
  view: 'staging' | 'chart';
  columns: BumpChartColumnSnapshot[];
  bestMatchByTitle: boolean;
  lastImportTab: BumpChartImportTab;
};

type LegacyBumpChartWorkspaceSnapshot = {
  version: 1;
  view: 'staging' | 'chart';
  before: BumpChartSideSnapshot;
  after: BumpChartSideSnapshot;
  bestMatchByTitle?: boolean;
  lastImportTab?: BumpChartImportTab;
};

export type SavedBumpChartMeta = {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
};

type SavedBumpChartManifest = {
  version: 1;
  slots: SavedBumpChartMeta[];
};

type SavedBumpChartRecord = {
  version: 2;
  workspace: BumpChartWorkspaceSnapshot;
};

export type BumpChartStorageResult =
  | { ok: true }
  | { ok: false; error: string };

export type SaveNamedBumpChartResult =
  | { status: 'saved'; meta: SavedBumpChartMeta }
  | { status: 'exists'; meta: SavedBumpChartMeta }
  | { status: 'limit' }
  | { status: 'error'; error: string };

function parseSideSnapshot(value: unknown): BumpChartSideSnapshot | null {
  if (!isLegacyBumpChartSideSnapshot(value)) return null;
  const candidate = value as Partial<BumpChartSideSnapshot>;
  const hiddenItemIds = Array.isArray(candidate.hiddenItemIds)
    ? candidate.hiddenItemIds.filter(
        (id): id is string => typeof id === 'string',
      )
    : [];
  return {
    items: candidate.items!,
    hiddenItemIds,
    preserveCustomLabels: candidate.preserveCustomLabels === true,
  };
}

function parseColumnSnapshot(value: unknown): BumpChartColumnSnapshot | null {
  if (!isBumpChartColumnSnapshot(value)) return null;
  const side = parseSideSnapshot(value);
  if (!side) return null;
  const candidate = value as {
    id: string;
    kind: BumpChartColumnSnapshot['kind'];
    name?: string;
  };
  const name = candidate.name?.trim();
  return {
    ...side,
    id: candidate.id,
    kind: candidate.kind,
    ...(name ? { name } : {}),
  };
}

function parseImportTab(value: unknown): BumpChartImportTab {
  return value === 'multiple' ||
    value === 'anilist' ||
    value === 'sortresults'
    ? value
    : 'single';
}

function parseWorkspaceSnapshot(
  value: unknown,
): BumpChartWorkspaceSnapshot | null {
  if (isBumpChartWorkspace(value)) {
    const candidate = value as Partial<BumpChartWorkspaceSnapshot>;
    const columns = candidate.columns?.map(parseColumnSnapshot) ?? [];
    if (columns.some((column) => column == null)) return null;
    return {
      version: 2,
      view: candidate.view!,
      columns: columns as BumpChartColumnSnapshot[],
      bestMatchByTitle: candidate.bestMatchByTitle !== false,
      ...('tierChangesOnly' in candidate && candidate.tierChangesOnly === true
        ? { tierChangesOnly: true }
        : {}),
      lastImportTab: parseImportTab(candidate.lastImportTab),
    };
  }
  if (isLegacyBumpChartWorkspace(value)) {
    const candidate = value as LegacyBumpChartWorkspaceSnapshot;
    const before = parseSideSnapshot(candidate.before);
    const after = parseSideSnapshot(candidate.after);
    if (!before || !after) return null;
    return {
      version: 2,
      view: candidate.view,
      columns: [
        { ...before, id: 'previous-1', kind: 'previous' },
        { ...after, id: 'current', kind: 'current' },
      ],
      bestMatchByTitle: candidate.bestMatchByTitle !== false,
      ...('tierChangesOnly' in candidate && candidate.tierChangesOnly === true
        ? { tierChangesOnly: true }
        : {}),
      lastImportTab: parseImportTab(candidate.lastImportTab),
    };
  }
  return null;
}

function parseManifest(value: unknown): SavedBumpChartManifest {
  if (!isLegacyBumpChartManifest(value)) return { version: 1, slots: [] };
  return { version: 1, slots: value.slots as SavedBumpChartMeta[] };
}

function readLocalManifestBackup(): unknown {
  try {
    const raw = localStorage.getItem(BUMP_MANIFEST_BACKUP_KEY);
    return raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

function manifestChanges(
  next: SavedBumpChartManifest,
  previous: SavedBumpChartManifest,
): StateStorageChange[] {
  const changes: StateStorageChange[] = [
    {
      type: 'put',
      store: STATE_METADATA_STORE,
      key: stateStorageRecordKeys.bumpPreviousManifest,
      value: previous,
    },
    {
      type: 'put',
      store: STATE_METADATA_STORE,
      key: stateStorageRecordKeys.bumpManifest,
      value: next,
    },
  ];
  const previousById = new Map(previous.slots.map((slot) => [slot.id, slot]));
  const nextIds = new Set<string>();
  for (const slot of next.slots) {
    nextIds.add(slot.id);
    if (JSON.stringify(previousById.get(slot.id)) === JSON.stringify(slot)) {
      continue;
    }
    changes.push({
      type: 'put',
      store: STATE_METADATA_STORE,
      key: stateStorageRecordKeys.bumpWorkspaceMeta(slot.id),
      value: slot,
    });
  }
  for (const slot of previous.slots) {
    if (nextIds.has(slot.id)) continue;
    changes.push({
      type: 'delete',
      store: STATE_METADATA_STORE,
      key: stateStorageRecordKeys.bumpWorkspaceMeta(slot.id),
    });
  }
  return changes;
}

function storageError(error: unknown): string {
  const message =
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
      ? error.message
      : null;
  return message
    ? `Bump Chart storage failed: ${message}`
    : 'Bump Chart storage failed.';
}

function createSlotId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

let activeWorkspaceCache: BumpChartWorkspaceSnapshot | null = null;
let manifestCache: SavedBumpChartManifest = { version: 1, slots: [] };
const savedWorkspaceCache = new Map<string, BumpChartWorkspaceSnapshot>();
let hydrationPromise: Promise<void> | null = null;
let activeWorkspaceWriteQueue: Promise<void> = Promise.resolve();
let lastBumpChartOperation: Promise<unknown> = Promise.resolve();

export async function initializeBumpChartStorage(): Promise<void> {
  if (hydrationPromise) return hydrationPromise;
  hydrationPromise = (async () => {
    await initializeStateStorage();
    activeWorkspaceCache =
      parseWorkspaceSnapshot(
        await readStateRecord<unknown>(BUMP_WORKSPACE_STORE, 'active'),
      ) ?? null;
    const storedManifest = await readStateRecord<unknown>(
      STATE_METADATA_STORE,
      stateStorageRecordKeys.bumpManifest,
    );
    const previousManifest = await readStateRecord<unknown>(
      STATE_METADATA_STORE,
      stateStorageRecordKeys.bumpPreviousManifest,
    );
    const localManifestBackup = readLocalManifestBackup();
    const current = parseManifest(storedManifest);
    const previous = parseManifest(previousManifest);
    const localBackup = parseManifest(localManifestBackup);
    savedWorkspaceCache.clear();
    for (const [key, value] of await readAllStateEntries<unknown>(
      BUMP_WORKSPACE_STORE,
    )) {
      const id = String(key);
      if (id === 'active') continue;
      const record = value as
        | { version?: unknown; workspace?: unknown }
        | null;
      const workspace =
        record?.version === 1 || record?.version === 2
          ? parseWorkspaceSnapshot(record.workspace)
          : parseWorkspaceSnapshot(value);
      if (workspace) savedWorkspaceCache.set(id, workspace);
    }
    const perWorkspaceMeta = new Map<string, SavedBumpChartMeta>();
    for (const [key, value] of await readAllStateEntries<unknown>(
      STATE_METADATA_STORE,
    )) {
      const id = String(key);
      if (!id.startsWith('bumpWorkspaceMeta:') || !isBumpChartMeta(value)) {
        continue;
      }
      perWorkspaceMeta.set(
        id.slice('bumpWorkspaceMeta:'.length),
        value as SavedBumpChartMeta,
      );
    }
    const currentById = new Map(current.slots.map((slot) => [slot.id, slot]));
    const previousById = new Map(previous.slots.map((slot) => [slot.id, slot]));
    const localBackupById = new Map(
      localBackup.slots.map((slot) => [slot.id, slot]),
    );
    const knownIds = new Set(savedWorkspaceCache.keys());
    const orderedIds = [
      ...current.slots.map((slot) => slot.id),
      ...localBackup.slots.map((slot) => slot.id),
      ...previous.slots.map((slot) => slot.id),
      ...knownIds,
    ];
    const recoveredIds = new Set<string>();
    const recoveredSlots: SavedBumpChartMeta[] = [];
    for (const id of orderedIds) {
      if (recoveredIds.has(id) || !knownIds.has(id)) continue;
      recoveredIds.add(id);
      const now = Date.now();
      recoveredSlots.push(
        currentById.get(id) ??
          perWorkspaceMeta.get(id) ??
          localBackupById.get(id) ??
          previousById.get(id) ?? {
            id,
            name: `Recovered chart — ${new Date(now).toISOString().slice(0, 10)}`,
            createdAt: now,
            updatedAt: now,
          },
      );
    }
    manifestCache = { version: 1, slots: recoveredSlots };
    const manifestNeedsRepair =
      !isLegacyBumpChartManifest(storedManifest) ||
      current.slots.length !== recoveredSlots.length ||
      current.slots.some((slot, index) => slot.id !== recoveredSlots[index]?.id);
    const metaBackupsNeedSync = recoveredSlots.some(
      (slot) =>
        JSON.stringify(perWorkspaceMeta.get(slot.id)) !== JSON.stringify(slot),
    );
    const staleMetaIds = [...perWorkspaceMeta.keys()].filter(
      (id) => !knownIds.has(id),
    );
    if (
      manifestNeedsRepair ||
      metaBackupsNeedSync ||
      staleMetaIds.length > 0
    ) {
      const changes: StateStorageChange[] = [
        {
          type: 'put',
          store: STATE_METADATA_STORE,
          key: stateStorageRecordKeys.bumpManifest,
          value: manifestCache,
        },
        ...recoveredSlots.map(
          (slot): StateStorageChange => ({
            type: 'put',
            store: STATE_METADATA_STORE,
            key: stateStorageRecordKeys.bumpWorkspaceMeta(slot.id),
            value: slot,
          }),
        ),
        ...staleMetaIds.map(
          (id): StateStorageChange => ({
            type: 'delete',
            store: STATE_METADATA_STORE,
            key: stateStorageRecordKeys.bumpWorkspaceMeta(id),
          }),
        ),
      ];
      if (isLegacyBumpChartManifest(storedManifest)) {
        changes.push({
          type: 'put',
          store: STATE_METADATA_STORE,
          key: stateStorageRecordKeys.bumpPreviousManifest,
          value: storedManifest,
        });
      } else if (storedManifest !== undefined) {
        changes.push({
          type: 'put',
          store: STATE_METADATA_STORE,
          key: stateStorageRecordKeys.bumpCorruptManifest,
          value: { detectedAt: new Date().toISOString(), value: storedManifest },
        });
      }
      await commitStateChanges(changes);
    }
  })();
  return hydrationPromise;
}

export async function refreshBumpChartStorage(): Promise<void> {
  hydrationPromise = null;
  await initializeBumpChartStorage();
}

export function loadActiveBumpChartWorkspace(): BumpChartWorkspaceSnapshot | null {
  return activeWorkspaceCache;
}

export async function saveActiveBumpChartWorkspace(
  workspace: BumpChartWorkspaceSnapshot,
): Promise<BumpChartStorageResult> {
  activeWorkspaceCache = workspace;
  const operation = (async (): Promise<BumpChartStorageResult> => {
    await initializeBumpChartStorage();
    activeWorkspaceCache = workspace;
    let result: BumpChartStorageResult = { ok: true };
    activeWorkspaceWriteQueue = activeWorkspaceWriteQueue.then(async () => {
      try {
        await commitStateChanges(
          [
            {
              type: 'put',
              store: BUMP_WORKSPACE_STORE,
              key: 'active',
              value: workspace,
            },
          ],
          { scope: 'bump', id: 'active' },
        );
      } catch (error) {
        result = { ok: false, error: storageError(error) };
      }
    });
    await activeWorkspaceWriteQueue;
    return result;
  })();
  lastBumpChartOperation = operation;
  return operation;
}

export function listSavedBumpCharts(): SavedBumpChartMeta[] {
  return [...manifestCache.slots].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function loadSavedBumpChart(
  id: string,
): BumpChartWorkspaceSnapshot | null {
  return savedWorkspaceCache.get(id) ?? null;
}

export async function saveNamedBumpChart(
  name: string,
  workspace: BumpChartWorkspaceSnapshot,
  replaceId?: string,
): Promise<SaveNamedBumpChartResult> {
  await initializeBumpChartStorage();
  const trimmedName = name.trim();
  if (!trimmedName) {
    return { status: 'error', error: 'Enter a chart name.' };
  }
  const manifest = manifestCache;
  const duplicate = manifest.slots.find(
    (slot) => slot.name.toLocaleLowerCase() === trimmedName.toLocaleLowerCase(),
  );
  if (duplicate && duplicate.id !== replaceId) {
    return { status: 'exists', meta: duplicate };
  }
  if (!duplicate && manifest.slots.length >= BUMP_CHART_SLOT_LIMIT) {
    return { status: 'limit' };
  }

  const now = Date.now();
  const existing =
    duplicate ?? manifest.slots.find((slot) => slot.id === replaceId);
  const meta: SavedBumpChartMeta = {
    id: existing?.id ?? createSlotId(),
    name: trimmedName,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  try {
    const nextManifest: SavedBumpChartManifest = {
      version: 1,
      slots: [meta, ...manifest.slots.filter((slot) => slot.id !== meta.id)],
    };
    const operation = commitStateChanges(
      [
        {
          type: 'put',
          store: BUMP_WORKSPACE_STORE,
          key: meta.id,
          value: { version: 2, workspace } satisfies SavedBumpChartRecord,
        },
        ...manifestChanges(nextManifest, manifest),
      ],
      { scope: 'bump', id: meta.id },
    );
    lastBumpChartOperation = operation;
    await operation;
    savedWorkspaceCache.set(meta.id, workspace);
    manifestCache = nextManifest;
    return { status: 'saved', meta };
  } catch (error) {
    return { status: 'error', error: storageError(error) };
  }
}

export async function deleteSavedBumpChart(
  id: string,
): Promise<BumpChartStorageResult> {
  await initializeBumpChartStorage();
  const manifest = manifestCache;
  try {
    const nextManifest: SavedBumpChartManifest = {
      version: 1,
      slots: manifest.slots.filter((slot) => slot.id !== id),
    };
    const operation = commitStateChanges(
      [
        { type: 'delete', store: BUMP_WORKSPACE_STORE, key: id },
        ...manifestChanges(nextManifest, manifest),
      ],
      { scope: 'bump', id },
    );
    lastBumpChartOperation = operation;
    await operation;
    savedWorkspaceCache.delete(id);
    manifestCache = nextManifest;
    return { ok: true };
  } catch (error) {
    return { ok: false, error: storageError(error) };
  }
}

export async function _clearBumpChartStorageForTesting(): Promise<void> {
  await initializeBumpChartStorage();
  const previous = manifestCache;
  const empty: SavedBumpChartManifest = { version: 1, slots: [] };
  await commitStateChanges([
    { type: 'clear', store: BUMP_WORKSPACE_STORE },
    ...manifestChanges(empty, previous),
  ]);
  _resetBumpChartStorageCacheForTesting();
}

export function _resetBumpChartStorageCacheForTesting(): void {
  activeWorkspaceCache = null;
  manifestCache = { version: 1, slots: [] };
  savedWorkspaceCache.clear();
  hydrationPromise = null;
  activeWorkspaceWriteQueue = Promise.resolve();
  lastBumpChartOperation = Promise.resolve();
}

export async function flushBumpChartStorageWrites(): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await Promise.resolve();
    const active = activeWorkspaceWriteQueue;
    const operation = lastBumpChartOperation;
    await Promise.allSettled([active, operation]);
    if (
      active === activeWorkspaceWriteQueue &&
      operation === lastBumpChartOperation
    ) {
      return;
    }
  }
}
