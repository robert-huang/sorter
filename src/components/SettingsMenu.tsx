import { TooltipButton } from './TooltipButton';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { bindSettingsImportDropHandlers } from './settingsImportDropH';
import { HistoryBackGuardSetting } from './HistoryBackGuardSetting';
import { TierRankSetting } from './TierRankSetting';
import { SettingsGitHubLink } from './SettingsGitHubLink';
import { SlotList } from './SlotList';
import { CloudBackupSection } from './CloudBackupSection';
import { AnilistAccountsSection } from './AnilistAccountsSection';
import { SpotifySection } from './SpotifySection';
import { SourceDatabasesSection } from './sourceDatabasesSection';
import { StorageDiagnosticsSection } from './StorageDiagnosticsSection';
import type { SlotsManifest } from '../lib/types';
import type { SortVersionMovementMode } from '../lib/sortVersions';
import { readSettings, updateSettings } from '../lib/storage';

/**
 * Cloud-section auth tier rendered in the gear menu.
 *
 * signed-out:     show "Sign in to cloud"
 * needs-folder:   tokens present but no folder picked yet — show
 *                 "Pick cloud folder" highlighted as the next step
 * ready:          tokens + folder present — show Browse / Change
 *                 folder / Sign out
 * expired:        refresh token gone — show "Please sign in again"
 *                 with the Sign-in entry as the primary action
 *
 * `unavailable` collapses the section entirely (e.g. autosave is
 * off — cloud backup has nothing to back up to).
 */
export type CloudMenuStatus = 'unavailable' | 'signed-out' | 'needs-folder' | 'ready' | 'expired';

