# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Caelum is a 2D city / public-transport simulation and a **player-authored transport sandbox**: the player builds the city, lightweight city systems generate travel demand, and the core game is operating roads and public transport. Roads, bus stops/routes, metro stations/lines, and buildings are placed in deterministic sandboxes: Blank Grid, Crossroads, Small Town, or the real streets of Vancouver's West End. It ships as both a browser app (Vite dev server) and a macOS desktop app (Tauri 2).

Campaign chapters are data in `crates/caelum-core/src/chapters.rs`: the West End chapter carries three goals (one active bus line serves Denman, Davie and Robson streets; 80 residents; 50% of a closed day's finished trips by transit) checked every six game hours after growth and world events. Met goals persist in the snapshot's optional chapter progress (`ChapterId` is closed; ordinary cities have none); Rust computes goal values, targets and the growth-waiting-for-jobs hint into the presentation frame, and pauses the game when the last goal is met. Sandbox city growth continues as before: every six game hours, zoned land near running transit develops homes and workplaces on its own (`crates/caelum-core/src/growth.rs`).

**The authoritative simulation core is the Rust crate `crates/caelum-core`.** It owns the tick pipeline, transit routing, trip/commute lifecycle, metrics, and gameplay mutations, and is gated by CI (fmt/clippy/test/build) and `lint-staged`. **Both hosts execute this same core:** browser/dev runs it as WASM via `crates/caelum-wasm`; the Tauri desktop build runs it natively. Tauri is the intended release path; the browser build is the fast development, UI, and Playwright target. Host wrappers are transport and serialization only — TypeScript contains UI, rendering, host adapters, and read-only helpers. New gameplay logic belongs in `crates/caelum-core`.

## Working rules

These govern all new work. They come from the project roadmap (Linear HPA-330 / HPA-331) and exist because the persistence layer was once built as a platform before any player could save a game.

**Build the smallest complete player feature. Add an abstraction only after current implementations or measured problems justify it.**

- Keep gameplay logic once, in `caelum-core`.
- Keep the native Tauri and WASM/browser hosts thin. Don't demand forensic error or behavior parity beyond the shared player contract.
- Keep the small `GameBackend` boundary — there are two current implementations. Expose only methods the runtime consumes.
- Keep the small multi-city save boundary — browser IndexedDB and native Tauri files are two current implementations.
- Prefer one busy gate over queues, leases, fences, supersession, and multi-runtime coordination.
- Prefer candidate-first construction and atomic host swap over rollback state machines.
- Prefer disabling unsupported overlapping actions over modelling concurrency.
- Prefer breaking development changes over migrations or compatibility wrappers.
- Remove unused cross-boundary data instead of reserving it for future UI.

Do not over-correct: deleting an essential player feature or the intended native release path to make parity easier is not simplification.

**Testing rule.**

- Test player operations and important deterministic gameplay invariants.
- Start with happy path plus one representative failure.
- Internal branch tests require a reproduced bug, safety boundary, or difficult invariant.
- No `_coverage` files or exact mirror matrices solely for percentage targets.
- Delete obsolete tests with the implementation they specify; don't run a separate test-cleanup project.

**Modularity rule.** KISS does not mean one big file. Organize by current responsibility and reason to change, without ceremonial layers.

- Dependencies point inward toward gameplay and small data contracts.
- UI calls the runtime; it never parses/repairs snapshots or touches a store adapter directly.
- The runtime depends on the small save boundary, not on a storage API.
- `caelum-core` knows nothing about UI, city metadata, browser storage, or Tauri.
- Prefer plain functions and small modules over manager classes, repositories, service locators, event buses, DI containers, command buses, plugin systems, or generic frameworks.
- Keep an interface only where there are ≥2 current implementations or consumers. One implementation means a concrete module, not an interface.
- Extract a reusable abstraction after real duplication appears; never predict it.

### Security scope

The current threat model is a local, single-user hobby game reading same-application save records (browser IndexedDB or native application-data files). There is no public file import, cloud sync, account system, mod/script execution, or supported multi-window workflow. Security work must cite a concrete public input, platform permission, incident, or release requirement. **Prefer removing an unnecessary surface over hardening it.**

Keep only low-cost safety that protects ordinary progress or an immediate trust boundary:

- construct a candidate Rust/WASM engine before replacing live gameplay;
- transactional replacement, so a definite failed write preserves the previous save;
- reject an unsupported snapshot schema and offer clear/reset;
- structural bounds/checks required to prevent panic, unsafe indexing, invalid topology construction, or an immediately unusable engine;
- the default Tauri/WebView CSP and normal Svelte escaping; no new native commands or permissions without a selected feature;
- generic actionable errors, with internal diagnostics kept out of the UI.

Defer until a feature actually creates the boundary: encryption, checksums, HMAC/tamper detection, save signing, path hardening, file-size limits, hostile-input fuzzing, exact-key/prototype/sparse-array guards, sanitization frameworks, multi-process locking, quota/vendor matrices, crash/fsync certification, forensic corruption repair, and any auth/secrets/privacy/network handling.

### Breaking changes and compatibility

There are no released users. **Breaking changes are the default when they simplify the current design.**

- Increment the development snapshot schema and clear old city records; never migrate development saves. A breaking change updates both hosts, both store adapters, call sites, fixtures, and docs in one change.
- Remove old fields, methods, aliases, adapters, compatibility wrappers, fixtures, and their tests in the _same change_ as the replacement.
- Do not retain `serde(default)`, fallback parsing, dual wire formats, dual reads, or deprecated APIs solely to load previous development builds.
- Git history is the archive; production code supports only the current contract.
- Compatibility begins only when a public release makes an explicit save-preservation promise — and then only from an actually released version, not every internal schema.

## Delivered host reduction

HPA-547 delivered the gameplay-host simplification without removing either
current host. Browser/WASM and native Tauri still wrap the one
`caelum-core::GameEngine`; both now implement exactly the nine methods of the
small `GameBackend` contract (`snapshot`, `snapshotForSave`,
`buildSandboxSnapshot`, `restoreSnapshot`, `dispatch`, `tick`, `reset`,
`previewRoute`, and `previewRoadMutation`). The Tauri runtime epoch is private to
its adapter and native commands. Both adapters build sandbox candidates through
the pure `create_sandbox_snapshot` path, restore candidates before swapping live
state. A definitive restore failure preserves the active engine; an ambiguous
thrown restore clears active-city identity rather than rolling back, so a later
Save cannot target the wrong city. Snapshot errors are `unsupportedSchema`,
`invalidSnapshot`, or `hostFailure`, with an
optional diagnostic and no operation field. Public dispatch context is gone;
private apply data and UI-facing preview impact remain.

Durable storage current state:

- browser: IndexedDB
- native Tauri: application-data city JSON files

`CitySaveStore` is the six-operation save boundary: `list`, `read`, `create`,
`update`, `rename`, and `delete` over `CitySaveRecord`. `workingSaveRuntime.ts`
owns one active city, one busy gate, and dirty state split into the durable
`dirty` bit (autosave, switch pre-saves, native close saves) and the
player-edit `playerDirty` bit (amber chip, browser leave prompt). Its
`startChapter(chapterId, replaceCityId?)` is create-only by default: it builds a
chapter city for a new save (named "West End", then "West End 2", and so on when
taken) and refuses with `chapterExists` — before any pre-save, build, or write —
if a chapter city already exists. Start over passes the confirmed existing
city's id as `replaceCityId`; the runtime refuses a mismatch or missing chapter
city with `chapterMismatch` before any pre-save, build, or write, and on a match
replaces the existing chapter city in place with the same id, name and creation
date. `App.svelte` calls `startChapter(chapterId)` for Start chapter and passes
the displayed chapter city's id as `replaceCityId` for the confirmed Start over.
A finished chapter also saves at once instead of waiting for the minute autosave.
The active-development
scope supports one runtime from `src/main.ts`; multi-window ownership is not a
supported workflow.

Saved cities carry a `CityChapterMark` (`{ id, finished }`, or `null` for an
ordinary city) in the store record and `CitySummary`: create writes it, every
update replaces it from the running game's chapter state (never by opening a
snapshot), and rename keeps it. The browser store is
`caelum-city-saves-v18` (version 18) and the native store is `cities-v18`.

