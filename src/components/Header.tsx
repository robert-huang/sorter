import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ANIME_TO_ANIME_HREF, NAV_TO_A2A_FORWARD, NAV_TO_TOOLS_END, TOOLS_HREF } from '../lib/appRoutes';
import { AppNavFab } from './AppNavFab';
import { SettingsMenu, type CloudMenuStatus } from './SettingsMenu';
import { CheckIcon, FloppyIcon } from './icons';
import type { SlotsManifest, SortState } from '../lib/types';
import { isConfirmationState } from '../lib/types';
import { comparisonsRemaining, optimisticComparisonsRemaining } from '../lib/engine';
import type { StartDraftCapabilities } from './StartScreen';
import type { ThemeName } from '../lib/storage';
import type { SortVersionMovementMode } from '../lib/sortVersions';

export type TabId = 'start' | 'list' | 'rank' | 'result';

interface Props {
  activeTab: TabId;
  onTabChange: (tab: TabId) => void;
  state: SortState | null;
  canUndo: boolean;
  onUndo: () => void;
  /** Force-flush the autosave (in-browser save) for the active slot. */
  onSaveNow: () => void;
  /** Download the active slot's session as a JSON file. */
  onDownload: () => void;
  autosaveAvailable: boolean;
  onLoadFromFile: (file: File) => void;
  /** Trigger a JSON download of every slot in one archive file. */
  onBackupAll: () => void;
  /** Hand a SlotArchive JSON file to App for parsing + confirm modal. */
  onRestoreFromBackup: (file: File) => void;
  /** Full slots manifest — feeds the gear-menu slot list. */
  manifest: SlotsManifest;
  /** Slot currently loaded into memory; null when on START. */
  loadedSlotId: string | null;
  /** Live item count for the loaded slot (manifest meta can lag). */
  loadedSlotItemCount?: number | null;
  onSwitchSlot: (id: string) => void;
  onDeleteSlot: (id: string) => void;
  onRenameSlot: (id: string, name: string) => void;
  /** Pin/unpin a slot from the gear-menu row. Pinned slots are excluded
   *  from the auto-eviction loop when storage hits the cap. */
  onTogglePinSlot: (id: string, pinned: boolean) => void;
  /** Download a JSON copy of any slot's on-disk blob (per-row icon in
   *  the gear menu). Distinct from `onDownload`, which dumps the
   *  in-memory active session. */
  onDownloadSlot: (id: string) => void;
  /** When in 'start' mode with no items yet, RANK / LIST / RESULT tabs are disabled. */
  hasState: boolean;
  /** START-tab draft readiness — enables tabs before a slot is minted. */
  draftCaps: StartDraftCapabilities;
  theme: ThemeName;
  onToggleTheme: () => void;
  showEstimatedRemaining: boolean;
  onToggleShowEstimatedRemaining: () => void;
  /** Whether the merge engine may auto-insert skewed pairs. Default on. */
  autoInsertEnabled: boolean;
  onToggleAutoInsertEnabled: () => void;
  binarySearchJitter: boolean;
  onToggleBinarySearchJitter: () => void;
  historyBackGuard: boolean;
  onToggleHistoryBackGuard: () => void;
  versionMovementMode: SortVersionMovementMode;
  onChangeVersionMovementMode: (mode: SortVersionMovementMode) => void;
  // ---------- cloud backup (tier 0b) ----------
  cloudStatus: CloudMenuStatus;
  cloudFolderName?: string;
  onCloudSignIn: () => void;
  onCloudPickFolder: () => void;
  onCloudBrowse: () => void;
  onCloudSignOut: () => void;
  onCloudToggleOptIn: (id: string, optIn: boolean) => void;
  onCloudPushSlot: (id: string) => void;
  onCloudPullSlot: (id: string) => void;
  /** Per-row in-flight indicators forwarded straight to SettingsMenu →
   *  SlotList → CloudRowControls. Header doesn't read them, it just
   *  pipes them through; declared here so the existing top-down prop
   *  chain stays the single source of truth for the gear menu. */
  cloudPushingIds: ReadonlySet<string>;
  cloudPullingIds: ReadonlySet<string>;
  dbPushingIds: ReadonlySet<string>;
  dbPullingIds: ReadonlySet<string>;
  sourceDbErrors: Record<string, string>;
  dbSyncRevision: number;
  onDbPushSource: (sourceId: string) => void;
  onDbPullSource: (sourceId: string) => void;
  /** Bulk push every opted-in slot to the cloud. Wired App-side and
   *  passed straight through to SettingsMenu → SlotList. */
  onCloudPushAllSlots: () => void;
  /** Bulk pull every opted-in slot whose cloud binding is established
   *  (cloudId set). Same pass-through chain as `onCloudPushAllSlots`. */
  onCloudPullAllSlots: () => void;
  /** Click handler for the "[NEW]" button at the right edge of the
   *  gear-menu Saved-sorts header. Wired in App to "navigate to the
   *  START tab"; the START screen owns the actual mint flow. */
  onNewSort: () => void;
  /** Gear menu "Version history…" page — enabled only while the sort is done. */
  onImportVersionHistory: () => void;
  /** Read-only versions modal for a slot; `null` is the active slot. */
  onViewSlotVersions: (slotId: string | null) => void;
  /** The active slot has recorded versions. */
  hasVersions: boolean;
}


