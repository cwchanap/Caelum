# HPA-989 design — Keep Build open and say why a build fails

- [Linear HPA-989 (Medium)](https://linear.app/cwchanap/issue/HPA-989/keep-build-open-and-say-why-a-build-fails)
- Baseline: `main` `e3c5e7f85d6effc0ef8bdbf0c8e67491f958c639` (post HPA-987, UAT round 4 findings from `f3ad051`).
- Companion: [implementation plan](../plans/2026-12-16-hpa-989-build-dock-and-feedback.md).
- One PR covering M2, L6, L2, L9, L1, and L7. This document proposes work; it is not implementation or acceptance evidence.

## Goal and scope

Make repeated building fast and placement feedback plain and truthful:

- Picking any Build item keeps the Build dock open on its current group, marks the picked tile (`Painting` or `Placing`), keeps `Build` lit on the shelf, and keeps `1–9` working for the open group while placing/painting.
- Polish the Build panel: show the Rotate control only on Buildings (with a short placement tip in its place on Roads, Transit, and Zones), keep tile size and price on one line at both 1440 and 1024 wide, and lay Buildings out in three columns like the other groups.
- Fix Escape priority so the topmost transient layer closes first: active drag → route draft → Inspect popover → active placement/paint tool → open dock.
- Bind `P` as a pause/resume alias alongside `Space`.
- Show the first failing placement rule directly in the hover chip before clicking (read-only, no new backend call), and carry the required/actual zone on Rust's `BuildingRequiresMatchingZone` rejection so the click toast names what the building needs and distinguishes wrong-zone land from unzoned land.
- Replace internal/technical wording (`Area Residential`, `AREA RESIDENTIAL`, `Factory 0°`, `FACTORY 0`) with player-facing copy matching the supplied mockups.

### Non-goals (explicitly out of scope)

- No new Build items, prices, or category groups; no new placement rules or changes to which zones accept which buildings.
- No new backend/IPC preview call for building/zone/stop hover reasons (`caelum-core` stays authoritative on click; TS read-only validation drives display).
- No global `1–9` build hotkeys when the Build dock is closed.
- No snapshot schema bump, migration shims, legacy message fallbacks, or deferred security hardening (normal Svelte text escaping applies; no `{@html}`).

## Verified baseline and root causes

| Finding | Current code on `main` | Consequence |
| --- | --- | --- |
| M2 — Dock closes on pick | `nextToolUiState`, `nextAreaUiState`, and `nextBuildingUiState` in `src/runtime/createGameRuntime.ts:179-276` reset `activeBuildGroup: null` and `activeCommandDestination: null`. `CommandShelf.svelte:69` lights Build only when `activeDestination === "build"`. | Every zone/road/building switch costs 3 clicks (Build → group → item), `1–9` stop working immediately after a pick, and closing Build dims the shelf button while still placing. |
| L6 — Build panel details | `BuildPanel.svelte:394-414` renders `.rotate-control` unconditionally for every group. `BuildPanel.svelte:343-355` puts bare `·` inside a wrapping flex `.build-item__meta` with `"$X each"` so `"2 × 2 ·"` wraps before the price. `buildGroups.ts:90-96` splits 11 buildings into six 1–2 item per-zone sections inside 3-col grids, leaving column 3 empty; `BuildPanel.svelte:432` drops all grids to 2 cols at `<= 320px` (hit at 1024px viewport where dock inner width is ~302px). | Dead Rotate row on Roads/Transit/Zones, awkward wrapped meta lines, and an empty right third of the Buildings dock. |
| L2 — Escape order | `handleEscape` in `src/runtime/createGameRuntime.ts:1679-1695` runs `drag → routeDraft → dock → tool → clearSelection`. | Pressing Escape with Lines open and an Inspect popover visible closes Lines first and leaves the popover stranded. |
| L9 — `P` does nothing | `Space` pause lives in `src/runtime/createGameHost.ts:1129-1183` (coupled to Space+drag pan); `App.svelte:818-868` handles single-key shortcuts (`B`, `R`, `T`, `D`, `V`) but has no `P` handler. | Pressing `P` does nothing; Topbar pause button advertises only `Space`. |
| L1 — Missing hover reason & wrong-zone toast | `src/render/placementValidation.ts` returns booleans only; `src/render/mapTextOverlay.ts:82-100` appends bare `⊘` without a reason. `crates/caelum-core/src/buildings.rs:182-188` returns `BuildingRequiresMatchingZone` with only `point`/`footprint`, so `rejectionMessages.ts:95-96` always says `"Buildings need zoned land. Paint a matching zone here first."` | Hovering gives no explanation before click; clicking Factory on Residential land falsely implies the land is unzoned. |
| L7 — Technical labels | `src/runtime/runtimeSelectors.ts:165-187` (`formatActiveTool`) emits `"AREA RESIDENTIAL"`, `"FACTORY 0"`, `"SELECT"`. `src/render/mapTextOverlay.ts:191,265` emits `"⦿ Factory 0° · $16,000"` and `"⦿ Area Residential"`. `CommandShelf.svelte:184` hardcodes `"Active mode"`. | Internal tool names and bare rotation numbers leak into player-facing HUD and map text. |

## Architecture and design spec

### 1. Build stays open on its group + shelf highlight (M2)

- **Runtime UI transitions (`src/runtime/createGameRuntime.ts`):**
  - `nextAreaUiState` and `nextBuildingUiState`: when `current.activeCommandDestination === "build"`, preserve `activeCommandDestination: "build"` and `activeBuildGroup: current.activeBuildGroup`. When another dock (or none) was open, keep `activeCommandDestination: null` and `activeBuildGroup: null`.
  - `nextToolUiState`:
    - When `activeTool === "inspect"`, keep `current.activeCommandDestination` and keep `activeBuildGroup: current.activeCommandDestination === "build" ? current.activeBuildGroup : null` (so stopping a tool with Escape or `V` leaves Build open on its active group).
    - When `activeTool` is a Build tool (`"road" | "roundabout" | "track" | "busStop" | "metroStation"`) or `"remove"`, preserve `activeCommandDestination: "build"` and `activeBuildGroup: current.activeBuildGroup` if Build is open (otherwise `null`, preserving existing behavior for non-Build docks; `busRoute`/`metroLine` still switch to `"lines"` in `setTool`).
  - Result: Build closes **only** on its `×` button (`setCommandDestination(null)`), Escape (once no higher layer is open), toggling Build on the shelf / `B` key, or opening another dock (`setCommandDestination("lines" | "data" | "city")`).
- **Keyboard focus & `1–9` hotkeys (`src/App.svelte`):**
  - `handleSelectBuildItem` continues to call `focusCanvasAfterCommit()` so map controls (`Space`, `P`, arrow pan, `R`, `Esc`) work immediately without an extra click.
  - Because `activeCommandDestination === "build"` and `activeBuildGroup !== null` remain intact, the existing window keydown branch in `App.svelte:874-889` automatically lets `1–9` switch items in the open group while painting/placing.
  - Gate the road-preset `1/2/3` fallback in `App.svelte:891-897` on `snapshot?.ui.activeCommandDestination === "build"` (so closing Build via `×` while `activeTool === "road"` stops `1/2/3` from mutating road presets, honoring *"With the dock closed, number keys do nothing"*, while preserving the open Build category-grid road-preset behavior tested in `tests/ui/appShell.test.ts:2597-2608`).
  - Because `activeBuildGroup` does not change when picking within the same group, `BuildPanel.svelte`'s focus `$effect` (lines 107–117) does not pull focus back to the Back button.
- **Shelf keeps Build lit (`src/runtime/types.ts`, `src/runtime/runtimeSelectors.ts`, `src/components/hud/CommandShelf.svelte`):**
  - Derive `buildToolActive: boolean` alongside `activeModeEyebrow` and `activeModeLabel` inside the single `selectActiveMode(ui)` selector in `src/runtime/runtimeSelectors.ts` (avoiding a second tool-list helper): true for zones, buildings, roads, roundabouts, track, bus stops, and metro stations; false for Select, Demolish, and route drafting.
  - Expose `buildToolActive: boolean` on `ShellCommandState`.
  - In `CommandShelf.svelte`, apply `class:is-active={command.activeDestination === destination.id || (destination.id === "build" && command.buildToolActive)}`, while keeping `aria-expanded={command.activeDestination === destination.id}` truthful to dock expansion.
- **Picked tile state (`src/components/hud/panels/BuildPanel.svelte`):**
  - Style `.build-item.active` with the mockup's accent border (`var(--accent)`) and soft ring (`0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent)`).
  - Render an inline active status pill (`data-testid="build-item-active-badge"`) on the active tile showing a decorative inline check SVG (`aria-hidden="true"`) + **`Painting`** (when `item.action.kind === "area"`) or **`Placing`** (all other Build items), styled with existing palette tokens via `color-mix` (`background: color-mix(in srgb, var(--accent) 14%, var(--surface-raised)); border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent); color: var(--accent-deep)` — matching `BuildPanel.svelte`'s existing `.build-item__shortfall` `color-mix` pattern, since `src/styles.css` defines `--accent` / `--accent-deep` rather than `--accent-soft`). Keep `#build-item-meta-${item.id}` intact so footprint/price/affordability remain readable and exposed via `aria-describedby`.

### 2. Build panel layout details (L6)

- **Rotate row only on Buildings; short placement tip on other groups (`src/components/hud/panels/BuildPanel.svelte`):**
  - Render `.rotate-control` **only** when `activeGroup.id === "buildings"`. (Keyboard `R` in `App.svelte:849` continues to rotate any armed `selectedBuilding`, including `Bus Terminal` from Transit.)
  - For Roads, Transit, and Zones, render a soft-accent tip box (`data-testid="build-group-tip"`, styled with existing `src/styles.css` tokens via `background: color-mix(in srgb, var(--accent) 12%, var(--surface-raised)); border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent); color: var(--accent-deep)`) in its place:
    - **Zones**: `Paint on the map. Pick another zone here or press 1–6. Esc stops painting.` (with `1–6` and `Esc` emphasized, matching `r4-build.png` — placed beneath the existing `activeGroup.hint` growth paragraph).
    - **Roads**: `Build on the map. Pick another road here or press 1–5. Esc stops placing.`
    - **Transit**: `Place on the map. Pick another item here or press 1–4. Esc stops placing.`
- **Single-line tile meta at 1440 and 1024 (`src/components/hud/panels/BuildPanel.svelte`):**
  - Wrap footprint, middot, and price in one `<span class="build-item__meta-line">` with `white-space: nowrap` so `·` can never strand at the end of a line; `.build-item__shortfall` remains on its own wrapped row below when unaffordable.
  - Drop the redundant `" each"` suffix in `costLabel` for fixed-cost items (`$4,000`, `$16,000`, `$25,000`; keep `$100/tile`, `$200/tile`, `$500/tile` for per-tile items and `Free` for free/Creative) and format footprints compactly (`2×2`, `3×2`, `1×1`, `Paint`) so the longest line (`1×1 · $500/tile`, `3×2 · $18,000`) fits comfortably inside a 3-column card even at 1024px wide (~79px inner text width). Keep `armedFactsSummary` in the footer readable (`3 × 2 · $16,000 · 6 jobs`).
- **Three-column Buildings grid (`src/domain/catalog/buildGroups.ts`, `src/components/hud/panels/BuildPanel.svelte`):**
  - Flatten the `buildings` group in `BUILD_GROUPS` into a single section (`id: "buildings", label: null`) preserving the exact existing 11-building order (`smallHouse`, `largeHouse`, `supermarket`, `cinema`, `factory`, `warehouse`, `officeTower`, `businessPark`, `clinic`, `school`, `parkPlaza`) so `1–9` shortcut assignments remain unchanged and all 11 tiles flow cleanly across three columns like Roads, Transit, and Zones.
  - Lower the `.build-items` container-query 2-column fallback in `BuildPanel.svelte:432` from `max-width: 320px` to `max-width: 260px` so all four Build groups stay three columns at both 1440×900 (~334px inner) and 1024×768 (~294px inner).

### 3. Escape order (L2) and `P` pause shortcut (L9)

- **Escape priority (`src/runtime/createGameRuntime.ts`, `src/runtime/runtimeSelectors.ts`):**
  - Export `selectInspector(state, ui)` (the existing `buildInspector` helper) from `src/runtime/runtimeSelectors.ts`.
  - Update `handleEscape()` to run in this exact order:
    1. `ui.drag !== null` → `api.cancelDrag()`
    2. `ui.routeDraft !== null` → `cancelRouteDraft()`
    3. `selectInspector(state, ui) !== null` → `clearSelection()` (closes the visible Inspect popover without closing the dock; checking `selectInspector` instead of raw `selectedId` ensures a previously clicked bare grass tile with no visible popover never swallows an Escape press meant for the dock)
    4. `!isSelectMode(ui)` → `invalidateRoadPreview(); return commit(state, nextToolUiState("inspect", ui));` (stops the active placement/paint tool while keeping the open dock and Build group intact)
    5. `ui.activeCommandDestination !== null` → close the dock (`activeCommandDestination: null, activeBuildGroup: null`)
    6. `clearSelection()` (clears any non-popover `selectedId` when idle with no dock, preserving existing bare-inspect idempotence)
  - `App.svelte:727-734` (`handleCancelOrEscape`) already restores focus to the shelf trigger (or Trips card) only when `activeCommandDestination` transitions from non-null to `null`, so focus restoration automatically runs on the Escape that closes the dock and not earlier.
- **`P` pause/resume shortcut (`src/ui/shortcuts.ts`, `src/runtime/createGameHost.ts`, `src/App.svelte`, `src/components/Topbar.svelte`):**
  - Add `export const PAUSE_KEY = "p";` and share the Space target and modifier predicates (`isMapPauseKeyTarget(target)` and `isPlainPauseKeyEvent(event)`) in `src/ui/shortcuts.ts` so `createGameHost.ts` (Space tap/pan) and `App.svelte` (`P`) enforce identical focus and modifier rules: map/body focus only (not focused shelf buttons, feedback panel scrollable regions, inputs, textareas, selects, links, or contenteditable), no `isComposing`, `altKey`, `ctrlKey`, `metaKey`, `shiftKey`, `defaultPrevented`, or `repeat`. Space's hold-to-pan gesture stays in `createGameHost.ts`.
  - In `App.svelte` `handleWindowKeydown`, inside the active-gameplay guard (`!showNewCity && snapshot?.persistence.activeCity != null`), handle `key === PAUSE_KEY` with `isMapPauseKeyTarget(event.target)` and `isPlainPauseKeyEvent(event)` by calling `event.preventDefault(); handleTogglePause();`.
  - Update `Topbar.svelte` Pause/Resume button `title` to `"Pause (Space / P)"` / `"Resume (Space / P)"` and `aria-keyshortcuts="Space P"`.

### 4. Hover placement reasons and wrong-zone toast (L1)

- **Read-only placement failure helper (`src/render/placementValidation.ts`):**
  - Define one small discriminated union:
    ```ts
    export type PlacementFailure =
      | { code: "insufficientBudget" }
      | { code: "outOfBounds" }
      | { code: "blockedTile" }
      | { code: "stopOnRoad" }
      | { code: "trackRequired" }
      | { code: "stationAlreadyExists" }
      | { code: "needsZone"; requiredArea: AreaKind }
      | { code: "needsAdjacentRoad" };
    ```
  - Upgrade the shared `hasAdjacentRoad(state, footprint)` helper to mirror Rust's `stop_access::usable_road` (`crates/caelum-core/src/stop_access.rs:20-28,47-58`) using the already-projected `roadConnections` and `oneWay` fields (`src/domain/types.ts:203-209`): an adjacent road tile is usable only when `tile.kind === "road"`, `tile.roadStructureId === undefined`, and at least one canonical heading `h` satisfies `laneAccepts(tile.oneWay, h)` (`tile.oneWay === undefined || tile.oneWay === h`) with a reciprocal `roadConnections` edge to an adjacent road tile. Both the hover chip and the WebGPU/Canvas2D footprint preview consume this fix, so an isolated lone road tile no longer renders a green preview that Rust rejects with `NoRoadAccess`.
  - Add pure functions returning `PlacementFailure | null` matching the exact per-tile / per-code priority of `caelum-core`'s real click paths (`buildings.rs`, `transit.rs`, `areas.rs`):
    - `buildingPlacementFailure(state, type, origin, rotation)` (geometry only, so `canPlaceBuilding` stays economy-independent and delegates to `buildingPlacementFailure(...) === null`):
      - **When `type === "metroStation"`** (mirrors the Transit station tool's real click path `add_metro_station_costed` in `crates/caelum-core/src/transit.rs:358-387,1639-1651`):
        1. `tile === null` → `outOfBounds`
        2. `!tile.hasTrack` → `trackRequired` (**wins even on a structure-owned or occupied tile**, matching Rust)
        3. Present station already at `origin` → `stationAlreadyExists`
        4. `tile.roadStructureId !== undefined` or `(tile.kind !== "empty" && tile.kind !== "road")` or `isBuildingOccupied(state, origin)` → `blockedTile`
      - **For all other buildings** (mirrors `crates/caelum-core/src/buildings.rs:55-58,83-200`):
        1. **Pass 1 — bounds & blockers per tile in row-major footprint order (`y` outer, `x` inner):** for each `point` in `footprint`, check `tile === null` → `outOfBounds`, then `tile.roadStructureId !== undefined || tile.kind !== "empty" || tile.hasTrack === true || isBuildingOccupied(state, point) || isTransitNodeAt(state, point)` → `blockedTile`. (Because bounds and blockers are evaluated per tile in row order rather than checking all tiles for bounds first, a building starting on a blocked last-column tile reports `blockedTile` on both hover and click.)
        2. **Pass 2 — matching zone:** if `definition.allowedArea !== undefined`, for each `point` in `footprint`, if `tile.area !== definition.allowedArea` → `{ code: "needsZone", requiredArea: definition.allowedArea }`.
        3. **Pass 3 — connected road access:** if `type === "busTerminal"` and `!hasAdjacentRoad(state, footprint)` → `needsAdjacentRoad`.
    - `busStopPlacementFailure(state, anchor)` (`canPlaceBusStop` delegates to `=== null`, mirroring `crates/caelum-core/src/transit.rs:304-325`):
      1. `tile === null` → `outOfBounds`
      2. `tile.kind === "road"` → `stopOnRoad`
      3. `tile.kind !== "empty" || tile.hasTrack === true || tile.roadStructureId !== undefined || isBuildingOccupied(state, anchor) || isTransitNodeAt(state, anchor)` → `blockedTile`
      4. `!hasAdjacentRoad(state, [anchor])` → `needsAdjacentRoad`
    - `areaPaintFailure(state, point)` (`isAreaPaintable` delegates to `=== null`):
      1. `tile === null` → `outOfBounds`
      2. Non-empty / `hasTrack` / `roadStructureId` / occupied → `blockedTile`
  - Add pure `placementFailureLabel(failure: PlacementFailure): string`:
    - `insufficientBudget` → `"Not enough money"`
    - `outOfBounds` → `"Outside the map"`
    - `blockedTile` → `"Tile is blocked"`
    - `stopOnRoad` → `"Place beside a road, not on it"`
    - `trackRequired` → `"Needs metro track"`
    - `stationAlreadyExists` → `"Station already here"`
    - `needsZone` → `` `Needs ${AREA_LABELS[failure.requiredArea]} zone` `` (e.g., `"Needs Industrial zone"`)
    - `needsAdjacentRoad` → `"Needs a connected road nearby"`
  - In `mapTextOverlay.ts`, check `!isBuildingAffordableForPresentation(state, type)` first (matching Rust's `place_building_costed` / `add_bus_stop_costed` / `add_metro_station_costed` budget-first order) so Standard-mode budget shortfalls surface `"Not enough money"` while Creative never does; otherwise use the geometry failure above.
- **Hover chip rendering (`src/render/mapTextOverlay.ts`, `src/components/MapTextOverlay.svelte`, `src/styles.css`):**
  - Extend the `cursorBadge` variant of `MapTextOverlayItem` with optional `reason?: string` and `tone?: "warning" | "danger"`.
  - When a local placement failure exists, lead with `⊘` (replacing `⦿`), set `reason: placementFailureLabel(failure)`, `tone: "danger"`, and set `a11yText` to plain spoken text without `⊘` (e.g., `"Factory, $16,000, Needs Industrial zone"`).
  - In `MapTextOverlay.svelte:160-169`, wire `item.kind === "cursorBadge" && item.tone === "danger" && "map-text-danger"` right beside `"map-text-warning"`, render `{item.text}{#if item.kind === "cursorBadge" && item.reason !== undefined} · <span class="map-text-reason">{item.reason}</span>{/if}`, and include the reason length in the badge width estimate for edge-flipping.
  - In `src/styles.css` (right beside `.map-text-warning` at `:563-566`), style `.map-text-danger` using existing tokens (`border-color: color-mix(in srgb, var(--danger) 55%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--danger) 35%, transparent)`) and `.map-text-reason` (`color: var(--danger-ink); font-weight: 600`) to match `r4-feedback.png` without introducing undefined CSS variables.
- **Rust wrong-zone rejection context (`crates/caelum-core/src/rejection.rs`, `crates/caelum-core/src/buildings.rs`, `src/domain/types.ts`, `src/runtime/rejectionMessages.ts`):**
  - Add three optional, `skip_serializing_if = "Option::is_none"` fields to Rust `RejectionContext` (and matching optional camelCase fields on TS `RejectionContext`):
    - `building_type: Option<String>` (`buildingType?: BuildingType`)
    - `required_area: Option<String>` (`requiredArea?: AreaKind`)
    - `found_area: Option<String>` (`foundArea?: AreaKind`)
  - No snapshot schema change (`GameplayRejection` is transient wire output, not persisted) and no host wrapper changes (both WASM and Tauri serialize `RejectionContext` via `serde`; `normalizeGameplayRejection` in `shared.ts` spreads `context`).
  - In `crates/caelum-core/src/buildings.rs:173-190`, when `definition.allowed_area` is `Some(allowed_area)`, find the first mismatched tile and record `found_area` as the first non-matching `Some(area)` across the mismatched tiles in `occupied_tiles` (`None` when every mismatched tile is unzoned), returning `RejectionCode::BuildingRequiresMatchingZone` with `point`, `footprint`, `building_type`, `required_area`, and `found_area`.
  - In `src/runtime/rejectionMessages.ts`, format `buildingRequiresMatchingZone`:
    - When `context.requiredArea !== undefined && context.foundArea !== undefined`:
      `` `${buildingArticle(context.buildingType)} needs ${AREA_LABELS[context.requiredArea]} land. Paint ${zoneArticle(context.requiredArea)} zone here first, or pick ${zoneSuggestion(context.foundArea)} for ${AREA_LABELS[context.foundArea]} land.` ``
      - Example (exact mockup match): `"A factory needs Industrial land. Paint an Industrial zone here first, or pick a home for Residential land."`
      - Zone suggestions: `residential` → `"a home"`, `commercial` → `"a shop or cinema"`, `industrial` → `"a factory or warehouse"`, `office` → `"an office"`, `civic` → `"a clinic or school"`, `park` → `"a park plaza"`.
    - When `context.foundArea === undefined` (unzoned land): keep `"Buildings need zoned land. Paint a matching zone here first."`

### 5. Player-facing labels (L7)

- **Shelf Active mode readout (`src/runtime/types.ts`, `src/runtime/runtimeSelectors.ts`, `src/components/hud/CommandShelf.svelte`):**
  - Add `activeModeEyebrow: string` and `buildToolActive: boolean` beside `activeModeLabel: string` on `ShellCommandState`, derived together by one pure `selectActiveMode(ui)` helper in `src/runtime/runtimeSelectors.ts` (replacing `formatActiveTool`'s ALL-CAPS output and keeping tool classification in one place):
    - Zone active (`selectedArea !== null`): eyebrow `"Painting"`, label `` `${AREA_LABELS[ui.selectedArea]} zone` `` (e.g., `Painting` / `Residential zone`).
    - Building active (`selectedBuilding !== null`): eyebrow `"Placing"`, label `` `${BUILDING_CATALOG[ui.selectedBuilding].label} · ${ui.buildingRotation}°` `` (e.g., `Placing` / `Factory · 0°`).
    - Road / Roundabout / Track / Bus Stop / Metro Station: eyebrow `"Placing"`, label `"Road"` / `"Roundabout"` / `"Track"` / `"Bus Stop"` / `"Metro Station"`.
    - Bus Line / Metro Line: eyebrow `"Active mode"`, label `"Bus line"` / `"Metro line"`.
    - Demolish / Select: eyebrow `"Active mode"`, label `"Demolish"` / `"Select"`.
  - `CommandShelf.svelte` renders `{command.activeModeEyebrow}` in `.command-shelf__eyebrow` and `{command.activeModeLabel}` in `.command-shelf__mode-value`.
- **Hover chip labels (`src/render/mapTextOverlay.ts`):**
  - Zone hover: `⦿ Residential zone · Free` (valid) / `⊘ Residential zone · Free · Tile is blocked` (invalid).
  - Building hover: omit redundant `0°` when unrotated (`⦿ Factory · $16,000` / `⊘ Factory · $16,000 · Needs Industrial zone`), and show `· ${rotation}°` when rotated (`⦿ Factory · 90° · $16,000`).

### 6. Visual fidelity against Linear mockups

Authoritative Linear attachments (`r4-build.png` / `uat4-fix-mockups.html?screen=build` and `r4-feedback.png` / `?screen=feedback`, 1440×900):

- `r4-build.png`: Build dock open on Zones, Residential tile highlighted with `var(--accent)` outline and `✓ Painting` green pill, growth hint paragraph followed by the soft-teal placement tip box (`Paint on the map. Pick another zone here or press 1–6. Esc stops painting.`), shelf `Build` lit, mode readout `PAINTING` / `Residential zone`, and map hover chip `⦿ Residential zone · Free`.
- `r4-feedback.png`: Red footprint on Residential land, danger-bordered hover chip `⊘ Factory · $16,000 · Needs Industrial zone` with danger-ink reason, error toast `A factory needs Industrial land. Paint an Industrial zone here first, or pick a home for Residential land.`, and mode readout `PLACING` / `Factory · 0°`.
- Reuse existing Sunny Diorama CSS tokens in `src/styles.css`; yellow callout notes and numbered badges in the mockups are documentation only and are never shipped.

## Key trade-offs (YAGNI / KISS)

- **No new Rust preview endpoint for buildings/stops/zones:** Hover validation stays a pure read-only TS mirror in `placementValidation.ts` (already shared with `overlayBatch.ts`), returning one typed failure instead of a boolean. `caelum-core` remains authoritative on click.
- **Extend `RejectionContext` rather than adding a new `RejectionCode`:** Keeping `BuildingRequiresMatchingZone` with optional `buildingType`/`requiredArea`/`foundArea` keeps the rejection enum and exhaustive switches small, avoids wire churn for every other code, and needs no snapshot schema change.
- **Flatten Buildings into one 3-column section rather than inventing a custom multi-column heading layout:** Keeps one `.build-items` grid across all four Build groups and preserves exact `1–9` hotkey numbering.

## Acceptance summary

Rust tests verify `BuildingRequiresMatchingZone` populates `building_type`, `required_area`, and `found_area` (for wrong-zone vs unzoned land). Unit/runtime/UI tests cover Build staying open across picks, `1–9` switching while active, shelf lighting, Rotate visibility, single-line meta, 3-column Buildings, the new Escape order, `P` pause/resume (including text-input guard), every `PlacementFailure` hover reason, wrong-zone vs unzoned toast copy, and player-facing labels. Real-browser Playwright E2E and a browser MCP pass verify all interactive flows and visual parity against `r4-build.png` and `r4-feedback.png` at 1440×900 plus layout checks at 1024×768, with CI green.