Native persistence is provided by six separate `city_store_*` Tauri commands;
they are a storage boundary, not part of the gameplay `GameBackend`.
`MemoryCitySaveStore` is a test double used by runtime/persistence tests; it is
not a production host after HPA-344.

## Commands

This repo uses **Bun** (see `bun.lock`); CI runs `bun install --frozen-lockfile`. Do not use npm/yarn.

```sh
bun install
bun run dev          # Vite dev server at http://127.0.0.1:5281
bun run tauri:dev    # Tauri desktop shell (same frontend)

bun run check        # tsc --noEmit + svelte-check (type check)
bun run lint         # lint:svelte (eslint) + lint:rust (cargo clippy -D warnings)
bun run format:check # prettier --check + cargo fmt --check
bun run build        # svelte-check + tsc + vite build

bun run test         # all vitest projects (ui, runtime)
bun run test:unit    # same two projects, explicit
bun run test:e2e     # Playwright (tests/e2e), excluded from vitest
```

Vitest is split into two projects by directory (`vite.config.ts`): `ui` (jsdom; `tests/ui` + `tests/render`) and `runtime` (node).

**WASM prerequisite (browser build).** The browser backend loads `crates/caelum-wasm` compiled to `src/generated/caelum_wasm/` (generated, git-ignored). `dev`, `check`, `build`, and `test` each run a `pre*` hook (`ensure-wasm`, or `wasm:build:release` for `build`) that rebuilds the artifact whenever any `caelum-core`/`caelum-wasm` source is newer than the output — so **`wasm-pack` must be installed** (`cargo install wasm-pack`), and a local Rust change is automatically reflected on the next `bun run dev`/`check`/`test`. Rebuild manually with `bun run wasm:build` (dev) or `bun run wasm:build:release`. The Tauri host compiles `caelum-core` directly and needs no WASM artifact; this stays true — Tauri runs the core natively.

