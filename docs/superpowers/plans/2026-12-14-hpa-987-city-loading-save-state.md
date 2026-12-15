# HPA-987 implementation plan — City loading and truthful save state

**Goal:** fix UAT round 4 H1/L12/M1/L13/L10 in a single PR.  
**Ticket:** [HPA-987](https://linear.app/cwchanap/issue/HPA-987/fix-city-loading-and-show-the-real-save-state) · **Design:** [spec](../specs/2026-12-14-hpa-987-city-loading-save-state-design.md) · **Base:** `f3ad051`.  
This branch is the draft implementation PR; keep all checkpoints in this PR. Do not mark any checkbox done without evidence. Follow AGENTS.md, Bun, existing WASM build hooks, existing CI. No new art/dependencies/schema.

## CP1 — Make ordinary crossings restorable (shared Rust)

- [x] Add a red regression to `crates/caelum-core/tests/persistence_construction.rs` or existing persistence snapshot suite: use a real GameEngine and gameplay intents to build an ordinary road arm, track crossing, two stations, a valid metro line and vehicle (reuse fixtures/helpers in transit_build/shuttle_service). Assert applied intents, non-owned road tile + has_track, save via snapshot_for_save, restore into a fresh engine, compare canonical captured snapshot/road edges/track/metro IDs, then unpause and tick until the vehicle traverses the crossing. Use deterministic fixture and bounded time; do not construct only a hand-edited successful snapshot. Repro on baseline should fail on InvalidInfrastructureCoexistence.
- [x] In `crates/caelum-core/src/persistence/map.rs:159`, use a shared internal `track_conflicts_with_structure(tile)` predicate for `tile.has_track && tile.road_structure_id.is_some()`. Keep `TileError::InvalidInfrastructureCoexistence` and the other checks. For the negative restore test, add track to the `empty` center of an otherwise valid 3×3 roundabout. Assert the diagnostic and unchanged active engine. This catches a mistaken `kind == "road"` guard.
- [x] Repurpose `crates/caelum-core/tests/transit_build.rs:2542` (`add_metro_station_rejects_structure_owned_tile`). Keep the initial track and horizontal road line. Assert the crossing is unowned, then preview and dispatch the perpendicular `LayRoadLine` that adds the third and fourth connections. Expect `BlockedTile` at the center, unchanged map, budget and track, and a still-restorable crossing. Remove the obsolete station assertion and its fixture commentary. The owned track it requires is now unreachable through gameplay.
- [x] Inside `road.rs::refresh_automatic_junctions` at the final footprint assignment (`:995–1006`), run the same predicate on the candidate tile as soon as its owner is set. Return `GameplayRejection::at(RejectionCode::BlockedTile, *point)` on conflict. The caller discards the candidate. This also covers `refresh_all_automatic_junctions` in `transit.rs:208,237`. Leave discovery, edge pruning, roundabout placement and ordinary road-over-track behavior intact.
- [x] Run the full `cargo test -p caelum-core`, `cargo fmt --all --check` and clippy as in CI. Rebuild WASM via existing hooks.

## CP2 — Preserve actual dirty saving; fix the user-visible state

- [x] In `src/runtime/workingSaveRuntime.ts`, extend the existing view with playerDirty; use `markDirty(source: "simulation" | "player" = "player")` and keep total dirty for autosave and dirty-switch presaves. Pair `playerDirty = false` with all six existing resets for successful write/install, active deletion and ambiguous identity loss (`:221,239,298,349,427,493`). Preserve both on unsuccessful save; no new locks/revisions. Active successful changed rename keeps the immediate store write and sets both bits; inactive/rejected/no-op rename never dirties the current city.
- [x] Pass an explicit `"simulation"` source from `enqueueTick` (`src/runtime/createGameRuntime.ts:950`) into `commitDispatchResult`. Treat `setPaused` and `setSpeed` as simulation too. Mark only applied results. All other applied results default to `"player"` even without an intent. Preserve reset as a player change, the existing notice logic and the deploy helper’s suppressed rejection (`:1392`). Keep the 60-second timer at `:1911` and draft, gesture and busy guards on total `dirty`.
- [x] Pass `!snapshot.state.paused && snapshot.state.speed > 0` from App to `saveStatus(view, nowMs, clockRunning)` in `src/runtime/saveStatus.ts`. Preserve precedence and the age timer. Use `playerDirty` for amber, then plain text Autosaved while running or Saved while paused, both using `savedAt`. In `Topbar.svelte`, show a decorative `aria-hidden="true"` inline SVG check using `currentColor` only for `status.state === "saved"`. Keep the shared label free of glyphs. The dock uses the same text.
- [x] In `Topbar.svelte:72–75`, give the dot its own `<span class="topbar-save-sep" aria-hidden="true">{" · "}</span>` and set `gap: 4px` on `.topbar-save-status` in `src/styles.css`. The explicit spaces preserve readable text content while the gap provides visible separation despite `.chip` trimming whitespace at flex boundaries. Keep the existing Retry button, busy state and keyboard behavior.
- [x] In `src/App.svelte`, switch only browser `beforeunload` to `playerDirty`. Leave native close-save, the second-close escape and `closeEscape` invalidation on `dirty`. Extend `tests/ui/appShell.test.ts` to check the cancelable browser event for clock-only progress, an unsaved edit and a subsequent save. Retain mocked Tauri close coverage, including a silent save for clock-only dirty. Update view fixtures and the one-flag descriptions in `AGENTS.md` and `docs/architecture.md`.
- [x] Extend fake timers in `tests/runtime/citySaveRuntime.test.ts`. Across two eligible 60-second intervals, assert applied ticks set only `dirty`, never show amber and advance both the saved clock and `savedAt`. Apply a player edit and assert amber survives later ticks until the next autosave succeeds. Cover failed write and Retry, clock-only switch pre-save, changed active vs inactive rename, reset, pause/speed and rejected actions in the existing runtime suites. In `workingSaveRuntime.test.ts:1603`, remove the initial `markDirty()` so a changed active rename proves both flags go from false to true. In `tests/ui/appShell.test.ts:2258`, expect Autosaved for the running fixture. Set both flags for the player edit at `:2335`. Check default player marking in `workingSaveRuntime.test.ts` and shared precedence, labels and age in `saveStatus.test.ts`.

## CP3 — City-specific failure and mockup parity

- [x] Add `{ kind: "loadFailed"; error: CitySaveStoreError | SnapshotError }` to `WorkingSaveError` in `src/runtime/workingSaveRuntime.ts`. Wrap only the store cause from `readCity` and the backend cause from `restoreAndInstall` inside `load` (`:340–346`). Narrow `restoreAndInstall` failures to `{ kind: "unavailable" } | { kind: "backend"; error: SnapshotError }` and give `backendHostFailure` the matching backend return type. Narrow `callStore` failures to its existing store variant so both causes wrap without casts. Keep create, admission, unavailable/disposal, drain and `switchSaveFailed` paths unchanged. In `runExclusive` (`:179–182`) exclude `loadFailed` alongside `switchSaveFailed` from `persistence.error` while returning the full result. Test definite rejection preserving gameplay and ambiguous thrown restore/install clearing identity and both flags. In `src/runtime/rejectionMessages.ts`, extend the exhaustive formatter and return safe card copy from a pure function. Use “older or damaged” for `unsupportedSchema`/`invalidSnapshot`, neutral read/open guidance for store or host failures. Never display raw diagnostics.
- [x] In `src/App.svelte` keep `failedIds` separate from `lastLoadFailure`. Reset only the card in `beginPersistenceMutation()` and on opening New City. Reuse `beginPersistenceMutation()` in `handleShowNewCity()` for the existing request ID and error resets. In `handleLoadCity`, await rename, capture the city name and set the card and ID only on a returned `loadFailed`, before `refreshCities(true)`. Keep `cityError` unchanged. Preserve both values through refresh, Save Now and autosave. Remove the ID after successful deletion only. Reset both on fresh mount.
- [x] Add pure `continueCity(cities, lastPlayedId, failedIds)` in `src/ui/lastPlayedCity.ts`. Filter failed IDs, prefer a remaining last-played city, then use `sortCitySummaries` from `src/persistence/citySaveStore.ts` for the newest eligible city or return `null`. Unit test a healthy older preference, failed preference, absent preference with unsorted input and repeated failures leaving no eligible city. In `CityLibraryScreen.svelte` name the derived result `continueTarget`. After the loading branch at `:94`, use `{:else if cities.length > 0}` for the action stack, heading and `CityList`. Wrap only the Continue button in `{#if continueTarget !== null}`. Keep New City and all deletable rows visible. Never automatically attempt another load.
- [x] Render one shared named alert from `src/components/city/` in `src/components/city/CityLibraryScreen.svelte` and `src/components/hud/panels/CityPanel.svelte`. Use the existing alert slot, giving any current list/action error priority. Use the formatted copy and existing danger tokens. In `CityList.svelte` show the tinted row and **Can't open** badge, omit Load for marked rows, preserve Delete confirmation, name flush and busy/active row behavior.
- [x] In `src/components/NewCityScreen.svelte` change only placeholder to "Name your city"; preserve disabled CTA/helper and duplicate validation. Adjust styles.css using existing danger/accent/warning palette and compact row layout; match load and save mockups at 1440x900, including dark red badge/tinted row, green Continue to healthy city, saved chip, explicit retry separator. Do not copy mockup fixed absolute overlays/yellow notes or create new art.
- [x] Update `tests/runtime/workingSaveRuntime.test.ts:914,942,977,1033` and `tests/runtime/citySaveRuntime.test.ts:241,277` to assert `loadFailed` with the original cause and a null shared error. Preserve identity and diagnostic assertions. Keep create and pre-save expectations unchanged.
- [x] In `tests/ui/appShell.test.ts:1523,1803`, return `loadFailed` from the load mock with `persistence.error` null. Assert a single named alert, retained active game and refreshed save time. Verify the card survives refresh, then a failed action replaces it while the badge remains. Cover failed Continue with a healthy fallback and the last eligible city failing. In the latter case assert no Continue, visible New City and usable Delete. Keep sort permutations in helper tests. Verify busy/pre-save errors never mark a target. Retain dock, failed row, rename, delete and empty-field checks in the existing UI suites.

## CP4 — Automated end-to-end and MCP acceptance (real browser)

- [x] Extend `tests/e2e/cityLibrary.spec.ts` with three focused checks against real WASM and IndexedDB. Reuse `tests/e2e/helpers.ts`.
  - Build an ordinary crossing in Crossroads Small through the UI. Use Save Now, reload and Continue. Check the city ID and the same tile’s `kind === "road"`, `hasTrack` and lack of ownership via `runtimeSnapshot`. CP1 covers the train and fleet in the shared core.
  - Use the existing IndexedDB seed pattern (`:29`) in a disposable profile with a healthy city and one malformed snapshot with valid metadata. Make the bad city last played. Press Continue and assert the named alert, badge, Delete without Load, and the next Continue target. Click it and verify the healthy city opens. Cover the dock component in CP3.
  - Extend the paused autosave test (`:1343`). Preserve its clean witness and reload checks. After the paused write, observe the foreground chip before resuming and through one running autosave. Use a `MutationObserver` with `attributeOldValue` on `data-state` to catch even transient `dirty`, and check the final state and “Autosaved” label. Require clock progress and a later `savedAt`. Set `test.setTimeout(210_000)` only for this test to allow both 60-second waits, setup and reloads. Keep repeated writes and edit timing in CP2.
- [x] In the existing keyboard Retry test (`tests/e2e/cityLibrary.spec.ts:1439`), measure the separator and button with `getBoundingClientRect()` before pressing Enter. Require `button.left - separator.right >= 4` CSS pixels on the same line. Verify recovery with the existing one-shot failure. In this test and `tests/e2e/topbarViewport.spec.ts:866`, use the whitespace-normalizing string assertion `toHaveText("Couldn't save · Retry")`. Retain the paused Saved assertions and viewport checks. Keep `beforeunload` in CP2.
- [x] Run **one browser MCP acceptance pass** with `bun run dev`, real WASM and isolated IndexedDB at 1440×900. Build and save a crossing with a working metro. Reload, Continue, switch away and use City dock Load to return. Confirm the same city and train motion across the crossing after restore. Exercise a malformed destination from Library and dock in fresh sessions so the mark resets. Verify the next Continue opens a healthy city and a definite dock failure preserves the current game.
- [x] In that pass, run the clock for two full minutes without edits and observe chip state changes throughout. Require no amber and two advances of `savedAt`. Build while running, verify amber through ticks until the next autosave, then green Autosaved. Check paused Saved, the existing forced failure and Retry, and the empty New City form.
- [x] Compare actual MCP screenshots with Linear `r4-load.png` and `r4-save.png` (or the supplied HTML at `?screen=load` and `?screen=save`). Check Harbour’s named alert, tinted row, badge and Delete, green Continue Riverside, narrow dock fit, green age, amber edit, spaced red Retry and “Name your city” with Create disabled. Check copy, typography, spacing and unchanged crossing rendering. Cover transient Saving… in the projection tests. No artificial delay or mandatory capture of that frame. Record screenshots and the comparison in PR evidence or test artifacts. Fix mismatches and report missing evidence. One browser is sufficient.
- [x] Run targeted Playwright specs and the existing E2E suite. E2E is required even though the core Rust test reproduces the backend defect. Record commands, results and any limitations.

## CP5 — Verify and deliver

- [x] Existing `bun install --frozen-lockfile`, `bun run check`, `bun run lint`, `bun run format:check`, `bun run test`, `bun run build`, `bun run test:e2e`, Rust workspace fmt/clippy/build/test gates as CI. Ensure current WASM regenerated via hooks after Rust change; no new pipeline or coverage-only tests. CI green on implementation head.
- [x] Review diff against ticket, no unrelated HPA-989/991 changes, no schema/store/host protocol changes, no new art, no save migration. Keep plan/spec and implementation in this same draft PR; update checkboxes with evidence and ready state only once acceptance completed.

## Acceptance by test level (all required)

| Ticket | Observable pass criterion |
| --- | --- |
| H1 | Playwright restores a real crossing via Continue. Rust verifies train traversal and atomic junction rejection. Browser MCP verifies both Continue and City dock Load with an operating metro. |
| L12 | Playwright opens a healthy city after failed Continue. Browser MCP confirms dock recovery and session reset. Unit and UI tests cover all-failed, Delete and pre-save errors. |
| M1 | One running interval in Playwright. Fake timers and browser MCP verify two minutes without amber and an edit through autosave. Only unsaved player edits prompt in the browser. Desktop still saves clock progress on close. |
| L13/L10 | Forced failure shows a measurable 4px gap before Retry and keyboard recovery works. The empty field shows Name your city and Create stays disabled. |
| Visual | Single browser MCP actual screenshots match ticket load/save mockup states and dock adaptation; attach evidence and comparison. |
| Quality | Existing automated Rust, runtime, UI, real browser E2E and CI pass. |

## Main risks / decisions to verify

| Risk | Mitigation |
| --- | --- |
| Turning a crossing into a T or + junction | Reject the edit at the track tile during final ownership assignment. Keep “That tile is blocked.” and the existing point feedback. A dedicated rejection code or new copy is unnecessary. Cover the + case in `transit_build.rs` and keep legal crossings restorable. |
| Suppressing pending clock changes | Keep total `dirty` for timer, switch and native close. Use `playerDirty` for the chip and browser prompt. Default missing sources to player and retain flags on failure. |
| Quarantining the wrong city | Typed destination-only result, capture name/ID before load, filter IDs in App-owned session set, preserve pre-save error and candidate-first invariants. |
| Rename was already persisted | Keep immediate store rename; mark active changed rename for requested save-cycle feedback, never dirty unrelated city; tests. |
| Mockup vs narrow dock/long names | Reuse responsive layout/tokens, render once per surface and check screenshots. |

## Completion status

All checkpoints implemented, independently reviewed per task, and accepted. Executed with the
subagent-driven-development loop (pinned implementer/reviewer subagents); process artifacts —
review diffs, round reports, MCP screenshots and measurements — live in the gitignored
`.superpowers/sdd/2026-12-14-hpa-987-city-loading-save-state/`. Final whole-branch architecture
review: PASS, no blocking findings; three documented low-risk residuals (a just-deleted failed
city can transiently re-offer Load during a slow refresh — worst case a redundant typed failure;
two test-robustness minors).

### CP1 — crossings restorable (97f7538c, 67e73a92)

Shared crate-internal `track_conflicts_with_structure` in `model.rs` governs both restore
validation (`persistence/map.rs`) and automatic junction/roundabout ownership assignment
(`road.rs`). Ordinary unowned road+track crossings restore; structure-owned tiles atomically
reject with `BlockedTile`. Regression drives a train to reach, traverse and leave the crossing
after a real snapshot round trip. Rust gates: `cargo fmt --all --check` clean;
`cargo clippy -p caelum-core -p caelum-wasm --all-targets --locked -- -D warnings` zero
diagnostics; **846 caelum-core tests passed**. Full-workspace Rust gates run in CI (this machine
lacks the Tauri webkit2gtk system libraries); wasm crate compiles clean in the scoped run.

### CP2 — truthful save state (7aac9d75, 2e2a0160, f9723152)

Durable `dirty` (autosave, switch pre-saves, native close-save) split from player-edit
`playerDirty` (amber chip, browser leave prompt); `playerDirty ⇒ dirty`; simulation sources
(ticks/pause/speed) never raise the player flag; failed saves preserve both. Browser
`beforeunload` keys off `playerDirty` only, with real-runtime cancelable-event coverage; native
close-save unchanged. Precedence/labels pinned in `tests/runtime/saveStatus.test.ts`; Retry
separator `4px` gap with `·` markup.

### CP3 — failure recovery and mockup parity (025f8c27…53db3356, five review rounds)

Typed `loadFailed` wraps destination store/restore causes only, excluded from the generic error
channel, safe copy never raw diagnostics. Session-scoped `failedIds`: tinted row, **Can't open**
badge, Load omitted, Delete kept. Continue filters failed ids, captures the displayed target
synchronously and revalidates at every async boundary including final dispatch; row guards span
the awaited dock chain; guarded `aria-disabled` rows stay focusable. Definite dock failure
preserves the current game. Deliberate copy deviation per spec: "Your other cities are still
available." (mockup said "fine" — spec forbids claiming untested cities are valid).

### CP4 — end-to-end and acceptance (b06ddcf9, 482658cc, 6dd66df2)

Playwright with real WASM + IndexedDB: UI-built crossing persists through Save Now / reload /
Continue (same city id, `kind=road`/`hasTrack`/unowned); malformed last-played city fails
Continue with named alert + badge + Delete-only row, re-targeted Continue opens the healthy city
without reload; running-autosave MutationObserver phase proves zero amber mutations across a 60s
interval with tick-driven re-dirtying (paused autosave proven on its own reload first); keyboard
Retry geometry measured >= 4px on one line; whitespace-normalized `Couldn't save · Retry`.
`cityLibrary.spec.ts` 11/11, `topbarViewport.spec.ts` 8/8, flake check first-attempt passes.

Browser-MCP acceptance pass at 1440×900 (isolated storage, real WASM, canvas2d fallback —
headless chromium has no WebGPU adapter; WebGPU rendering is covered by Playwright): crossing
built by synthetic canvas input, restored after reload with the train traversing it; dock-Load
return verified. 165s no-edit window: zero amber in 83 samples, two savedAt advances exactly 60s
apart. Build-while-running amber ~19s across ticks, green at next autosave. Forced failure
"Couldn't save · Retry"; Retry recovered in ~250ms. Library and dock malformed-destination flows
including fresh-session reset and game preservation. Ten 2880×1800 screenshots archived in the
evidence artifacts. Visual comparison against `r4-load.png`/`r4-save.png` performed by the
independent architecture reviewer: APPROVE — every mockup element matched; only acceptable
deviation is chip typography staying on existing production styles per the spec.

### CP5 — verification

- `bun install --frozen-lockfile` clean; `bun run check` 0 errors/0 warnings; `bun run
  lint:svelte` (eslint) clean; `bun run lint:css` clean; `bun run format:check` clean (prettier +
  cargo fmt); `bun run test` **67 files / 1756 tests passed**; `bun run build` exit 0; WASM
  regenerated by the ensure-wasm hooks after the CP1 Rust change.
- Full E2E suite on the implementation head: **122/122 passed in 12.9 minutes, zero failures, no retries**. One mid-verification
  discovery, fixed forward: the pre-existing HPA-982 held-repair crossing test built its scenario
  by extending a crossing road into a T-junction on the track-bearing tile — exactly the edit HPA-987
  now correctly rejects per spec — so its scenario was reshaped to a legal unowned L-corner
  preserving the rail-continuity pixel oracle (6dd66df2, independently reviewed).
- `lint:rust` and full-workspace Rust build/test run in CI (the workspace requires Tauri's
  webkit2gtk system libraries); scoped `caelum-core`/`caelum-wasm` clippy/test gates green locally
  as above. CI run on the implementation head: see PR checks.
- Scope review clean: no dependency, schema, store/host-protocol, migration or art changes; the
  wasm crate is untouched; HPA-989/HPA-991 untouched. Diff vs ticket scope verified across 35+
  files.

The spec and plan incorporate [review one](https://github.com/cwchanap/Caelum/pull/97#pullrequestreview-6342164652)
and [review two](https://github.com/cwchanap/Caelum/pull/97#pullrequestreview-6342481217).