export function Header({
  activeTab,
  onTabChange,
  state,
  canUndo,
  onUndo,
  onSaveNow,
  onDownload,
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
  onTogglePinSlot,
  onDownloadSlot,
  hasState,
  draftCaps,
  theme,
  onToggleTheme,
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
  onViewSlotVersions,
  hasVersions,
}: Props) {
  // `remaining` feeds the optional "~K left" suffix on the toolbar stats
  // label. The progress bar that used to live in the header has moved into
  // CompareScreen (rank-tab-only), so the percent-of-total math also lives
  // there now. We pass autoInsertEnabled so the per-pair forecast charges
  // the cheaper of merge / auto-insert when the heuristic is enabled.
  const remaining = state
    ? isConfirmationState(state)
      ? optimisticComparisonsRemaining(state)
      : comparisonsRemaining(state, { autoInsertEnabled })
    : 0;
  const cmps = state?.comparisons ?? 0;

  // "Comparison #N" framing — N is the click the user is about to make
  // (1-indexed). After the sort is done, just show the final tally.
  const statText = (() => {
    if (!state) return '';
    if (state.done) return `Done · ${cmps} comparisons`;
    const n = cmps + 1;
    if (!showEstimatedRemaining) return `Comparison #${n}`;
    if (isConfirmationState(state)) {
      return `Comparison #${n} · ${remaining} left`;
    }
    return `Comparison #${n} · ~${remaining} left`;
  })();

  const canList = hasState || draftCaps.canList;
  const canRank = hasState || draftCaps.canRank;
  const canResult = hasState || draftCaps.canResult;

  const tabs: Array<{ id: TabId; label: string; disabled?: boolean }> = [
    { id: 'start', label: 'START' },
    { id: 'list', label: 'LIST', disabled: !canList },
    { id: 'rank', label: 'RANK', disabled: !canRank || !!state?.done },
    { id: 'result', label: 'RESULT', disabled: !canResult },
  ];

  const themeBtnTitle =
    theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  const themeBtnGlyph = theme === 'dark' ? '☾' : '☀';

  // Transient "Saved" tick shown only after the user clicks Save.
  //
  // Why we don't show "Saved" as a persistent status reflecting
  // the real autosave dirty signal: in practice every state change
  // is written within ~500ms (debounce) or instantaneously (force-
  // flush at the ≥10s / ≥20-comparison thresholds), so a faithful
  // dirty indicator barely flashes "💾 Save" at all — the user
  // sees "Saved" 99% of the time and the flip becomes visual
  // noise rather than useful feedback.
  //
  // Instead the button is a stable "💾 Save" affordance, and the
  // click produces an explicit "Saved ✓" tick for ~1.2s as a
  // morale-boost / "your action was acknowledged" signal. The
  // underlying save was probably already done by autosave; the
  // click still calls flushAutosave so any in-flight debounce is
  // committed synchronously, which makes the feedback truthful
  // in the technical sense too.
  const SAVED_TICK_MS = 1200;
  const [savedTick, setSavedTick] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    // Background tabs get setTimeout throttled (Chrome / Firefox can stall
    // timers indefinitely on hidden pages), so the SAVED_TICK_MS reset
    // never fires and the user comes back to a stuck "Saved ✓". Resetting
    // on visibilitychange snaps the button back to "💾 Save" the moment
    // the tab regains focus, regardless of how long it was hidden.
    function onVisibility(): void {
      if (document.visibilityState !== 'visible') return;
      if (savedTimer.current) {
        clearTimeout(savedTimer.current);
        savedTimer.current = null;
      }
      setSavedTick(false);
    }
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (savedTimer.current) clearTimeout(savedTimer.current);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  function handleSaveClick(): void {
    onSaveNow();
    setSavedTick(true);
    if (savedTimer.current) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSavedTick(false), SAVED_TICK_MS);
  }

  const saveDisabled = !hasState || !autosaveAvailable;
  const saveTitle = !autosaveAvailable
    ? 'Autosave unavailable on file:// — use Download'
    : 'Save now to in-browser storage';

  // -------- sliding tab indicator --------
  // Refs to each pill so we can measure the active one's offsetLeft + width
  // and slide a single accent <div> beneath them. A ResizeObserver on the
  // card handles font / viewport changes; activeTab dep handles tab clicks.
  const tabsCardRef = useRef<HTMLDivElement | null>(null);
  const pillRefs = useRef<Record<TabId, HTMLButtonElement | null>>({
    start: null,
    list: null,
    rank: null,
    result: null,
  });
  const [indicator, setIndicator] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });

  useLayoutEffect(() => {
    const wrap = tabsCardRef.current?.parentElement;
    const shell = wrap?.closest<HTMLElement>('.app-shell');
    function measure(): void {
      if (wrap) shell?.style.setProperty('--sorter-tabs-height', `${wrap.offsetHeight}px`);
      const card = tabsCardRef.current;
      const pill = pillRefs.current[activeTab];
      if (!card || !pill) return;
      // offsetLeft is already relative to the offsetParent, which for
      // position: relative .tabs-card is itself.
      setIndicator({ left: pill.offsetLeft, width: pill.offsetWidth });
    }
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (tabsCardRef.current) ro?.observe(tabsCardRef.current);
    if (wrap) ro?.observe(wrap);
    return () => {
      ro?.disconnect();
      shell?.style.removeProperty('--sorter-tabs-height');
    };
  }, [activeTab]);

  // Keep the sticky tabs outside the short toolbar header; otherwise the
  // header's bottom edge pushes them away as soon as the toolbar scrolls out.
  return (
    <>
      <div className="tabs-card-wrap sorter-tabs">
        <div className="app-nav-links--tabs-row">
          <AppNavFab
            href={ANIME_TO_ANIME_HREF}
            label={NAV_TO_A2A_FORWARD}
            title="Open Anime to Anime"
          />
          <AppNavFab href={TOOLS_HREF} label={NAV_TO_TOOLS_END} title="Open Anime Tools" />
        </div>
        <div className="tabs-card" role="tablist" ref={tabsCardRef}>
          <div
            className="tab-indicator"
            style={{
              transform: `translateX(${indicator.left}px)`,
              width: indicator.width,
            }}
          />
          {tabs.map((t) => (
            <button
              key={t.id}
              ref={(el) => {
                pillRefs.current[t.id] = el;
              }}
              role="tab"
              aria-selected={activeTab === t.id}
              className={`tab-pill ${activeTab === t.id ? 'active' : ''}`}
              disabled={t.disabled}
              onClick={() => onTabChange(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <header className="header-toolbar sorter-toolbar">
        <div className="header-toolbar-left">
          <button
            className="toolbar-button"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo last action (↑)"
          >
            ↶ Undo
          </button>
        </div>
        <div className="header-toolbar-stats">{statText}</div>
      </header>
      <div className="sorter-actions">
        <div className="header-toolbar-right">
          <button
            className={`toolbar-button${savedTick ? ' saved' : ''}`}
            onClick={handleSaveClick}
            disabled={saveDisabled}
            title={saveTitle}
            aria-label={savedTick ? 'Saved' : 'Save now'}
          >
            {savedTick ? (
              <>
                <CheckIcon size={14} /> <span className="action-label">Saved</span>
              </>
            ) : (
              <>
                <FloppyIcon size={14} /> <span className="action-label">Save</span>
              </>
            )}
          </button>
          <button
            className="toolbar-button"
            onClick={onDownload}
            disabled={!hasState}
            title="Download active slot as a JSON file"
            aria-label="Download"
          >
            ⬇ <span className="action-label">Download</span>
          </button>
          <button
            className="toolbar-button gear"
            onClick={onToggleTheme}
            title={themeBtnTitle}
            aria-label={themeBtnTitle}
          >
            {themeBtnGlyph}
          </button>
          <SettingsMenu
            autosaveAvailable={autosaveAvailable}
            onLoadFromFile={onLoadFromFile}
            onBackupAll={onBackupAll}
            onRestoreFromBackup={onRestoreFromBackup}
            manifest={manifest}
            loadedSlotId={loadedSlotId}
            loadedSlotItemCount={loadedSlotItemCount}
            onSwitchSlot={onSwitchSlot}
            onDeleteSlot={onDeleteSlot}
            onRenameSlot={onRenameSlot}
            onDownloadSlot={onDownloadSlot}
            onTogglePinSlot={onTogglePinSlot}
            showEstimatedRemaining={showEstimatedRemaining}
            onToggleShowEstimatedRemaining={onToggleShowEstimatedRemaining}
            autoInsertEnabled={autoInsertEnabled}
            onToggleAutoInsertEnabled={onToggleAutoInsertEnabled}
            binarySearchJitter={binarySearchJitter}
            onToggleBinarySearchJitter={onToggleBinarySearchJitter}
            historyBackGuard={historyBackGuard}
            onToggleHistoryBackGuard={onToggleHistoryBackGuard}
            versionMovementMode={versionMovementMode}
            onChangeVersionMovementMode={onChangeVersionMovementMode}
            cloudStatus={cloudStatus}
            cloudFolderName={cloudFolderName}
            onCloudSignIn={onCloudSignIn}
            onCloudPickFolder={onCloudPickFolder}
            onCloudBrowse={onCloudBrowse}
            onCloudSignOut={onCloudSignOut}
            onCloudToggleOptIn={onCloudToggleOptIn}
            onCloudPushSlot={onCloudPushSlot}
            onCloudPullSlot={onCloudPullSlot}
            cloudPushingIds={cloudPushingIds}
            cloudPullingIds={cloudPullingIds}
            dbPushingIds={dbPushingIds}
            dbPullingIds={dbPullingIds}
            sourceDbErrors={sourceDbErrors}
            dbSyncRevision={dbSyncRevision}
            onDbPushSource={onDbPushSource}
            onDbPullSource={onDbPullSource}
            onCloudPushAllSlots={onCloudPushAllSlots}
            onCloudPullAllSlots={onCloudPullAllSlots}
            onNewSort={onNewSort}
            onImportVersionHistory={onImportVersionHistory}
            canImportVersionHistory={state?.done === true}
            onViewSlotVersions={onViewSlotVersions}
            canViewVersions={hasVersions}
          />
        </div>
      </div>
    </>
  );
}