```sh
bunx vitest run tests/runtime/gameRuntime.test.ts   # one file
bunx vitest run --project runtime                   # one project
bunx vitest run -t "vehicle advances"               # by test name

# Rust (workspace root is the repo root; members are src-tauri and crates/caelum-core)
cargo test   --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt    --all --check
```

CI (`.github/workflows/ci.yml`) gates on: TS check+lint+build, TS unit coverage, Playwright, Rust fmt+clippy+build, Rust test. Playwright and the Windows Tauri build run on pushes to `main` and manual runs only, not on pull requests. `lint-staged` runs eslint/prettier and Rust fmt/clippy on commit.

## Architecture

The central rule: **Rust owns gameplay state; `createGameRuntime()` (`src/runtime/createGameRuntime.ts`) owns the frontend runtime boundary.** Rust's `GameSnapshot` is the durable/core authority and `PresentationUpdate` is the ordinary Rust host wire; the runtime folds every update into the flat `GameState` presentation view — not a save model — plus local `UiState`, publishes subscriptions, calls the host backend, and mounts the display host (`createGameHost`). Rust owns the occupancy/crowding/traffic/aggregate-demand/service projection; individual citizen rendering and the lateness/growth shipped overlays are removed. Svelte renders from runtime snapshots and emits intents back — it is never a second source of truth. See `docs/architecture.md` for the full description.

**Intent flow:** a Svelte component calls a `RuntimeController` method (e.g. `setTool`, `handleTileClick`, `togglePause`) → the runtime applies local UI helpers or dispatches a gameplay intent/tick to the active backend → `commit()` swaps in the new snapshot/UI state, re-renders the frame, and publishes a `RuntimeSnapshot` to subscribers. `createGameHost` owns the `requestAnimationFrame` loop and admits ticks to the backend at ≤10 host ticks/sec while unpaused (one in flight, wall-delta clamped), interpolating vehicle presentation between observed snapshots. The load-bearing standalone Bevy ECS population from HPA-347 is live in `caelum-core`.

**Simulation core is Rust (`crates/caelum-core`)**, independent of Svelte and Tauri. `GameEngine` (`engine.rs`) is the facade both hosts drive: `tick(delta_seconds)` advances game time (real seconds scaled by the current speed), and `dispatch(GameIntent)` applies one player action (build / paint area / transit edit / speed / pause). A tick runs `trips::tick_trips`, which **substeps** the delta at every event boundary — day rollovers, population wakes, vehicle stops, and city-growth times (`growth::grow_city`, every six game hours) — bounded by a `max_tick_substeps` cap. Ticks are frame-only unless growth changed the buildings, which carries the scene. Every step takes an immutable `GameSnapshot` and returns a new one. `GameEngine` owns shell + topology + ECS world/schedule as one commit unit: the live shell's `sims` are empty (latent citizens live only in the ECS world), the exact-time scheduler wakes only due events, and `applied = shell_changed || population_changed`. The explicit durable snapshot reconstructs schema-v23 sims; one `project_update` consumes `PopulationAggregates` (durable- or ECS-built, parity-tested). When a growth time is crossed, the tick runs the chapter goal check after growth and new residents (`chapters.rs`), pausing and ending the tick at that moment when the last goal is met. HPA-348 owns route-choice batching; HPA-640 delivered the WebGPU renderer/cadence cutover. Browser and Tauri hosts both wrap this same `GameEngine`.

