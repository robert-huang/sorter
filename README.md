# Sorter — queue merge sort, binary insertion, and confirmation webapp

**Live demo:** [robert-huang.github.io/sorter](https://robert-huang.github.io/sorter/)

A pure-client React + TypeScript app for ranking a list of items by doing repeated A-vs-B comparisons.

It runs one of **three engines** per slot:

- **Merge** (default): a queue-based merge sort. Items start as singleton sublists, you compare them one pair at a time, merged sublists go to the back of the queue, and after `N - 1` merges the queue collapses to a single sorted list — your final ranking.
- **Insertion**: a binary-insertion engine. A frozen `sorted[]` is the existing ranking; new items drain through a FIFO `pending[]` and get binary-inserted into `sorted[]` one at a time. Used when you're seeding a slot from an already-sorted CSV or adding new items into a completed merge sort.
- **Confirmation**: a front-to-back verification engine for a **single pre-ranked list**. Walk the list in order; each step compares the last confirmed item against the next candidate. If the candidate belongs after the frontier, one click appends it; if it belongs earlier in the prefix, the engine binary-inserts it. When the list is already correct, this finishes in `N − 1` comparisons — much faster than re-sorting from scratch. See [On the confirmation engine](#on-the-confirmation-engine).

All three engines share the same RANK / LIST / RESULT screens, undo ring, autosave, and save-file format.

Items can come from a pasted/loaded CSV **or be imported from [AniList](https://anilist.co)** — pull a user's anime/manga list or favourites into a local SQLite cache (kept in your browser's OPFS), filter it down, then sort. AniList items get rich **detail panels** (media metadata + cast/voice-actors, and staff filmographies), feed a side game **[Anime to Anime](#anime-to-anime-separate-page)**, and power **[Anime Tools](#anime-tools-separate-page)** — shared-credits/staff comparison, seasonal score charts, franchise walks, adaptation mapping, list statistics, favourites analysis, and authenticated list-entry updates.

No backend. No telemetry. Optional sign-in (AniList OAuth for your own list mutations / hidden entries; Google Drive for cloud backup) — everything else runs entirely in your browser.

> Optional opt-in: per-slot cloud backup via Google Drive (manual Push/Pull). See the Cloud backup section below for details. The local AniList cache can likewise be Pushed/Pulled to Drive — see [Local source database](#local-source-database-anilist-cache).

## Quick start

```bash
npm install
npm start       # builds then serves at http://localhost:3000
```

That's the recommended day-to-day way to use it: one command, a real `http://` origin, all features (including autosave) work normally. Close the terminal when you're done.

Sorter slots and both active and named Bump Chart workspaces are stored asynchronously in IndexedDB, including their manifests. `localStorage` keeps only small active-ID, preference, schema-migration, and cross-tab revision values. Existing large `localStorage` saves are copied transactionally and removed only after IndexedDB commits; interrupted migration resumes safely. If IndexedDB cannot open after blocked-upgrade retries, legacy data is left untouched and the current tab continues in memory-only mode with a warning. See [Storage architecture](./STORAGE_ARCHITECTURE.md) for the database layout and recovery order.

## Three ways to run

### 1. Local serve via `npm start` — recommended

```bash
npm start
```

Builds the app and serves the `dist/` folder over `http://localhost:3000`. IndexedDB autosave works. Nothing is published — the files never leave your machine.

### 2. Dev server (when editing the code)

```bash
npm run dev
```

Vite dev server with hot reload at `http://localhost:5173`.

### Anime to Anime (separate page)

A side mini-app: connect a **Start** anime to a **Goal** anime by hopping through shared voice actors (and optional production-staff or franchise hops). It reads the same AniList SQLite cache as the main sorter — import lists on START → AniList first. Full feature list is below; here's how to open and run it:

- Dev: `http://localhost:5173/anime-to-anime.html`
- After `npm run build`: `dist/anime-to-anime.html`
- Source: `anime-to-anime.html`, `src/animeToAnime/`
- Open from either page: floating nav button (**A2A →** on the Sorter, **← Sorter** on A2A), or gear menu footer (**Anime to Anime** / **Sorter**)
- From A2A: **Tools →** in the header opens [Anime Tools](#anime-tools-separate-page)
- **Local DB:** shares the OPFS-backed `anilist.sqlite` with the Sorter — see [Local source database](#local-source-database-anilist-cache). Workers load via Vite's `?worker` import (not raw `.ts` URLs — those get the wrong `video/mp2t` MIME type on some servers).
- **Theme:** independent from main Sorter (`anime-to-anime-theme` in localStorage); sun/moon toggle in the header; defaults to **dark**

See [Anime to Anime — gameplay](#anime-to-anime--gameplay) further down for setup, modes, hops, and the win/give-up screens.

### Anime Tools (separate page)

A third mini-app: AniList analysis utilities that read (and sometimes write) the same local cache as the Sorter. Import lists on START → AniList to populate the cache. [Activity Summary](#activity-summary) can fetch or import activity directly.

- Dev: `http://localhost:5173/tools.html`
- After `npm run build`: `dist/tools.html`
- Source: `tools.html`, `src/tools/`
- **Navigation:** Anime to Anime header **Tools →**; Tools header **← A2A** back. From the main Sorter, go **A2A →** then **Tools →** (Tools does not link directly to the Sorter).
- **Local DB:** shares the OPFS-backed `anilist.sqlite` with the Sorter and Anime to Anime — see [Local source database](#local-source-database-anilist-cache).
- **Theme:** shares the Anime-to-Anime theme (`anime-to-anime-theme` in `localStorage`); sun/moon toggle in the header.
- **Detail modals:** result rows can open the same media/staff detail panels as the main Sorter.
- **Gear menu:** Display names, AniList account sign-in, source-database Push/Pull, cloud backup — same building blocks as the other pages. Settings sections start expanded and remember which ones you collapse. The active tool's section is highlighted. **General → Time zone** applies to both Activity Summary and Weekly Calendar; each has its own week start.

See [Anime Tools — tabs](#anime-tools--tabs) for what each tool does.

### 3. Double-click `dist/index.html` (no terminal needed)

```bash
npm run build           # one-time; produces dist/
open dist/index.html    # or just double-click in Finder
```

Works fully offline. **Caveat:** browsers treat `file://` origins as opaque and autosave to `localStorage` is unreliable, so the app detects this and shows a banner — use the Save button to keep progress as a JSON file you can re-load later.

### Optional: free static hosting

The `dist/` folder is a normal static site. Upload it to GitHub Pages, Netlify, Vercel, Cloudflare Pages — anything that serves static files. Not needed for personal use.

## Hidden items

Left-clicking an item's **Remove** action hides it while preserving its structural rank, so its Hidden items row offers **Restore** at the old position. Right-clicking the same Remove action also removes the rank slot, so the item moves to the hidden/unranked group and offers **Reinsert** for a fresh binary insertion. The Remove icon's tooltip explains both actions. Both paths remain undoable and persist with the slot.

## Candidates

Candidates are items kept with a sort but not ranked: they aren't compared and don't count in the ranking. On the Bump Chart they appear unranked in a group under the ranked items until placed (see [Bump Chart](#bump-chart)).

- **Add.** On START, click a staged group's dashed-clock toggle to stage it as `unplaced` (shift-click to set a range of groups). In the Add items modal, tick **Add as candidates**. On a finished sort, **Move items to candidate list** on LIST or RESULT opens a picker of the ranking and Hidden items (filter by name, shift-click for a range), and each hidden row has a **Candidate** button.
- **Where they show.** LIST has a collapsible **Candidate items (N)** section above Hidden items; RESULT has **N candidates for future placement**, styled like the hidden-items section.
- **Place** ranks a candidate with insert comparisons (on a finished sort it asks first). **Remove** moves it to Hidden items, where it can be reinserted, dismissed or made a candidate again. Both are undoable.
- **Versions** record candidates alongside the ranking. Version history counts **PLACED** (a candidate entered the ranking), **CANDIDATE** (an item became a candidate) and removed candidates, and an expanded version lists its candidates.
- Saves with candidates use **v5**, or **v6/v7** if they also contain [tiers](#tiered-rankings). See [Save-file format & migration](#save-file-format--migration).

## CSV format

```
ITEM, URL (optional), IMAGE (optional)
```

- Column order is positional. Header row names are not used for mapping.
- For a finished ranking, column four can contain `candidate` and column five can contain a tier label. Leave column four blank for ranked items. To restore tiers, give every ranked row a label and select **These items are already in ranking order**. Consecutive rows with the same label form one tier.
- "First row is a header" checkbox defaults **off**. Check it if your CSV has a header. A soft hint appears if the first row looks like a header.
- Quoted fields (with embedded commas, newlines) are supported.
- **AniList URL column:** when the optional URL is an AniList entity page (`/anime`, `/manga`, `/character`, `/staff`, or `/studio` + numeric id), import attaches the matching `source` metadata and stable `anilist:*` item id — same as items imported from the AniList tab. Bare `anilist.co/…` paths (no `https://`) are accepted. Search and user-profile URLs are ignored. Linked anime/manga/staff rows show the ⓘ detail button in the CSV import preview and staged panel (including pending preview rows).

Example:

```csv
Inception,https://imdb.com/title/tt1375666,https://example.com/inception.jpg
Heat
"Pit, the card game",,https://example.com/pit.png
One Piece,https://anilist.co/anime/21
```

## Import modes (START tab)

The START tab has four source tabs — **Sort from scratch**, **Merge pre-ranked lists**, **Import from AniList**, and **Sort results** — plus a shared **Staged Items** panel at the bottom. Items from any tab stack into the staged panel; you choose the engine when you start the sort.

### Sort from scratch
One CSV (paste or file). Items become N singleton sublists in CSV order. The merge sort starts from there.

### Sort from scratch — "already in ranking order" (insertion mode)
Same CSV input as "sort from scratch", but with the **"These items are already in ranking order (skip the sort)"** checkbox enabled. Items become the frozen `sorted[]` of a brand-new insertion-mode slot; the slot opens straight on RESULT in a `done` state with 0 comparisons. You can then "+ Add items" later to binary-insert new items into the ranking.

### Merge pre-ranked lists
Paste or upload multiple CSVs. Each list is treated as a sorted sublist (row order = your expressed ranking within that list). Optional "extras" textarea for unranked singletons that get prepended to the front of the queue (they merge with each other first, then meet the pre-ranked sublists). This always uses the **merge engine** — pre-ranked lists still need to be merged against each other.

### Import from AniList
Pull a user's anime/manga list (or favourites) from AniList into the local cache, filter it, and stage a subset to sort. See the dedicated [Importing from AniList](#importing-from-anilist) section for the full flow.

### Sort results
Import **final rankings** from completed browser saves or Google Drive slots. Select one or more slots, toggle each as **pre-ranked list** (preserve order) or **individual items**, then add to staged or into an active sort via **+ Add item(s) → Results**. Expand a slot's **Preview** to edit labels, URLs, image URLs, or logical ids (with collision checking) and remove rows before adding — same pre-staging edit model as the CSV import preview. A save with [candidates](#candidates) shows **Include candidates (N)**, on by default. When adding to staged, its candidates become a separate `<source> · candidates` group marked **unplaced**. Turn off that group's dashed-clock button to sort them as unranked items instead. The Bump Chart importer always brings candidates along. An active sort's **+ Add item(s) → Results** imports only the ranked items. In-progress slots are listed but not importable. The slot you are currently editing is excluded from the picker. Drive files are loaded only on demand; the Drive browser supports persisted title/date ordering and case-insensitive name filtering.

On **START → Sort results**, select a slot or open **Preview**. If it has history, choose **Current ranking** (default) or one saved version above **Treat as one pre-ranked sublist**. Switching versions resets preview edits for that slot.

To edit an older ranking separately, stage it as the only pre-ranked list, then open **LIST** or **RESULT**. The new slot keeps the selected version's order, tiers and included candidates, but not its history. The original slot stays unchanged. To check the order instead, choose [Confirmation sort](#on-the-confirmation-engine) from the Start sort menu.

### Staged Items panel & choosing an engine
All four tabs feed one **Staged Items** panel. Each batch you add is a **staged group**:

- **unranked** (`flat`) — every item becomes its own singleton sublist (competes from scratch). Scratch CSVs and **all AniList groups** stage this way.
- **ranked** (`sublist`) — row order is preserved as an expressed ranking (pre-ranked CSVs, sort-result imports, or scratch with "already in ranking order").
- **unplaced** — toggled with a group's dashed-clock button; its items start as [candidates](#candidates) and aren't compared.

Empty state reads: *"Nothing staged yet. Add items from any tab above — clipboard, pre-ranked lists, AniList, and saved sort results all stack into one sort."* You can expand groups, edit labels/URLs, and soft-remove groups or items before starting.

Start with the split button (needs ≥ 2 unique items). The main button runs the selected mode (defaults to **Start sort** / merge); the **▾** caret opens the engine menu:

- **Start sort** — merge engine. *"Classic pairwise merge sort — fewest comparisons overall."*
- **Insertion sort** — insertion engine. *"Binary-insert items one at a time; pre-ranked lists seed the order."* See [On the insertion engine](#on-the-insertion-engine).
- **Confirm order** — confirmation engine (third item in the menu). Available when the effective staged input is exactly **one** ranked sublist with 2+ items — extra staged groups are fine if they're marked for removal (those items never enter the sort). Primary label becomes **Confirm order (N)** when that mode is selected.

If unranked extras remain in the effective input (e.g. a flat clipboard group that isn't marked for removal), confirmation is hidden and a confirmation selection falls back to merge.

### Dedup behavior (applies everywhere CSVs are parsed)

- **Identity**: `canonicalKey(label) = slug(trim(lowercase(label)))`. So `"The Mind"`, `"the mind "`, and `"THE MIND"` are the same item with id `the-mind`. (AniList items dedup by their AniList id, e.g. `anilist:21`, so two imports of the same show collapse to one.)
- **First occurrence wins** for position — across CSV rows *and* across staged groups from different sources.
- **Metadata merges** from later occurrences: if the first row had no URL/IMAGE but a later row does, the missing field is filled in. Existing values are never overwritten.
- The import preview shows every dedup conflict with source file + row number and what got merged from where.

## Importing from AniList

The **Import from AniList** tab on START pulls a public AniList user's data into a local SQLite cache (see [Local source database](#local-source-database-anilist-cache)), lets you filter it, and stages a subset to sort. The model is deliberately **import everything → filter down → stage subsets → sort** — so you can batch, combine with other sources, and re-use the cache without re-hitting the API.

> No AniList login is needed — just a username (public lists only). The last successful username is remembered.

### 1. Enter a username and choose what to load

Two paths share the username field:

- **List import** — pick **Anime** or **Manga**, then **Import anime / Import manga** (the button reads **Reimport …** when a cache already exists). A full list import pulls **every** entry regardless of status; you filter by status afterward.
- **Favourites import** — pick a type from **Characters / Staff / Studios / Anime / Manga** and **Refresh …**. Counts show when cached (e.g. `Characters (12)`).

Both paths offer **Use cached list / Use cached favourites** to load straight from the local DB with no network call. While fetching you'll see progress like `Connecting to AniList…`, `Resolving "name"…`, `Fetching list (page 1 · 412 items so far)…`, then `Writing N rows to local cache…`.

### 2. Filter and select

After data loads into the preview:

- **Filter chips** (FilterBar) narrow the candidates. Media chips include **list status**, **status**, **genre**, **format**, **year**, **seasonYear**, **score** (your AniList score), **watch dates** (**read dates** for manga), **studio**, **voice actor** (with a lazy *"Fetch cast for N shows"* action), **source** (adaptation source; **Other** also matches media with no source) and **tag**. The **tag** chip is tri-state: click a tag to include it (✓, green), again to exclude it (✗, red), and again to clear it; right-click steps backwards. It also holds the OR / AND mode and min rank. **Select all** marks every visible tag ✓; right-click it to mark them all ✗. The **watch dates** / **read dates** chip filters on your own list's start / finish dates: pick **Active** (started on or before the range end and not finished before its start; entries with no finish date count as ongoing), **Started** or **Finished**, then drag the month slider or use the boxes. Like seasonYear, the boxes show only the year and the exact months (e.g. **October 2025**) are written under the slider. Type a year (start of year / end of year), or `202510`, `2025/10` or `2025-10` for a month; arrow keys in a box step one month. **Clear range** sits on its own row under the slider, like seasonYear. Entries without the needed date are hidden while a range is set; right-click the chip to clear it. The **seasonYear** slider uses one discrete step per allowed season; selecting years first rebuilds its timeline from only those years, so sparse selections such as 2021 + 2025 + 2026 skip every intervening year. Favourite characters/staff have their own chips (gender, favourites count, role, language, etc.).
  - The **list status** chip defaults to `CURRENT`, `COMPLETED`, `REPEATING` — so PLANNING / PAUSED / DROPPED entries are hidden until you change it.
  - **Dual-thumb range sliders** (e.g. score, seasonYear) step with the arrow keys: Up/Right moves the focused thumb forward one notch, Down/Left back. In the seasonYear year boxes an arrow press moves that bound by **one season**, pushing the other bound along if they would cross.
  - **Favourite character/staff chips cascade left to right**: each chip's options come from the favourites that survive the chips before it (e.g. *appears in* only lists shows for the selected genders/rank range; *voice actor* also follows *appears in*). A chip ignores its own selection while listing options, so a multi-select can still be broadened without clearing it.
- **Search…** further narrows visible rows by title (matches romaji/english/native + synonyms) or by the loaded user's **list-entry notes** (e.g. `#airing`).
- Tick the per-row checkboxes (all checked after an import). **Select all visible** / **Clear visible** help; a status line reads `{visible} of {total} shown · {selected} selected`.
- **Append format to title (e.g. Title (TV))** appends the AniList format to each label, e.g. `Shinryaku! Ika Musume (TV)`.

### 3. Stage and sort

For favourites, tick **Ranked** beside the button to stage the selection as one **pre-ranked** group in your AniList favourite order instead; a lone ranked group can start as an already finished sort. The checkbox is not saved and starts unticked each visit, and list imports always stage unranked.

Click **Add {N} selected to staged** to append an **unranked** group to the [Staged Items](#staged-items-panel--choosing-an-engine) panel (selection clears so the next batch is explicit). Repeat for multiple batches (e.g. an anime list plus character favourites), optionally mix in CSV/pre-ranked groups, then **Start sort** (merge), **Insertion sort**, or **Confirm order** (when a lone ranked sublist is staged).

### Labels, caching, and rate limits

- **Labels** follow the global **Display names** preference (title language romaji/english/native; staff names full/native — see [display preferences](#display-names-titles--staff-names)) and update live if you change it, even for already-staged items.
- **Caching**: imports do a transactional wipe-and-rebuild for that user + type in `anilist.sqlite`, then (when cloud is connected) auto-push the DB to your Drive folder. Incremental edits (detail-panel expansions) require a manual Push.
- **Rate limits**: requests are serialized; on an AniList `429` the app backs off (honoring `Retry-After`, up to ~5 retries). A yellow top banner counts down while waiting (visible behind detail modals). Only one import can run per source at a time (`An import is already running — wait for it to finish.`).

## AniList detail panels

AniList items expose two detail panels that read from the local cache and lazily fetch more from AniList on demand. Media and staff panels share a two-entry stack: opening the opposite entity type keeps the current panel underneath, while opening another entity of the same type replaces the older same-type entry. **Escape** or a backdrop click closes only the top panel, returning to the retained panel underneath.

### Opening a panel

Only AniList items can open a panel (`canOpenItemDetail`): anime/manga items (and anime/manga favourites) open the **media** panel; staff favourites open the **staff** panel. Manual items and character favourites have no panel.

- **LIST tab** — click a thumbnail, or the **ⓘ** info button next to the edit (✎) button on any row/chip. Tooltip: `Details for "{label}"`.
- **RANK tab** — the **ⓘ** button on each comparison card (`View details`); clicking it doesn't count as a pick.
- **RESULT tab** — click a result thumbnail.
- **Middle-click** a linked thumbnail, card, title, image, result row, or chart label → opens its AniList page in a new tab (doesn't trigger the normal left-click action). These targets are native links, so right-click also exposes the browser's standard link menu.

### Media detail panel

Loads cached metadata immediately and shows: linked cover, linked resolved **title**, an **AniList ↗** header link, and chips for type/format/status/season+year, episodes or chapters, mean score (`⌀ {n}/100`), favourites (`★`), country, and start/end dates; plus **Genres**, **Studios**, and **Tags** sections.

- **Cast** — characters with role and **`VA:`** voice actors. VA names are clickable → open that person's **staff** panel.
- **Production** — staff credits with a **Key roles** / **All credits** toggle (persisted). Staff names are clickable → staff panel.
- **Lazy expansion** — on first open, cast + production staff are fetched from AniList and cached (metadata stays visible if that fetch fails). The cache row begins with `Info: {date} (fresh|stale (>90d))`, followed by `Cast: {date} (complete|incomplete, fresh|stale (>90d))`, the same for staff, and `Relations: {date} (fresh|stale (>90d))` for franchise relation edges.
- **↻ Refresh** re-fetches the basic media metadata, cast, staff, and relations (`Re-fetch cast & staff for this entry (does not auto-push)`). Relations refresh also powers Adaptation Scores scan merge when the modal is opened from that tool.
- **Theme songs** — each OP/ED/insert row can show a **preview player** sourced from [AnisongDB](https://anisongdb.com) (AMQ's media server). Rows are matched to AnisongDB hits locally by song type + sequence number (`Opening 2` → second OP), title (season qualifiers stripped, romanization folded) and artist; only songs with a playable video/audio file get a player. Artist matching compares performer by performer, so `A, B & C`, `Character (CV: Actor)`, and MAL's grouped `A, B, and C (X, Y and Z)` all match AnisongDB's plain `X, Y, Z`; alias brackets may mix half- and full-width (`Golden Day (ゴールデン・デイ）`). The lookup searches by song title first. During **AMQ Ranked** (daily 20:30–21:23 local in Europe/Copenhagen, America/Chicago and Asia/Tokyo — anisongdb.com hard-codes this schedule client-side) AnisongDB answers title/artist searches with a 503, so the lookup falls back to an anime-title search and matches locally; if that misses, the button turns red with the time left in the window and the miss isn't cached. A plain click on a red button retries (right-click still forces a refresh). The player has a seek-bar **hover preview** (a muted thumbnail video at the hovered time), a **fullscreen** button, and a volume slider shared by every preview (`theme-song-preview:volume:v1`, default 10%). Searches go to `VITE_ANISONGDB_PROXY_URL` when set, otherwise the Vite dev/preview proxy at `/api/anisongdb/search` (on localhost), otherwise `anisongdb.com` directly. The proxy adds the Origin/Referer/`X-Client-Id` headers AnisongDB expects. Spotify links open with `autoplay_ok=0` so the web player doesn't start playing on its own.
  - **Song sources:** Hover over **OP**, **ED** or **IN** to see which source supplied the song. Merged rows list all contributing sources, for example `Merged from: MAL + AniPlaylist + AniSongDB`.
  - **Preview buttons:** Green means the app has found a playable AniSongDB preview. The button can be green when you reopen a song because the app remembers successful lookups.
  - **Preview matching:** If the song search misses, the app searches by anime title. It rejects conflicting AniList IDs, recognizes group aliases and spacing differences, and can match a uniquely identified OP or ED even when the sources number it differently. If a movie search returns nothing, the app retries without the `Movie` suffix and keeps only results with the movie's AniList ID.
  - **Episode 1 endings:** A matching ending takes priority. If the ending plays only in episode 1, the app can reuse a unique opening preview from the same anime when the title and performer credits match. A remix, an ambiguous opening, or the artist alone is not enough.
  - **Theme song refresh:** Load or refresh a show to add missing openings, endings and inserts from AniSongDB, even without a MAL ID. Existing caches remain usable without a network request. An explicit refresh also restores songs removed with ×.
- The media panel has **no synopsis** and **no relations UI** (relations power the Anime-to-Anime game, not this panel). Reach the AniList page through **AniList ↗**, the linked title/cover, or the browser link menu.

### Staff detail panel

Shows the linked staff image and name, native name, language, favourites (`★`), an **AniList ↗** header link, and a **Filmography** of merged production + voice credits (one row per media, newest first). Each row shows the cover, title, role line (production roles and/or `voiced {characters}`, with **MAIN** characters in bold), and `{year} · {format}`.

- **Filmography rows** — left-click opens that media's panel above the staff panel; closing media returns to staff. **Middle-click** opens the media's AniList page.
- **Years** — filmography expansion caches the start date returned for both voice and production credits. **↻ Refresh** repairs older partial cache rows; after current data is loaded, a row stays yearless when AniList has not announced a start year. Returning from a refreshed media panel also re-reads the updated year.
- **Only items on my list** — a checkbox shown when an AniList user list is cached; filters the filmography to media on your list (anime or manga). The count shows `(N of M)` when active.
- **Lazy expansion** — on first open the filmography is fetched from AniList and cached; later opens read the cache. The cache row shows separate `Info: {date}` and `Filmography: {date}` freshness values.
- **↻ Refresh** re-fetches both the basic staff profile (including gender) and filmography. When the filmography cache is **over 90 days old**, the button turns **amber** with the tooltip `This person's cached filmography is over 90 days old — click to re-fetch from AniList`.

## Local source database (AniList cache)

AniList data lives in a per-source **SQLite database in your browser's OPFS** (`anilist.sqlite`), shared by the main Sorter, Anime to Anime, and Anime Tools. It survives reloads when the tab can use persistent OPFS storage; otherwise the tab falls back to **in-memory** SQLite for the session.

### Checkpoints and interrupted fetches

Long first-run AniList work commits reusable data in bounded transactions instead of waiting for the whole tool run:

- List-import chunks and favourite pages immediately persist reusable media, studio, tag, character, and staff rows. The user-specific list/favourite membership, order, and final refresh marker are still replaced atomically only after every page succeeds. Closing the tab mid-run therefore keeps the previous complete user list while retaining reusable data from completed pages.
- Cast, character-media, staff-filmography, studio repair, and media-relation work is split into bounded groups. Each completed entity gets its completion marker, so a retry skips it instead of repeating the request. The default group sizes are 5 media for cast, 8 characters, 5 staff, 50 media for studio/metadata repair, and 15 media for relations.
- Stats keeps its user/tool-specific list snapshot in memory, but each fetched page immediately checkpoints reusable media/studio data. Cast progress advances only when a bounded DB checkpoint commits.
- Shared Staff's related-anime traversal checkpoints each completed 15-media frontier batch in `localStorage`; a reload resumes from the remaining frontier.

An already committed SQLite transaction survives tab closure. The request currently in flight and an uncommitted transaction do not. Completed incremental writes count as pending cloud changes and need **Push now**; a fully completed list/favourites refresh can request the normal automatic source-DB push.

### One active tab holds the cache

Each page (Sorter, Anime to Anime, Anime Tools) runs its own dedicated DB worker but targets the **same OPFS file**, coordinated by a Web Lock. Only **one tab at a time** can hold the persistent cache:

- Navigating Sorter ↔ Anime to Anime ↔ Tools **in the same tab** is fine — the worker is torn down on leave so the next page can open the file.
- A **second tab** falls back to in-memory storage and shows a banner, e.g. *"Another tab of this app has the database open. Close other Sorter / Anime to Anime / Tools tabs and reload to use your saved cache."* You can still **Pull** from Drive to load a session copy without closing the other tab.
- OPFS needs a secure context (HTTPS or `http://localhost`) and sync access handles; **no COOP/COEP headers are required**, so it works on GitHub Pages.

### Source databases (gear menu → Databases)

The gear menu has a **Slots** tab and a **Databases** tab. The Databases tab shows a **Source databases** section (and is disabled under `file://` with *"Database sync needs autosave enabled…"*). To **refresh a source's data**, you use START → that source's import mode.

When cloud backup is connected, each source row offers manual **Push** / **Pull** of the whole `.sqlite` to a `db/` subfolder of your Drive folder, with a sync status (`in sync` / `drifted` / `local changes` / …), last Pushed/Pulled timestamps, and a `{N} pending change(s) — manual push required.` banner with **Push now**. Push is blocked from a non-persistent (in-memory) tab; Pull is allowed. Conflicts surface plain messages (e.g. `Remote has new changes — pull first.`).

> Full **list/favourites imports auto-push** the DB when cloud is ready. Incremental edits (detail-panel cast/staff/filmography expansions, media relation fetches) bump a pending-changes counter and need a manual Push.

Changes made during an upload stay pending. When merging databases, a newer full AniList refresh removes missing entries for that user and list type, even when the refreshed list is empty. Individual edits newer than that refresh survive.

### Media relations cache (Tools + Anime-to-Anime)

`Media.relations` edges for franchise walks, adaptation scans, and Anime-to-Anime hops live in SQLite:

- **`media_relation`** — Drive sync takes the outbound relations from the newer refresh of each title, including an empty set. If neither copy has a freshness marker, it combines both sets.
- **`media_relations_expansion`** — per-seed freshness marker (`media_id`, `fetched_at`). Drive sync uses **newest `fetched_at` wins** per seed. A marker with zero edges is valid (“this seed was checked and has no relations”).
- **TTL** — Tools and A2A skip AniList when the marker is younger than 90 days unless you force refresh (right-click Trace/Compare, modal ↻, or Compare with force).
- **Session memo** — in-tab dedup only; durable cache is SQLite. Legacy `tools:relations:v2:*` localStorage entries are migrated once per session on first relation fetch, then deleted.

### Display names (titles & staff names)

Under the AniList row in **Source databases** is a **Display names** panel:

- **entry** (media titles): **Romaji** (default) / **English** / **Native**
- **staff** (person names): **Full** (default) / **Native**

The choice is stored in `localStorage`, shared across the Sorter and Anime-to-Anime pages, and applied live to labels, detail panels, and (in A2A) the path trail. CSV rows whose URL is recognized as an AniList anime/manga also resolve their cached title variants, so changing the entry language updates those matched items instead of leaving the original CSV label frozen. When a slot is loaded—and after its source database revision changes—every AniList-backed item is reread by stable AniList id. Current titles/names, alternate search terms, source images, and media format metadata are copied into the slot and autosaved without changing logical ids, rankings, or sort progress. Automatic labels update from that metadata; explicit custom labels and custom images remain untouched. For older mode-less items, a label matching the item's previously embedded title/name variants is treated as automatic and refreshed, while a genuinely different label stays custom. If an item is not present in the local AniList cache, its denormalized saved metadata remains available as the fallback.

The item editor always shows whether an AniList-backed label is **Automatic** or **Custom**. Typing a different label switches it to Custom immediately and pins that label, while keeping its source metadata and alternate-title search terms. Later display-language changes and delayed cache hydration do not overwrite it. Choose **Use AniList title** to discard the custom label and resume automatic language switching. Labels customized in older saved slots are recognized from their stored source titles even if they predate the explicit mode field.

## Keyboard shortcuts (on the RANK tab)

| Key       | Action       |
| --------- | ------------ |
| `←`       | Pick left    |
| `→`       | Pick right   |
| `↑`       | Undo         |

Mouse:
- **Click** a card → pick that side.
- **Middle-click** a card → open its URL in a new tab (if present), does not count as a pick.
- **× button** in the corner of a card → remove that item from the sort (reversible via undo).
- **ⓘ button** in the corner of a card (AniList items only) → open its [detail panel](#anilist-detail-panels); does not count as a pick.

### Confirmation layout (RANK tab)

On the confirmation engine the compare screen is asymmetric instead of two equal cards:

- **Left** — hero card for the frontier (last confirmed item) plus the full confirmed list below. Click the hero (or `←`) when the candidate belongs **after** the frontier — append and advance.
- **Right** — single candidate card. Click it (or `→`) when the candidate belongs **inside** the confirmed prefix — switches to a binary-insert sub-phase for that item, then resumes the front-to-back walk.

During an insert sub-phase the candidate **stays on the right**; the left hero switches to the current binary-search probe (with the full confirmed list below). Click the probe (or `←`) when the candidate belongs **before** it; click the candidate (or `→`) when it belongs **after**. The header stat reads **`Comparison #N · M left`** (no `~` — `M` is the exact item count remaining, `queue.length + (confirm phase ? 1 : 0)`). The progress bar still uses the pessimistic worst-case bound.

## Mid-sort editing (LIST tab)

The LIST tab is a live, editable view of the engine state — unlike Pub Meeple, opening it does not throw away progress.

### On the merge engine

- See the queue and the currently-merging frame (merged + left + right slices).
- **Remove** items (reversible). A waiting item is taken out of its queued sublist and moved to **Hidden items**; restoring it queues a fresh binary insert instead of leaving a hidden placeholder such as `4:1` in the queue.
- **Restore** previously hidden items.
- Hidden items that retain a ranking position are shown in rank order; remaining rows use natural label order, so numeric labels sort numerically.
- **Reorder ↑ / ↓** items within any queued sublist, or within the in-flight merge frame (merged / left remaining / right remaining). Swaps never cross those slices; the visible compare heads on left/right remainders are locked so LIST edits don't change the RANK pair.
- **Break apart** a queued sublist into singletons appended to the end of the queue (useful when you decide an inferred ordering is wrong).
- **+ Add item(s)** — see *Add items modal* below.
- **To be inserted (N) section** — items that were hidden mid-merge and then exiled when the merge (or auto-insert) closed live here. Click **↻ Insert** to binary-search them back into a queue sublist via a manual-insert mini-session, or **× Forget** to drop them from the rank permanently. See *Exile + Insert* below.

To fix order inside an active merge without using ↑/↓, undo back past the merge start.

### On the insertion engine

- **Sorted (N)** — the frozen ranking. You can hide individual items here, but you can't re-order (anything that needs to move would go through a fresh binary insert via "+ Add item(s)").
- **Pending (N)** — items waiting to be binary-inserted (FIFO drain). Hide to skip an item from pending.
- **Currently inserting** — the active binary-insertion frame, mirrored on the RANK tab.
- **+ Add item(s)** — see *Add items modal* below.

### On the confirmation engine

- From **RESULT → Confirm sort**, choose **Create new slot** to leave the original untouched, or **New version** to confirm the entire ranking in place (at least two ranked items). The latter keeps the original ranking in history and records the result if it changes. **Don't ask again** remembers this choice separately from Start over.
- **Confirmed ranking** — the verified prefix so far. Reorder with ↑/↓, edit labels, hide/unhide, or **↻** an item back into the remaining queue for re-confirmation.
- **Insert context** — when a candidate is being binary-inserted into the prefix, the same insert-gap highlights as the insertion engine (mirrored on RANK).
- **Remaining** — the current candidate (if any) plus the tail queue, in walk order.
- **+ Add item(s)** is disabled mid-confirmation — finish or undo back to START to change the item set.

### Add items modal (LIST tab, merge + insertion engines)

One button, four tabs:

- **Single** — Label + URL + Image URL fields, identical to the original add-item form.
- **Multiple** — paste a CSV or load a `.csv` file, with the same header-detection hint and dedup behavior as the START-tab importer. The tab opens wider and shows a staging list of the parsed rows. Each row can be edited (label, URL, image, id) or removed before adding. Rows are tagged **already in sort** (they'll be skipped) or **hidden · reinsert** (adding brings them back), and the same warnings as START are shown (duplicates, extra columns, comma-split titles). Edits are dropped when the pasted text or the header checkbox changes, because row numbers shift.
- **AniList** — import from a user's list or favourites cache.
- **Results** — import completed browser or Google Drive slots. Drive slots can be sorted by title/date and filtered by name before loading.

On the **merge engine**, the Multiple tab adds a checkbox: **"Treat as one pre-ranked sublist (preserve order)"**.

- Unchecked (default) → each parsed row becomes its own singleton sublist at the back of the queue (equivalent to clicking the Single tab N times in a row).
- Checked → the rows become ONE ranked sublist at the back of the queue; the row order is treated as your expressed ranking within that sublist. Same semantic as the legacy "+ Add pre-ranked list" button, just folded into the unified modal.

On the **insertion engine** the checkbox is hidden — `pending[]` is FIFO either way, so there's no meaningful distinction between the two.

## Exile + Insert (merge engine)

When a merge or auto-insert closes and one or both sides have **hidden** items at that moment, those items are **exiled** into a separate `toBeInserted[]` bucket rather than positioned silently at the tail of the closed sublist (which was the old behavior; it could land hidden items at arbitrary slots if the user later unhid them).

- The user is free to `done` the sort while items sit in `toBeInserted[]` — exile does not block completion. RESULT just doesn't show those items in the ranking (they appear under "removed during sorting").
- Clicking **↻ Insert** on a to-be-inserted item opens a binary-insertion mini-session ("manual insert") that searches the largest queue sublist (or, when `done`, the single result sublist) for the right position, then splices the item in.
- Multiple Inserts queue up: if you click Insert mid-merge, the request waits until the merge closes, then drains. While one manual insert is running you'll see an **"Inserting X into queue sublist"** banner on the RANK tab.
- Cancel an in-flight manual insert with the **Cancel insertion** button on the RANK tab — the item bounces back to the To-be-inserted bucket (comparisons already made for that insert remain "spent"; use Undo to back them out).
- Forget drops the item permanently.

## Auto-insert (merge engine)

Each time `advance()` pops a new pair off the queue, it checks whether **binary-inserting the smaller side into the larger side** is cheaper than the full merge. Let `K` = visible count on the **smaller** sublist and `N` = visible count on the **larger** sublist (`K ≤ N`; order does not matter).

**Costs**

| Strategy | Formula | Notes |
|----------|---------|-------|
| Classic merge | `merge = K + N − 1` | Exact worst case for merging two sorted lists |
| Auto-insert | `insert = K · ⌈log₂(N + K)⌉` | Rank-blind upper bound per item on the small side |

**Cutoff:** auto-insert runs when `insert < merge` (strictly less). Implementation: `shouldAutoInsert` in `queueMergeSort.ts`.

When auto-insert wins, the engine installs an `AutoInsertFrame` instead of a normal merge frame. The smaller side becomes `pendingInserts` (FIFO, in rank order); the larger side becomes the `target` they get binary-inserted into.

The frame uses **rank-aware bound tightening**: each subsequent insert starts its lower bound at the previously-landed position + 1, because `pendingInserts` is in rank order. That gives a `Σ ⌈log₂(N + i)⌉` bound — in practice much tighter than the rank-blind worst case above. As that gap is realized, the progress bar **jumps forward**.

**Alternating bounds (small side ≥ 3 items).** Instead of draining best → worst, `pendingInserts` alternates the remaining endpoints: best, worst, 2nd best, 2nd worst, … (`[a, b, c, d, e] → [a, e, b, d, c]`, `alternateEndpoints`). Every landing then bounds all still-pending items from one side:

- a **best-side** landing (ranked above the next pending item) advances the lower bound (`lastInsertedPosition`), as before;
- a **worst-side** landing becomes the **upper anchor** (`upperAnchorId`), so later searches run in `[lastInsertedPosition + 1, upperAnchor − 1]`.

The anchor is stored by **id**, not index, because best-side landings shift its index in `target`. This matters most when the small side has outliers at both ends: a worst item that lands near the bottom no longer leaves the whole tail open for every middle item. It is the same strategy the insertion engine uses for pre-ranked runs. Frames saved before this change have no `alternatingBounds` flag and keep draining in rank order with a lower bound only.

**Minimum skew to trigger auto-insert** — for a given small-side size `K`, the smallest larger-side size `N` (with `N ≥ K`) where `insert < merge`:

| Small `K` | Min large `N` | `N / K` |
|-----------|---------------|---------|
| 1 | 3 | 3.0× |
| 2 | 6 | 3.0× |
| 3 | 11 | 3.7× |
| 4 | 18 | 4.5× |
| 5 | 22 | 4.4× |
| 6 | 26 | 4.3× |
| 7 | 37 | 5.3× |
| 8 | 42 | 5.3× |
| 9 | 47 | 5.2× |
| 10 | 52 | 5.2× |

Below these thresholds the pair uses classic merge (including ties, where `insert = merge`). Example: `K=1` needs the other sublist at **N ≥ 3** (`1 vs 2` ties; `1 vs 3` triggers). `K=2` needs **N ≥ 6** (`2 vs 5` ties; `2 vs 6` triggers).

The heuristic is conservative — it may skip auto-insert in borderline cases where rank-aware bounds would still win, because the insert formula is a worst-case upper bound.

Behavior notes:

- The banner on the RANK tab reads **"Inserting X into queue sublist"** for both manual and auto inserts. Auto-insert has **no Cancel button** — it's engine-driven, not a user request, and it always runs to completion. To opt out of auto-insert *as a sort strategy*, turn off **Auto-insert skewed pairs** in the gear menu (see below). To opt out of an individual item, hide it: the engine cancels the in-flight insert (if on that id) or drops it from `pendingInserts`.
- Hidden ids in the popped pair are **exiled to `toBeInserted[]` at install time** (same rule as the merge close), since auto-insert doesn't probe them.
- Hidden ids inside the popped `target` ride along until the auto-insert closes; then the **exile rule** applies (they end up in `toBeInserted[]`, not at arbitrary positions in the closed sublist).

### "Auto-insert skewed pairs" toggle

Gear menu → checkbox. **On** by default. When off, every popped pair goes through the classic merge. Useful if you'd rather work through a long ranked sublist via comparisons rather than blind binary insertion — but on average the heuristic is a clear win on skewed inputs.

## On the insertion engine

Used when you pick **Insertion sort** from the staged-panel split button, or when scratch is staged with "already in ranking order" and you start an insertion sort.

- One or more pre-ranked sublists seed a frozen `sorted[]`; any flat extras drain through `pending[]` and get binary-inserted FIFO.
- Each pending item costs up to `⌈log₂(sorted.length + 1)⌉` comparisons in the worst case; rank-aware bound tightening can do better in practice.
- Pre-ranked runs of three or more items insert in alternating best/worst order. Each landed endpoint tightens one side of the remaining binary-search window, which is especially useful when a run has outliers at either end. Whether a landing was on the worst side is decided by comparing its run rank with the **next pending item of the same run**, not the run's midpoint: hiding run items shrinks the run, which can move the midpoint past a worst-side item.
- On completion the slot normalizes to the same merge-engine `done` shape as every other finished sort.

## On the confirmation engine

Used when you pick **Confirm order** with exactly one ranked sublist staged (sort-result re-import is the usual case).

**Seed shape** — for `[1, 2, …, N]` in list order: `confirmed = [1]`, `candidate = 2`, `queue = [3..N]`, `phase = 'confirm'`.

**Confirm phase** — compare frontier (last confirmed) vs candidate:

- **Left / frontier pick** — candidate belongs after the frontier → append to `confirmed`, pull the next item from `queue` as the new candidate. One comparison, no insert.
- **Right / candidate pick** — candidate belongs inside the prefix → enter **insert phase** and binary-search its slot in `confirmed`, then resume the walk.

If every item is already in the right order, you only ever take left picks and finish in `N − 1` comparisons.

**Progress** — the bar uses a pessimistic worst-case bound (confirm + possible inserts ahead). The RANK banner's `{m} left` uses the optimistic item count (`queue` + current candidate).

**Completion** — like insertion, a finished confirmation sort normalizes to the canonical merge `done` shape for RESULT / "+ Add items" / share-link export.

## "+ Add items" after a sort completes (RESULT tab)

On a completed sort you can click **+ Add items** to add more items in one batch. Every finished slot is stored in the same canonical merge-engine `done` shape (including sorts that finished on the insertion or confirmation engine — those normalize at completion time), so the add-item options are identical regardless of how you sorted:

- **Individual items** → each new item enters the queue as its own singleton sublist and the slot re-enters RANK for merge sorting against the frozen ranking.
- **Pre-ranked list** (merge engine only on the Multiple tab; always available on the Sort results import tab) → the batch appends as one sublist to the back of the queue, same as "+ Add pre-ranked list" on LIST.
- **Create new slot** keeps the finished ranking recoverable; **Modify this slot** changes it in place (one Undo backs it out). **Don't ask again** remembers whichever action you choose.

Use **Settings → Databases → Advanced storage diagnostics → Clear saved confirmation choices** in Sorter to restore the prompts for editing completed sorts, confirming a ranking, starting over and deleting slots. This leaves your slots and other settings alone.

When adding items reopens a finished ranking, the progress bar starts at **0%** and measures only the new work. **Modify this slot** keeps the lifetime comparison count. **Create new slot** starts its counter at zero.

Adding items mid-sort keeps credit for completed work and updates the estimate of what remains. For example, if the bar shows 40 of 100 and the added items require 20 more comparisons, it changes to 40 of 120 (33.3%).

**Mid-sort** (not done): merge engine uses `addItem` / `appendPreRankedSublist`; insertion engine uses binary-insert `addItems`; confirmation engine does not support mid-sort adds.

## Re-sort a section (RESULT and LIST tabs)

On a completed sort, **Re-sort a section** (RESULT bottom bar, or next to **+ Add item(s)** on LIST) re-ranks one contiguous range of the ranking and leaves everything else in place.

1. Pick the range in the modal. Click a row to set the start and shift-click to extend, or type the **From** / **To** ranks. The whole list is a valid range.
2. Choose a method:
   - **Merge sort** — the range's items are shuffled and merge-sorted from scratch.
   - **Confirm order** — the range is walked in its current order with the confirmation engine, so an already-correct section costs only `n − 1` comparisons.
3. The slot's finished ranking is saved as a version first, so the pre-re-sort order is always recoverable from Version history. Starting the re-sort is one Undo step.

While it runs, RANK and RESULT show **"Re-sorting ranks X–Y"** and a **Cancel re-sort** button. Cancel puts the ranking from before the re-sort back. Items hidden or dismissed during the re-sort return to their old ranks, nudges to rows outside the range are undone, and items added during the re-sort move to Hidden (from there you can Reinsert them). When the last comparison is made, the re-sorted section is spliced back between the rows above and below it, and its comparisons are added to the slot's totals.

On LIST the re-sort is a split view, like the insertion context. The right side is the live sort of the section. The left side is the full ranking, with a two-row slot marking where the section will go back in. It stays in view while the right side scrolls. The rows outside the range on the left are dimmed:

- They can be nudged up or down and hidden or restored, but they can't be moved across or into the range.
- **↻** moves a row into the re-sort, where it gets ranked along with the section.
- Items hidden outside the range show **Restore** (back to their old rank outside the range) and **Reinsert** (into the re-sort) in the hidden list.
- Adding an item during a re-sort adds it to the section. Adding an item that is already outside the range is skipped like any other duplicate; if that outside item is hidden, adding it reinserts it fresh into the re-sort, like adding any hidden item. Use **Restore** in the hidden list to put it back at its old rank instead.

## Undo

Bounded ring of the last **50** actions. Pick, hide, unhide, add, reorder, break-apart, append — all undoable via `↑` or the Undo button.

## Progress stats

The header shows **`Comparison #N`** where N is the click you're about to make (1-indexed; switches to "Done · N comparisons" when finished).

### Progress bar

Merge and insertion estimate **comparisons remaining** using exact bisection, even when binary search jitter is on:

- **Merge engine** — for each upcoming pair of visible sizes `a` and `b`, the per-pair cost is **`min(merge, auto-insert)`** when auto-insert is enabled (and just merge cost when off): merge = `a + b − 1`; auto-insert worst case = `K · ⌈log₂(N + K)⌉` with `K = min(a, b)`, `N = max(a, b)`. We simulate forward through the FIFO queue (plus the in-flight `current` / `currentAutoInsert` / `currentManualInsert` frames) to compute the worst-case total remaining.
- **Insertion engine** — sum `⌈log₂(n + 1)⌉` for the current window and each pending item's projected window. Known rank bounds can reduce the estimate.
- **Confirmation engine** — each item requiring a decision gets an equal share of the bar. Corrections split that share between the rejection and the estimated insertion work.
- Merges can finish early, and known ranks can narrow search windows. Both can make the bar jump forward. Jitter can also make an insertion take longer than estimated.
- Adding items mid-sort retains completed work and recalculates the remaining estimate. Adding items to a completed slot starts a new round at 0%.

### "Binary search jitter" toggle

Gear menu → Slots → Sort options. **Off by default.** Turn this on to compare new items against a wider variety of ranked items. Each comparison can shift from the midpoint by up to 10% of the remaining search window in either direction: up to 10 places for 100 items, 3 for 30, and no shift below 10. The midpoint is still possible.

This applies to insertion sort, manual and automatic inserts during merges, and corrections during confirmation. It does not change ordinary merges or confirmation checks. The setting is local to the browser and affects only new comparisons. Undo and reload preserve the pair on screen.

The comparison estimate and auto-insert decision still assume exact bisection. With jitter, a search can take more comparisons than estimated, and the count may stay the same after a pick.

### "Show estimated comparisons left" toggle

Gear menu → Slots tab → sort options → checkbox. (The sort options collapse by clicking the divider above them; collapsed, they leave a `•••` row, and the state is remembered.) When on, the stat reads `Comparison #N · ~M left` where `M` is `comparisonsRemaining(state)`. Off by default — the bar is usually enough.

## Theme

Sun/moon button in the toolbar toggles light ↔ dark mode. The choice is persisted to `localStorage` and applied to `<html data-theme="…">` on every page load. There is no auto-follow-system mode; pick the one you want.

## Save slots

Each tab autosaves to the slot loaded in that tab. Opening a different slot in another tab does not redirect those saves.

The app keeps up to **30 named save slots** in your browser. One slot is **active** at a time — it's the one getting the live autosave and undo ring. Other slots are frozen snapshots you can resume any time from the gear menu.

### How slots work

- **Refresh = back to START.** Refreshing the page never auto-loads a session. You always land on the START tab and re-enter a sort explicitly.
- **Last used Resume CTA.** When there's a previously-active slot, START shows a "Resume *[name]*" card at the top — one click and you're back where you left off. The CTA hides itself when you're already sorting in something.
- **Full slot list lives in the gear menu.** Open the ⚙ menu in the toolbar to see every saved sort, switch between them, rename them in place, or delete them. Pinned slots appear first, in the order they were pinned (pin A, B, C shows A B C; unpin B and pin it again for A C B), so using a pinned slot doesn't reshuffle them. Unpinned slots follow, most-recently-touched first. A slot's **v{n}** badge counts its recorded versions, plus one while a re-sort of a slot with earlier versions is in progress; click it to open that slot's read-only **Versions** list on top of the menu.
- **New sort = new slot.** "Start sorting" (scratch or pre-ranked) or "Load save file…" always mints a new slot and activates it. Your previous slot stays intact and selectable from the gear menu.
- **Switching slots** (Resume button in the gear menu) flushes the outgoing slot's autosave and loads the incoming one, including its undo ring.
- **Rename** by clicking the slot's name in the gear menu and editing in place. A dotted underline on hover marks names as editable; Enter commits and Escape cancels.
- **Delete** with the × in the slot row. Deleting the loaded slot drops you back at START.
- **Download backup** with the ⬇ button in the slot row — exports that slot's JSON without switching to it. Handy before deleting or before hitting the cap.
- **Pin (★)** in the slot row marks a slot as exempt from automatic eviction. Pinned slots show a pin icon before their name. They are NEVER touched by the slot-cap eviction modal's "Delete oldest" path OR by the safety-net eviction that fires when autosave hits the browser's storage quota. Use it to protect sorts you care about long-term while letting the app freely evict scratch work. Pin position is stored as `pinOrder` (renumbered 0…n−1 on every pin/unpin; slots pinned before it existed are backfilled once at startup in their previous recency order). Pins are local-only: they don't change `updatedAt`, so they never mark a cloud-synced slot as pending, and slots added by a merge restore arrive unpinned.
- **Cap of 30.** Once you're at the cap, creating a new slot pops the `SlotCapConfirmModal` listing the oldest *unpinned* slot that would be deleted; you can Cancel, "Download oldest first" (saves a JSON of the victim, then continues), or "Delete oldest & continue". If every slot is pinned, the cap blocks the mint entirely and surfaces a banner — unpin or delete to make room. On the rare safety-net path where the storage layer still has to evict (e.g. multiple paths race to cap), a toast banner names what got deleted.
- **Migration.** If you used a previous build of this app (single autosave under `sorter:v1`), it's auto-converted into your first slot on next launch — nothing is lost.
- **Manifest repair.** If localStorage's manifest blob ever becomes unreadable (corrupted JSON, partial write from a crash), the boot path scans for any remaining slot blobs and rebuilds a fresh manifest from their contents. A one-shot banner reports how many slots were recovered. Slot names from the rebuild come from the items themselves (since the original metadata was lost with the manifest); rename as needed.

### Multi-tab coordination

The app can be open in multiple browser tabs at once. We use the browser's `storage` event to keep them loosely in sync:

- **Manifest changes** (create / delete / rename / pin in another tab) refresh the slot list silently in this tab.
- **Same-slot edits** in another tab — i.e. you've been sorting the same slot in two tabs at the same time — pop a "Another browser tab updated this slot" banner here with a **Reload** action. Reload discards this tab's in-flight autosave (so it doesn't clobber the other tab's writes) and re-reads the slot blob from disk. Dismiss keeps the in-memory state and lets the next autosave overwrite the other tab (last-writer-wins).
- The banner only shows when this tab has in-memory state for the affected slot. Without state, the next visit naturally reads the fresh blob.

### Storage quota recovery

If autosave hits the browser's localStorage quota (you'll typically only see this after years of accumulated slots), recovery runs in two stages before surfacing a hard failure:

1. **Trim the undo ring.** Drops the oldest half of the undo entries on disk AND mirrors that trim in-memory so the next write doesn't immediately re-grow the on-disk ring.
2. **Evict the oldest non-pinned non-active slot.** Same rule as cap eviction — pinned slots are protected. A toast banner names what got deleted.

If neither stage frees enough room (every slot is pinned, or the single remaining slot still doesn't fit), a persistent danger banner appears: "Autosave failed — browser storage is full." Your work continues in-memory for the session; pin / delete a slot or Download the current sort to a JSON file to recover.

### Autosave (per-slot, in `localStorage`)

When available, the app writes the active slot's full session (items, progress, undo ring) to `localStorage` automatically:

- Debounced 500ms after every change.
- Forced flush every 10 seconds OR every 20 comparisons of continuous activity.
- Synchronous flush on tab close / refresh / backgrounding.

Worst-case data loss in a hard crash: ≤20 comparisons OR ≤10 seconds of clicks. Zero in normal exits.

### Toolbar Save vs. Download

Save, Download, the theme switch and Settings stay visible as you scroll. Switching to LIST, RANK or RESULT starts at the top. Clicking the active tab keeps your place.

- **Save (`💾`)** — force-flushes the autosave for the active slot to in-browser storage *right now*, bypassing the debounce. Shows a brief `✓ Saved` tick on success. Disabled under `file://` where localStorage isn't available; use Download in that case.
- **Download (`⬇`)** — downloads a JSON file (`sorter-YYYYMMDD-HHMM.json`) containing the active slot's full session. Works everywhere including `file://`.

### Load

Gear menu → "Load save file…" → pick a previously-downloaded JSON. It's imported as a brand-new slot (auto-named from the file's basename) and activated.

**Restore from backup…** loads a whole archive, either merged into your slots (colliding ids get fresh ones; imported slots arrive unpinned) or replacing them (a full restore, pins included).

You can also **drag a file onto** "Load save file…" or "Restore from backup…" in the gear menu. The file is sniffed first: dropping a backup archive on Load (or a single-slot save on Restore) is rejected with a message pointing at the right target instead of failing halfway through the import.

### Tiered rankings

A tiered ranking is still one ordered list. Each divider shows the tier name and item count, such as `9.5 (35)`. On LIST and RESULT, the current divider stays visible as you scroll.

On a finished ranking, open **Manage tiers** at the bottom of LIST or RESULT:

- **Create tiers.** Add the first label, then enter a name and starting rank for each new tier. For example, add `10`, then start `9.5` at rank 16 to keep the first 15 items in `10`. The preview shows the items on either side of each divider. You can rename or merge tiers and leave a tier empty. Choose **Apply** to save.
- **Convert placeholders.** If you used items such as `---9.5---` as separators, choose **Convert selected rows to dividers** before adding any tiers. Check only the rows to replace. If items precede the first divider, name their tier too. Check the ranges before applying.
- **Adjust a boundary.** On LIST, click a divider's arrows to transfer one item per click without changing the ranking order. Scroll back to the divider to see its arrows if it is floating. An item's arrow at a boundary moves it into the adjacent tier without changing its overall rank. Undo reverses one step.

**Gear → Slots → Sort options → Show rank within tier** is off by default. Turn it on to see the tier rank first and the overall rank in parentheses on LIST, RESULT and in version history. For example, `1 (44)` means first in the tier and 44th overall. This setting does not change the ranking or exports.

Candidates and hidden items do not count toward tier sizes. When confirming or inserting, pick the title to put it above a divider, or pick the divider to put the title below it. Dividers do not take up ranks. A section re-sort compares only dividers between the selected titles. Tier sizes follow the new positions of those dividers. In split lists, each heading counts only the titles shown in that group.

Ranking links retain tiers; template links do not. Markdown and text exports group items under tier headings. [CSV](#csv-format) stores each ranked item's tier label. Use JSON to keep empty tiers, tier IDs, undo and version history.

### Version history

A finished sort keeps a history of its rankings in the slot save (`versions`, oldest first), so downloads, backups and cloud copies carry it too.

Each version preserves its tier labels and counts. Expand it to see the read-only ranking. **TIER** counts items that changed tiers independently of rank movement. For example, moving a divider past an item can show `9 → 9.5` without a rank change. Edit tiers on the current ranking only.

- **When versions are recorded** — automatically when a sort goes from in-progress to **done** (only if the ranking differs from the newest version), and when you press **Save version** on the RESULT tab. Undoing the action that finished the sort removes only the version that action created. Loading a finished save that has no history seeds one baseline version.
- **Start over as a new version** — RESULT → **Start over** offers **Create new slot** (the default; the finished slot is left as-is) or **New version**. The latter freezes the current ranking as a version (named after the slot if it has no name yet), then restarts the same slot with the same items seeded in their previous order (landing on LIST). When the new sort finishes it is recorded as the next version, so the history shows how the re-sort differs. The old comparisons are not kept (only the ranking), but ↶ Undo returns to the finished sort. "Don't ask again" remembers either choice independently of adding items.
- **The Current version** — edits to a finished ranking (reordering on LIST, adding items) don't record one version per move. Instead the newest version is a **live** version that is updated in place when you stop editing: switching tabs or slots, hiding/closing the page, reopening the sort, or pushing to the cloud. Save version freezes it; the next edit starts a new live version. Only the newest version can be live, and an identical ranking is never appended twice.
- **Versions (N)** on RESULT opens a read-only list, newest first. You can also open it from a slot's **v{n}** badge or, during a sort, from gear → **Version history…**. Each row shows the name or date, item count and changes since the previous version. **Current** marks the live version. Hover over a name for its date.
- **Compare versions.** Hover over a summary to see tier changes first, then the biggest moves and other changes. The preview lists up to 10 changes here or 30 on the Version history page. Expand a row to see the full ranking, rank and tier changes, and **NEW**, **RENAMED** and **REMOVED** items.
- **Version names** — on the Version history page, type a name into a version's name field (its placeholder is the full date and time). The name saves when the field loses focus or on Enter; Escape reverts; clearing it removes the name. Named versions are drawn brighter than unnamed ones.
- **How moves are counted** — gear → Slots tab → **Movement summary** (persisted):
  - **Moved items** (default) counts only items whose order against the others changed. An item stays only if it is in place in *every* longest run of items kept in the same relative order, so one long move is one move (A B C D → B C D A is `A ↓3`, not 4), and both sides of a swap count (A B → B A is `B ↑1, A ↓1`). The ↑/↓ delta is the item's shift among the items both versions share.
  - **Raw changes** counts every item whose rank number changed, including ones that only slid to make room.
  - The setting shapes the summaries and the ↑/↓ counts only. Expanded rankings always show each item's raw rank change; under **Moved items**, changes that are only make-room shifts are faded.
- **Version history page** — right-click **Versions**, or gear → **Version history…** (finished sorts only). Stage other copies of the same sort (other slots, cloud saves, or dropped/picked JSON files), edit each version's date (shown as the day; click to expand to date and time), then apply. Browser and Drive slots import only the checked versions. If none are checked, only the newest version is imported, or the current ranking if there is no history. JSON files include their full history. The merge sorts everything by date (existing versions win date ties, compared to the second since a date can't be edited more finely), **drops any version whose ranking matches its direct predecessor**, assigns fresh ids, and freezes imported live versions (another save's live version is archived history here). Rows the merge would drop are badged **Duplicate** and faded before saving, as are versions you've marked for removal. **The newest version after saving becomes the sort's ranking** (undoable): importing a newer version or deleting **Current** restores that ranking, and items it lacks are hidden so they can be reinserted.
- **Snapshots are self-contained** — each version stores its ranked ids, its candidate ids, plus each item's label/image/url at that time, so a version still renders after the item is edited or removed from the sort.
- **Importing versions into Bump Chart** — a panel's **Sort results** importer lists a selected save's versions as a checklist, all checked by default. Each checked version becomes **its own timeline column** in date order. Columns use the version name when available, otherwise the date and, for versions on the same day, the time. The first fills the clicked panel if it is empty and the rest are inserted right after it. On a completely blank chart, importing two or more versions from an earlier panel drops the empty Current order left after them, so the newest version becomes Current order; importing from Current order, or into a chart with anything staged, leaves every panel (including blanks) alone. Unchecking every version imports the save's current ranking instead. Other importers (sorter "+ Add items") always import the current ranking.
- **Open in Bump Chart** — the button at the bottom left of the Version history page opens Tools → Bump Chart in the same tab, with every saved version of the sort staged as its own column, oldest first. If the chart already has orders, it asks whether to **Replace** them or **Add after** them (each version becomes a new trailing order); **Cancel** leaves the chart unchanged. The button is hidden while the page has unsaved changes.

### Keeping a history that includes candidates

Versions record the placed ranking and the sort's [candidates](#candidates); hidden items and items waiting to be inserted are left out. To track AniList favourites that aren't in your main sort, maintain a second slot whose versions are the **full list**: the placed items, then the candidates in the order you added them. AniList favourites hold that list, because new favourites are added at the end. The snapshot below records the whole list as ranked; use **Move items to candidate list** on the new slot to split off the candidates before recording it.

1. **Snapshot.** On START → Import from AniList, load your favourites (**Refresh** or **Use cached favourites**), select all, tick **Ranked**, stage them and start. The new slot is already finished and holds the full list.
2. **Record.** On the candidate slot's Version history page, stage that slot, set the staged row's date to the snapshot date, and save. An unchanged list is badged **Duplicate** and skipped.
3. **Update AniList when the placed section changes.** In Tools → **Reorder Favourites**, use **Import sort results** with your main sort's slot, then save. The placed items move to the top in their new order; the candidates keep their order after them. Then repeat steps 1 and 2.

Notes:

- Placed items that are not AniList favourites are ignored by Reorder Favourites (it warns), so they would be missing from the snapshot. Check that the placed section matches the main sort before recording.
- AniList favourite order is the only record of the order you added candidates in. Reordering the candidate section on AniList loses it.
- Load a rebuilt candidate history as its own slot instead of merging it into an existing one. A merge keeps both copies of a version whose order changed, because existing versions win date ties and only identical rankings are dropped.

## Share link

On the RESULT tab of a completed sort, the **Share link** button generates a URL that encodes the final ranking in its hash fragment (`#share=<base64url-payload>`). Anyone who opens the link in any browser sees a preview overlay and can import the ranking as a new slot in their own browser.

- **Encodes only the final ranking** — labels, URLs, and image URLs in rank order. Sort history, hidden items, undo ring, and engine state are intentionally NOT included. The recipient gets a frozen, done sort they can re-rank by hitting Start over.
- **Candidates** travel with a **Final ranking** link in an optional `c` list and arrive as the recipient's candidates; builds that predate it ignore the list. A **Starting list** link adds them to the items the recipient sorts.
- **Copy and CSV export** on RESULT list candidates after the ranking: Markdown and Text under a **Candidates** heading, and CSV as extra rows whose fourth cell is `candidate`.
- **Nothing is sent to a server.** The hash fragment never leaves the user's browser unless they paste the URL somewhere else. The encoder runs entirely client-side; the decoder runs entirely client-side at boot.
- **Size**: the modal shows the payload size in KB and warns above ~50 KB ("may fail to paste in some chat / mail apps") — at that point Download the JSON instead and share the file. Practical ceiling is browser-dependent but generally past 100 KB the hash will still work in URL bars, just not necessarily in every paste destination.
- **Bad / hand-edited payloads** decode to null; the recipient sees a "share link was broken or unreadable" toast and the bad hash is cleared from the URL so a refresh doesn't keep re-prompting.

## Anime to Anime — gameplay

Only the first filmography selection counts while a voice credit is loading. Leaving the staff page cancels the pending hop. If a filmography refresh fails, the previous credits and refresh date stay together.

A side game (separate page; see [how to open it](#anime-to-anime-separate-page)) where you connect a **Start** anime to a **Goal** anime by hopping through the AniList graph in your local cache: *"Connect start → goal through voice actors and optional production staff."* You first import some lists on the main Sorter (START → AniList) to populate the cache.

### Setup

Pick a **Start** and a **Goal** (they must differ), then **Start round**. Each endpoint can be filled by:

- **Random from cache** — a random anime already in your local DB
- **Random from AniList** — a random anime from the API
- **Search** — `Title in cache or AniList…` (searches the cache first, then the API)
- **AniList ID** — paste an id and **Load**
- **Swap start and goal** — the arrow button (available in setup and mid-round)

Before starting a round, use the **ⓘ** button at the top right of either poster to view the selected anime's details.

Round rules are **snapshotted** when you press Start round — changing them mid-round only affects the next round. Setup shows the cache size (e.g. *"1,234 anime in local cache."*).

### Round rules & modes (gear → Settings)

- **Production credits** *(on by default)* — show a **Production** staff section on anime pages and allow hopping through production staff.
- **All production roles** *(off; needs Production on)* — when off, only **key** roles (Director, Character Design, Script, Music, …); when on, every credited role.
- **Franchise relations mode** *(off by default)* — show a **Related anime** section and allow direct anime→anime hops via AniList relations (sequel, prequel, side story, …). Each relation hop costs **1 link**.
- **Show page — voice cast** — radio choosing whether cast rows show the **voice actor photo** (default) or the **character photo**.

Titles/names follow the shared [Display names](#display-names-titles--staff-names) preference and relabel the path trail live.

### Playing a round

You move between **anime** nodes and **staff** nodes:

- From an **anime**: hop via a **Voice actor** or **Production** staff member (→ staff node, **free**), or a **Related anime** when franchise mode is on (→ anime node, **1 link**).
- From a **staff** member: hop via their **Anime Voice Roles** or **Anime Staff Roles** filmography (→ anime node, **1 link**).

Notes:
- **Links used** counts every anime→anime hop, **including revisits**; staff hops are free. The header shows `Links used: N`.
- **Filter list…** does an in-round text search over the current hop list (names, titles, roles, relation types). There is **no** "only on my list" restriction — any cached show is fair game.
- The **path trail** shows your route with distinct anime vs staff styling; hovering an edge shows how you hopped (character/role, production role, relation type). **Middle-click** any anime/staff/hop opens its AniList page in a new tab.
- Cast/relations/filmography are fetched into the cache on demand; each section has a refresh (e.g. *Refresh cast from AniList*).
- **Give up** (with confirm) ends the round early; clicking the header title offers **Leave this round?** to return to setup.

### Win / give-up screen

Reaching the Goal shows **Goal reached!** with **Links used** and the path taken; giving up shows **Round ended** with **Links used before giving up**. From here you can:

- **Share Results** (copies a summary like `Anime to Anime: {start} → {goal} in N link(s) used` plus the path and page URL) — the button ticks to **✓ Copied**.
- **Shortest path (cached)** — runs a BFS over your cached graph (respecting the active round rules) to see whether a shorter route exists. After a win it's capped at the links you used (*"Shortest in cache: X link(s) · Your path: Y link(s)"*); after a give-up it's an unbounded search. If nothing is found it suggests expanding more shows/staff or changing rules.
- **Play Again** — returns to setup with your Start/Goal still selected (press Start round again).

## Anime Tools — tabs

The toolbar remembers the last tool you used in each category:

- **Queries** — Shared Credits, Shared Staff, Franchise Scores.
- **Insights** — Adaptation Scores, User Scores, Stats, Activity Summary, Favourites.
- **Management** — Reorder Favourites, Update List Entry.

Seasonal Scores, Weekly Calendar and Bump Chart have their own tabs. Hover over a category to see its tools without switching. Click an inactive category to return to its last tool. Click the active category, click ▾, right-click or press ↓ to keep the menu open. Turn off **Gear → General → Group tools by category** to show all 13 tabs.

The page remembers the active tool in `localStorage` (`anime-tools-active-tool`). Every tool shares a few behaviors:

- **Username fields** remember the last successful AniList username (`withLastAnilistUsername`) and offer a **↻** button beside the input to force-re-import list data into the cache (what each tab imports is tab-specific — see [Tools: ↻ refresh](#tools--refresh-beside-username)).
- **Display names** (romaji/english/native titles, full/native staff names) relabel cached result rows live when you change the preference in the gear menu.
- **AniList rate limits** — a top banner counts down when the API returns `429`; long-running compares can be cancelled mid-run.
- **Anime format chips** (Stats, Weekly Calendar, and the Sorter's AniList import) have **Select all / Clear** actions.
- **Every option selected = no filter.** A chip with everything selected isn't highlighted and keeps items missing that field (no genre, format, year, studio, airing status, …). Exceptions stay highlighted because selecting everything still narrows: the Sorter's **genre** chip (genres AND together) and cast-based chips (**voice actor**, **appears in**, **voiced in**), which drop items with no cached cast.
- **None selected** keeps each chip's own meaning. On the Sorter, Seasonal genre / format / year and Stats gender it means no filter. On chips where it hides everything (list status, airing status, format, source, roles, studio type, activity type in Seasonal, Stats, Weekly Calendar, Franchise and Adaptation Scores), the empty chip is highlighted.
- **Form persistence** — each tab saves its own settings to `localStorage` (textarea contents, toggles, filters) so reopening the tool restores your last setup. Per-tool "Clear" buttons wipe only the main text input, not every toggle.
- **OAuth for writes** — read-only tools work with any public username; **Update List Entry** requires you to be signed in as that user (gear → Database → Sign in to AniList). See [AniList accounts](#anilist-accounts).

### Refresh and click conventions (app-wide)

**Middle-click never refreshes data.** Anywhere the UI mentions middle-click, it only opens the item's AniList page in a new tab (or, for character/studio favourites with no detail panel, middle-click is the *only* way to reach AniList). It does not hit the API, bust caches, or change SQLite.

**Right-click** is used in a few places to force a live re-fetch instead of reading cache. There is no general middle-click refresh pattern.

**Stale cache (>90 days)** — graph expansions (cast, staff filmography) and imported user lists are **served from SQLite until you explicitly refresh**. Normal tool runs only auto-fetch when data is **missing or incomplete** (`fetchedAt === null`), not because a timestamp is old. Use ↻ beside the username, detail-panel ↻, or right-click on the tool's run button to pull fresh data. Detail panels still turn the ↻ button amber when cached cast/filmography is >90d old.

#### Tools: ↻ beside username

Left-click only (right-click does nothing). Always `forceRefresh` — a full wipe-and-rebuild import for the selected types, then a scoped **source-metadata repair** for that type only (batched `media(id_in: …)` requests, 50 ids each, for listed rows missing `source_fetched_at` or `id_mal_fetched_at`). One refetch fills both markers; once set, rows are skipped even when AniList's value is genuinely null.

Multi-user tabs (**Seasonal Scores**, **User Scores**) have a ↻ on each user chip instead of one beside a username field.

| Tab | ↻ refreshes |
| --- | --- |
| **Seasonal Scores** | That user's anime list only (`mal:` users re-fetch their MAL list) |
| **User Scores** | That user's anime or manga list (the selected media type) |
| **Shared Credits** | Anime list only (each include/exclude username field has its own ↻) |
| **Shared Staff** | *(no username field — no ↻)* |
| **Favourites** | Anime list + manga list + character/staff favourites |
| **Franchise Scores** | Anime list + manga list |
| **Adaptation Scores** | Anime list + manga list |
| **Stats** | Anime list or manga list (matches media type) |
| **Weekly Calendar** | Anime list only |
| **Activity Summary** | No ↻. Use **Refresh activity** to update the activity archive and current scores. |
| **Update List Entry** | *(no ↻ — username field only)* |

Manga refresh uses the same `MediaListCollection` import as anime (~2–3 API requests per thousand entries). Favourites refresh also re-imports both favourite lists and busts the favourites Analyze session memo.

The **Favourites** tab also has an optional **favourite rank** chip. Setting it to `N` trims both the favourite-character and favourite-staff inputs to ranks `1–N` before role expansion, scoring, percentages, gender/role groups, birthdays, and series aggregation. The chip is off by default, and each normalized AniList username keeps its own saved limit.

#### Tools: primary action buttons

Most run buttons are **left-click = use cache** (import only if missing or >90 days stale), **right-click = force live re-fetch** for that run. Implemented via `onContextMenu` on the submit button — middle-click on these buttons does nothing special.

| Tab | Button | Left-click | Right-click |
| --- | --- | --- | --- |
| **Seasonal Scores** | Compare | Read each user's seasonal list from DB; import anime list only if stale/missing; one-time anime source/MAL-id repair if needed | Force anime list re-import for every user, then chart from fresh DB rows |
| **User Scores** | Compare | Load each user's list for the selected media type from DB; import only if never cached | — |
| **Shared Credits** | Compare | Resolve staff ids; read cached filmographies; import anime list if username filter needs it and list is stale | Same, but force-refetch every input staff's filmography from AniList |
| **Shared Staff** | Compare | Resolve show ids; read cached cast/staff from DB | Same, but force-refetch cast expansion for every input show |
| **Franchise Scores** | Trace | Walk relations from seed; read cached relation graph + user anime/manga lists (import if stale) | Force anime + manga list re-import and bust relation-graph cache for the walk |
| **Adaptation Scores** | Compare | Scan list entries for SOURCE/ADAPTATION relations; read cached relation graph + user anime/manga lists (import if stale) | Force anime + manga list re-import and re-fetch relation edges for every scanned entry |
| **Stats** | Run | Read list from DB (import if missing/empty); lazy-expand cast for VA/Staff when needed | Force list re-import; on VA/Staff aggregation also expands cast for filtered pool |
| **Stats** | Expand all cast | *(left-click only)* Force cast expansion for every entry in the current cached pool | — |
| **Weekly Calendar** | Run | Read user list or season catalog from DB (import list if missing) | Force anime list re-import, then chart |
| **Activity Summary** | Load | Show saved activity without scanning the feed | — |
| **Favourites** | Analyze | Read favourite chars/staff from DB; ensure anime+manga lists if stale; use cached character/VA role expansions when present | Re-import favourite character + staff lists and force both anime + manga list imports; **does not** force per-character graph expansion |
| **Favourites** | Expand Roles | *(left-click only)* Force full character-media + VA-filmography expansion for every favourite, then rebuild the report — slow by design | — |
| **Update List Entry** | Save | `SaveMediaListEntry` mutation (no right-click refresh) | — |

Result links in Tools (show titles, staff names, season column headers) follow the same rule as elsewhere: **left-click** opens the detail modal where one exists; **middle-click** opens AniList.

#### Main Sorter (LIST / RANK / RESULT)

| Control | Left-click | Middle-click | Right-click |
| --- | --- | --- | --- |
| Thumbnail / **ⓘ** on LIST or RESULT | Open detail panel (AniList media/staff only) | Open AniList page | — |
| **ⓘ** on RANK comparison card | Open detail panel (does not count as a pick) | — | — |
| Comparison cards on RANK | Pick (merge/insertion) or asymmetric confirm layout (confirmation — see [Confirmation layout](#confirmation-layout-rank-tab)) | — | — |

#### AniList detail panels (media & staff)

| Control | Left-click | Middle-click | Right-click |
| --- | --- | --- | --- |
| **↻ Refresh** in panel header | Re-fetch basic info plus cast/staff/relations (media), or basic profile plus filmography (staff), into SQLite | — | — |
| Cast / production / VA names | Open staff detail panel | Open that person's AniList page | — |
| Staff filmography row | Open media detail panel | Open that show's AniList page | — |
| Character names (media cast) | — | Open character's AniList page | — |
| Modal backdrop / **✕** | Close panel | — | — |

On first open, panels **lazily expand** missing graph data (no full-panel spinner if metadata is already cached). The **↻** button turns amber when cached cast/staff/filmography is older than 90 days.

#### Anime to Anime

| Control | Left-click | Middle-click | Right-click |
| --- | --- | --- | --- |
| Current anime title / relation chips | — | Open AniList anime page | — |
| Path step **bubble** (result screen) | Open media detail panel | Open AniList page | — |
| Path step **title** (multi-show slot) | Open alternate-show picker | Open alternate-show picker | — |
| VA / filmography hop arrows | Take the hop | Open linked character page(s) on AniList | — |
| **↻ Refresh cast** (play screen, left-click) | Force re-expand cast (anime round) or filmography (staff round) for the current pick | — | — |
| Random-user list loader (user icon) | Load list from cache / import if missing | Force full list re-import | — |

#### START → Import from AniList

| Control | Left-click | Notes |
| --- | --- | --- |
| **Import anime / manga** | Full `MediaListCollection` import for that type | Button reads **Reimport …** when a cache already exists; still a full wipe-and-rebuild |
| **Use cached list** | Load preview from SQLite only | No network |
| **Refresh …** (favourites type) | Import that favourites collection | Separate from list import |
| **Use cached favourites** | Load from SQLite only | No network |

Gear → Databases **Push/Pull** syncs the whole `anilist.sqlite` file; it is not the same as per-user list refresh above.

### Shared Credits

Given one staff/VA name per line (names or AniList ids), find anime they appear in together.

- **Role mode** — **Voice** (character + VA credits) or **Production** (staff credits).
- **Min shared** — optional minimum number of input staff that must share a show (default: all).
- **Main roles only** — voice mode: MAIN/SUPPORTING characters only.
- **Username include / exclude** — cross-reference against a cached user list (only shows on / not on that list).
- **Diff mode** — per-staff blocks listing each person's shows instead of a wide comparison table.
- **Oldest first** — sort result rows by start date ascending.

Results open media/staff detail modals from title or name links.

### Query staging and name resolution (Shared Credits + Shared Staff)

Both tools keep a **staged list** under the textarea. **Add to staged** moves the textarea lines into it (case-insensitive duplicates are skipped); lines still in the textarea show as faded **pending** rows and are included in Compare after the staged ones. The staged list persists with the tool's form.

**Commented-out lines** let you keep queries in the textarea without running them. A line whose first non-space characters are `//` is skipped, and so is a block from a line starting with `/*` through the first line ending in `*/` (an unclosed block runs to the end). Comments only count at the start of a line, so titles like `.hack//Sign` or `Fate/stay night` are still read as queries. **Ctrl+/** (**⌘+/** on macOS) toggles `// ` on the caret line or every selected line, and the browser's undo still works. **Add to staged** leaves the commented lines in the textarea, and clearing the staged list puts its queries back above them.

Each row shows what the query resolved to (thumbnail + AniList name/title), **new** when nothing is cached yet, or the search error. Resolutions are cached for **30 days** per normalized query (session memo + IndexedDB tools cache; keys `shared-credits:query:<query>` and `shared-staff:query:<query>:<sort>`, and Shared Staff keys include the popularity/search-match sort because it changes the top hit). Opening the tool only reads the cache, so it never searches AniList on its own. The per-row ↻ re-searches that one query, and right-click Compare re-searches every query. The 30-day TTL is a trade-off: a title → id match rarely changes, but popularity-sorted searches can drift when a newer sequel overtakes the original.

Two queries that resolve to the same person (e.g. a nickname and the full name) are de-duplicated by id before staff names and filmographies are fetched, so the comparison doesn't break on duplicate ids.

### Shared Staff

Given one anime title or AniList id per line, compare shared studios, production staff, and voice actors.

- **Sort by popularity** — order comparison sections by AniList favourites count (default on).
- **Ignore related** — do not expand relation-linked anime when resolving a single show input.
- **Include all** — union mode: list every entity from any input show and leave cells blank where a show lacks that credit. Off (default) = intersection: only entities present in **every** input show.
- **Top matches** — when exactly one show is entered, also surface the top N other cached anime that share the most staff (1–20, default 5).
- **Show all production roles** — gear menu → Settings (off by default; when off, only key production roles like Director / Script / Music — same idea as Anime to Anime).

Sections: Studios, Production, Voice actors. Single-show mode also lists category top-match suggestions.

### Seasonal Scores

Chart one or more users' AniList scores across seasons.

- **Users** — an inline chip list (same component as User Scores): type a name and press Enter or **Add**, ↻ on a chip re-imports that user, × removes it. The input suggests previously used names from a history shared by every multi-user tool (`anime-tools-user-history`, most recent first, up to 50). Arrow keys pick a suggestion, and **Shift+Delete** forgets the highlighted one.

- **Season mode** — **All seasons** (`allseasons`, default for new users), **Current year all** (`all`), or **Custom** (free-form season textarea grammar, e.g. `2024 spring`, `2023`).
- **Year / seasonYear filters** — select any set of years, including non-contiguous years, then fine-tune the first and last season. The season slider is rebuilt as Winter → Spring → Summer → Fall for each selected year and omits unchecked years entirely.
- **Skip empty** — hide season columns with no rated entries.
- **Airing notes only** — only include shows whose list notes contain an airing marker.
- **Include planning** — show PLANNING entries (mirrors PLANNING on the status chip). Off by default; the status chip defaults to every other status, including DROPPED.
- **Span airing seasons** — bucket shows by broadcast start/end overlap with each season window instead of AniList's single `season` tag.
- **Genre / format chips** — multi-selects over the loaded shows (empty = all). A show passes the genre chip when it has **any** selected genre. Chip labels show `name (count)`, and each chip's counts reflect the filters applied before it (year → seasonYear → list status → genre → format → source).
- **Watch dates chip** — the sorter's watch dates chip, matched against each user's entry for the show. With several users it gets a **One person** / **Everyone** mode like the score chip. MAL users' dates come from the list's start / finish dates.

Columns show rated count, column average, and per-show scores (green > 80, pink < 70). Unrated on-list cells show a status letter instead: **P** planning, **W** watching (anime `CURRENT` / `REPEATING`), **R** reading (manga `CURRENT` / `REPEATING`), **H** paused, **D** dropped. Season headers link to AniList season browse URLs.

Lists are read from the imported DB (see [Tools: primary action buttons](#tools-primary-action-buttons)), memoized per user for the session.

#### Multiple users

Filtering happens in two stages, because some filters belong to a person and others to a show:

1. **Per entry** — list status (and **Include planning**) plus **Airing notes only** are applied to each user's own entries, since status and notes belong to that user's list entry.
2. **Merge** — entries are grouped by AniList media id into one show per row.
3. **Per show** — year, seasonYear, genre, format and source filters run on the merged shows, then the score and watch dates chips check the merged show's per-user entries.

Merged values:

- **Show score** = mean of the users who **rated** it, rounded to 0.1. With **Show repeats** on (gear), each rater is weighted by their watch count (`repeat + 1`). Users who have the show but didn't rate it don't pull the mean down.
- **Repeat count** = total watches across users − 1 (shown as `×n` when repeats are on). Hover `×n` to see who watched it, e.g. `robert ×2, alexp, mannerpots (P), dan ×3 (H)`. Repeats show as `×k`; only Planning **(P)**, Paused **(H)** and Dropped **(D)** get a status letter.
- **Status letter** (nobody rated it) = the most active status present: watching > repeating > paused > planning.
- **Column average / rated count** treat each merged show as one rated item (its merged score), so a show that three people rated counts once, not three times. With repeats on, the show is weighted by its total watches across users.
- **Score hover** lists the status counts (`2 completed, 2 rated, 1 watching, 0 planning`, plus paused when non-zero), then one `user: score` (or status) line per user.

#### MyAnimeList users (`mal:username`)

An undocumented-in-the-UI extra: add a chip named `mal:<MAL username>` to include a **public MyAnimeList list**. The only in-app hint is the hover text on the **Seasonal Scores** heading in the gear menu. AniList usernames can't contain `:`, so the prefix can't collide with a real AniList user.

- **Fetching** — the official MAL v2 API `users/{name}/animelist` (`limit=1000`, `nsfw=true`, with list status, season, dates, media type, source, genres and cover), following `paging.next` until done. It goes through the same MAL client id / `VITE_MAL_PROXY_URL` proxy as the other MAL features. Results are memoized per session (`seasonal:mal:<name>`), and the chip's ↻ busts the memo. Errors: unknown user → `MAL user "x" not found.`; private list → `MAL list for "x" is private.`.
- **Mapping** — MAL statuses map to AniList ones (`watching → CURRENT`, `on_hold → PAUSED`, `plan_to_watch → PLANNING`, `dropped → DROPPED`). Scores are ×10 onto AniList's 0–100 scale (MAL `0` = unrated), and media type, source and genres are translated so the existing chips work.
- **De-duplication** — AniList rows store `idMal` (migration 014, `media.id_mal` + `id_mal_fetched_at`). A MAL entry whose id matches a show **on one of the compared AniList users' lists** merges into that AniList show, and the AniList title, cover and link win. Shows found only in the global cache (e.g. a staff filmography) don't count; matching only against the compared lists keeps the rows equal to the union of those lists.
- **MAL-only rows** — shows no AniList user has get id `-malId`. They render as plain text with the MAL cover; they have no detail modal, and middle-click opens the MyAnimeList page.
- **Include MAL scores** (gear, **off** by default) — when off, MAL entries are dropped **before** scoring, so they never change a score, average, rated count, status letter or hover line. MAL-only rows still fill their season slots but show no score. When on, MAL users count exactly like AniList users.
- **Keeping MAL ids** — the list import and source repair select `idMal`. Queries that don't (relations, favourites) leave a stored MAL id alone: the upsert only overwrites `id_mal` when the incoming row actually fetched it (`id_mal_fetched_at` set). Lists imported before migration 014 are backfilled by the one-time repair above, at roughly one request per 50 listed anime.

### User Scores

Compare several users' scores for the same anime or manga in one table: one row per media on **any** user's list, one column per user, plus a stat column.

- **Users** — the same chip field as Seasonal Scores (history dropdown, per-chip ↻, ×). Chips can be **dragged to reorder**, which reorders the columns immediately (and changes which user is "first" for Fit to 0–100). Removing a user also updates the table right away; **added users wait for Compare**, so nothing loads until you click it. Compare resets the stat to Mean and the sort to the stat column, descending.
- **Media type** — Anime / Manga.
- **Per-user list status** — each column header has its own status chip (default all). Cells filtered out by it are blank (or dimmed with Show all rows), and they're excluded from every stat.
- **Min Lists** — minimum number of users whose (status-passing) entry the media must be on; blank = every user.
- **Score range chip** — the sorter's score chip, with a mode: **one person** (someone rated it in range; others may be unrated) or **everyone** (every passing user matches the chip). The range only constrains rated entries.
- **Watch / read dates chip** — the sorter's watch dates chip (read dates for manga) with the same **One person** / **Everyone** mode, checked over the users whose cells pass their status chip.
- **AniList chips** — genre, tag, format, etc. over the union of the lists (media-level only; user-level chips are hidden because they'd be ambiguous with several users).
- **Show all rows** — keep failing rows, faded. The count (`Showing N of M`), footer stats and stat column still use only passing rows and cells.
- **Exclude unrated** — Min Lists only counts users who rated the show (e.g. a Planning entry with no score doesn't count); with Min Lists blank, every user must have rated it.
- **Cells** — raw score (sorter score colours), a status letter when unrated, ♥ for that user's favourite, hover = list status. Footer rows show each user's raw **Mean** and **Standard Deviation** over their passing rated cells.
- **Sorting** — click Title, the stat or a user to sort (new column starts descending, Title ascending; click again to flip). Blanks always sort last; ties fall back to title.

#### Stats and normalization

Right-click the stat header (or its ▾) to pick one of six stats. Each has a tooltip, and the normalized ones also switch **every cell** to normalized values:

| Stat | Formula (over the row's passing rated cells) |
| --- | --- |
| **Mean** | mean of raw scores |
| **Standard Deviation** | population SD of raw scores, in score points |
| **Normalized Mean** | mean of the users' z-scores (or rescaled scores) |
| **Disagreement** | population SD of the users' z-scores (or rescaled scores) |
| **Global Difference** | mean of (raw score − AniList mean score), e.g. +5 |
| **Global Deviation** | root mean square of (raw score − AniList mean score) |

- **Global stats** — same formulas as the Stats summary, using raw scores; blank when AniList has no score. They add a sortable **AniList** mean-score column before the users, and user cells show score − AniList mean (e.g. `+10`) and sort by that difference. Shows without an AniList score or a user rating sort last.

- **z-score** — `z = (score − μᵤ) / σᵤ`, where `μᵤ` / `σᵤ` are the user's mean and population SD over **every rated entry on their whole list**, not just the filtered rows. The baseline is a property of the person's scoring habits, so filters don't change what "high for them" means. Unrated cells and users with zero spread have no z.
- **Why Disagreement is normalized** — raw SD mixes "they disagree" with "one of them scores everything 20 points lower". Taking the SD of z-scores factors each person's habits out: values are "how far above my own average, in my own standard deviations". A rough guide (unscaled): 0–0.3 means they feel about the same, ~0.5 a noticeable split, and 1+ a strong split. Raw SD is still offered as **Standard Deviation**.
- **Fewer than two raters** — both SD stats are **blank** rather than 0. One rating has no spread, and a 0 would sort as "perfect agreement". Means only need one rater.
- **Rescale** (gear → User Scores, off by default) — show normalized values as `mean + z × stdDev` (default 70 / 15) instead of raw z (2 decimals). Because every user maps through the same target, the columns stay comparable. Rescaling multiplies Disagreement by the target SD; the target mean cancels out.
- **Fit to 0–100** (gear) — sets the rescale target so the **first user's** lowest and highest z in the **currently passing rows** land exactly on 0 and 100:

  `stdDev = (100 − 0) / (z_max − z_min)`, `mean = 0 − z_min × stdDev`

  e.g. z from −3.03 to 2.07 → stdDev ≈ 19.6, mean ≈ 59.4. This keeps the distribution's shape; it's an affine map of the z-scores, not a min-max squash of each user's scores. Only the **range** follows the filters, and the z baselines stay whole-list. It uses one user on purpose: a per-user fit would give each column its own scale and the columns would no longer be comparable. Other users can therefore land slightly outside 0–100. Clicking it turns Rescale on and writes the rounded mean/SD into the inputs. The button is disabled until the first user has two distinct z-scores in the passing rows, and its tooltip shows the resulting mean/SD.

Settings persist in `anime-tools-score-comparison-settings` (users, media type, chips, filters, sort, stat, show all rows); the rescale target lives in the global Tools preferences.

### Activity Summary

Enter an AniList username. If this is your first visit, choose **Refresh activity** or **Import activity archive**, then **Load**.

- **Load** shows saved activity without scanning the feed. After a page reload, the scan summary stays visible for a saved account, but charts stay hidden until you choose **Load**.
- **Refresh activity** scans the public list activity feed, including entries for titles no longer on your lists. After the first complete scan, refreshes fetch new activity plus seven days of overlap. Importing a complete scan also sets that starting point. Use **Cancel** and **Resume scan** to continue from saved pages.
- **Full rescan** revisits the entire history. Click once, then click **Are you sure?** to confirm. Moving away cancels confirmation.
- **Export archive** saves one user's history as JSON. On another device, choose **Import activity archive** for the same AniList account, review matches and conflicts, then choose **Merge archive**. Importing the same observations twice does not duplicate them.

The archive lives in the AniList SQLite database, independently of list membership and the temporary Franchise Scores cache. To transfer the whole database instead, use **Settings → Databases → AniList**. Pull existing Drive changes before pushing, then pull on the other device. Both the JSON and database contain personal history.

#### Year in Review

Choose a year to see the summary card, busiest day, top five anime and manga, first and last completions, and score and category charts. Download the card as a PNG. **Compare previous year** compares the same interval one year earlier, including year to date for the current year. It appears only when earlier activity exists.

- Click the busiest day to inspect its events. Click a five-point score band, pie slice or pie legend entry to see matching titles.
- Click a genre on the radar for that year's titles. Right-click for the full comparison, including lifetime and the previous year when enabled. Choose **Settings → Activity Summary → Genre chart** for **Sharp** or **Smooth** lines.
- Formats include **Unknown**. Studios count main credits only. Tags show the top 20 at ≥60% relevance. **Other** under Tags means titles with none of those 20 tags. A title can count toward multiple genres, tags or main studios.
- **Settings → Activity Summary → Score basis** selects current ratings or the last rating saved by the end of the period. **Historical** falls back to the current rating only if no record exists by that date. Explicitly unrated titles stay unrated. The mean and distribution count each rated, completed title once, on a 100-point scale. Community comparisons use the latest available AniList mean score.

Successful anime or manga list refreshes across tools save dated snapshots when scores, completion dates or list membership change. This requires no extra requests. Refreshing one list leaves the other unchanged.

#### Timeline and Activity Log

**Quick dates** fills the editable start and end dates without changing the chart settings. **Settings → Activity Summary → Media** and **Runs** filter Timeline and Activity Log, not Year in Review. The monthly review chart and Timeline share the last metric you chose: list events (default), episodes, minutes, chapters or completions.

- **Activity** — Choose line, cumulative or bar charts. To compare weeks, for example, set **Group by** to **Day** and **Reset every** to **Week**. Select up to 16 periods in **Periods**. Hover to highlight a period, click its legend entry to hide it, or use **Solo** to isolate it. Bars switch to lines above four visible periods.
- **Baseline** — With at least two complete periods, choose **Off**, **Mean** (default) or **Median**. The chart remembers your choice. Each position includes all complete periods, even hidden or unselected ones. Known zeros count; missing values do not.
- **Calendar** and **Patterns** — Larger dots mean higher values. Calendar shows individual dates. Patterns groups events by weekday and hour of logging, not the start of a viewing session. Hover the largest legend dot to highlight peaks.
- **Media** — Each title has a timeline with month dividers and one marker per active day. ● marks ordinary activity, ↻ a rewatch or reread, ‖ a pause and ✓ a completion. ↻✓ marks a repeat completion. Click legend labels to hide or restore event types.

Click a point, bar, bubble or media marker to inspect the events behind it. Even on cumulative lines, the details cover only the selected interval. **View in Activity Log** opens those events in chronological order. Search by title or filter by status, source or **Needs review**. **Export CSV** includes all matching rows. Excluding an event or correcting its progress changes local counts without editing AniList or the original evidence.

#### How activity counts work

A single episode or chapter number credits one unit; a range includes both endpoints. Overlapping progress counts once per run, before date filtering. Pauses, plans and drops do not imply consumption. Viewing minutes use episode runtime where known.

Under **Settings → Activity Summary**:

- **Include recovered activity** counts archived activity no longer visible on AniList. A missing event does not tell us why it disappeared. When AniList merges earlier progress into a later range, the archive can credit those units to the earlier date without counting them twice.
- **Include inferred progress** estimates the remaining episodes or chapters at completion. For example, finishing a 12-episode show after logging episode 10 can add two episodes. Unknown lengths, conflicting dates, apparent resets, batches of five completions within five minutes and immediate completion alongside a consolidated range suppress inference.

Totals can differ from Kusogaki. Local midnight and logging time affect days, recovered entries change event counts, repeats can finish a title more than once, and conservative inference can leave gaps. A later score snapshot need not reflect the score at completion. Genres, studios, formats and tags (relevance ≥60) use available metadata; no population ranking is inferred.

### Franchise Scores

Walk AniList **relations** outward from one or more seed shows and chart the user's scores across the franchise.

- **Relation toggles** — prequel, sequel, parent, side story, spin-off, alternative, summary, adaptation, source, compilation, contains (on by default); **Other** and **Character** (off by default — noisy cameos / soundtracks).
- **Post-fetch filters** — **list status** chip (defaults to all six statuses so unwatched franchise members stay visible), then score range chips (rated / unrated / min–max), same semantics as the Sorter FilterBar.
- **Score cells** — numeric score when rated; otherwise the same status letters as Seasonal Scores (**P** / **W** / **R** / **H** / **D** by list status and medium).
- **Activities** — the green filter-bar toggle adds an independent AniList username, a **Show Activities** checkbox per visible franchise row, and the user's media-list activity history below the score table. Checkbox choices survive filter changes and disabling/re-enabling Activities, but reset after tracing a different seed franchise.
- **Activity views** — **Date** always sorts activity timestamps ascending; **Media** groups rows under chart-ordered media headers and sorts each group ascending. The activity-type chip filters progress, completed, planning, paused, and dropped updates without another request. Rows with replies are highlighted and every row links to its AniList activity.
- **Export** — copy the score table or activity timeline as plain text, or export either as CSV. Activity CSV columns are `mediaName,mediaUrl,date,activity,activityUrl`.

Uses cached list scores when available; fetches relation edges and missing entries on demand. Relation edges are read from SQLite when fresh; right-click Trace forces a live re-fetch for every node in the walk.

Activity responses are disposable API data, not source-list data: they use a separate IndexedDB cache keyed by normalized activity username + media id, expire after 15 minutes, and are LRU-limited to 5,000 media records / 25 MB. Overlapping franchises and checkbox changes therefore reuse individual media histories without writing activities into `anilist.sqlite`, sorter saves, or Drive backups. The activity username's ↻ button bypasses the TTL for the currently checked media.

### Adaptation Scores

Map **source ↔ adaptation** pairs from a user's anime and manga lists using AniList `SOURCE` / `ADAPTATION` relation edges. Each list entry is scanned as a **seed**; every qualifying edge is kept as a directed link (seed → neighbor) before pairs are collapsed for display.

- **Anime / manga list toggles** — choose which list types contribute seeds (both on by default). Anime-only means only discoveries made while scanning anime list entries count; manga neighbors reached only from a manga seed are ignored unless manga scanning is also on.
- **List status** — filter which seeds survive (defaults to all six statuses). Status is checked on the **scanning list entry**, not the neighbor's status.
- **Only rows where both sides are on my list** — keep a pair only when it is **doubly connected**: discovered from the source list entry **and** from the adaptation list entry, and **both** discoveries pass the anime/manga and list-status filters. Example: anime `COMPLETED` + manga `PLANNING` does not appear here when the status filter is `PLANNING` only, because the anime→manga discovery fails the status filter.
- **Hide same-medium adaptations** — drop pairs where source and adaptation share the same medium (e.g. manga → manga).
- **Show all rows** — keep filtered-out pairs in the table (dimmed) instead of removing them; useful after a relations refresh from the detail modal.
- **Franchise blocks** — related pairs are grouped into blocks with merged source/adaptation columns (`rowspan`) and release-date ordering within each block.
- **Consumption dot (•)** — marks the entry you most recently started in each block (by list `startedAt`, then release date).
- **Score cells** — same numeric score / status-letter rules as Franchise Scores.

Filter toggles (list type, status, both sides, same-medium, show all rows) re-apply **client-side** against the in-memory scan — no new AniList fetch. Re-run **Compare** only after a fresh scan is needed (first load, page refresh, or right-click force refresh).

Results open media detail modals from title links. Relations **↻ Refresh** in a detail modal merges updated edges into the current scan without re-running Compare.

### Stats

Aggregate list statistics for a filtered pool — inspired by Automail's More Stats. Choose **anime** or **manga**, apply the same filter chips as other tools (list status, score range, watch / read dates, airing status, format, source (saved like Seasonal Scores; **Other** also covers shows with no source), staff/VA roles, tag options, studio kind, etc.), then chart by aggregation type:

- **Voice Actors** — count, mean user score, AniList mean, optional main-role columns, optional score diff, episodes/time watched and remaining (anime).
- **Staff** — production credits with role filters.
- **Genres & Tags** — three separate tables (genres, AniList tags, custom `#tags` from notes).
- **Studios** — animation vs non-animation studio filters.

Voice Actor and Staff charts colour known male names **cornflower blue** and known female names **plum**; unknown or other values keep the default text colour. Their **gender** filter chip appears after the role filters and includes an `(unknown)` option when the cached data has no known gender.

**User Stats Summary** — toggle replaces the chart area with AniList-style totals (on list, rated, mean, weighted mean, median, global difference/deviation, rating entropy, most common score, time watched). Clickable fields open modals (shows at that score, time-watched breakdown chart).

**Tables** — expandable parent rows with per-show subrows (thumbnail + title; user score in Mean Score column). **Left-click** column headers sort **parent rows** (asc/desc toggle). **Right-click** sorts **subrows only** within fixed parent order (desc → asc → off, where off = release date oldest-first). Each chart keeps its own sort state until the next Run. **Min count** chip (click to open, like tag min rank) filters parent rows after other filters. Staff name clicks open the staff modal without expanding the row. CSV/JSON export per table.

**Run** (left-click) uses cache; right-click force-refreshes the list. VA/Staff runs lazy-expand cast when needed; **Expand all cast** forces cast for the whole cached pool. ↻ beside username re-imports the list for the active media type. Linked accounts can use live list reads where applicable.

Form settings persist in `localStorage` (`anime-tools-stats-form`, `anime-tools-stats-filters`); table sort resets on each Run.

### Weekly Calendar

Chart **airing and upcoming anime** by weekday, or browse **seasonal catalogs** (current season, next season, user list only, or a custom season-year range). Uses the user's **anime list** for watching-list mode; season modes can include shows **not on the list** when **NOT ON LIST** is enabled in the list status filter.

- **Week start** (gear → Weekly Calendar) — Monday through Sunday.
- **Time zone** (gear → General) — Local, Eastern, Pacific, UTC, or a named time zone supported by your browser. Local follows your device. Choosing a time zone updates Weekly Calendar and Activity Summary together without refetching. Week starts remain independent.
- **Filters** — list status, score range, watch dates, format, airing status (same chip patterns as Stats/Seasonal). The watch dates range isn't saved between visits, like the score range.
- **List status** — the user list and the season tabs each keep their own selection (both default to `CURRENT`, `REPEATING`). Only the season tabs' selection is saved; the user list resets on reload. **NOT ON LIST** is only offered on the season tabs. **DROPPED** is offered on both and is off by default; dropped shows used to be fetched as not-on-list.
- **Custom season range** — the **Load range** picker runs from past seasons through **one year ahead** of today, so announced future seasons can be browsed.
- **seasonYear** — after loading, narrow the calendar by AniList's tagged season and year without fetching the list again. Shows without a known season and year appear only when the range is clear. Changing the user or season scope resets the filter.
- **Show theme songs** (gear → Weekly Calendar) — optional per-show theme song blocks under each cell, with Spotify playlist match indicators when a playlist is selected in gear → Spotify settings. While cached songs load, the panel shows `Loading cached theme songs… n/N shows` and then `Matching Spotify tracks… n/N` (cache fetches run in batches of 25). Gear → Spotify shows how many playlist and theme-song ISRCs are still left to backfill, updating live as the backfill (batches of 5) runs. Editing or refreshing one show's theme songs re-reads only that show instead of re-running the whole calendar. Green is an exact Spotify id/ISRC match, red is a resolvable Spotify song absent from the playlist, and blue is a conservative title+artist metadata match to either a local file or an alternate Spotify catalog edition; unknown/unmatched source rows have no dot. The persisted **Match Local Files** setting defaults to **Off** (exact green/red only). **Local** checks local-file metadata first, then green, then Spotify-catalog metadata, then red. A local copy wins over the Spotify track even when the Spotify track is also on the playlist, regardless of which comes first in the playlist. **Spotify** checks green → red and only uses blue for songs without a Spotify track. Combined character/CV credits, parenthetical title translations, multilingual aliases, and reversed romanized name order can match when one complete performer name is identifiable. A distinctive exact title can also bridge artist tags written in non-overlapping scripts when there is no competing playlist identity; incompatible artists in a comparable script, ambiguous same-title files, short generic titles, and unrelated longer titles remain unmatched. Hover a blue dot to see the cached title, artists, playlist item number, and whether the match is local or catalog. Playlist refreshes cache title, artist, album, duration, and position metadata for catalog and local tracks (plus local URI), and the settings count includes both kinds. Large playlist refreshes follow offset pages until Spotify returns the terminal short page and record that completion directly; Spotify's changing `total` value is retained for diagnostics but cannot create a false incomplete warning. A genuine legacy incomplete warning includes the fetched and reported counts. Playlist metadata and the reusable track-to-ISRC index are stored in IndexedDB, which keeps large Spotify caches out of the smaller `localStorage` quota shared with user sort slots, auth, and preferences. Existing Spotify cache blobs are migrated automatically and removed from `localStorage` only after the IndexedDB write succeeds. Click the playlist refresh button to refresh the selected playlist; right-click it to clear every cached playlist first and then refresh the selected playlist. The selection itself is preserved. Click/right-click the playlist filter chip to show songs on / not on the playlist; blue metadata matches count as on-playlist.
- **Orange (market-unavailable) dots** — Spotify's `/me` no longer returns `country` for Development Mode apps, so theme-song track lookups send `market=from_token` and store Spotify's `is_playable` beside each ISRC. A song is orange only when every one of its Spotify tracks is unplayable in your account's market; a track Spotify relinks to a playable edition counts as available. Tracks cached before this was added are fetched once more to record it.
- **Unscheduled column** (gear → Weekly Calendar → Unknown Airing Day column) — optional column for shows without a known weekday slot.

Results use the seasonal-scores-style column chart (weekday columns, score coloring, show count per day). Show titles open media detail modals.

**Refreshing theme songs** in the calendar or detail modal reuses the cached show titles and MAL link, including a confirmed missing link. Only incomplete entries need an AniList lookup. To update a changed title or MAL link, refresh the show first, then refresh its songs. A song refresh still checks the music providers and restores manually excluded songs.

Spotify lookups share in-flight requests for the same track and account. If Spotify returns playability without an ISRC, Sorter remembers it for the current session. Failed lookups can retry.

#### Editing the Spotify playlist

Background ISRC lookups update the tracks still in the playlist, preserving additions, removals and ordering.

Theme-song dots can edit the selected playlist, in both the Weekly Calendar and media detail modals. Editing needs the `playlist-modify-private` / `playlist-modify-public` scopes, so a sign-in saved without them (including any from before they were added) is dropped and you're shown as signed out until you sign in again. The selected playlist and its cache are kept. A 403 means you need to sign in again or pick a playlist you can edit.

- **Add a song** — right-click a red dot, or an orange (market-unavailable) dot whose song isn't on the playlist. The dot spins, then turns green. On failure it shows ✕ for 2 seconds, then returns to its previous colour with the error kept in the tooltip. Blue dots aren't addable, so adds follow **Match Local Files**: in **Local** mode a song that's on the playlist as a local file stays blue and isn't added.
- **Add a whole show** — right-click a show's song-count badge in the calendar, or the ` 🎵 n ` after its title in the theme-song list, to add all of its addable songs (OP → ED → insert). Each song is slotted in OP → ED → insert order next to the show's songs already on the playlist: right after the closest earlier one (OP2 lands after OP1, before ED1), or just before the first one if it comes ahead of all of them. Later items shift down. A show with nothing on the playlist goes right after its prequel's last song on the playlist, walking back up to 5 prequels (relations are fetched once if not already stored; only theme songs already cached are used, and title/artist matches count), and is appended if none is found. Single-song adds use the same rule. The AniPlaylist-picked Spotify version is preferred.
- **Remove a song** — needs gear → Weekly Calendar → **Allow Shift+right-click remove from playlist** (off by default; also applies in modals). Shift+right-click a green dot to arm it (red ring), then Shift+right-click again to remove. Moving the mouse away cancels. Removal deletes every copy of that track from the playlist.
- **Create a playlist** — the **+** button in the **Theme songs (cached)** heading opens a dialog for the name (default `<season> theme songs · YYYY-MM-DD`, today's local date) and **Public / Private** (Public by default). The description summarizes the season, user and active filters. It adds every song the panel currently shows, including inserts and market-unavailable songs, in batches of 100. If some chart shows haven't loaded theme songs, the dialog warns and offers **Load them**; the song count updates as each show loads. The new playlist isn't selected automatically, and the "Created …" note clears after 10 seconds. If an add batch fails, the error says how many songs made it in.

Edits update the cached playlist positions locally, so dots and badges update without refetching the playlist.

#### Spotify theme-song metadata matching

AniSongDB supplementation keeps a band's own recording separate from a collaboration with another performer. A shared band credit alone does not transfer Spotify IDs or ISRCs between them.

The cache preserves the title and every artist string returned by Spotify's playlist endpoint; local filesystem paths and extra file tags are not exposed by that API. If Spotify returns no title, the file cannot form a metadata-match candidate because the app has no filesystem filename fallback. Metadata matching otherwise builds conservative candidates:

- **Titles** — compare every display, MAL/Tenrai, and confirmed AniPlaylist title variant after Unicode/case/punctuation normalization. Latin accents are folded without deleting Japanese dakuten/handakuten. Broadcast-only markers such as `TV Size`, `Anime Ver.`, `OP/ED Edit`, and `TVサイズ` are ignored. Qualifiers that identify a different recording — including `instrumental`, `off vocal`, `remix`, `mix`, `edition`, character versions, featured artists, and other remaining suffix text — are preserved.
- **Artists** — normalize full-width forms, unwrap credits in `(...)`, `[...]`, `【...】`, and `<...>`, and recognize `CV`, `CV.`, `CV:`, `C.V.`, spacing variations, and full-width punctuation. Combined credits split on commas, `、`, ampersands, `/`, `+`, `×`, `and`, `with`, `feat.`, and equivalent full-width forms. A Japanese middle dot is split only when spacing or all-Japanese-name structure makes it a separator; it remains part of Katakana names such as `ソフィー・トワイライト`. Separate Spotify artist values remain separate candidates, while non-identifying placeholders such as `Various Artists` and `unknown` are ignored.
- **Name order** — complete two-to-four-token names get an order-independent candidate, allowing `Yui Makino` / `Makino Yui` and similar Romanized/Japanese ordering differences without comparing arbitrary substrings.
- **Song rows** — AniSongDB supplements Tenrai/MAL and AniPlaylist by recording, not by list length. Only exact AniList IDs qualify; dubbed and rebroadcast entries are skipped. Existing credits, numbering and Spotify links take precedence. One recording used as both an opening and an ending keeps both roles. Verified previews are reused, and a temporary AniSongDB failure retains cached supplements.
- **Local files** — Local-first and Spotify-first can match songs without a Spotify ID or ISRC using shared title and performer aliases. A match shows a blue dot. An unresolved song has no dot. A different recording, such as the five-member version of `Cagayake! GIRLS`, needs its own matching version label.
- **Recording aliases** — when a recording is reused by an OVA or under a different OP/ED role and that anime's own AniPlaylist cluster omits it, AniPlaylist is searched by the song's title variants. The first hit that matches the recording **with artist confirmation** contributes its Spotify ids/aliases. This covers cases like a series OP reused as an ED elsewhere.
- **Safety** — exact Spotify IDs, linked IDs, and ISRCs still win. Metadata matching requires compatible title/artist evidence, rejects competing identities within the ambiguity margin, does not broaden AniPlaylist anime matching, and keeps short generic titles or incompatible same-script artists unmatched.
- **Performance and refreshes** — the app prepares reusable ID, ISRC, title, and artist lookups once when a playlist cache is first used. An exact normalized title goes straight to tracks with that title instead of checking every item in a large playlist. Once a theme song has been matched, the result is reused when the modal or calendar renders again. These prepared lookups and results are discarded only when the playlist is refreshed or that show's theme-song list changes. Weekly Calendar also waits for its cached songs to finish loading before deciding that the cache is empty.

### Favourites

Analyze a user's favourite **characters** and **staff** from the local cache. Uses both **anime and manga** list entries for "seen on your list" / **Characters by manga series** (manga list is ensured on Analyze and force-refreshed on ↻). When the username matches a **linked AniList account**, consumed-media ids for those features are read from live list queries instead of stale DB rows.

- **↻** (beside username) — force anime list + manga list + favourite characters + favourite staff re-imports.
- **Analyze** (left-click) — fast path from cache: rank voice actors, series breakdowns, etc. Imports lists/favourites only if missing or >90d stale; uses cached character/VA expansions when present.
- **Analyze** (right-click) — re-import favourite lists and force both anime + manga list imports, then Analyze; still does **not** force per-character graph expansion.
- **Expand roles** — slow full re-fetch: every favourite character's appearances, then VA roles for VAs on those characters, then VA roles for favourite staff. Use when the cache is thin; can take a long time on large favourite lists.

Known male staff, voice actors, and characters are coloured **cornflower blue**; known female entries are **plum**. This applies throughout the report, including role lists and the birthday calendar; unknown or other values keep the default text colour. Staff and show names open detail modals, while character names link to AniList through middle-click or the browser's right-click menu.

### Reorder Favourites

Load the selected AniList favourite type, reorder it locally, review the proposed order, and save it with `UpdateFavouriteOrder`. **Import sort results** accepts one completed sorter slot and switches the chips to **Select-to-Order** without moving them visually. Only compatible logical IDs are numbered: character, staff, and studio prefixes must match the active type; `anilist:<id>` media rows are checked against cached media metadata so anime and manga cannot cross-import. Ignored rows disappear from the proposed order and the retained ranks collapse automatically. Favourites the slot does not include keep their current relative order after the ranked ones. Compatible result items that are not on the currently loaded favourites list are also ignored, with a manually dismissible warning naming the affected entity type. Deleted favourites appear in the tab-scoped **Recently deleted** history. Its × button clears history only for the currently displayed username and favourite type; hidden history for other users/types is preserved. If `sessionStorage` cannot save the dismissal, the history remains and a warning is shown.

### Bump Chart

**Compare tiers.** Open a finished sort's [version history](#version-history) and choose **Open in Bump Chart**, or import saved rankings through **Sort results**. Expand a tiered list in staging to see its tier labels and counts. Thick dividers separate tiers in the chart. Extra space keeps the same tier aligned across dates without changing rank numbers. In a mixed chart, dividers stop at **Rank only** columns. A missing tier does not count as a score change.

**Only show tier changes** appears next to **Generate chart** when a staged ranking has tiers. It keeps the full timeline of each item seen in at least two different tiers. Moving within a tier, becoming a candidate or missing a snapshot does not qualify on its own. Return to staging to turn the filter off. PNG and standalone HTML exports reflect the displayed chart.

Version history and Bump Chart compare tiers by name. Recreating `9.5` keeps it in the same band. Renaming a tier counts as a change for its items. If versions disagree on tier order, the chart shows overall ranks without dividers. A dismissible warning identifies the conflicting versions and tiers. **Only show tier changes** still works.

Build an ordered ranking timeline from one or more **Previous order** panels and the final **Current order** panel. Click a panel's **Previous order N** or **Current order** heading to give that snapshot a custom name; press Enter or click away to save it, and clear the field to restore the positional default. Importing a completed sorter slot as an unnamed panel's first source automatically uses that slot's title as the panel name; later imports and explicitly assigned names are left unchanged. Names stay attached to their snapshots when panels are promoted, moved, or removed. Use the translucent `+` beside Current order to append another Previous order, then use the arrow controls to swap adjacent snapshots—including Current order and the Previous order immediately before it. The final position remains the Current order slot while the staged snapshot and its custom name move together. On narrow layouts the add control moves below Current order. Every panel reuses the sorter's Single, Multiple/CSV, AniList, and completed-results importer, and reopening an importer returns to the tab most recently used in this Bump Chart workspace—even after a page reload. Staging areas scroll internally after about 560px while the Previous-order stack can keep growing down the page. A panel's **Clear** action removes its staged groups and custom name. **Clear all staged**, immediately left of **Generate chart**, clears every panel and custom name, then collapses timelines with extra panels back to the default Previous order/Current order pair.

Imports append to independent sorter-style staging panels: sublists are collapsible, retain their source titles, and show which duplicate rows will be skipped by first-occurrence ID deduplication. The × controls soft-remove a source or item; marked rows stay visible and can be restored with ↺ before generation. The chart is not rendered until every timeline panel has staged items and **Generate chart** is clicked. Generation retains each complete deduplicated snapshot plus its removal markers, while only unmarked items appear in the chart. AniList-backed imports are hydrated from current cached media, character, staff, and studio records even when they already contain older source metadata. Automatic labels, title/name variants, search terms, source images, and format metadata refresh without changing logical identity; explicit custom labels and images remain pinned. Older mode-less labels that match their previously embedded source variants remain automatic, while unmatched legacy labels are treated as custom. Studios have one canonical AniList name rather than language variants, but are still hydrated for custom-label detection and reset. Custom labels expose **Preserve custom labels** beside the import action and **Use AniList title** in the item editor; leaving preservation off uses the current AniList display-language preference.

The chart matches exact logical IDs first, then stable AniList source identities. A shared source id therefore keeps one entity connected through title changes, custom logical ids, and timeline gaps without using title inference. Gear → **Settings → Bump Chart → Best Match by Title** controls the remaining text fallback and is **on by default**. When enabled, unique normalized labels can match across case, punctuation, accent, or whitespace differences; source search terms can also bridge former primary titles, language variants, and common Japanese romanization differences. These text matches remain ambiguity-guarded, conflicting AniList identities never merge, and ambiguous duplicate titles stay disconnected. Stored custom labels remain eligible even when **Preserve custom labels** is off. Only text-inferred adjacent connections carry the tooltip-enabled **info icon** near their arrival node. Changing a label so it no longer has unique label/alternate-title evidence disconnects it; turning the setting off still retains logical-id and AniList-source-id matching.

Each stable lineage gets one color from the 20-colour palette across the complete timeline, with colors assigned against rank adjacency in every snapshot. Every adjacent pair retains its own movement value and add/remove markers. A centered header row above the chart columns shows each snapshot's custom name, or its positional Previous/Current label when unnamed; long names are width-constrained and wrap within their column. The first and last snapshots use full image/title/rank endpoints; continuing intermediate occurrences use compact rank nodes. First appearances, reappearances, final appearances before removal, and occurrences whose label changed since the previous snapshot use unboxed one-row event labels, and paths stop around their measured image/title bounds. Additional snapshots add equal-width movement corridors and fixed-width rank columns to the horizontally scrollable inner chart instead of squeezing existing corridors.

Completed-results imports, both a sort's current ranking and its picked versions, bring that snapshot's [candidates](#candidates) along. To add candidates by hand, tick **Add as candidates** in a panel's importer on the Single, Multiple or AniList tab; the items stage as a **Candidates** group. Each staging panel shows candidates as a separate **candidate** group after the ranked group, and they stay separate through **Generate chart** and **Return to staging**. Settings → Bump Chart → **Candidates** sets their layout. Both put the candidates below at least one empty row under the deepest ranked row of any column. **One group** (the default) collapses each column's candidates into one **N candidates** pill on the last row. Click it to list them; the list also opens in the HTML export, while a PNG shows only the pill. Between two groups that share items, a thick stack of up to six lineage colours shows the candidates that stay; hover it to list them (up to 30, then a count of the rest). Chart tooltips, including a line's item name, appear after 250ms in the app and the HTML export. Each item's own line between candidates shows only while its lineage is highlighted or pinned, so a highlighted item's line runs through every group it stays in, and an open list dims every other row. Lines and add or remove markers stop at a middle group's pill like they do at a full chip; an end column's pill sits on the chart side of its column, like the labels. A ranked occurrence next to a candidate stint shows a full-name event label, like a first appearance or a removal, so the line into or out of a group still names its item. **Separate rows** gives each candidate its own row and ends every column's candidates on the last row. They show `—` instead of a rank and keep their lineage colour. A line into or out of the group, or within it, has no movement badge, because a candidate has no rank to compare. A candidate on the same group row in adjacent columns counts as an unchanged run. Placing an item between versions draws its line from the group up to its new rank. Moving a ranked item to the candidates draws its line down into the group.

Hover a path, node, or label row for 200ms to emphasize its complete lineage while fading the others; the short intent delay avoids repainting the chart while the pointer is only passing across it. Click a path or node to pin that lineage. Links, rank buttons and candidate pills keep their own action; a click anywhere else on an item's row, card or compact rank node (its border edge, where the cursor isn't a hand), including a row in an open candidate list, pins that lineage. The chart can also be panned by click-dragging its scroll area. The zoom control under the chart (also in exported HTML) updates its percentage on each −/+ click but re-renders only after 250ms without another click, so stepping several levels doesn't relayout at every step; clicking the percentage resets immediately. Dragging temporarily suppresses lineage emphasis, and releasing the pointer anywhere ends the drag. A pinned lineage that disappears and later returns gets one straight dotted bridge from its removal marker to its next addition marker across the missing snapshots; hover-only focus does not show the bridge. Pairwise movement badges remain centered in each applicable corridor. Label links preserve the sorter interactions: supported AniList media/staff open detail modals on left-click, middle-click opens the source page, and right-click keeps the browser link menu. Clicking a rank—including a compact intermediate rank—opens the sorter item editor; its red Bump-only `Remove` button soft-hides only that occurrence. **Export PNG** paints the complete inner chart regardless of horizontal scroll position, including inferred markers, intermediate events, pairwise badges, and a pinned gap bridge. Export starts at 2× and progressively downscales to stay within browser canvas side and pixel-area limits. Images are omitted by default; Gear → **Settings → Bump Chart → Include images in PNG exports** enables them. AniList CDN covers remain unavailable because the CDN does not expose their pixels to browser canvas. **Use MyAnimeList images in PNG exports** enables a separate persisted, default-off fallback. Anime and manga images come directly from the official MAL API using exact MAL IDs. Character images are matched inside AniList-linked Tenrai cast lists; when an anime cast lookup returns 504, the linked official MAL anime cast endpoint is used instead. Staff and voice-actor matching uses Tenrai because MAL does not expose the required discovery and credit data. Successfully verified MAL covers are cached and included; unavailable images collapse completely instead of leaving an empty thumbnail gap. After each opted-in export, a dismissible note below the chart toolbar names any items whose MAL fallback could not be resolved or loaded. Consecutive unchanged ranks of a lineage draw as one straight line (title-inferred matches stay separate so their info markers remain). Gear → **Settings → Bump Chart → Chart style** switches between **Full**, which shows every rank pill, and **Simplified**, which hides the pills in the middle of an unchanged run and keeps its first and last, and shows one movement badge per run at its last corridor, where the line moves on; while that corridor is off-screen to the right the badge waits half a column inside the right edge, and it scrolls off to the left with the chart (the interactive HTML export behaves the same, and PNG exports draw a badge in every corridor); Simplified renders large timelines noticeably faster, and exports follow the live chart.

The active Bump Chart workspace autosaves every ordered column and its custom name to IndexedDB after staging, naming, editing, hiding, generating, clearing, reordering, changing import tabs, or changing **Best match by title**. Reloading always restores the active workspace to staging, including generated-chart items, names, and hidden markers, so the chart can be reviewed before regenerating. Existing version-1 Before/After active and named saves load transparently as the default two-column version-2 timeline with positional Previous/Current names; all later writes use the ordered format. Hydration finishes before debounced autosave begins, so an empty initial render cannot replace stored work. **Return to staging** returns every complete snapshot to staging as one merged **From chart** group per panel; names and hidden entries remain attached, and hidden entries can be restored before regenerating. **Save chart…** creates a named generated-timeline snapshot. Named slots retain every column, its order, custom name, hidden markers, label preference, and view. Loading a named chart opens it directly as a generated chart and restores its names and matching/display settings; **Return to staging** returns that saved snapshot to staging. **Right-click** a saved chart's load button to load it straight into staging without rendering it, which is handy for adding a column before regenerating.

### Update List Entry

Authenticated `SaveMediaListEntry` for **one media id** at a time. Only fields you fill in are sent — leave a field blank to leave that column unchanged on AniList.

| Field | Behavior |
| --- | --- |
| **Username** | Must match a signed-in AniList account for mutations; inline hint shows sign-in status. |
| **Media ID** | Required positive integer (AniList media id) for **Update**. |
| **Status** | `CURRENT`, `REPEATING`, `COMPLETED`, `PLANNING`, `PAUSED`, `DROPPED` (same order as the list-status filter chip). |
| **Progress / Progress volumes** | Non-negative integers. |
| **Score** | 0–100 integer, or blank to skip. |
| **Notes find / replace** | mass_tagger-style: empty find + replace sets notes only when current notes are blank; `find = *` replaces entire notes; non-empty find does first match replace (skip if not found). Applies to **Update** (one media id) or **Mass Update Notes** (whole list — click twice to confirm). Both fields are multi-line textareas with a hover × to clear; type real line breaks with Enter (a literal `\n` is not interpreted). |

After each run an **N entries updated** list shows every changed entry by title and media id, with one line per field (`status: PLANNING → CURRENT`; notes show just the edited words with a little context, e.g. `"…great ending #adaptation #fav" → "…great ending #redux #fav"`). Mass runs fill it in as each entry saves, so a run that fails partway still shows what it changed. It lives only in the page, so a reload or the next run clears it.

On success the local `media_list_entry` row is patched and the seasonal-scores session cache for that user is busted so the next chart run reflects the change. Incremental DB edits bump the pending-changes counter — manual Push if cloud backup is enabled.

## Cloud backup (optional, opt-in per slot)

A slot Push marks only the uploaded version as synced. Edits made during the upload stay pending. Pull saves the ranking and its cloud details together, and skips replacement if the slot changed during download.

Slot-level Push / Pull to a Google Drive folder of your choosing. The whole feature is opt-in — both at sign-in time and per-slot — and the app never touches files you didn't explicitly grant access to.

Google Drive access is currently limited to approved OAuth test users. Before signing in, ask Robert to add your Google account: Robert must sign in to Google Cloud as `cyclohex.robert@gmail.com`, open the [`sorter` project's Google Auth Platform → Audience page](https://console.cloud.google.com/auth/audience?project=sound-abbey-496921-p9), choose **Add users** under **Test users**, enter your Google account email, and save. No app redeploy is needed; retry **Sign in to cloud backup…** after Robert adds you.

### What gets backed up

- One Drive file per slot, written under a folder you pick on first sign-in. The filename is `<slotName>_<slotId>.sorter.json`. New slots use UUID v4 ids so independently created slots remain distinct across devices and an indefinitely growing Drive library; existing short ids remain valid. The same v4 save-file envelope the Download button produces, so you can drop a slot file out of Drive and re-import it via "Load save file…" without any reshaping.
- The slot↔file binding is by Drive file id, not by name. Rename the file in Drive's UI and the binding still works (the app overrides the name on the next Push — the local slot name is the source of truth).
- The undo ring is **stripped before upload**. Personal-scale: smaller blobs, no cross-device undo noise, cloud-as-truth means you'll never want to undo something that happened on a different device.

### Setup

1. Click the ⚙ gear → **Sign in to cloud backup…** — a same-window Google OAuth redirect using PKCE. The app requests only the `drive.file` scope, which can see / touch nothing in your Drive *except* files this app creates or files you explicitly grant via the Picker.
2. After OAuth, the gear menu shows **Pick cloud folder…** — opens Google's Picker for you to choose where backups will live. Any folder works (an existing one, or a fresh "Sorter Backups" folder you make).
3. The folder choice is persisted (`sorter:cloud:folder:v1` in localStorage). You can change folders any time via **Change cloud folder…** in the gear menu.

### Per-slot Push / Pull

Open the gear menu, find the slot row in the saved-sorts list:

- **☁ toggle** turns cloud backup on/off for that slot. Turning it off lets you keep the Drive copy or move it to Trash. Either choice gives the retained local save a fresh UUID and clears its old binding, so turning backup on and Pushing later creates a separate cloud slot instead of reconnecting to the old one.
- **⇡ Push** uploads the current local copy of the slot. Updates the existing Drive file when one is bound, otherwise creates a new one.
- **⇣ Pull** replaces the local copy with the cloud copy in place (keeping the same local slot id and the binding). If the slot is the one currently loaded in memory, the active view reloads to match.

The per-slot meta line shows `cloud ✓` when the local copy matches the last Push from this device, or `cloud ⇡` when there are local changes you haven't pushed yet.

### Conflict handling

- **Cloud copy was changed elsewhere** — if another device (or a hand-edit in Drive) has pushed since this device last synced, the next Push pops a confirm modal. You can Cancel (and Pull first to merge by hand) or **Push anyway**, which overwrites the cloud copy with the local one.
- **Cloud copy was deleted in Drive** — the next Push detects the 404 and creates a fresh file under the chosen folder; the local binding rebinds to the new id and a toast explains what happened.
- **Local storage full on Pull** — if the pulled blob doesn't fit, the app strips its undo ring and retries once. The cloud copy is *not* re-Pushed after the strip, so another device with more quota can still pull the full version.

### Cloud library

Gear menu → **Browse cloud library…** shows every slot file under your chosen folder. Both this library and the RESULT importer's **Google Drive…** browser can sort by title or date in either direction. Selecting the active field toggles its arrow and direction; switching to Title starts ascending, while switching to Date starts descending. They share one browser-persisted preference, defaulting to newest first, so changing either view also determines the initial order the next time either one opens. Pull from here to adopt a cloud slot as a brand-new local slot (different from the per-row Pull, which replaces an existing one in place).

### Sign-out / Delete-everywhere

- **Sign out of cloud** wipes the tokens and the folder selection from localStorage. Cloud-side files are untouched — they stay in your Drive.
- **Delete a slot that has a cloud copy** — **Remove from device** keeps the cloud copy. **Delete everywhere** also moves it to Drive's Trash. **Don't ask again** remembers your choice for cloud-backed slots separately from local-only deletions.

### Sessions / token refresh

The app uses Google's refresh-token flow to silently keep your session alive across page reloads. If the refresh token gets revoked (you removed app access in your Google account, the token aged out, or Safari ITP cleared storage), a yellow **"Cloud session expired — sign in again"** banner appears at the top of the app. No retry queue — re-sign-in and re-trigger whatever you wanted to do.

### Build config

Cloud backup is gated on two build-time env vars:

- **`VITE_GOOGLE_CLIENT_ID`** — your OAuth client id from [Google Cloud Console](https://console.cloud.google.com) (APIs & Services → Credentials → Web application credential type).
- **`VITE_GOOGLE_CLIENT_SECRET`** — the matching "client secret" Google generates alongside the id (same Credentials page, "Client secrets" panel on the right of the OAuth client detail view).

Without either, the gear menu's cloud entry surfaces a "not configured" error on click and the rest of the app still works normally.

> **About the "secret" in a browser bundle.** PKCE-in-the-browser flows usually don't need a client secret, but Google's "Web application" OAuth client type is classified as confidential and rejects token exchange without one — there's no public-client type that accepts arbitrary `https://` redirect URIs the way "Web application" does, so it's the only viable client type for a serverless GitHub-Pages-hosted app. The "secret" therefore ends up inlined into the deployed JS bundle, alongside the client id. The real anti-phishing defense is still the **Authorized redirect URIs** allowlist on the Google Cloud Console side — a stolen id+secret pair can only redirect to URLs you've explicitly registered, which makes phishing your app's consent screen impractical. We treat the secret the same way as the client id: kept out of source so forks don't accidentally consume your Google API quota, but accepted as visible in the built bundle.

For local dev, drop both in a `.env.local` at the repo root (gitignored by `.env*` in `.gitignore`):

```bash
VITE_GOOGLE_CLIENT_ID=123456-abc….apps.googleusercontent.com
VITE_GOOGLE_CLIENT_SECRET=GOCSPX-…
```

Then `npm start` (rebuilds + serves) or `npm run dev` picks them up. **Vite inlines env vars at build time**, so if you change `.env.local` while `npm start` is running you have to Ctrl+C and re-run it before the new value takes effect.

### AniList accounts

Sign in via **gear menu → Databases tab → Sign in to AniList**. A pop-up opens AniList; after you approve, the token returns automatically (same idea as Postman's `oauth.pstmn.io` callback — we host our own callback page).

**One-time AniList API client setup** ([developer settings](https://anilist.co/settings/developer)):

1. Create a client and copy the **Client ID**.
2. Set **Redirect URL** to exactly:
   `https://robert-huang.github.io/sorter/anilist-oauth-callback.html`
   (Forks: set `VITE_ANILIST_OAUTH_CALLBACK_URL` to your own hosted `anilist-oauth-callback.html` URL.)
3. Add to `.env.local` and restart the dev server:

```bash
VITE_ANILIST_CLIENT_ID=12345
```

Uses **implicit grant** — the access token arrives in the redirect URL hash, so no server-side token exchange (AniList’s `/oauth/token` endpoint is not browser-CORS-enabled). That single redirect URL works for **localhost and production**.

Once any account is signed in, the sign-in help text is hidden and the **Sign in to AniList** button is shown faded as a secondary action for adding another account.

After sign-in, import **your own** AniList username on START (or in Tools) to pull hidden custom-list entries. Other people's usernames still use the public API.

```bash
# optional fork override:
# VITE_ANILIST_OAUTH_CALLBACK_URL=https://you.github.io/your-repo/anilist-oauth-callback.html
```

### Deploying to GitHub Pages with cloud backup

The included `.github/workflows/deploy.yml` builds + publishes the app to GitHub Pages on every push to `main`. To enable cloud backup on the deployed copy:

1. **Add repo secrets** — Repo Settings → Secrets and variables → Actions → **New repository secret**:
    - `VITE_GOOGLE_CLIENT_ID` — your `…apps.googleusercontent.com` OAuth client id
    - `VITE_GOOGLE_CLIENT_SECRET` — the matching client secret
    - `VITE_ANILIST_CLIENT_ID` — your AniList API client id ([developer settings](https://anilist.co/settings/developer))
   The workflow's `npm run build` step reads these via `${{ secrets.* }}` and inlines them into the deployed bundle. If any is missing, that feature shows a "not configured" banner; the rest of the app still works.
2. **Register the GitHub Pages URL with your OAuth client** — in Google Cloud Console → APIs & Services → Credentials → your OAuth client:
    - Authorized JavaScript origins: `https://<your-username>.github.io`
    - Authorized redirect URIs: `https://<your-username>.github.io/<repo-name>/` *(trailing slash is mandatory — Google does exact-string matching, and every app entry point uses this shared root callback before returning to its originating page)*

## Where state physically lives

| What | Where |
| --- | --- |
| Explicit JSON downloads | Wherever your browser's download dialog points (default `~/Downloads/`). Real files, user-owned, portable. |
| Slot manifest | `localStorage` key `sorter:slots:v1`. Tracks slot ids, names, and which is active. |
| Slot blobs | `localStorage` key `sorter:slot:<id>:v1` per slot. Holds items, progress, undo ring for that slot. |
| Settings (theme, etc.) | `localStorage` key `sorter:settings:v1`. |
| Cloud OAuth tokens | `localStorage` key `sorter:cloud:tokens:v1`. Access + refresh tokens for Google Drive. Wiped by Sign out. |
| Cloud folder selection | `localStorage` key `sorter:cloud:folder:v1`. Drive folder id + display name. Wiped by Sign out. |
| Cloud PKCE state (transient) | `sessionStorage` key `sorter:cloud:pkce:v1`. Lives only across the OAuth redirect round-trip. |
| Pre-auth URL hash (transient) | `sessionStorage` key `sorter:preAuthHash`. Restores any in-flight `#share=…` payload after the OAuth redirect. |
| Cloud slot files | One JSON file per opted-in slot inside the Drive folder you picked. Named `<slotName>_<slotId>.sorter.json`. |
| AniList cache (source DB) | SQLite in **OPFS**: `/anilist.sqlite` (or `/anilist-mem.sqlite` in the in-memory fallback). Shared by Sorter + Anime to Anime + Anime Tools. |
| Activity Summary | Activity history, score snapshots, corrections and scan checkpoints live in the AniList database. `localStorage` key `tools:activitySummary:v1` remembers the account and chart controls, not whether charts are open. |
| Source DB sync metadata | `localStorage` key `sorter:db-sync:v1`. Per-source etags, push/pull times, pending-change count, scrape lock. A stale scrape lock expires after 5 minutes, or can be cleared with **Clear scrape lock** in the advanced storage diagnostics. |
| AniList display preferences | `localStorage` key `anilist:display-preferences:v1`. Title language + staff-name format. |
| AniList OAuth accounts | `localStorage` key `anilist:accounts:v1`. Access tokens + expiry per signed-in user. Wiped per-account on sign-out. |
| Tools active tab | `localStorage` key `anime-tools-active-tool`. Last-selected Tools tab id. |
| Tools global preferences | `localStorage` key `anime-tools:preferences:v1`. e.g. Shared Staff "show all production roles". |
| Tools per-panel forms | `localStorage` keys `anime-tools-*-form` (and legacy `*-query` keys). Persist textarea + toggle state per tool, including Shared Credits/Staff staged queries. |
| User Scores settings | `localStorage` key `anime-tools-score-comparison-settings`. Users, media type, chips, filters, sort, stat. |
| Tools user history | `localStorage` key `anime-tools-user-history`. Previously used usernames for the multi-user chip fields (max 50). |
| Tools query matches | IndexedDB tools cache (`tools-api` namespace), keys `shared-credits:query:*` / `shared-staff:query:*`. 30-day TTL. |
| Theme-song preview volume | `localStorage` key `theme-song-preview:volume:v1`. |
| Sort versions | Inside each slot blob / save file (`versions`). |
| Tools gear last tab | `localStorage` key `anime-tools:settings:lastTab`. Settings vs Database tab in Tools gear menu. |
| Anime-to-Anime theme | `localStorage` key `anime-to-anime-theme`. Shared by Anime to Anime + Anime Tools. |
| Cloud source-DB files | One `.sqlite` per source under a `db/` subfolder of your Drive folder (e.g. `db/anilist.sqlite`). |
| Image cache | Browser HTTP cache; auto-managed. |

All `localStorage` entries live inside the browser's profile directory (macOS Chrome: `~/Library/Application Support/Google/Chrome/<profile>/Local Storage/leveldb/`). They survive restarts; vanish if you clear browsing data; scoped to one browser on one machine.

## Tests

```bash
npm test            # one-shot
npm run test:watch  # watch mode
```

Coverage:

- **Merge algorithm** (`queueMergeSort.test.ts`): init, picks, hide/unhide, addItem / addItems (batch singletons), appendPreRanked, reorder, break-apart, undo round-trips, degenerate-frame skipping, exile-on-close, manual Insert / Forget / Cancel insert, auto-insert heuristic / install / drain / rank-aware bounds / hide-id / forecast.
- **Binary-insertion primitive** (`binaryInsertion.test.ts`): `startInsert / applyInsertPick`, zero-comparison collapse, lex oracle, tight-bounds.
- **Insertion engine** (`insertionSort.test.ts`): seed-as-sorted, FIFO drain, add/addItems mid-plan, hide-while-inserting, snapshot/restore.
- **Confirmation engine** (`confirmationSort.test.ts`): seed shape, all-left fast path on a correct list, right-pick insert into prefix.
- **Engine dispatch** (`engine.test.ts`): polymorphic getPair / comparisonsRemaining / hide / unhide / addItems, `finalizeCompletedState`, completion normalization + undo round-trip.
- **CSV** (`csv.test.ts`): canonical key, header detection, dedup with metadata merging, multi-source parsing.
- **Storage** (`storage.test.ts`): slot CRUD, legacy v1 migration, cap eviction (pin-aware), autosave routing + debounce + force-flush + discard-pending, v1 → v3 and v2 → v3 progress upgrades (including undo ring), v3/v4 round-trip for merge, insertion, and confirmation engine shapes, two-stage quota recovery (trim undo → evict non-pinned), manifest repair from orphaned slot blobs after manifest corruption.
- **Sort versions** (`sortVersions.test.ts`): auto-record rules, live-version upsert/freeze, diffs and summaries (raw vs moved-items counting, swaps, single long moves), renames, imported-version merge (date order, predecessor de-dupe, fresh ids).
- **Share link** (`share.test.ts`): encode/decode round-trip (incl. non-ASCII labels, order preservation, dropped-undefined optional fields), failure modes (bad base64, bad JSON, wrong version, empty items, wrong-type optional fields), URL hash extraction.
- **Cloud backup** (`cloud.test.ts`): filename build/parse, etag-mismatch handling, provider proxy behavior.
- **AniList importer & cache** (`lib/importers/anilist/__tests__/`): `importer` / `favourites` (wipe-and-rebuild), `transport` (serialization + 429 backoff), `runners`, `lazyExpansion`, `queries.filmography`, `migration`, `mappers`, `readQueries`, `anilistSource`, `anilistAuth` (OAuth account storage + `requireAccessTokenForUsername`), `listMutations` (dynamic `SaveMediaListEntry` builder), label builders (`mediaDisplayLabel`, `personDisplayLabel`, `anilistItemLabel`, `mediaSort`), and filters (`filters`, `characterStaffFilters`, `staffRoleFilter`).
- **Local source DB / OPFS** (`lib/db/__tests__/`): `client`, `workerInit`, `dbWorkerCore`, `dbExec`, `dbTransport`, `opfs` / `opfsLock` / `opfsInstallRetry`, `migration-runner`, `sync`, `syncManifest`, `merge` (row-level pull merge).
- **AniList UI** (`components/__tests__/`): `AnilistDetailModal`, `StaffDetailModal` (lazy expand / refresh / my-list toggle / stale warning / middle-click), `ItemThumb`, `StagedItemsPanel` (engine split button + confirmation default for single ranked sublist), `FilterBar`, `listScreenH`, `compareScreenH`.
- **Anime to Anime** (`animeToAnime/__tests__/`): `cachedGraph` (0–1 BFS shortest-path), `listFilter`, `pathHopLabels`, `vaCreditDisplay`, `preferences`.
- **Anime Tools** (`tools/__tests__/`): `sharedCreditsLogic` / `sharedCreditsApi`, `sharedStaffLogic` / `sharedStaffRelatedAnime`, `seasonalScoresLogic` / `seasonalScoresApi` / `seasonalMalApi` / `SeasonalScoresPanel`, `scoreComparisonLogic` / `ScoreComparisonPanel`, `ToolUserChipsField`, `toolQueryCache` / `SharedQueryStaging`, `franchiseScoresLogic` / `franchiseScoresApi`, `adaptationScoresLogic` / `adaptationScoresApi`, `statsLogic` / `statsApi`, `weeklyCalendarLogic` / `weeklyCalendarApi`, `favouritesLogic` / `favouritesApi`, `updateListEntryLogic` / `updateListEntryApi`, `parseToolLines`, `staffRoleBuckets`, `toolsDisplayRelabel`, `toolsFetchPolicy`.
- **Hooks** (`hooks/__tests__/`): `useAnilistWaitCountdown` (rate-limit countdown).

## Save-file format & migration

Browser saves in IndexedDB and downloaded JSON files use the same version numbers.

- **v1** — original single-engine schema (no `engine` field on `progress`).
- **v2** — adds the `engine: 'merge' | 'insertion'` discriminator plus the merge engine's `unplaced / pendingPlacements / currentPlacement` fields (the original "Place" vocabulary). Current builds also persist `engine: 'confirmation'` on in-progress confirmation sorts (same v4 envelope).
- **v3** — renames the placement fields to **insert** vocabulary (`pendingManualInserts / currentManualInsert`) and adds **`currentAutoInsert`** for the auto-insert frame.
- **v4** — renames `unplaced → toBeInserted` on merge progress for vocabulary consistency with the rest of the Insert-flavored API.
- **v5** — same shape as v4 plus `unplacedIds` ([candidates](#candidates)) on `progress` and/or on versions. Used for saves with candidates but no tiers. A v4-only build would load such a file and drop the candidates on its next save, so the bump makes older builds refuse it instead. Optional insertion run fields were added without a bump because a build that drops them only loses a speed-up. `versions` was also added without a bump, so a build from before version history drops the history on its next save; every build since reads it, so a bump now would only make those builds refuse files they handle correctly.
- **v6** — written when progress, undo or history contains tiers, with or without candidates. Each tier is `{id, label, count}` in ranking order. During an unfinished re-sort `tierOrder` preserves the prior ranked population. Untiered slots still use v4 or v5.
- **v7** — used when the active sort or undo history contains comparable tier dividers. `tierGaps` identifies the temporary dividers in engine order. They are not catalogue items and do not appear in completed rankings or version history. In-progress v6 saves retain their original placement rules.

Loaders accept any version 1–6. The upgrade path is deliberately minimal and shape-driven: missing fields default-fill rather than being translated from legacy names. The per-version acceptable losses are:

- **v1 → current**: no exile/insert fields existed, so all defaults are zero/empty/null. No data lost.
- **v2 → current**: `pendingPlacements` and `currentPlacement` are dropped on load; a save paused mid-Place silently loses its in-flight frame and any queued-to-be-Placed items.
- **v3 → current**: `unplaced` is dropped on load; any items sitting in the "to be inserted" bucket disappear.
- The undo ring is upgraded entry-by-entry the same way.

**Optional fields without a version bump** — `versions` (see [Version history](#version-history)) is an optional trailing key, absent when a sort has none. Older v4 readers ignore it, and malformed entries are dropped on load. It is kept as the **last** key because autosave compares blobs as JSON strings. Merge progress may also carry `currentAutoInsert.alternatingBounds` / `upperAnchorId` (see [Auto-insert](#auto-insert-merge-engine)), and frames without them keep the old drain order.

The next write persists the blob as v4. Older builds that only understand v1 / v2 / v3 will **not** be able to read v4 blobs (the version check is strict — download a JSON copy first if you need to roll back). Rationale for the lossy upgrades: this is a personal-scale app; the simplification was worth more than per-version translation shims.

## Project layout

```
anime-to-anime.html     # Anime to Anime entry (Vite multi-page build)
tools.html              # Anime Tools entry (Vite multi-page build)
anilist-oauth-callback.html  # OAuth popup callback (hosted on GitHub Pages)
index.html              # main sorter app
src/
  animeToAnime/         # Anime to Anime game (AnimeToAnimeApp.tsx, EndpointPicker,
                        # VA/production/filmography hop buttons, path trail,
                        # WinScreen, AnimeToAnimeSettingsMenu, cachedGraph 0–1 BFS)
  tools/                # Anime Tools (ToolsApp.tsx, ToolsHeader, ToolsSettingsMenu,
                        # ToolTabs, ToolRunButton, ToolUsernameField, toolEntityLinks
                        # incl. MalShowLink, ToolUserChipsField + toolUserHistory
                        # (multi-user chips), ToolQueryStaging + toolQueryCache
                        # (staged queries, 30-day match cache), ToolClearableTextarea,
                        # scoreComparisonFitStore (User Scores fit → gear menu))
    activity/           # Activity Summary, Year in Review, Timeline, Activity Log and counting
    panels/             # SharedCreditsPanel, SharedStaffPanel, SeasonalScoresPanel
                        # (+ seasonalMalApi for mal: users), ScoreComparisonPanel
                        # (User Scores), FranchiseScoresPanel, AdaptationScoresPanel,
                        # StatsPanel, WeeklyCalendarPanel, FavouritesPanel,
                        # ReorderFavouritesPanel, UpdateListEntryPanel
                        # + *Logic.ts / *Api.ts per tool
    toolsPreferences.ts # global Tools prefs (productionAllRoles, Seasonal Scores
                        # repeats / span seasons / include MAL scores, Weekly Calendar
                        # toggles, User Scores rescale target, Bump Chart options)
    toolTypes.ts        # ToolId union + active-tab localStorage
    __tests__/          # per-tool logic/api suites
  main.tsx, App.tsx, styles.css, lib/appRoutes.ts
  lib/
    types.ts            # SortState / SortProgress (discriminated union: MergeProgress
                        # | InsertionProgress | ConfirmationProgress) / Item /
                        # MergeFrame / InsertFrame / ManualInsertFrame / AutoInsertFrame /
                        # SaveFile (v1|v2|v3|v4) / SlotMeta / SlotsManifest
    binaryInsertion.ts  # pure primitive: startInsert / applyInsertPick / getInsertPair /
                        # worstCaseInsertCost
    queueMergeSort.ts   # merge engine: initSort, seedFromSublists, pickLeft, pickRight,
                        # hideItem, unhideItem, addItem, addItems (batch singletons),
                        # appendPreRankedSublist, reorderInSublist, reorderInCurrentMerge,
                        # breakApartSublist,
                        # manualInsert, forgetItem, cancelManualInsert,
                        # shouldAutoInsert (heuristic), MergeOptions,
                        # mergesRemaining, comparisonsRemaining, getRanking
    insertionSort.ts    # insertion engine: buildInsertionState, seedAsSorted, pickLeft,
                        # pickRight, addItem, addItems, hideItem, unhideItem,
                        # snapshotProgress, restoreProgress, comparisonsRemaining,
                        # getRanking
    confirmationSort.ts # confirmation engine: seedConfirmation, confirm + insert phases,
                        # pickLeft/Right, hide/unhide, reorderInConfirmed,
                        # returnToPending, comparisonsRemaining /
                        # optimisticComparisonsRemaining, getRanking
    engine.ts           # polymorphic dispatch facade (getPair, comparisonsRemaining,
                        # snapshotProgress, restoreProgress, pickLeft/Right, hide/unhide,
                        # addItem, addItems, finalizeCompletedState, seedAsDoneMerge)
    csv.ts              # canonical key, header detection, parse, dedup
    sortVersions.ts     # version history: auto-record / live upsert / diff / import merge
    sortVersionShape.ts # version normalization (import-cycle-free, used by storage)
    importFileKind.ts   # sniff single-slot save vs backup archive (drop targets)
    storage.ts          # isAutosaveAvailable, slot CRUD, upgradeProgress (v1/v2/v3 → v4),
                        # migrateLegacyIfNeeded, repairManifestIfCorrupt,
                        # scheduleAutosave/flushAutosave/discardPendingAutosave,
                        # pinSlot, peekEvictionTarget, isAtCapAndAllPinned,
                        # subscribeAutosaveError (two-stage quota recovery),
                        # downloadSave/loadSaveFromFile, settings
    share.ts            # encodeShareLink/decodeShareLink (URL-fragment payload),
                        # shareUrlFor, readShareParamFromHash
    cloud.ts            # provider-agnostic cloud backup interface +
                        # proxy + filename helpers (buildSlotFilename,
                        # parseDisplayNameFromFilename) + CloudEtagMismatchError
    cloud/
      googleDrive.ts    # Google Drive provider impl: PKCE OAuth, token storage,
                        # folder picker integration, list/pull/push/remove,
                        # 404-fallback create-new, version-based etag check
    importers/anilist/  # AniList source: importer + favourites (fetch list/favourites
                        # → SQLite, wipe-and-rebuild), transport (HTTP + 429 backoff),
                        # anilistAuth (OAuth implicit grant, multi-account storage),
                        # listMutations (SaveMediaListEntry GraphQL builder),
                        # queries / graphQueries, mappers, readQueries (productionReads),
                        # lazyExpansion + expandStaffFilmography / expandMediaRelations,
                        # runners, filters / characterStaffFilters / staffRoleFilter,
                        # toolsFetchPolicy / toolsImportContext / toolsSessionMemo,
                        # label builders (mediaDisplayLabel / personDisplayLabel /
                        # anilistItemLabel / mediaSort) + displayPreferences, anilistSource
    db/                 # OPFS SQLite layer: client + worker + dbWorkerCore (RPC),
                        # dbTransport, opfs / opfsLock / opfsInstallRetry, migrations +
                        # migration-runner, sync + syncManifest (Drive push/pull, pending
                        # changes, scrape lock), merge (row-level pull merge),
                        # dbPageLifecycle
    __tests__/          # vitest suites
  hooks/                # useKeyboard, useAnilistDisplayPreferences,
                        # useAnilistWaitCountdown, useSourceDbSync, useToolsPreferences
  components/           # Header, SettingsMenu (now with cloud sign-in / browse /
                        # change folder / sign-out entries), StartScreen,
                        # ImportPreview,
                        # SlotList (pin ★ toggle + per-row cloud opt-in /
                        #          Push / Pull controls when cloud is ready),
                        # ListScreen (engine-aware),
                        # CompareScreen (engine indicator + cancel-placement;
                        #   delegates to ConfirmationCompareScreen),
                        # ConfirmationCompareScreen (asymmetric confirm layout),
                        # ResultScreen (+ Add items, + Share link, Save version /
                        #   Versions), SortVersionsModal, SortHistoryPage
                        #   (version history editor), ThemeSongPreviewPlayer
                        #   (AnisongDB preview), ItemCard,
                        # ItemThumb (shared image + onError-fallback initials),
                        # Modal (shared dialog shell: focus trap / Escape /
                        #        restore-focus / role+aria),
                        # AddItemsModal (unified Single / Multiple tabs),
                        # ShareLinkModal (sender: URL + copy + size warn),
                        # SharedImportModal (recipient: preview + import-as-new),
                        # SlotDeleteConfirmModal (split into Remove from device /
                        #                         Delete everywhere when slot
                        #                         has a cloud copy),
                        # SlotCapConfirmModal,
                        # StartOverConfirmModal, EditItemModal,
                        # CloudLibraryModal (read-only browse + Pull-as-new-slot),
                        # CloudPushConflictModal (etag-mismatch confirm),
                        # itemDetailContext (canOpenItemDetail + opener),
                        # AnilistStartMode (START AniList import + FilterBar + preview),
                        # StagedItemsPanel (cross-source staging + engine split button),
                        # FilterBar, AnilistDetailModal (media), StaffDetailModal,
                        # sourceDatabasesSection + AnilistDisplayPreferencesPanel,
                        # AnilistAccountsSection, CloudBackupSection, AppNavFab,
                        # AppBannerStack, SettingsGitHubLink
```

## Roadmap

- **AniList integration** — import lists/favourites into a local OPFS SQLite cache, filter + stage to sort, media/staff detail panels, Drive backup of the cache, and OAuth for your own list mutations. (Shipped — see [Importing from AniList](#importing-from-anilist), [AniList detail panels](#anilist-detail-panels), [Local source database](#local-source-database-anilist-cache), and [AniList accounts](#anilist-accounts).) Design notes live in `.cursor/plans/`.
- **Anime Tools** — shared credits/staff comparison, seasonal score charts (multi-user, plus `mal:` lists), multi-user score comparison (User Scores), franchise relation walks, adaptation mapping, list statistics (Stats), favourites VA ranking, and Update List Entry mutations. (Shipped — see [Anime Tools — tabs](#anime-tools--tabs).)
- Additional import sources beyond AniList, reusing the same per-source SQLite cache layer.

## License

Personal project. Do whatever you want with it.
