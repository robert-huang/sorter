/**
 * Lightweight sniff of a JSON file before import — used by drag-and-drop
 * on the gear-menu actions so each button only accepts its own shape.
 */
export type ImportFileKind = 'single-slot' | 'archive';

/** Newest save-file `version` this build reads. */
export const LATEST_SAVE_FILE_VERSION = 5;

export function newerSaveFileMessage(version: number): string {
  return `This save uses format v${version}, which is newer than this version of the sorter supports (up to v${LATEST_SAVE_FILE_VERSION}). Reload or update the app, then try again.`;
}

function parseRecord(text: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
}

export function peekImportFileKind(text: string): ImportFileKind | null {
  const record = parseRecord(text);
  if (!record) return null;
  if (record.archiveVersion === 1 && record.manifest != null) {
    return 'archive';
  }
  const version = record.version;
  if (
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version >= 1 &&
    version <= LATEST_SAVE_FILE_VERSION &&
    record.items != null &&
    record.progress != null
  ) {
    return 'single-slot';
  }
  return null;
}

/** The file's save version when it looks like a save from a newer build; otherwise null. */
export function peekNewerSaveFileVersion(text: string): number | null {
  const record = parseRecord(text);
  const version = record?.version;
  return typeof version === 'number' &&
    Number.isInteger(version) &&
    version > LATEST_SAVE_FILE_VERSION &&
    record!.items != null &&
    record!.progress != null
    ? version
    : null;
}
