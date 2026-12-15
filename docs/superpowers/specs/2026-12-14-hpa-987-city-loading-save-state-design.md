# HPA-987 design — City loading and truthful save state

- [Linear HPA-987 (High)](https://linear.app/cwchanap/issue/HPA-987/fix-city-loading-and-show-the-real-save-state)
- Baseline: main `f3ad051521e68d52a84d2d18155f6285c62fbf9e` (UAT round 4).
- Companion: [implementation plan](../plans/2026-12-14-hpa-987-city-loading-save-state.md).
- One PR for H1, L12, M1, L13 and L10. This document proposes work; it is not implementation or acceptance evidence.

## Goal

A player must be able to reopen any city built using the supported ordinary road/track tools, know that routine clock progress is being autosaved, and recover from a city-specific load failure without losing a healthy city. Match the ticket's two supplied mockups, not a new visual design.

## Verified baseline and root causes

| Area | Current code on main | Consequence |
| --- | --- | --- |
| Crossing | `crates/caelum-core/src/transit.rs:1653` allows track on empty or road tiles with no structure owner; `persistence/map.rs:159` rejects every road+track tile with InvalidInfrastructureCoexistence. `road.rs:1419` also allows road placement over bare track. | Legal built state can save but cannot restore. |
| Structures | `road.rs:995–1006` assigns automatic junction ownership after pruning. Road edits reach `refresh_automatic_junctions` directly. Roundabout removals in `transit.rs:208,237` reach it via `refresh_all_automatic_junctions`. Roundabout placement already checks for track (`roundabouts.rs:187`). | An ordinary crossing can become an owned tile that cannot be restored. Guard the common ownership assignment. |
| Dirty state | `createGameRuntime.ts:628–636` marks every applied dispatch/tick dirty; reset also marks dirty. `workingSaveRuntime.ts` drains gameplay inside one busy gate and clears dirty only after a successful write/install. The existing timer in `createGameRuntime.ts:1911` uses dirty and a 60,000 ms interval. | Tick-only progress is treated like a player construction edit in the chip and browser leave prompt. |
| Load | `workingSaveRuntime.ts` saves a dirty current city before reading the destination; a definite restore rejection preserves the engine and active city, whereas a thrown restore/install clears ambiguous identity. `App.svelte:257` refreshes list metadata after Load but surfaces the shared generic error; `CityLibraryScreen.svelte:40` prefers the last-played ID without considering failures. | A broken city remains Continue's target; no destination name or recovery guidance. |
| Shell | `App.svelte` shares one save status between Topbar and City dock. Browser `beforeunload` prompts on dirty, while Tauri silently saves dirty progress on close. The `.chip` rule in `src/styles.css:122` uses `inline-flex`. The trailing space after the dot in `Topbar.svelte:73` survives in `textContent` but collapses at the flex item boundary before Retry. New City shows Riverside as a placeholder. | Only the browser prompt needs the player-edit flag. Preserve desktop progress on quit. |

## 1. One durable crossing rule

Keep the current snapshot schema, Rust engine, topology, track path and both thin host contracts. A tile may be ordinary road + track when it has no road structure owner. Its road edges, track flag, area and one-way data survive the normal save/restore path; existing road/track rendering and vehicle interaction stay unchanged. No special crossing entity, signals, collision system, migration, or repair tool.

Use one internal predicate `track_conflicts_with_structure(tile)` for `tile.has_track && tile.road_structure_id.is_some()`. In `persistence/map.rs:159`, reject that combination with `TileError::InvalidInfrastructureCoexistence` regardless of tile kind. Roundabout footprints can be `empty` as well as `road`. Keep all other validation and the current schema so existing legal crossings reopen.

In `road.rs::refresh_automatic_junctions`, check the same predicate as each final footprint tile receives its candidate owner, after edge pruning has settled. On conflict return `GameplayRejection::at(RejectionCode::BlockedTile, *point)` and discard the candidate. This covers road preview, commit and both roundabout removal paths without another scan or a comparison with the original map. Keep junction discovery, explicit roundabout placement and track placement rules intact. Never erase track. A side street that turns a level crossing into a T or + junction now gets the existing “That tile is blocked.” message. Ordinary crossings and unowned corners remain legal.

## 2. Two meanings of dirty, one save pipeline

Keep `RuntimePersistenceView.dirty` as the durable-snapshot pending bit for the existing autosave timer and pre-save on load/create. Add one boolean `playerDirty` (unsaved player changes), with invariant playerDirty implies dirty. No revision counter, second save queue, extra timer, or new storage operation. `markDirty(source: "simulation" | "player" = "player")` sets dirty for either source and only sets playerDirty for player changes; a simulation mark never clears it.

| Event | dirty | playerDirty |
| --- | --- | --- |
| Applied tick, including growth/day rollover | true | unchanged |
| Applied pause/speed control | true | unchanged |
| Applied gameplay mutation (build, paint, demolish, undo, line creation/edit/rename/recolor, service changes etc.) | true | true |
| Successful gameplay reset | true | true |
| Successful changed active-city rename | true | true |
| No-op/rejected action, local UI selection/draft, rejected rename, inactive-city rename | unchanged | unchanged |
| Save write succeeds; new city/load installs successfully; active city deleted or ambiguous restore clears identity | false | false |
| Save fails | retained | retained |

Pass an explicit simulation source from `enqueueTick` into `commitDispatchResult`. Also classify `setPaused` and `setSpeed` as simulation. Only applied results mark dirty. Default every other applied result to player, including a missing intent. The deploy helper can omit an intent on a suppressed rejection (`createGameRuntime.ts:1392`), so absence alone cannot identify a tick. Preserve existing notice handling. Reset uses the player default. Rename currently writes metadata immediately through the existing renameCity store method: preserve that durability and name validation. A changed active rename marks the snapshot pending for the ticket's requested amber-until-save feedback; the name itself is already durable. Do not dirty a different city's gameplay on an inactive rename; no-op rename does not mark. These are explicit product interpretations of the ticket rather than changing the store contract.

All dirty checks in workingSaveRuntime for switch pre-save and create pre-save, and in createGameRuntime for timer admission, stay on dirty. Keep the existing one busy gate and gameplay drain; clear both flags only where the existing dirty flag clears after successful save/activation or loss of identity. Save failure preserves both. Save Now and Retry still use the same capture/write. Clock-only progression is still saved on the existing 60-second eligible interval even when the chip stays calm; interaction guards can defer attempts as before. A save snapshot is paused on restore as today. Do not promise an unconditional 60-second recovery bound during failed/blocked saves.

Only browser `beforeunload` (`src/App.svelte:885`) uses `playerDirty` for leave protection. Clock progress alone never prompts. Keep Tauri `onCloseRequested`, its post-failure version check and `closeEscape` invalidation on total `dirty` unchanged. Desktop quit silently saves clock and growth progress too, retaining the existing failure and second-close behavior. Update architecture notes for both flags.

### Save-status projection

Keep one shared pure projection `saveStatus(view, nowMs, clockRunning)` in saveStatus.ts. App derives clockRunning from the actual gameplay snapshot (`!state.paused && state.speed > 0`); never from the rAF host lifecycle. Keep the existing data-state values and age formatting. Priority is saving > no-active fallback > failed > playerDirty > saved. Busy alone does not change the label. Invalid/missing savedAt retains the existing Not saved fallback.

- Clean-running (including tick-only dirty): green saved state, checkmark and **Autosaved N s ago** (age uses the last successful durable savedAt; same min/hour/day rollover).
- Paused/zero speed without player edits: green **Saved N s ago**. Pause alone does not introduce amber.
- Player edits: amber **Unsaved changes** until success.
- Saving: neutral **Saving…**. A failed save is red **Couldn't save · Retry** in topbar, with actual spacing before the button. City dock shares the status label and its existing Save Now recovery.
- No active city: existing Working…/Not saved behavior. A successful create/load/manual save is a valid baseline for Autosaved while running; wording describes the autosave mode and most recent durable save, not a separate save-history field.

Keep `saveStatus().label` plain text for both surfaces. For `status.state === "saved"`, render the topbar check as a decorative inline SVG with `aria-hidden="true"` and `currentColor`, following the clock controls. Render the failed chip’s middle dot in its own `aria-hidden` span and use a 4px `gap` on `.topbar-save-status`. Keep the real Retry button, its busy state, the existing semantic colors and the shared age timer. Verify the rendered gap as well as the text.

## 3. Destination-specific failure, session-only exclusion

Extend `WorkingSaveError` with `{ kind: "loadFailed"; error: CitySaveStoreError | SnapshotError }`. Inside `load` only, wrap the store cause from `readCity` and the backend cause from `restoreAndInstall`. Propagate unavailable/disposed, busy, gate/drain and `switchSaveFailed` errors unchanged. Create also calls `restoreAndInstall`, so keep that helper operation-neutral. A definitive rejection preserves the active engine and identity. A thrown restore/install still clears ambiguous identity. Return `loadFailed` to the caller and exclude it from `persistence.error` alongside `switchSaveFailed` in `runExclusive`. The named card owns this feedback. Leave App’s `cityError` derivation unchanged. Keep diagnostics internal. Add the exhaustive branch and a pure helper for the named card copy in `src/runtime/rejectionMessages.ts`.

App owns a session set `failedIds` and an independent nullable `lastLoadFailure` (ID, name and safe reason). In `handleLoadCity`, capture the requested name before awaiting the load. On `loadFailed` only, add the ID immutably and set the named card before `refreshCities(true)`. Continue and row Load use this same path. List refreshes, Save Now and autosave preserve both values. Use a single alert slot per surface so a list error with Retry takes precedence if present.

- Use one small shared city load-failure card in Library and City dock; adapt layout to dock width. Render the formatter’s output. For `unsupportedSchema` or `invalidSnapshot`, match the mockup's named title and explanation that it may be older or damaged, with "Delete {name} or open another city." For read/host failure, use neutral "The save couldn't be read/opened" and the same next steps rather than assert corruption. Never expose raw diagnostics or claim that untested cities were validated; other cities remain available. Keep role=alert and normal Svelte escaping.
- Pass failed IDs to the existing CityList in both surfaces. A marked row uses danger tint/outline, **Can't open** badge in place of the saved-time text and no Load action for this session; Delete uses the existing two-click confirmation and name-flush/disabled behavior. The card explains the next steps, no duplicate destructive button. Remove an ID only after its deletion succeeds. A failed delete keeps the badge.
- In `src/ui/lastPlayedCity.ts`, add pure `continueCity(cities, lastPlayedId, failedIds)` beside `readLastPlayedCityId`. Filter out failed IDs and prefer a healthy last-played ID. If missing or failed, choose the newest eligible city via `sortCitySummaries` (savedAt descending, existing ID tie-break; do not assume a locally updated list stays sorted). Clicking Continue loads only that target, never silently loops over saves. If it fails, show its error and offer the next eligible city. In `CityLibraryScreen.svelte`, render the actions and city list whenever the loaded list is nonempty. Only the Continue button depends on `continueTarget !== null`. If every city failed, New City and all deletable rows stay visible. No change to healthy last-played preference or persistent key except existing successful activation behavior.
- Clear `lastLoadFailure` when `beginPersistenceMutation()` starts a load, rename, delete or create, and when `handleShowNewCity()` opens New City. This retires stale names and lets a new failure own the alert even if the action fails. Keep `failedIds` through these actions, including rename and successful activation of a different city. A fresh mount resets both values. Preserve list Retry, request IDs, rename flush and delete confirmation.

## 4. UI fidelity and scope

Authoritative Linear resources (retrieved HTML source, 1440x900): `uat4-fix-mockups.html?screen=load` / `r4-load.png` show a red bordered alert with a danger icon/title, Harbour's tinted row and badge, Delete only, green Continue Riverside and New City. `?screen=save` / `r4-save.png` show the checkmarked green age chip, amber edit chip, muted Saving…, red failed chip with a spaced Retry, and empty field "Name your city". Use the current Sunny Diorama font/spacing/palette in styles.css and responsive structure; the mockup's yellow annotations and fixed-position background overlays are not UI to ship. Change NewCityScreen placeholder only; retain label, disabled Create city hint, validation, template and layout. No asset/SFX task required.

Out of scope: save repair/history/migrations, new persistence services, retries/backoff, schema/host/store protocol changes, new crossing traffic rules, redesigning docks, unrelated Build or Inspect/Lines feedback (HPA-989/HPA-991), art. No backward-compatibility wrapper; this fix simply recognizes a current-schema legal state.

## Acceptance summary

Rust tests prove that a train traverses a restored crossing and that illegal ownership is rejected atomically. Runtime fake timers cover two autosave intervals plus an edit through the next write. UI tests cover browser leave protection and dock failure behavior. Extend real WASM/IndexedDB Playwright coverage with a crossing through Continue, a malformed save with fallback and one running autosave. Use one browser MCP pass for the full ticket scenarios, including City dock Load, two minutes of running without amber, an edit through autosave, Retry and screenshot comparison with the Linear mockups at 1440×900. Record evidence in the PR and require green CI. See the plan for details.