**Layers (`src/`):**

- `domain/` — `types.ts` is the shared data model (`GameState`, `Citizen`, `TransitNetwork`, `Tool`, etc.); `ids.ts` generates stable IDs (`tileId`, zero-padded `entityId`, `nextEntityId`).
- `scenario/sandbox.ts` — `MAP_SIZES`, the Small/Medium/Large labels and dimensions mirroring `crates/caelum-core/src/model.rs::SandboxMapSize`, used by the New City picker and tests. The live map size always comes from the snapshot. The authoritative template maps (West End is read from `west_end_map.txt`), sandbox factory, and clock all live in `crates/caelum-core` (see `docs/architecture.md`).
- `runtime/` — `createGameRuntime.ts` (the owner), `runtimeSelectors.ts` (derives the display-ready `ShellState` from state+ui), `types.ts` (`RuntimeController`/`RuntimeSnapshot`), `presentationView.ts` (folds `PresentationUpdate` into the flat `GameState`).
- `runtime/backend/` — the host boundary. `createBackend()` (`index.ts`) picks `wasmBackend.ts` or `tauriBackend.ts` via `isTauriRuntime()` (presence of `__TAURI_INTERNALS__`); both implement the nine-method `GameBackend` interface (`types.ts`) and forward ticks/intents to the Rust `GameEngine`. Wire types (`PresentationUpdate`, `GameplayUpdateResult`, `GameIntent`) live here; the raw `RustGameSnapshot` is persistence-only. Both adapters use pure `create_sandbox_snapshot` construction, candidate-first restore, and the three snapshot error categories; Tauri keeps its epoch private to the adapter. Public dispatch context is absent, while private apply data and preview impact remain. Add no new host-parity surface.
- `ui/` — `actions.ts` (local UI click handling), `routeDraft.ts` (ordered-ID draft reducers), and `uiState.ts` (`UiState` + factory, including the unsaved `chapterResultsOpen` flag and `goalsCardFolded` choice: `null` until the player chooses). Production TypeScript has no route pathfinder.
- `domain/catalog/` — read-only TypeScript catalogs shared by UI and render code; `chapters.ts` holds the West End chapter's copy, pictures and displayed numbers (compared against a real WASM chapter by a test) plus the three "Later" entries.
- `audio/` — `chapterMusic.ts` fetches and decodes the chapter audio and loops it between the README loop points with Web Audio, remembers the on/off choice in device storage, and stays silent on failure. Music plays only while a chapter's city is on screen.
- `render/` — geometric presentation behind the renderer-neutral contract in `src/render/gameplayRenderer.ts` (`RenderFrame`, batch/stats/capture types, the `GameplayRenderer` interface with `kind: "webgpu" | "canvas2d"`, and the shared instance-layout/vehicle-rim constants). `createGameHost` (`src/runtime/createGameHost.ts`) owns the canvas surface, input wiring, resize, the rAF loop with ≤10 Hz tick admission, and device-loss forwarding; `src/render/webgpu/` owns painter-order batches, the instanced vehicle draw, interpolation, culling, and the tool-driven underground view (`undergroundView.ts`, shared with Canvas2D; rail map sprites `track-straight.webp`/`track-corner.webp` and `railGutter` are removed, and trees stay on tracked tiles); `boardTransform.ts` keeps the tile↔pixel mapping (`tileSize = 32`), the camera math, and the shared chapter goals-card inset (`chapterGoalsFolded`/`chapterGoalsInset`) used by the host, map text, Inspector and card; the camera is local view state on `RuntimeSnapshot.camera` (never saved), driven by host wheel/drag input and `RuntimeController.adjustCamera`. The runtime creates the real `<canvas>` and attaches it to `GameCanvas.svelte`'s host element; Svelte owns HUD/panels and the DOM map-text overlay. The former full Canvas2D gameplay renderer was deleted by HPA-640; HPA-1144 adds a new, limited Canvas2D fallback (`src/render/canvas2d/`) selected once at startup when the WebGPU capability probe fails — unexpected WebGPU device loss after startup stays terminal.
- `components/` — `Topbar.svelte` (stats and simulation controls, including "Campaign city"), `GameCanvas.svelte` (also the chapter-only music button above the zoom stack), `GoalsCard.svelte` (chapter goals, progress, growth hint and fold), `ChapterResultsCard.svelte` (modal finish card with day/residents/transit share/money, busy-disabled Keep playing / Back to campaign actions and the pause guard), `hud/CommandShelf.svelte` (four permanent desktop destinations plus Select and Demolish), `hud/CommandPanel.svelte` hosting the Build (including Transit's Remove track item), Lines, Data, or City workspace, and `city/CampaignScreen.svelte` (chapter list, details, Ready/In progress/Done states, Start over confirmation and errors). Contextual Inspect and `ActionFeedback.svelte` stay independent of destination navigation. `App.svelte` composes the shell and surfaces shell errors.

**Rust crate `crates/caelum-core`** is the authoritative simulation core (engine, sandbox factory/reset, transit, router, trips, metrics, areas/buildings, clock, platforms). It is a workspace member gated by CI and `lint-staged`. See `docs/superpowers/specs/2026-06-23-rust-simulation-commute-design.md` for the design.

**Tauri host (`src-tauri/`)** exposes thin gameplay commands backed by managed Rust state and delegates to `caelum-core::GameEngine`. This is the intended desktop release path and stays. Its epoch is private to the adapter/native command boundary, sandbox construction is pure, and no gameplay rules live in Tauri. The six native city-store commands separately own application-data city JSON files and do not extend the gameplay `GameBackend`.

### Authored roads and cached topology

Road occupancy is not connectivity. Rust serializes reciprocal tile-edge connections plus stable automatic-junction/roundabout structures. `GameEngine` compiles those authored facts into a non-serialized heading-state `RoadTopology` and commits a candidate snapshot/topology together.

Road types follow from the lanes: a two-way tile is a street, an unpaired one-way tile is a one-way street, and paired one-way lanes are an avenue whose `avenue_side` Rust derives after every road change, with two exceptions: an avenue's two-way end pieces (turnarounds, narrowings) count as avenue, and a lane whose pair position a junction or roundabout shadows counts when it leads to a paired lane or a recognised end piece along its own lane. Turnarounds and narrowings at avenue ends are derived, not authored: after every road change one shared sequence takes every end piece off, applies the change, rebuilds junctions, and puts them back wherever an open end now exists, and the Crossroads template uses the same rule instead of stamping its own bends. An avenue stroke along one line is all or nothing — widening a street takes its row over for free and charges only the new lane tiles, but any tile that cannot be built refuses the whole stroke. A drag along either side of an avenue follows the avenue, and bus lanes are a paid mark on avenue tiles (`Tile.bus_lane`, `bus_lanes.rs`), not another road type: "Avenue + bus lanes" adds it, a plain Avenue stroke takes it out for free, and `Tile::has_bus_lane` says whether the lane is there. Automatic junctions accept road strokes — the junction tiles are existing road, reused uncharged (HPA-982's refusal is reversed on purpose); roundabout tiles still refuse strokes.