interface Props {
  autosaveAvailable: boolean;
  onLoadFromFile: (file: File) => void;
  /** Trigger a JSON download of every slot in one archive file. Wired
   *  to the download (⤓) icon in the slot-list header. */
  onBackupAll: () => void;
  /**
   * Hand a SlotArchive JSON file to the App for parsing + confirm modal.
   * Distinct from onLoadFromFile (which expects a single-slot SaveFile).
   * The App branches on archive vs single-slot shape itself; this prop
   * is just the upload trigger.
   */
  onRestoreFromBackup: (file: File) => void;
  /** Slots manifest, rendered inline at the top of the menu. */
  manifest: SlotsManifest;
  /** Slot whose blob is loaded in memory now (null if none). */
  loadedSlotId: string | null;
  /** Live item count for the loaded slot (manifest meta can lag). */
  loadedSlotItemCount?: number | null;
  onSwitchSlot: (id: string) => void;
  onDeleteSlot: (id: string) => void;
  onRenameSlot: (id: string, name: string) => void;
  /** Download a JSON copy of a slot's on-disk blob from the per-row
   *  button in the slot list. */
  onDownloadSlot: (id: string) => void;
  /** Pin/unpin a slot. Pinned slots are excluded from the auto-eviction
   *  loop when `createSlot` hits the cap. */
  onTogglePinSlot: (id: string, pinned: boolean) => void;
  showEstimatedRemaining: boolean;
  onToggleShowEstimatedRemaining: () => void;
  /**
   * Whether the merge engine auto-inserts a popped pair when the smaller
   * side is small enough that binary insertion beats the full merge.
   * Default on. Off forces every pair through the classic merge.
   */
  autoInsertEnabled: boolean;
  onToggleAutoInsertEnabled: () => void;
  binarySearchJitter: boolean;
  onToggleBinarySearchJitter: () => void;
  historyBackGuard: boolean;
  onToggleHistoryBackGuard: () => void;
  /** How version history counts moves. */
  versionMovementMode: SortVersionMovementMode;
  onChangeVersionMovementMode: (mode: SortVersionMovementMode) => void;
  // ---------- cloud backup (tier 0b) ----------
  /** Current cloud menu tier; collapses the section when 'unavailable'. */
  cloudStatus: CloudMenuStatus;
  /** Display name of the currently-picked folder; shown as a hint
   *  under "Browse cloud library" in the 'ready' tier. */
  cloudFolderName?: string;
  /** Initiate the OAuth redirect. Called for both initial sign-in and
   *  re-sign-in from the 'expired' tier. */
  onCloudSignIn: () => void;
  /** Open the Google Picker so the user can choose a folder.
   *  Must be called from the click handler so popup blockers don't
   *  eat the picker. */
  onCloudPickFolder: () => void;
  /** Open the read-only Phase-1 cloud library modal. */
  onCloudBrowse: () => void;
  /** Sign out: wipes tokens + folder selection. Cloud-side files are
   *  not touched. */
  onCloudSignOut: () => void;
  /** Per-slot cloud handlers passed through to SlotList. Only consumed
   *  when `cloudStatus === 'ready'` — earlier tiers can't push/pull. */
  onCloudToggleOptIn: (id: string, optIn: boolean) => void;
  onCloudPushSlot: (id: string) => void;
  onCloudPullSlot: (id: string) => void;
  /** Ids of slots whose Push request is currently in flight — driven
   *  from App.tsx's InFlightTracker. SlotList uses these to swap the
   *  Push glyph for a spinner and disable the button. */
  cloudPushingIds: ReadonlySet<string>;
  /** Same as cloudPushingIds, but for Pull. */
  cloudPullingIds: ReadonlySet<string>;
  /** Per-source SQLite DB sync (Phase B). */
  dbPushingIds: ReadonlySet<string>;
  dbPullingIds: ReadonlySet<string>;
  sourceDbErrors: Record<string, string>;
  dbSyncRevision: number;
  onDbPushSource: (sourceId: string) => void;
  onDbPullSource: (sourceId: string) => void;
  /** Bulk push every opted-in slot to the cloud. Triggered by the
   *  "[⇡ ALL]" affordance in the SlotList header. App-side handler
   *  fans out to per-slot push; we just pipe the click through. */
  onCloudPushAllSlots: () => void;
  /** Bulk pull every opted-in slot with an established cloud binding.
   *  Triggered by the "[⇣ ALL]" affordance. */
  onCloudPullAllSlots: () => void;
  /**
   * Click handler for the "[NEW]" button rendered on the right edge of
   * the SlotList "Saved sorts" header. App-side wiring just navigates
   * to the START tab; this prop only propagates that intent. We close
   * the popover here too so the menu doesn't sit overtop the START
   * screen the user is about to interact with.
   */
  onNewSort: () => void;
  /** Open the version-history importer for the active sort. */
  onImportVersionHistory: () => void;
  /** True when a sort is loaded and done. */
  canImportVersionHistory: boolean;
  /** Opens a slot's versions read-only; `null` is the active slot. */
  onViewSlotVersions: (slotId: string | null) => void;
  /** True when the active slot has versions to view (editing still needs a finished sort). */
  canViewVersions: boolean;
}

/** Persisted tab selection key so reopening the gear menu lands on
 *  the same tab the user last used. Lives in localStorage rather
 *  than React state across mounts so a hard reload doesn't reset
 *  it. */
const GEAR_TAB_LS_KEY = 'settings:lastTab';
type GearTab = 'slots' | 'databases';

const VERSION_MOVEMENT_OPTIONS: { value: SortVersionMovementMode; label: string; title: string }[] = [
  {
    value: 'ordering',
    label: 'Moved items',
    title: 'Counts only items that changed the order. Moving one item 60 places counts as one move.',
  },
  {
    value: 'raw',
    label: 'Raw changes',
    title: 'Counts every item whose rank changed, including those that shifted to make room.',
  },
];

function readPersistedTab(): GearTab {
  try {
    const v = localStorage.getItem(GEAR_TAB_LS_KEY);
    if (v === 'slots' || v === 'databases') return v;
  } catch {
    /* private mode / quota — fall through */
  }
  return 'slots';
}

function writePersistedTab(tab: GearTab): void {
  try {
    localStorage.setItem(GEAR_TAB_LS_KEY, tab);
  } catch {
    /* ignore */
  }
}

function versionHistoryTitle(canEdit: boolean, canView: boolean): string {
  if (canEdit) return 'Edit version dates and turn archived copies of this sort into versions';
  if (canView) return 'View saved rankings. Finish the sort to edit dates or import versions.';
  return 'Finish the active sort to edit its version history';
}

