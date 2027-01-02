# Architecture

Caelum runs as a shared browser + Tauri frontend with a Svelte shell around a startup-selected gameplay renderer: WebGPU, or a limited Canvas2D fallback when WebGPU is unavailable. The authoritative simulation core is the Rust crate `crates/caelum-core`; browser and Tauri gameplay both go through the Rust `GameEngine` facade.

## Simulation core (Rust)

`crates/caelum-core` owns the simulation. It is a Cargo workspace member gated by CI (`cargo fmt --check`, `cargo clippy -D warnings`, `cargo test`, `cargo build`) and by `lint-staged`.

- `engine.rs` — `GameEngine` owns the shell `GameSnapshot`, the compiled `RoadTopology`, and the ECS population world/schedule as one commit unit, and runs `tick_trips`, which advances immutable snapshots in deterministic boundary-aware substeps. A tick commits the shell candidate and ECS mutations together: `applied = shell_changed || population_changed`. Trip resolutions update the lifetime metric counters inline (via `update_metrics`).
- `transit.rs`, `network.rs`, `router.rs`, `trips.rs`, `commute.rs` — transit network, multi-leg router, trip/commute lifecycle with substep ticking across boundary times (departures, vehicle stops, walk ends, day rollovers).
- `areas.rs`, `buildings.rs`, `building_catalog.rs` — area zoning and building placement, gated by area.
- `platforms.rs` — platform capacity.
- `chapters.rs` — campaign chapter data and goal checks (CAELUM-66). The West End chapter is data: its map, starting capital, economy, driving side and three goals (one active bus line serves Denman, Davie and Robson streets; 80 residents; 50% of the previous closed day's finished trips by transit). Met goals are stored in the snapshot's optional `chapter` progress (`ChapterId` is a closed type; ordinary cities have none); Rust recomputes goal values, targets and the growth-waiting-for-jobs hint from the chapter data and city. Goals are checked every six game hours after growth and new residents, a met goal stays met, and the game pauses when the last goal is met. Growth reuses the same capacities and site search for the hint.
- `sandbox.rs` — validated sandbox creation requests (tagged sandbox or chapter), deterministic template maps, canonical defaults, template invariants, and reset reconstruction.
- `west_end.rs`, `west_end_map.txt` — the West End of Vancouver template: the text file is the source of truth for its tiles, starting buildings, and street/park/water names, and carries the OpenStreetMap credit.
- `clock.rs` — deterministic clock.
- `intent.rs` — `GameIntent` enum mirroring the TS intent flow, with camelCase serde used by the active WASM and Tauri host boundaries.
- `model.rs`, `state.rs`, `ids.rs` — shared data model, snapshot, monotonic ID generation.
- `population/` — the load-bearing standalone `bevy_ecs` population world: citizen components, the exact-time scheduler, the derived population index, and the trip-demand bridge.

### Population ownership (ECS)

`GameEngine` owns the shell snapshot, the road topology, and the ECS population world/schedule. The live shell's `sims` vector is empty at runtime — latent citizens live only in the ECS world. The exact-time scheduler wakes only due events (no whole-population scan), and a tick commits the shell and ECS state as one unit. The explicit durable snapshot (`GameEngine::snapshot` / `snapshot_for_save`) reconstructs schema-v23 sims from the world; ordinary tick/dispatch/presentation never does. One `project_update` consumes `PopulationAggregates` — built either from durable sims or from the ECS population index, with parity coverage. HPA-348 owns route-choice batching. HPA-640 owns WebGPU/viewport/LOD/cadence.

The crate is deterministic: no `SystemTime`/`Instant`/`rand` in library source (`Instant` exists only in native example tooling, such as `examples/presentation_scale.rs`); HashMaps/HashSets are used only for lookup, never for ordered output. The `transit_build`, `router_planning`, `network_paths`, and `platforms` tests are golden/characterization tests that pin the Rust core's behavior to specific values.

### Purchase cost policy

Rust derives a transient purchase `CostPolicy` from the active snapshot's
`rules.economyPreset` for every player purchase. Standard requires and deducts
the full catalog price; Creative treats the same quote as affordable and
deducts zero. Both retain the same positive nominal price in dispatch and
preview responses. Nominal cost is carried explicitly rather than inferred
from a budget delta.

Atomic purchases remain atomic, while road and track strokes authorize and
accumulate each newly authored paid tile in input order. Scenario-authored
`place_building_core()` remains free. WASM and Tauri only forward the existing
Rust results. TypeScript never derives or enforces authoritative cost policy:
new-route previews carry a nullable, read-only `initialFleet` — one Rust-quoted
summary holding the fleet count the shared fleet helper computes from the live
flow-aware service cycle, the 100-second default target headway (player-set
targets have a 25-second floor), the nominal purchase price, and the estimated
daily operating cost from the shared Rust
operating-cost helper — while road-mutation previews still surface Rust's
`RejectionCode::InsufficientBudget` for construction-budget failures. The
quote is a point-in-time estimate: deployment itself is an atomic Rust
purchase that re-authorizes the real price at dispatch. Save attempts the
deployment whenever a quote exists; a null quote saves without deploying. An
`insufficientBudget` deployment rejection leaves the created line saved. The
runtime separates the two shortage cases: a shortage the editor already
warned about before Save (the pure TypeScript `budgetShortfall` amount —
Standard preset only, current budget below the quoted price —
drives the editor warning and the Save-click suppression) preserves whatever
feedback is current at deployment completion instead of flashing an alert,
while a late shortage (budget changed only after the click) annotates the
rejection context `savedWithoutFleet` so feedback reads "Saved without
fleet: …".
Beyond formatting, cost reaches the UI in the new-draft Save label, the
"After saving" quote projection (fleet, target, estimated daily cost — actuals
always come from the saved line's Lines card), and the Lines service row's
Rust snapshot-derived `estimatedDeploymentCost`; aside from the
shared `budgetShortfall` helper described above — which the Build panel
also uses to mark items unaffordable (disabled-looking styling, shortfall
pill, and screen-reader reason) — TypeScript's only direct
economy-preset interpretation for affordability or cost behavior
remains the read-only building-hover helper.

## Runtime boundary (TypeScript host)

Rust owns gameplay state. `createGameRuntime()` owns UI state, subscriptions, host backend calls, display-host mounting, and snapshot publication.

Three models, three jobs. The Rust `GameSnapshot` is the durable/core authority — the only thing persistence saves and restores. `PresentationUpdate` is the ordinary Rust host wire for view/tick/dispatch/reset/restore success. The TypeScript `GameState` is the flat presentation view that `applyPresentationUpdate` folds every update into — not a save model and never persisted. Rust owns the occupancy/crowding/traffic/aggregate-demand/service projection into that wire (`caelum_core::presentation`); individual citizen rendering and the lateness/growth shipped overlays are removed, so the UI draws frame rows (building occupancy, platform crowding, traffic and demand flow, vehicle cursors) plus aggregate late/unserved counts.

- It stores the latest `PresentationUpdate` fold as a flat `GameState` plus local `UiState`.
- It applies local-only UI intents such as tool changes, overlays, selection, and UI reset.
- It dispatches gameplay intents and ticks to the selected host backend.
- It publishes runtime snapshots for the Svelte shell.
- It mounts the display host (`createGameHost`) and keeps rendering tied to runtime-owned state through an internal `sceneRevision` that bumps once per structural (scene-carrying) update.

Browser builds call the `WasmGameEngine` wrapper generated from `crates/caelum-wasm`; Tauri builds invoke managed commands in `src-tauri` that hold the same `caelum-core::GameEngine`. These are the active production host paths, not planned adapters. TypeScript gameplay code is limited to UI/read-only helpers and host adapters; new gameplay logic belongs in the Rust crate.

The two host adapters implement exactly the nine-method `GameBackend` contract:
`presentation`, `snapshotForSave`, `buildSandboxSnapshot`, `restoreSnapshot`,
`dispatch`, `tick`, `reset`, `previewRoute`, and `previewRoadMutation`. The
contract is deliberately a shared runtime seam, not a plugin or host-platform
API. Neither adapter exposes a runtime identity, session object, validation
operation, or mutating sandbox operation.

The host contract is `SNAPSHOT_SCHEMA_VERSION = 23`. Every snapshot carries
required Rust-owned `GameRules`.
`rules.sandbox.startingCapital` is required and records the exact amount reset
must restore; it is an integer from `0` through `i32::MAX`.
Omitting `startingCapital`, omitting a placed building's required `placedAt`,
omitting a bus route or Metro line's required-nullable `targetHeadwaySeconds`, or
supplying any other malformed schema-v23 content,
rejects the snapshot. Hosts reject every snapshot whose schema is not
23—including every older schema; development saves are disposable and are
cleared rather than migrated. A chapter snapshot is also refused when its
progress does not match the chapter's own map, size, driving side, economy,
goal count, or when its day transit trips exceed day trips.
`Route.serviceMetrics` and `MetroLine.serviceMetrics` are the opposite direction:
runtime-derived output that Rust may serialize for the Lines panel but never
deserializes or persists as authority — incoming values are ignored and
normalization clears them.

Rejected mutations cross the host boundary as `GameplayRejection { code, context }`, so browser and Tauri surface the same typed failure without parsing messages. Route previews and road-mutation previews have separate monotonically increasing generations; a late response can update only the matching current draft or gesture.

The contextual Select inspector keeps transit-node resolution first. When no
transit node occupies the selected tile, it derives a building view from the
snapshot's placed-building footprint and the read-only TypeScript building
catalog: resident membership uses each sim's `home`, workplace membership uses
`workplace`, and the catalog supplies the capacity. Occupancy and capacity are
not persisted or queried through a backend method.

Linear road, track (`layTrackLine`; the unused single-tile `layTrack` action is removed), remove, `removeTrack`, and area strokes may partially apply in authored order where their intent allows skipped tiles. Direction changes, route creation/updates, and roundabout placement/removal are atomic mutations. A tile owned by any road structure blocks every other surface infrastructure or zoning operation until that structure is removed through its owning mutation.

### Persistence host boundary

`snapshotForSave` returns an infallible, normalized clone whose snapshot is
paused. The capture consumes the engine's pending one-level build-undo
record, so a build cannot be undone across the save boundary even if the
store write later fails. `restoreSnapshot(snapshot)` is candidate-first:
each host decodes the candidate, constructs a complete `GameEngine` with
`from_snapshot`, and replaces the active engine only after construction
succeeds. A definitive `{ ok: false }` therefore leaves active gameplay
unchanged.

Snapshot failures cross the TypeScript host boundary through exactly three
categories: `unsupportedSchema`, `invalidSnapshot`, and `hostFailure`. The
optional `diagnostic` is for development logging; these errors have no
`operation` field because the direct caller already knows whether it is saving or
restoring. Sandbox form failures remain separate field-level
`SandboxCreationError` values, while an unexpected sandbox adapter rejection is a
`SandboxHostError` with `hostFailure`. The runtime-facing backend error is the
small union `SnapshotError | SandboxHostError`.

An adapter-thrown or rejected restore is ambiguous: the host may have committed a
candidate before delivery failed. The working-save runtime does not roll back or
reconcile that ambiguity. It clears active-city identity before publishing the
failure, so a later Save cannot overwrite the prior city's record. A definitive
`{ ok: false }` leaves active gameplay and identity unchanged because
candidate-first construction proves that no replacement occurred. Save capture is
non-mutating, so a thrown save operation reports `hostFailure`.

Tauri's runtime epoch is private to `createTauriBackend()` and the native
commands. The adapter calls the private `game_begin_runtime` bootstrap before it
returns, closes over the returned epoch, and exposes no epoch or session method.
Mutating commands, save capture, and restore carry the private epoch and retain
stale-epoch checks; pure snapshot, sandbox-build, and preview operations do not
become public lifecycle APIs.

The public result is `GameplayUpdateResult { update: PresentationUpdate,
applied, rejection }`. Private apply data still supports mutation commits, route
lifecycle work, and cost/footprint handling, while route and road preview
responses retain the impact data consumed by the UI. Dispatch impact was removed
from the public host wire, not from the internal mutation or preview paths.

Persistence responses use a JSON-compatible serializer only on the persistence
path. Ordinary `presentation`, `dispatch`, and `tick` traffic crosses the
boundary as `PresentationUpdate`: ticks and rejected/no-op dispatches are
frame-only, an applied dispatch may resend the scene, and no scene comparator
or cache exists — the fold falls back to the current scene rows when a
frame-only update arrives. Persistence adapters return the canonical raw
`RustGameSnapshot`, which stays both save format and restore-validation input;
a successful restore installs a `PresentationUpdate`, not a snapshot.

`workingSaveRuntime.ts` owns runtime persistence: one active city, one busy gate,
the durable `dirty` and player-edit `playerDirty` flags, one current persistence
error, and the six-operation
`CitySaveStore` boundary. The active-development scope supports one runtime and
no multi-window workflow, so persistence needs no ownership handoff or
cross-runtime coordination.

`startChapter(chapterId, replaceCityId?)` is create-only unless a confirmed
replacement id is supplied. With no saved city for the chapter it builds the
chapter candidate, names it from the chapter's base name with the shared
duplicate rule ("West End", then "West End 2", and so on), writes the new record
with an unfinished chapter mark, and opens it. If a chapter city already exists,
a create-only call is refused with `chapterExists` and changes nothing — no
pre-save, build, or write runs. Start over passes the existing city's id as
`replaceCityId`; the runtime requires the found chapter city to have that id
(a mismatch or missing chapter city is refused with `chapterMismatch` before any
pre-save, build, or write), then builds the candidate and writes it over the
same saved city first, keeping its id, name and creation date, and opens it.
Another open city with unsaved changes is saved first when the request proceeds.
If writing fails, the old save and open game stay untouched. If the new map was
written but cannot be opened and the old game of that same city was open,
active-city identity is cleared so a later save cannot overwrite the new map;
an unrelated open city stays open. `App.svelte` calls `startChapter(chapterId)`
for Start chapter and passes the displayed chapter city's id as `replaceCityId`
for the confirmed Start over. The chapter list reads only the saved-city
summaries.

When an accepted update first turns the running chapter from not finished to
finished, the runtime marks the city player-edited, sets
`UiState.chapterResultsOpen`, and starts a save immediately after the tick without
making the tick wait for it; if the gate is busy, it checks once when the gate
releases and skips the save if the finish was already stored. Opening Campaign
from a chapter city flushes unsaved chapter changes first.

The browser persistence adapter is `indexedDbCitySaveStore.ts`: one fresh
`caelum-city-saves-v18` IndexedDB database (version `18`), one `cities` object
store, and full
`CitySaveRecord` values keyed by opaque city ID. City identity metadata is
stored once at create time and projected into every `CitySummary`: `id`,
`createdAt`, `templateId`, and the `chapter` mark (`CityChapterMark { id, finished } | null`)
are fixed at creation except that the chapter mark is replaced by every update
from the running game and kept by rename, while `name` stays renameable through
the rename operation; the snapshot stays opaque. It implements the six
`CitySaveStore` operations directly, derives/sorts list summaries from the same
records, lets IndexedDB clone values at `add`/`put`, and has no metadata index,
migration layer, recovery model, or multi-tab ownership. Multi-request
transactions keep only IndexedDB request awaits between requests so the
transaction remains active.

The native persistence adapter is `tauriCitySaveStore.ts`: six narrow Tauri
commands own application-data JSON files under
`<app_data_dir>/cities-v18/city-<hex-id>.json`. Create payloads are written to a
sibling temporary file first and committed with a create-only hard link;
update and rename payloads are likewise temp-first and replace the committed
file only after the complete payload is written. Listing ignores malformed,
misnamed, stale temporary, and non-file entries so healthy cities remain
available. TypeScript owns the shared `sortCitySummaries` list ordering for
both hosts. `MemoryCitySaveStore` remains a test double used by
runtime/persistence tests, not a production host.

The first-city bootstrap and city-library flow are deliberately narrow:

```text
startup
  -> runtime.persistence.listCities()
  -> empty: New City
  -> list failure: Retry city list OR New City
  -> existing: City Library
       -> Continue / Load / inline Rename / Delete? / New City
  -> active game shell
       -> City panel: Save Now / city list / New City

Browser/WASM startup wiring:
  createWasmBackend
  -> createIndexedDbCitySaveStore
  -> createGameRuntime(activeCity = null)
  -> runtime.persistence.listCities()

Tauri startup:
  createTauriBackend
  -> createTauriCitySaveStore
       -> city_store_* Tauri commands
       -> <app_data_dir>/cities-v18/city-<hex-id>.json
  -> same city-list/create-city/runtime flow
```

The UI calls `RuntimePersistenceController`, which is the only runtime-facing
persistence boundary; it delegates to `CitySaveStore` rather than exposing a
store adapter to Svelte:

```text
UI -> RuntimePersistenceController -> CitySaveStore
browser store: IndexedDB
native Tauri store: application-data JSON files through narrow Tauri commands
```

HPA-346 owns the city library and the Save, Load, Rename, and Delete actions;
HPA-345 only creates the first city through the shared runtime flow. The Tauri
city store owns native application-data files through the six narrow commands;
it is not an IndexedDB-on-Tauri fallback. HPA-344 automatically covers the
production command/serialization seam and direct disk reopen behavior with
isolated Rust tests. HPA-349 closes the remaining packaged composition gate
with the representative browser Playwright multi-city journey and one
operator-run packaged Tauri restart/load smoke; no permanent native UI
automation layer is required for the current Phase 1 architecture.

Saving is available as the manual Save Now action, with an autosave every
minute while the active city is dirty; a finished chapter saves immediately
instead of waiting for autosave, and opening Campaign from a chapter city
flushes unsaved changes first. Save history and recovery are deferred (HPA-347),
so no animation-frame latency budget applies yet; revisit a worker or other
host-execution boundary if autosave causes observable jank.

### Sandbox factory and reset

Rust owns sandbox construction through `create_sandbox_snapshot()` and
`GameEngine::from_sandbox_request()`. The request is a tagged
`SandboxCreationRequest`: `kind: "sandbox"` carries `templateId`, `mapSize`,
`drivingSide`, `economyPreset`, `startingCapital`, and `demandMultiplier`, while
`kind: "chapter"` carries `chapterId` and fills in the chapter's own map,
capital, economy, and driving side. Validation returns typed
`SandboxCreationError` values for unsupported or invalid fields before any
engine state changes. The canonical default request is exactly Crossroads,
Standard economy, `$120,000` starting capital, demand multiplier `1`, with the
initial snapshot paused. `GameEngine::new()` delegates to that request, so the
browser and Tauri defaults share the factory rather than maintaining separate
startup snapshots.

Sandbox ticking owns deterministic housing demand. A newly placed house stays
empty while paused; once running, due residents move in from the building's
`placedAt` time at the fixed schedule until the Rust catalog capacity is full
(Small House 4, Large House 10). Rust then assigns worker sims to workplace
buildings in stable order, filling only the finite `job_capacity` declared by
the same catalog; destination buildings never provide unlimited jobs.

Both host adapters use the pure factory for New City candidates:
`WasmGameEngine.build_sandbox_snapshot()` calls `create_sandbox_snapshot`
without touching its active engine, while Tauri's
`game_build_sandbox_snapshot` command calls the same function without locking or
mutating managed engine state. TypeScript exposes this as
`buildSandboxSnapshot`; candidate persistence and later candidate-first restore
are separate steps.

Blank Grid, Crossroads, and Small Town are offered in three map sizes, chosen
on New City and stored as `rules.sandbox.mapSize`: **Small** 28×18, **Medium**
56×36, and **Large** 84×54; West End is traced for Medium only and any other
size is refused with `UnknownMapSize`. Small is the authored layout. Medium and Large center that same layout
with whole-tile offsets of (14, 9) and (28, 18); Crossroads' arterials still run
edge to edge, so its 2×2 junction sits at the shifted center. Reset and
persistence validation read the size from the stored rules, and a snapshot
whose map dimensions disagree with its size is rejected. The coordinates
below are for Small:

- **Blank Grid** contains the deterministic row-major tile inventory and no
  authored roads, connections, structures, zoning, track, buildings,
  residents, trips, transit nodes, routes, lines, or vehicles.
- **Crossroads** starts from Blank Grid and authors row 8 westbound, row 9
  eastbound, column 14 southbound, and column 15 northbound. Refreshing
  automatic junctions produces one existing, routable 2×2 center structure at
  `(14,8)`, `(15,8)`, `(14,9)`, and `(15,9)`. Its compiled topology must expose
  the required 12-movement subset: straight, right, and left transitions for
  each of the four accepted inbound approaches. The current compiler also
  exposes four center U-turns, but those are characterized separately rather
  than required by the template contract.
- **West End** (Medium only) reads `west_end_map.txt`: real two-way streets,
  zoned blocks, nine starting buildings, parks, and English Bay. Beach tiles
  are plain land; only the renderer draws land beside water as sand.

`"water"` is a tile kind that only a template can author. Nothing on the surface can be built,
laid, or zoned on it: placement refuses it like any other occupied tile (underground metro track is exempt and runs below any tile).
`GameplayRejection::naming_cause` names what blocked a build
(`context.blockedReason`: water, a stop, a building, a roundabout, or a road
that does not match) for every build tool in one place; `removeTrack` sets
`station` directly when a drag hits only track under a station. Street,
park, and water names belong to the template, not to the save: the scene wire
carries them as `mapNames`, `src/render/mapNames.ts` picks where each one goes
on the streets and parks that still stand, and `MapTextOverlay.svelte` draws
them for both renderers.

Equal validated requests produce equal complete snapshots, including stable
tile and structure IDs. Changing economy, starting capital, or demand settings
changes rules/budget only; it does not change the authored template map.
Checked-in deterministic characterizations cover the complete ordered tile
IDs, non-default tiles, structures, rules, budget, counters, and
entity-ID collections.

`GameEngine::reset()` reconstructs a candidate from the active snapshot's
persisted sandbox rules, then swaps snapshot and compiled topology together
only after successful construction. Reset therefore discards every player
mutation and restores the exact active template, economy, starting capital,
demand multiplier, and paused snapshot state; one template cannot reset to
another. A chapter reset keeps its chapter and clears its met goals.

WASM and Tauri keep domain failures separate from host failures. Their adapters
recognize complete typed creation/reset error objects and return `{ ok: false,
error }`; module loading, serialization, IPC, mutex, and other transport
failures still reject. Built-artifact WASM tests and real Tauri command tests
compare creation, canonical defaults, typed invalid-request errors, and reset
behavior with the direct Rust factory, preventing either host from inventing
fallback state.

At the TypeScript runtime boundary, a recognized reset domain failure is stored
as `sandboxResetError`. It is nonfatal: the current gameplay state, UI state,
existing gameplay rejection, subscriptions, and animation lifecycle remain
active. The next successful reset clears it. An unrecognized rejected reset
promise remains a fatal `backendError`.

### Authored roads and cached topology

Road occupancy is not connectivity. Rust serializes reciprocal tile-edge connections plus stable automatic-junction/roundabout structures. `GameEngine` compiles those authored facts into a non-serialized heading-state `RoadTopology` and commits a candidate snapshot/topology together.

The map stores the city's driving side, `driving_side` right or left, chosen at New City and fixed for the city's life (West End, traced from real streets, is always right). One function, `heading::oncoming_side(direction, driving_side)`, decides the oncoming side; lanes, avenue ends, row arrows, turn times, U-turns and the roundabout ring order all follow from it, and `RoadTopology` keeps the side it was compiled from.

Road types follow from the lanes, not a stored kind: a two-way tile is a street, an unpaired one-way tile is a one-way street, and paired one-way lanes are an avenue whose `avenue_side` Rust derives from the finished map after every road change. Two cases keep that classification honest: an avenue's two-way end pieces — turnarounds and narrowings — count as avenue, and a one-way lane whose pair position a junction or roundabout shadows still counts when it leads to a paired lane or a recognised end piece along its own lane. Avenue ends get turnarounds and narrowings derived from the lanes the same way — after every road change one shared sequence takes every end piece off, applies the change, rebuilds automatic junctions, and puts them back wherever an open end now exists, and the Crossroads template runs the same step instead of stamping its own bends. An avenue stroke along one line is all or nothing: dragging the Avenue tool along a street takes that row over for free and charges only the new lane row, but the whole stroke is refused — map and budget untouched — when any tile of either row cannot be built (a stop in the way, too little money, outside the map, or no room to narrow). Automatic junctions accept road strokes — their tiles count as existing road, reused uncharged, with only the stroke's edges added; this reverses HPA-982's refusal on purpose, while roundabout tiles still refuse strokes.

Bus routes use deterministic weighted movement steps (straight, right, left, U-turn, roundabout entry/circulation/exit); metro routes continue to use deterministic track paths. The same Rust-provided step durations drive previews, trip estimates, and vehicle movement.

**Who waits at a junction (CAELUM-73).** `junctions.rs` works it out from the
roads that meet, right after the avenue sides and again on load. Avenue arms on
both axes give `lights` (every lane waits 3 s), avenue arms on one axis give
`giveWay` (every street lane waits 1 s; a lane straight out of a roundabout is no
street), and otherwise the junction's `control` is `none`. A junction with only
two sides is a bend and has no wait. The wait is part of the crossing's step time,
and the step also carries it separately as `junctionWait` with the lanes it waits
for: `traffic.rs` makes it up to three times longer by the fullest of those lanes,
with the same rule as a road tile. The junction stores `control` and
`waitingPortIds`, the lanes that wait; the renderers draw the signs and stop lines
from those and never work them out again.

Private cars are active commute-trip payloads, not vehicle entities.
`CAR_ACCESS_SECONDS` is one fixed generalized car access cost; walking remains
the shared 20-second-per-tile cost.
`RoadFlow` is ephemeral data rebuilt at scheduling boundaries, never persisted.
Every `RoadFlow` change is a car departure or arrival boundary. Private-car
arrival timestamps are frozen at departure.
Bus runtime road-step time consumes one borrowed `RoadFlow` while preserving
fractional `step_progress`.
Stored route and car paths keep empty-road step times. Rust projects how full
each road tile is for its own room, 0 to 1, into `frame.trafficFlow`, and
TypeScript renders that as the Traffic overlay.

**Bus lanes (CAELUM-75).** `Tile.bus_lane` is a paid mark on avenue tiles, not a
road type of its own: `bus_lanes.rs` sets and clears it along an avenue stroke,
always on both halves, and `avenues.rs` drops it where a tile stops being an
avenue. `Tile::has_bus_lane` is the one place that says whether the tile has the
lane now: end pieces keep the mark without a lane, so an avenue made longer has
its lanes there too, and junction tiles have none. A car takes up twice the room
on such a tile, so it is full with two cars instead of four; a bus keeps its
empty-road time there but still waits at junctions. Those waits count cars as on
any avenue, so bus lanes make nobody wait longer.

**One place for road time (CAELUM-71).** `traffic.rs` turns the cars on a tile
into the number that slows it down, from 4 (room) to 12 (the cap). Vehicles and
estimates get seconds from it (`effective_road_step_seconds`). A car choosing its
road counts itself and gets the empty-road milliseconds times that number — the
time in quarter milliseconds, a whole number, so equally quick roads tie exactly.

**How cars pick their road (CAELUM-71).** A trip is the access tile and preferred
heading at both ends. Its usual road is the fastest one when empty, and a car
takes it while it has room everywhere. Once a tile on it, or a lane it waits for
at a junction, is full, the car planner
searches for the fastest road in current traffic and takes the quicker of the
two, keeping the usual road on a tie. The choice against walking or transit uses
the time of the road the car would really take, and a car that has set off keeps
its road and arrival time. The planner lives for one batch of same-time
departures: per trip it keeps the last other road found (a search that only
returns the usual road leaves it in place) and searches again only after four
more cars have set off.

Cars and bus lines share one access-tile search. Lines break ties between equal
paths by heading and step-name lists, which decide the side a bus reaches a stop
from and so whether it can turn around. Cars skip those lists, which are most of
the search cost on a large map, and keep the first of two equal paths.

**Plan deviation — arc vs. bezier geometry.** The route-direction-editing plan called for a `PathGeometry::Arc` variant in the Rust wire format for roundabout curves. The implementation replaced it with `PathGeometry::QuadraticBezier` in the Rust model (`crates/caelum-core/src/model.rs`) to avoid transcendental functions in the deterministic step-progress pipeline. The TypeScript `PathGeometry` type (`src/domain/types.ts`) retains an `arc` variant that is **render-only** — the WebGPU map batch generates arc geometry locally for roundabout circulation curves, and `routeGeometry.ts` handles it for offset/projection/keying. The Rust wire format never produces `arc`; route and road path steps from Rust only use `line` and `quadraticBezier`.

### Route lifecycle and editing

Routes store Loop/Shuttle directional service legs with current and last-valid tagged paths. Missing referenced nodes remain non-physical tombstones; exact same-kind/same-anchor rebuilding restores their identity. Route creation and revision-checked updates are atomic Rust intents. TypeScript owns only the unsaved ordered-ID draft and generation-safe rendering of Rust previews.

Every service leg starts with a stand at its first stop — a bus stands 2 s and a train 3 s, counted in the round trip, "Every", the recommended fleet, vehicle placement, and estimates. Riders get off on arrival and get on once, when the stand ends (the tick splits exactly there), and they count half the stand-inclusive round trip per vehicle (`service_control::rider_wait_seconds`) — the same wait the trip planner and the line card's "Riders wait about" line show; the fixed 90 s / 120 s boarding waits are gone.

### Road structures

Roundabouts are Rust-owned 2x2/3x3 stamps whose ring order follows the driving side: counterclockwise on a right-side map, clockwise on a left-side one. Placement captures compatible boundary ports, may replace only fully contained bare roads/automatic junctions, preserves latent area, and removes as one structure. A roundabout placed against a road end connects to that end — an avenue end attaches only when both lanes meet a port position, both lanes or neither.

### Underground metro

Track (`Tile.has_track`) is a subterranean layer below everything else on the map. Every tile inside the map accepts track at `$500` per new tile (existing track is skipped free; a zero-purchase unaffordable `layTrackLine` stroke returns `insufficientBudget`, and the unused single-tile `layTrack` action is removed). Zoning, buildings, city growth, roads, bus lanes, junctions, roundabouts, bus stops, and terminals ignore track, and load validation no longer rejects track under junctions or roundabouts.

Metro stations occupy one tile of empty surface land with track below (no road, water, building, present bus stop, or other present station). Placement and load validation check the surface before track so roads return `stationNeedsEmptyLand` ("Place the station on empty land, not on a road.") and buildings/stops/water keep their existing blocked reasons instead of telling the player to lay track first.

Demolish operates on the surface only and leaves track alone. Removing track uses the dedicated `removeTrack` action and **Remove track** Build > Transit item (`1×1 · Free`, shortcut key `2`, Track thumbnail with red cross badge). It shares Demolish's drag preview/removal shape (red preview, no road tiles returned, no surface-blocker lookup when no track is hit), cannot be undone and clears the undo slot like Demolish, and skips track beneath stations — setting `BlockedTileReason::Station` directly when only station tiles are in the drag.

The underground view (`src/render/webgpu/undergroundView.ts`) is active while `track`, `removeTrack`, `metroStation`, or a metro route draft/edit is active. Drawn as plain solid geometry between the buildings and previews/lines (shared by WebGPU and the Canvas2D fallback), it lays a light cream veil over the board and renders white-cased dashed purple tunnels. Metro lines and trains render at full strength while bus lines, buses, stop faces, stop rings, and marks render very faint even when selected — omitting bus halos, direction arrows, stop-to-road arrows, warnings, and failure labels in the underground view. In the normal view, plain tunnels are hidden and unselected metro lines/trains dim, while stations (both face and ring) stay full strength in both views regardless of selection. Rail map sprites (`track-straight.webp`, `track-corner.webp`) and `railGutter` are removed, and trees remain on tracked tiles.

## Area zoning layer

`Tile.area` is an independent zoning layer held on each tile alongside the physical `kind`. It is retained across `kind` transitions (painting a road over a zoned tile, then bulldozing the road, leaves the area intact) and the renderer only honors it on `kind === "empty"` tiles. The player paints areas (residential / commercial / industrial / office / civic / park) via drag rectangles in the build panel; Rust owns the paintability gate and the immutable `paintAreaRectangle` intent. Buildings are gated by area: a housing or destination building may only be placed on a tile whose `area` matches the catalog entry's `allowedArea`. Read-only TypeScript catalog data lives under `src/domain/catalog/` for UI and rendering.

The fresh game is the canonical Standard Crossroads sandbox: `$120,000`
starting capital, demand multiplier `1.0`, and an initially paused snapshot.
Sandbox ticks advance trips, population, and city growth. There is no win or
loss state.

## City growth

In a Sandbox, zoned land near running transit develops on its own
(`crates/caelum-core/src/growth.rs`). Every six game hours (00:00, 06:00, 12:00,
18:00) each served node — a present stop, terminal, or station on an
operational line with at least one vehicle — develops at most one building
whose footprint touches the node's Coverage-overlay square (radius 2 for a bus
stop, 4 for a terminal or station). A Small House grows on residential land
while total job capacity covers total housing capacity; otherwise a
Supermarket, Office Tower, or Factory grows on commercial, office, or
industrial land. Civic and park land never grows. The nearest valid footprint
wins, growth is free, and residents move in hourly as into placed housing.

Growth times are tick boundaries, and the substep that crosses one runs the
pass, so coarse and fine ticks grow identically. The pass places through
`place_building_core`, stamps the exact growth time as `placedAt`, and
reconciles the ECS population once. A tick whose buildings changed carries
the scene.

## Campaign and chapters

The campaign is one playable chapter (West End of Vancouver) plus three "Later"
entries in the TypeScript catalog `src/domain/catalog/chapters.ts`. The catalog
holds the text, pictures and displayed start/goal numbers before any city
exists; a test compares them against a chapter built by the real WASM core.
`CampaignScreen.svelte` lists chapters, shows the selected chapter's briefing,
goals, starting money and map credit, and reads each chapter's state from
saved-city summaries: Ready with Start chapter, In progress with Continue and
Start over, or Done with Continue and Start over. Start over asks first and
keeps the same saved city; the screen reads "Later" chapters as unselectable.

Chapters are authored in `crates/caelum-core/src/chapters.rs` as data: map,
size, driving side, economy, starting capital and goals. The West End chapter
uses the Medium West End template, Standard economy, $90,000 and three goals
(open the Denman/Davie/Robson bus streets, 80 residents, 50% transit share of a
closed day's finished trips). `ChapterId` is closed; snapshots carry optional
`ChapterProgress { id, metGoals }` and frame `chapter` carries the goal kind,
met flag, current value and target plus `finished` and `growthWaitingForJobs`.
Met goals stay met. A goal check runs at every six-game-hour growth time after
the day closes, growth places buildings and due residents move in; when the
last goal is met the core pauses at that moment and ends the tick, so the
results card can read day, residents, transit share and money from the running
game. The hint "Growth is waiting for jobs" is computed every frame from served
stops and growth's own site search and clears as soon as zoning gives a served
stop workplace room, even while paused. Reset keeps the chapter and clears its
goals; ordinary West End sandboxes have no chapter.

`GoalsCard.svelte` sits under the top bar on the left for chapter cities and
shows the three goals, progress bars and the growth hint, folding to one row.
Its fold state is unsaved UI state (`UiState.goalsCardFolded`, `null` until the
player chooses, so map areas under 959 px start folded). While open on a map at
least 959 px wide it reserves a left inset computed once by
`chapterGoalsInset`/`chapterGoalsFolded` in `boardTransform.ts`; the display
host, DOM map-text overlay, Inspector placement and the card use the same
inset. The measured card box is a separate occlusion input: the overlay legend
starts below it, and the Inspector shifts clear when its clamped popover would
overlap it. Opening or folding leaves a zoomed map where it is and refits a
fitted map to the remaining space.

`ChapterResultsCard.svelte` opens only when the running city's chapter first
becomes finished, never on load. It is a focus-holding modal showing the same
day, residents and money as the top bar, and also shows the chapter's transit
share; both buttons disable
while persistence is busy and work again after a failed save. "Keep playing this
city" closes it and explicitly unpauses; "Back to campaign" closes it paused,
flushes the chapter mark and opens Campaign. While it is open, `onTogglePause`
and game shortcuts are inert so Space cannot start the clock, including after a
click beside the dialog. A loaded finished city opens without the card and the
goals card shows three ticks.

Chapter music lives in `src/audio/chapterMusic.ts`: it fetches and decodes the
bundled file with Web Audio, loops a single `AudioBufferSourceNode` between the
loop points recorded in its README, and remembers the on/off choice in
`localStorage` like the last played city. A chapter city is primed inside the
click that opens it so browsers allow audio; music plays only while no menu is
open and the active city has chapter state, so it stops in Campaign and in
ordinary cities. Fetch, decode, playback and storage failures leave the game
silent without surfacing an error. `GameCanvas.svelte` renders the chapter-only
music button above the zoom buttons.

## UI shell

The shell is fully Svelte-owned:

- `App.svelte` composes the runtime-backed shell, the one open menu value (New City, Campaign, or restored screen) and handles visible shell errors and chapter music lifetime.
- `Topbar.svelte` renders live metrics and pause/speed controls from derived runtime state, labelling a chapter city "Campaign city".
- `CampaignScreen.svelte` renders the chapter list and details from saved-city chapter marks; `CityLibraryScreen.svelte`, first-launch `NewCityScreen.svelte` and `CityPanel.svelte` open Campaign, and `CityList.svelte` labels a chapter's city "Campaign · Vancouver".
- `GoalsCard.svelte` renders chapter goals, progress, growth hint and fold; `ChapterResultsCard.svelte` renders the chapter-complete dialog and owns finish exit actions, while `MapTextOverlay.svelte` and `InspectPanel.svelte` share its left inset. `GameCanvas.svelte` also hosts the chapter-only music button above the zoom stack.
- `CommandShelf.svelte` owns four permanent desktop destinations plus Select and Demolish.
- `CommandPanel.svelte` hosts one non-modal Build, Lines, Data, or City workspace; a route draft pins Lines until Save or Cancel.
- `BuildPanel.svelte` uses four checked-in presentation-only command plates and existing runtime arming paths.
- Contextual Inspect and `ActionFeedback.svelte` are independent of destination navigation.
- `GameCanvas.svelte` provides the board host element and DOM focus handoff while GPU rendering stays in `src/render/webgpu`.
- Opening a destination moves focus into its panel. Escape closes a closable panel and returns focus to its shelf trigger; saving or canceling a route draft returns focus to the Lines list, while Escape in a route-name input only cancels that input edit.
- Game shortcuts (including Space/P pause and Escape) are off while a menu is open or the results card is showing.

Svelte consumes derived runtime snapshots and never becomes a second source of truth for gameplay state.

## WebGPU presentation

Rust remains the gameplay authority; the HPA-544 `PresentationUpdate` wire is unchanged by rendering. Ownership:

- `createGameRuntime()` owns orchestration plus the internal `sceneRevision` (bumped once per scene-carrying update) that keys the host's world-space batch caches.
- `createGameHost` (`src/runtime/createGameHost.ts`) owns the canvas surface, pointer/keyboard input wiring, resize handling, the `requestAnimationFrame` loop with ≤10 Hz one-in-flight tick admission (250 ms wall-delta clamp), and fatal device-loss forwarding to the shell error path. The renderer behind it is chosen once at startup through a strict WebGPU capability probe (`probeWebGpuCapability` in `src/runtime/createGameHost.ts`): WebGPU when the adapter, device, preferred format, and probe swap-chain setup all succeed; otherwise the limited Canvas2D fallback (`src/render/canvas2d/`) built on the renderer-neutral `GameplayRenderer` contract (`src/render/gameplayRenderer.ts`). Unexpected WebGPU device loss after startup stays terminal — there is no second fallback.
- `src/render/webgpu/` modules own geometric presentation: painter-order solid batches, up to two ordered instanced textured-sprite draws for shipped map art — structural sprites and badge/marker sprites over one `texture_2d_array` atlas uploaded at startup with premultiplied-alpha blending — under the painter stage `solids → sprites → overSprites → markerSprites → overMarkers → vehicles → overVehicles`, the single instanced vehicle draw, vehicle interpolation between observed snapshots, viewport culling before encode/upload, and the tool-driven underground view (`undergroundView.ts`, drawn below previews and transit lines; rail map sprites and `railGutter` are removed, and trees remain on tracked tiles). `boardTransform.ts` keeps the shared tile↔pixel mapping (`tileSize = 32`), the camera math, and the chapter goals-card left inset (`chapterGoalsFolded`/`chapterGoalsInset`) carried in `BoardSize` and used by the host, map text, Inspector and goals card.
- The runtime owns one display host for its whole life. Canvas unmount (New City / City Library screen switches) only detaches input and unconfigures the canvas context; GPU resources survive and the remounted canvas reuses them. Terminal teardown (`runtime.dispose()` on App unmount, or fatal `failBackend` / shell-error termination) calls `gameHost.destroy()` to destroy the renderer, atlas, and device.
- The map camera (`{ zoom, center }`, `null` for the fitted whole-map view, or `retained: true` marking a passive layout result) is local view state on `RuntimeSnapshot.camera`. It is never saved or sent to Rust, survives UI resets, Escape, and sandbox reset (same map size), and returns to `null` when a city is created or loaded. The host owns camera input because it knows the board's CSS size: wheel zoom anchored at the cursor, middle-drag or Space+drag pan under every tool, and plain left-drag pan past 4 px under click tools. Buttons and keys (arrows, `+`/`-`, `0`) go through `RuntimeController.adjustCamera`. The GPU transform, pointer mapping, and DOM text overlay all call `getBoardTransform(board, map, camera)`, and vehicle culling uses the visible world rectangle. On a passive, already-mounted board resize, canonical Fit (`null`) stays `null` and refits centered in the new safe stage; a non-null framed camera preserves its rendered absolute scale and offsets, using `retained` (resolved without `clampCamera`) only when clamping cannot reproduce the old pixels. A non-null view coalesces back to `null` only when its complete projected transform is again the canonical Fit, while explicit Fit always resets to `null`.
- Svelte owns HUD, panels, and the DOM map-text overlay (`mapTextOverlay.ts`), which render from runtime snapshots.
- Canvas2D gameplay rendering was deleted by HPA-640: `render/canvas.ts` and the per-concern Canvas renderers were removed with their tests after both the Chromium and Tauri/WKWebView gates passed. HPA-1144 adds back a new, limited Canvas2D fallback (`src/render/canvas2d/`) behind the shared `GameplayRenderer` contract: it is selected once at startup, only when WebGPU capability/setup is unavailable, while unexpected WebGPU device loss after startup stays terminal.

- `GameCanvas.svelte` provides the board host element; `createGameRuntime()` attaches the real gameplay `<canvas>` to it.

## Hosts

Both hosts start the same frontend:

- **Browser host:** Vite serves the Svelte app for development, tests, and the web build. Gameplay uses WASM generated from `crates/caelum-wasm`.
- **Tauri host:** packages the same frontend into a macOS desktop app. Gameplay uses Tauri commands backed by managed Rust state.

Host bootstrap failures stay in the shell layer, while gameplay validation remains in the runtime and the Rust simulation core.

## Runtime flow

1. Svelte components emit user intents to the runtime.
2. The runtime applies local UI intents directly and sends gameplay intents to the host backend.
3. The Rust `GameEngine` advances city growth, transit movement, and trips, projecting each result into a `PresentationUpdate`.
4. The display host renders the committed presentation state from runtime-owned batches.
5. Svelte rerenders from the latest runtime snapshot.

The host-owned `requestAnimationFrame` loop admits simulation ticks to the backend at ≤10 per second while unpaused (one tick in flight, wall-delta clamped) and interpolates vehicle presentation between observed snapshots; the load-bearing standalone Bevy ECS population
introduced by HPA-347 is live in `caelum-core` (see Population ownership above).

The sandbox templates remain deterministic for tests: initial state, generated citizens, and identifiers stay stable across repeated runs.