Who waits at a junction also follows from the roads that meet: `junctions.rs` stores it as the junction's `control` after every road change (avenues on both axes: traffic lights; on one axis: the streets give way; a bend or streets only: nobody), and the wait is part of the crossing's step time. Never work it out again in TypeScript.

The map stores the city's driving side, `driving_side` right or left, chosen at New City and fixed for the city's life (West End is always right). One function, `heading::oncoming_side(direction, driving_side)`, decides the oncoming side; lanes, avenue ends, row arrows, turn times, U-turns and the roundabout ring order all follow from it, and `RoadTopology` keeps the side it was compiled from.

Bus routes use deterministic weighted movement steps (straight, right, left, U-turn, roundabout entry/circulation/exit); metro routes continue to use deterministic track paths. The same Rust-provided step durations drive previews, trip estimates, and vehicle movement.

### Route lifecycle and editing

Routes store Loop/Shuttle directional service legs with current and last-valid tagged paths. Missing referenced nodes remain non-physical tombstones; exact same-kind/same-anchor rebuilding restores their identity. Route creation and revision-checked updates are atomic Rust intents. TypeScript owns only the unsaved ordered-ID draft and generation-safe rendering of Rust previews. Every service leg starts with a stand at its first stop (bus 2 s, train 3 s, counted in round trip, "Every", recommended fleet, placement and estimates); riders get off on arrival and board once when the stand ends, and count half the stand-inclusive round trip per vehicle (`service_control::rider_wait_seconds`) — the wait shared by the trip planner and the line card, with the fixed 90 s / 120 s waits gone.