export function SettingsMenu({
  autosaveAvailable,
  onLoadFromFile,
  onBackupAll,
  onRestoreFromBackup,
  manifest,
  loadedSlotId,
  loadedSlotItemCount = null,
  onSwitchSlot,
  onDeleteSlot,
  onRenameSlot,
  onDownloadSlot,
  onTogglePinSlot,
  showEstimatedRemaining,
  onToggleShowEstimatedRemaining,
  autoInsertEnabled,
  onToggleAutoInsertEnabled,
  binarySearchJitter,
  onToggleBinarySearchJitter,
  historyBackGuard,
  onToggleHistoryBackGuard,
  versionMovementMode,
  onChangeVersionMovementMode,
  cloudStatus,
  cloudFolderName,
  onCloudSignIn,
  onCloudPickFolder,
  onCloudBrowse,
  onCloudSignOut,
  onCloudToggleOptIn,
  onCloudPushSlot,
  onCloudPullSlot,
  cloudPushingIds,
  cloudPullingIds,
  dbPushingIds,
  dbPullingIds,
  sourceDbErrors,
  dbSyncRevision,
  onDbPushSource,
  onDbPullSource,
  onCloudPushAllSlots,
  onCloudPullAllSlots,
  onNewSort,
  onImportVersionHistory,
  canImportVersionHistory,
  onViewSlotVersions,
  canViewVersions,
}: Props) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<GearTab>(() => readPersistedTab());
  const [optionsCollapsed, setOptionsCollapsed] = useState(
    () => !!readSettings().sortOptionsCollapsed,
  );
  const toggleOptionsCollapsed = (): void => {
    const next = !optionsCollapsed;
    setOptionsCollapsed(next);
    updateSettings({ sortOptionsCollapsed: next });
  };
  const [loadSaveDropActive, setLoadSaveDropActive] = useState(false);
  const [restoreBackupDropActive, setRestoreBackupDropActive] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  // Separate hidden input for archive restore so we can scope its
  // change handler to "this is an archive" rather than "this is a
  // single-slot save". Keeps the two pickers' UX independent.
  const archiveFileRef = useRef<HTMLInputElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // Pixel cap for the popover height, measured from the gear button's
  // position down to the viewport bottom. A static `calc(100vh - Npx)`
  // can't account for everything stacked above the gear — the floating
  // START/LIST tab bar and any app banners push the gear (and therefore
  // the popover's top edge) down a variable amount — so we measure the
  // real distance and let CSS use it as the max-height.
  const [maxHeight, setMaxHeight] = useState<number | null>(null);

  function selectTab(next: GearTab): void {
    setTab(next);
    writePersistedTab(next);
  }

  // Follow the gear as it scrolls into and out of the sticky row.
  // useLayoutEffect so the cap is applied before paint and
  // the popover never flashes overlapping the window edge / tab bar.
  useLayoutEffect(() => {
    if (!open) return;
    function measure(): void {
      const wrap = wrapRef.current;
      if (!wrap) return;
      // The popover sits `top: calc(100% + 6px)` below the wrap (gear
      // button), so its top edge is the wrap's bottom + a 6px gap. Leave
      // a 12px breathing margin to the viewport bottom.
      const gapBelowGear = 6;
      const bottomMargin = 12;
      const available =
        window.innerHeight - wrap.getBoundingClientRect().bottom - gapBelowGear - bottomMargin;
      // Floor so the popover stays usable on very short viewports even if
      // that means it overlaps the bottom slightly — better than collapsing
      // to nothing.
      setMaxHeight(Math.max(200, Math.round(available)));
    }
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { passive: true });
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handler(e: MouseEvent): void {
      if (!wrapRef.current) return;
      const target = e.target as Element | null;
      if (!target) return;
      if (wrapRef.current.contains(target)) return;
      // Don't auto-close while a confirm modal is up over the popover —
      // otherwise clicking Cancel or anywhere on the modal backdrop would
      // dump the user out of the slot list as a side-effect.
      if (target.closest('.modal-backdrop, .modal')) return;
      setOpen(false);
    }
    window.addEventListener('mousedown', handler);
    return () => window.removeEventListener('mousedown', handler);
  }, [open]);

  function onLoadClick(): void {
    setOpen(false);
    fileRef.current?.click();
  }

  function onFileChange(e: React.ChangeEvent<HTMLInputElement>): void {
    const file = e.target.files?.[0];
    if (file) onLoadFromFile(file);
    e.target.value = '';
  }

  function onRestoreClick(): void {
    setOpen(false);
    archiveFileRef.current?.click();
  }

  function onArchiveFileChange(e: React.ChangeEvent<HTMLInputElement>): void {
    const file = e.target.files?.[0];
    if (file) onRestoreFromBackup(file);
    e.target.value = '';
  }

  const rejectImportDrop = useCallback((message: string) => {
    alert(message);
  }, []);

  const loadSaveDropHandlers = useMemo(
    () =>
      bindSettingsImportDropHandlers(
        'single-slot',
        (file) => {
          setOpen(false);
          onLoadFromFile(file);
        },
        rejectImportDrop,
        setLoadSaveDropActive,
      ),
    [onLoadFromFile, rejectImportDrop],
  );

  const restoreBackupDropHandlers = useMemo(
    () =>
      bindSettingsImportDropHandlers(
        'archive',
        (file) => {
          setOpen(false);
          onRestoreFromBackup(file);
        },
        rejectImportDrop,
        setRestoreBackupDropActive,
      ),
    [onRestoreFromBackup, rejectImportDrop],
  );

  // Auto-close the popover after the user resumes a slot so the menu
  // doesn't sit overtop the new sort view.
  function handleSwitch(id: string): void {
    setOpen(false);
    onSwitchSlot(id);
  }

  // Same close-then-act pattern as `handleSwitch`. The START tab is
  // a full-bleed view; leaving the gear popover open over it would
  // partially obscure the very screen the click was meant to surface.
  function handleNewSort(): void {
    setOpen(false);
    onNewSort();
  }

  return (
    <div className="settings-wrap" ref={wrapRef}>
      <button
        className="toolbar-button gear"
        onClick={() => setOpen((v) => !v)}
        aria-label="Settings"
        title="Settings"
      >
        ⚙
      </button>
      {open && (
        <div
          className="settings-popover sorter-settings-popover"
          style={maxHeight != null ? { maxHeight: `${maxHeight}px` } : undefined}
        >
          <div className="settings-tabs" role="tablist" aria-label="Settings tabs">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'slots'}
              className={`settings-tab${tab === 'slots' ? ' active' : ''}`}
              onClick={() => selectTab('slots')}
            >
              Slots
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'databases'}
              className={`settings-tab${tab === 'databases' ? ' active' : ''}`}
              onClick={() => selectTab('databases')}
            >
              Databases
            </button>
          </div>

          <div className="settings-tab-body" role="tabpanel">
            {tab === 'slots' && (
              <>
                {/* SlotList pins header + search; only rows scroll
                    (.settings-slots-scroll on the list body). Action
                    buttons below stay outside the thumb. */}
                <div className="settings-slots">
                  <SlotList
                    slots={manifest.slots}
                    loadedSlotId={loadedSlotId}
                    loadedSlotItemCount={loadedSlotItemCount}
                    onSwitch={handleSwitch}
                    onDelete={onDeleteSlot}
                    onRename={onRenameSlot}
                    onDownload={onDownloadSlot}
                    onTogglePin={onTogglePinSlot}
                    cloudControlsVisible={cloudStatus === 'ready'}
                    onCloudToggleOptIn={onCloudToggleOptIn}
                    onCloudPush={onCloudPushSlot}
                    onCloudPull={onCloudPullSlot}
                    cloudPushingIds={cloudPushingIds}
                    cloudPullingIds={cloudPullingIds}
                    onCloudPushAll={onCloudPushAllSlots}
                    onCloudPullAll={onCloudPullAllSlots}
                    onNewSort={handleNewSort}
                    onBackupAll={onBackupAll}
                    listScrollClassName="settings-slots-scroll"
                    onViewVersions={onViewSlotVersions}
                  />
                </div>
                <div className="settings-tab-actions">
                  <div className="settings-divider" />
                  <button
                    type="button"
                    className={`settings-item settings-item-import-drop${
                      loadSaveDropActive ? ' is-import-drop-target' : ''
                    }`}
                    onClick={onLoadClick}
                    data-tooltip-help data-tooltip="Choose a single-slot save file, or drop one here"
                    {...loadSaveDropHandlers}
                  >
                    Load save file…
                  </button>
                  <button
                    type="button"
                    className={`settings-item settings-item-import-drop${
                      restoreBackupDropActive ? ' is-import-drop-target' : ''
                    }`}
                    onClick={onRestoreClick}
                    data-tooltip-help data-tooltip="Import a backup archive, or drop one here"
                    {...restoreBackupDropHandlers}
                  >
                    Restore from backup…
                  </button>
                  <TooltipButton
                    type="button"
                    className="settings-item"
                    disabled={!canImportVersionHistory && !canViewVersions}
                    onClick={() => {
                      // The editor replaces the page; the read-only modal opens over the menu.
                      if (!canImportVersionHistory) {
                        onViewSlotVersions(null);
                        return;
                      }
                      setOpen(false);
                      onImportVersionHistory();
                    }}
                    data-tooltip-help data-tooltip={versionHistoryTitle(canImportVersionHistory, canViewVersions)}
                  >
                    Version history…
                  </TooltipButton>
                  {cloudStatus !== 'unavailable' && (
                    <>
                      <div className="settings-divider" />
                      <CloudBackupSection
                        status={cloudStatus}
                        folderName={cloudFolderName}
                        // Change folder / Sign out live in the shared
                        // footer (visible on both tabs), so the Slots
                        // section only surfaces Browse + onboarding.
                        showAccountControls={false}
                        onSignIn={() => {
                          setOpen(false);
                          onCloudSignIn();
                        }}
                        onPickFolder={() => {
                          setOpen(false);
                          onCloudPickFolder();
                        }}
                        onBrowse={() => {
                          setOpen(false);
                          onCloudBrowse();
                        }}
                        onSignOut={() => {
                          setOpen(false);
                          onCloudSignOut();
                        }}
                      />
                    </>
                  )}
                </div>
              </>
            )}

            {tab === 'databases' && (
              // Databases tab keeps a single scroller across its body —
              // there's no pinned action region here, so the whole
              // panel is free to scroll when the database list grows.
              <div className="settings-tab-scroll">
                {cloudStatus === 'unavailable' ? (
                  <>
                    <div className="settings-status">
                      Database sync needs autosave enabled. Open the app from
                      a http(s) origin to enable it.
                    </div>
                    <AnilistAccountsSection />
                    <div className="settings-divider" />
                    <SpotifySection />
                  </>
                ) : (
                  <SourceDatabasesSection
                    cloudStatus={cloudStatus}
                    pushingIds={dbPushingIds}
                    pullingIds={dbPullingIds}
                    sourceDbErrors={sourceDbErrors}
                    syncRevision={dbSyncRevision}
                    onPushSource={onDbPushSource}
                    onPullSource={onDbPullSource}
                  />
                )}
                {cloudStatus !== 'unavailable' ? (
                  <>
                    <div className="settings-divider" />
                    <AnilistAccountsSection />
                    <div className="settings-divider" />
                    <SpotifySection />
                  </>
                ) : null}
                <div className="settings-divider" />
                <StorageDiagnosticsSection>
                  <ClearConfirmationChoices />
                </StorageDiagnosticsSection>
              </div>
            )}
          </div>

          {/* Persistent footer — cloud-account + autosave status live
              below the tabs because they apply globally, not per-tab,
              and the user expects them in a stable location. The
              sort-engine toggles only make sense for sorting, so they
              show on the Slots tab only. */}
          <div className="settings-footer">
            {tab === 'slots' && (
              <>
                {optionsCollapsed && <div className="settings-divider" />}
                <button
                  type="button"
                  className={`settings-divider-toggle${optionsCollapsed ? ' is-collapsed' : ''}`}
                  aria-expanded={!optionsCollapsed}
                  aria-label={optionsCollapsed ? 'Show sort options' : 'Hide sort options'}
                  title={optionsCollapsed ? 'Show sort options' : 'Hide sort options'}
                  onClick={toggleOptionsCollapsed}
                >
                  <span aria-hidden="true">{optionsCollapsed ? '•••' : '▴'}</span>
                </button>
                {!optionsCollapsed && (
                  <>
                    <label className="settings-item checkbox">
                      <input
                        type="checkbox"
                        checked={showEstimatedRemaining}
                        onChange={onToggleShowEstimatedRemaining}
                      />{' '}
                      Show estimated comparisons left
                    </label>
                    <label
                      className="settings-item checkbox"
                      data-tooltip-help data-tooltip="When on, the sort can swap a popped queue pair for binary insertion when the smaller side is small enough that insertion beats the full merge. Turn off to force classic merge on every pair."
                    >
                      <input
                        type="checkbox"
                        checked={autoInsertEnabled}
                        onChange={onToggleAutoInsertEnabled}
                      />{' '}
                      Auto-insert skewed pairs
                    </label>
                    <label
                      className="settings-item checkbox"
                      data-tooltip-help data-tooltip="Shift comparisons slightly from the midpoint to reduce repeated matchups. May require slightly more comparisons."
                    >
                      <input
                        type="checkbox"
                        checked={binarySearchJitter}
                        onChange={onToggleBinarySearchJitter}
                      />{' '}
                      Binary search jitter
                    </label>
                    <TierRankSetting />
                    <div className="filter-chip-range-row settings-option-chips">
                      <span>Movement summary</span>
                      <div className="filter-chip-segmented" role="group" aria-label="Movement summary">
                        {VERSION_MOVEMENT_OPTIONS.map((option) => (
                          <button
                            key={option.value}
                            type="button"
                            data-tooltip-help data-tooltip={option.title}
                            className={versionMovementMode === option.value ? 'active' : ''}
                            aria-pressed={versionMovementMode === option.value}
                            onClick={() => onChangeVersionMovementMode(option.value)}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
            {/* Cloud-account controls shared across both tabs. Only the
                'ready' tier exposes folder change + sign out. */}
            {cloudStatus === 'ready' && (
              <>
                <div className="settings-divider" />
                <button
                  type="button"
                  className="settings-item settings-item-status-text"
                  onClick={() => {
                    setOpen(false);
                    onCloudPickFolder();
                  }}
                >
                  Change cloud folder…
                </button>
                <button
                  type="button"
                  className="settings-item settings-item-status-text"
                  onClick={() => {
                    setOpen(false);
                    onCloudSignOut();
                  }}
                >
                  Sign out of cloud
                </button>
              </>
            )}
            <div className="settings-divider" />
            <HistoryBackGuardSetting
              enabled={historyBackGuard}
              onToggle={onToggleHistoryBackGuard}
            />
            <div className="settings-status settings-footer-meta">
              <span>
                Autosave: {autosaveAvailable ? 'on' : 'disabled (file:// origin)'}
              </span>
              <SettingsGitHubLink />
            </div>
          </div>
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        style={{ display: 'none' }}
        onChange={onFileChange}
      />
      <input
        ref={archiveFileRef}
        type="file"
        accept="application/json,.json"
        style={{ display: 'none' }}
        onChange={onArchiveFileChange}
      />
    </div>
  );
}

function ClearConfirmationChoices() {
  const [cleared, setCleared] = useState(false);
  const settings = readSettings();
  const hasChoices = settings.suppressCompletedSortEditConfirm || settings.suppressStartOverConfirm ||
    settings.confirmSortChoice || settings.suppressResetConfirm || settings.cloudSlotDeleteChoice;
  return (
    <button
      type="button"
      className="btn small"
      disabled={!hasChoices}
      data-tooltip-help
      data-tooltip="Ask again when editing a completed sort, confirming a ranking, starting over or deleting a slot. Other settings and saved slots are unchanged."
      onClick={() => {
        updateSettings({
          suppressCompletedSortEditConfirm: undefined,
          suppressStartOverConfirm: undefined,
          confirmSortChoice: undefined,
          suppressResetConfirm: undefined,
          cloudSlotDeleteChoice: undefined,
        });
        setCleared(true);
      }}
    >
      {cleared && !hasChoices ? 'Confirmation choices cleared' : 'Clear saved confirmation choices'}
    </button>
  );
}