### Road structures

Roundabouts are Rust-owned 2x2/3x3 stamps whose ring order follows the driving side: counterclockwise on a right-side map, clockwise on a left-side one. Placement captures compatible boundary ports, may replace only fully contained bare roads/automatic junctions, preserves latent area, and removes as one structure. A roundabout placed against a road end connects to it — an avenue end only when both lanes meet a port position, both lanes or neither.

### Underground metro

Track (`has_track`) runs underground below everything; no surface rule looks at track, and it costs `$500` per tile everywhere. Unused single-tile `layTrack` is removed; zero-purchase unaffordable `layTrackLine` strokes return `insufficientBudget`. Metro stations require one tile of empty land with track below (no road, water, building, present bus stop, or other present station), and surface is checked before track (`stationNeedsEmptyLand` on roads). Demolish works on the surface only; **Remove track** (`removeTrack`, `BlockedTileReason::Station`) is a Build > Transit item (`1×1 · Free`, key `2`, Track thumbnail with red cross badge, Undo treats it like Demolish). The tool-driven underground view (`track`, `removeTrack`, `metroStation`, or metro route draft/edit) shows a surface veil with white-cased dashed purple tunnels, metro at full strength, and buses/stops/marks very faint with halos, direction arrows, stop-to-road arrows, warnings, and failure labels omitted even when selected; normal view hides plain tunnels and dims unselected metro lines/trains while stations (face + ring) never fade in either view. Rail map sprites (`track-straight.webp`, `track-corner.webp`) and `railGutter` are removed, and trees stay on tracked tiles.

### Working-save runtime

`workingSaveRuntime.ts` owns persistence orchestration: active-city identity, one
busy gate, the durable `dirty` and player-edit `playerDirty` flags, one current
persistence error, and the
six-operation `CitySaveStore` boundary. It blocks conflicting mutations while
busy and drains gameplay admitted before the persistence action starts.

The active-development scope mounts one runtime from `src/main.ts` and has no
supported multi-window workflow. Do not add ownership handoff, cross-runtime
locking, queues, or repair machinery unless a selected feature creates that
boundary.

**Candidate-first is the load-bearing idea.** New City builds a snapshot without
touching the active engine, persists that candidate first, then activates it.
Load activates only a restored candidate. A definitive failed restore leaves the
current gameplay and active identity in place. An adapter-thrown or rejected
restore is ambiguous, so do not roll back: clear active-city identity before
publishing the failure to prevent a later Save from targeting the wrong city.

## Conventions

- **Svelte 5 runes mode** is enabled globally (`svelte.config.js`). Use `$state`, `$props`, `$derived`, `$effect` — not legacy `export let` / stores.
- **Immutable state, reference-equality dispatch.** Sim and action functions return new `GameState` objects; the runtime's `commit` publishes only when `nextState !== state` (or ui changed). Never mutate `GameState` in place, or the runtime will skip the re-render.
- **Determinism is a contract.** Equal sandbox requests must produce equal complete snapshots and stable IDs. Don't introduce nondeterminism (`Math.random`, wall-clock time) into gameplay code; Rust `Instant` exists only in native example tooling, never in `caelum-core` library source.
- **Schema and rejection contract.** The authoritative development schema version is `crates/caelum-core/src/model.rs::SNAPSHOT_SCHEMA_VERSION`; hosts reject older versions instead of heuristically loading legacy snapshots. Gameplay failures use `GameplayRejection { code, context }`, not message parsing. **Development saves are disposable** — bump the schema and clear old records rather than writing a migration.
- **Preview generations are independent.** Route previews and road-mutation previews use separate generation counters, and late responses may update only the matching current draft or gesture.
- **Mutation boundaries are explicit.** Linear strokes may partially apply where their intent permits skipped tiles; direction, route, and roundabout mutations are atomic. Structure-owned tiles block every other infrastructure and zoning operation — automatic-junction tiles are the one exception, accepting road strokes (uncharged, junction rebuilt after).
- **`tests/` mirrors `src/`** by domain. Put runtime/host tests under `tests/runtime` (node env) and DOM/Svelte/render tests under `tests/ui` or `tests/render` (jsdom). End-to-end smoke flows go in `tests/e2e` (Playwright).
- Lint is strict (Rust `clippy -D warnings`). Unused vars must be prefixed `_` to pass eslint.
