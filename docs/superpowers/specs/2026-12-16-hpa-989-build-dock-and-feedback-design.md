# HPA-989 design — Keep Build open and say why a build fails

- [Linear HPA-989 (Medium)](https://linear.app/cwchanap/issue/HPA-989/keep-build-open-and-say-why-a-build-fails)
- Baseline: `main` `e3c5e7f85d6effc0ef8bdbf0c8e67491f958c639` (post HPA-987, UAT round 4 findings from `f3ad051`).
- Companion: [implementation plan](../plans/2026-12-16-hpa-989-build-dock-and-feedback.md).
- One PR covering M2, L6, L2, L9, L1, and L7. This document proposes work; it is not implementation or acceptance evidence.

## Goal and scope

Make repeated building fast and placement feedback plain and truthful:

- Picking any Build item keeps the Build dock open on its current group, marks the picked tile (`Painting` or `Placing`), keeps `Build` lit on the shelf, and keeps `1–9` working for the open group while placing/painting.
- Polish the Build panel: show the Rotate control on Buildings and for an armed building item in the open group (Transit's Bus Terminal), with a short placement tip otherwise on Roads, Transit, and Zones, keep tile size and price on one line inside each card at both 1440 and 1024 wide, and lay Buildings out in three columns like the other groups while keeping each building's required zone visible in the armed footer.
- Fix Escape priority so the topmost transient layer closes first: active drag → route draft → Inspect popover → active placement/paint tool → open dock.
- Bind `P` as a plain pause/resume letter shortcut alongside `Space`.
- Show the first failing placement rule directly in the hover chip before clicking (read-only, reusing `RejectionCode`, no new backend call), and carry the required/actual zone on Rust's `BuildingRequiresMatchingZone` rejection so the click toast names what the building needs and distinguishes wrong-zone land from unzoned land.
- Replace internal/technical wording (`Area Residential`, `AREA RESIDENTIAL`, `Factory 0°`, `FACTORY 0`) with player-facing copy matching the supplied mockups.

### Non-goals (explicitly out of scope)

- No new Build items, prices, or category groups; no new placement rules or changes to which zones accept which buildings.
- No new backend/IPC preview call for building/zone/stop hover reasons (`caelum-core` stays authoritative on click; TS read-only validation drives display).
- No global `1–9` build hotkeys when the Build dock is closed.
- No snapshot schema bump, migration shims, legacy message fallbacks, or deferred security hardening (normal Svelte text escaping applies; no `{@html}`).

## Verified baseline and root causes

| Finding | Current code on `main` | Consequence |
| --- | --- | --- |
| M2 — Dock closes on pick | `nextToolUiState`, `nextAreaUiState`, and `nextBuildingUiState` in `src/runtime/createGameRuntime.ts:179-276` reset `activeBuildGroup: null` and `activeCommandDestination: null`. `CommandShelf.svelte:69` lights Build only when `activeDestination === "build"`. `App.svelte:891-897` keeps a global `ROAD_PRESET_KEYS` fallback when `activeTool === "road"`. | Every zone/road/building switch costs 3 clicks (Build → group → item), `1–9` stop working immediately after a pick, closing Build dims the shelf button while still placing, and closing Build with Road armed leaves `1/2/3` mutating presets. |
| L6 — Build panel details | `BuildPanel.svelte:394-414` renders `.rotate-control` unconditionally for every group. `BuildPanel.svelte:343-355` puts bare `·` inside a wrapping flex `.build-item__meta` with `"$X each"` so `"2 × 2 ·"` wraps before the price. `buildGroups.ts:90-96` splits 11 buildings into six 1–2 item per-zone sections inside 3-col grids, leaving column 3 empty; `BuildPanel.svelte:432` drops all grids to 2 cols at `<= 320px` (hit at 1024px viewport where dock inner width is ~302px). | Dead Rotate row on Roads/Transit/Zones, awkward wrapped meta lines, and an empty right third of the Buildings dock. |
| L2 — Escape order | `handleEscape` in `src/runtime/createGameRuntime.ts:1679-1695` runs `drag → routeDraft → dock → tool → clearSelection`. | Pressing Escape with Lines open and an Inspect popover visible closes Lines first and leaves the popover stranded. |
| L9 — `P` does nothing | `Space` pause lives in `src/runtime/createGameHost.ts:1129-1183` (coupled to Space+drag pan); `App.svelte:843-868` handles single-key shortcuts (`B`, `R`, `T`, `D`, `V`) but has no `P` handler. | Pressing `P` does nothing; Topbar pause button advertises only `Space`. |
| L1 — Missing hover reason & wrong-zone toast | `src/render/placementValidation.ts` returns booleans only and `hasAdjacentRoad` ignores `roadConnections`/`oneWay`; `src/render/mapTextOverlay.ts:82-100` appends bare `⊘` without a reason. `crates/caelum-core/src/buildings.rs:182-188` returns `BuildingRequiresMatchingZone` with only `point`/`footprint`, so `rejectionMessages.ts:95-96` always says `"Buildings need zoned land. Paint a matching zone here first."` | Hovering gives no explanation before click (and shows green beside isolated lone roads); clicking Factory on Residential land falsely implies the land is unzoned. |
| L7 — Technical labels | `src/runtime/runtimeSelectors.ts:165-187` (`formatActiveTool`) emits `"AREA RESIDENTIAL"`, `"FACTORY 0"`, `"SELECT"`. `src/render/mapTextOverlay.ts:191,265` emits `"⦿ Factory 0° · $16,000"` and `"⦿ Area Residential"`. `CommandShelf.svelte:184` hardcodes `"Active mode"`. | Internal tool names and bare rotation numbers leak into player-facing HUD and map text. |

## Architecture and design spec

### 1. Build stays open on its group + single active-item source (M2)

- **Runtime UI transitions (`src/runtime/createGameRuntime.ts`):**
  - Extract one small helper `keepBuildDock(current)` returning `{ activeCommandDestination, activeBuildGroup }`: when `current.activeCommandDestination === "build"`, preserve `{ activeCommandDestination: "build", activeBuildGroup: current.activeBuildGroup }`; otherwise return `{ activeCommandDestination: null, activeBuildGroup: null }`.
  - Spread `keepBuildDock(current)` into `nextAreaUiState`, `nextBuildingUiState`, and `nextToolUiState` (for `activeTool === "inspect"`, preserve `current.activeCommandDestination` for any open dock and keep `activeBuildGroup` when `current.activeCommandDestination === "build"`; `busRoute`/`metroLine` still switch to `"lines"` in `setTool`).
  - Result: Build closes **only** on its `×` button (`setCommandDestination(null)`), Escape (once no higher layer is open), toggling Build on the shelf / `B` key, or opening another dock (`setCommandDestination("lines" | "data" | "city")`).
- **Keyboard focus & `1–9` hotkeys (`src/App.svelte`, `src/ui/shortcuts.ts`):**
  - `handleSelectBuildItem` continues to call `focusCanvasAfterCommit()` so map controls (`Space`, `P`, arrow pan, `R`, `Esc`) work immediately without an extra click.
  - Because `activeCommandDestination === "build"` and `activeBuildGroup !== null` remain intact, the existing window keydown branch in `App.svelte:874-889` automatically lets `1–9` switch items in the open group while painting/placing, and does nothing when the Build dock is closed.
  - Delete the obsolete global road-preset fallback (`App.svelte:891-897`) and `ROAD_PRESET_KEYS` (`src/ui/shortcuts.ts:17-21`) along with their obsolete tests (`tests/ui/appShell.test.ts:2597-2608`, `tests/runtime/buildGroups.test.ts:221`): with Build staying open on Roads, `1/2/3` already pick `twoWay`, `oneWay`, and `dualBidirectional` via the open group, and deleting the fallback guarantees number keys do nothing once Build is closed.
  - Because `activeBuildGroup` does not change when picking within the same group, `BuildPanel.svelte`'s focus `$effect` (lines 107–117) does not pull focus back to the Back button.
- **One catalog-backed active-item helper (`src/ui/activeBuildItem.ts`, `src/runtime/runtimeSelectors.ts`, `src/components/hud/CommandShelf.svelte`, `src/components/hud/panels/BuildPanel.svelte`):**
  - Move `BuildPanel.svelte:146-175`'s `isItemActive` into a pure module `src/ui/activeBuildItem.ts` (outside `domain/catalog` so dependencies keep pointing inward) exporting `isBuildItemActive(action, ui)` and `activeBuildItem(ui)` (searching `BUILD_GROUPS`).
  - Derive every Build-active signal from that single helper — no second hand-written tool list:
    - `selectActiveMode(ui)` in `src/runtime/runtimeSelectors.ts`: `buildToolActive = item !== null`; `activeModeEyebrow = item === null ? "Active mode" : item.action.kind === "area" ? "Painting" : "Placing"`; `activeModeLabel` uses player wording (see §5).
    - `CommandShelf.svelte`: apply `class:is-active={command.activeDestination === destination.id || (destination.id === "build" && command.buildToolActive)}`, while keeping `aria-expanded={command.activeDestination === destination.id}` truthful to dock expansion.
    - `BuildPanel.svelte`: reuse `isBuildItemActive` for `.build-item.active` styling and the `✓ Painting` / `✓ Placing` badge.
- **Picked tile state (`src/components/hud/panels/BuildPanel.svelte`):**
  - Style `.build-item.active` with the mockup's accent border (`var(--accent)`) and soft ring (`0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent)`).
  - Render an inline active status pill (`data-testid="build-item-active-badge"`) on the active tile showing a decorative inline check SVG (`aria-hidden="true"`) + **`Painting`** (when `item.action.kind === "area"`) or **`Placing`** (all other Build items), styled with existing palette tokens via `color-mix` (`background: color-mix(in srgb, var(--accent) 14%, var(--surface-raised)); border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent); color: var(--accent-deep)` — matching `BuildPanel.svelte`'s existing `.build-item__shortfall` pattern; `src/styles.css` defines `--accent` / `--accent-deep`, not `--accent-soft`). Keep `#build-item-meta-${item.id}` intact so footprint/price/affordability remain readable and exposed via `aria-describedby`.

### 2. Build panel layout details (L6)

- **Rotate row on Buildings or an armed building item; short placement tip otherwise (`src/components/hud/panels/BuildPanel.svelte`):**
  - Render `.rotate-control` when `activeGroup.id === "buildings"` or the open group's active item is a building (`activeItem?.action.kind === "building"`, currently Transit's `Bus Terminal`). (Keyboard `R` in `App.svelte:849` rotates the same armed `selectedBuilding`.)
  - When Rotate is absent on Roads, Transit, and Zones, render a soft-accent tip box (`data-testid="build-group-tip"`, styled via `background: color-mix(in srgb, var(--accent) 12%, var(--surface-raised)); border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent); color: var(--accent-deep)`) in its place:
    - **Zones**: `Paint on the map. Pick another zone here or press 1–6. Esc stops painting.` (with `1–6` and `Esc` emphasized, matching `r4-build.png` — placed beneath the existing `activeGroup.hint` growth paragraph).
    - **Roads**: `Build on the map. Pick another road here or press 1–5. Esc stops placing.`
    - **Transit**: `Place on the map. Pick another item here or press 1–4. Esc stops placing.`
- **Single-line tile meta at 1440 and 1024 (`src/components/hud/panels/BuildPanel.svelte`):**
  - Wrap footprint, middot, and price in one `<span class="build-item__meta-line">` with `white-space: nowrap` so `·` can never strand at the end of a line; `.build-item__shortfall` remains on its own wrapped row below when unaffordable.
  - Drop the redundant `" each"` suffix in `costLabel` for fixed-cost items (`$4,000`, `$16,000`, `$25,000`; keep `$100/tile`, `$200/tile`, `$500/tile` for per-tile items and `Free` for free/Creative) and format footprints compactly (`2×2`, `3×2`, `1×1`, `Paint`) so the longest line (`1×1 · $500/tile` in Transit, `3×2 · $18,000` in Buildings) stays inside its card's content bounds at 1024px wide (~79px inner text width).
- **Three-column Buildings grid with zone cue preserved (`src/domain/catalog/buildGroups.ts`, `src/components/hud/panels/BuildPanel.svelte`):**
  - Build the single flat Buildings section directly from `areaSections.flatMap((section) => section.items)` (not a hand-written list of 11 IDs), preserving zone order and `1–9` shortcut bindings while flowing all buildings cleanly across three columns.
  - Include the building's required zone in `armedFactsSummary` (`BuildPanel.svelte:139-143`) whenever `armedDefinition.allowedArea !== undefined`: e.g. `3 × 2 · $16,000 · 6 jobs · Industrial zone` (one array element from `AREA_LABELS[armedDefinition.allowedArea]`), so removing per-zone headings never hides which zone a building needs before hovering.
  - Lower the `.build-items` container-query 2-column fallback in `BuildPanel.svelte:432` from `max-width: 320px` to `max-width: 260px` so all four Build groups stay three columns at both 1440×900 (~334px inner) and 1024×768 (~294px inner).

### 3. Escape order (L2) and `P` pause shortcut (L9)

- **Escape priority (`src/runtime/createGameRuntime.ts`, `src/runtime/runtimeSelectors.ts`):**
  - Export `selectInspector(state, ui)` (the existing `buildInspector` helper) from `src/runtime/runtimeSelectors.ts`. (`buildInspector` already returns `null` outside select mode, so step 3 can never swallow step 4.)
  - Update `handleEscape()` to run in this exact order:
    1. `ui.drag !== null` → `api.cancelDrag()`
    2. `ui.routeDraft !== null` → `cancelRouteDraft()`
    3. `selectInspector(state, ui) !== null` → `clearSelection()` (closes the visible Inspect popover without closing the dock; checking `selectInspector` instead of raw `selectedId` ensures a bare grass tile click with no popover never swallows an Escape press meant for the dock)
    4. `!isSelectMode(ui)` → `invalidateRoadPreview(); return commit(state, nextToolUiState("inspect", ui));` (stops the active placement/paint tool while keeping the open dock and Build group intact)
    5. `ui.activeCommandDestination !== null` → close the dock (`activeCommandDestination: null, activeBuildGroup: null`)
    6. `clearSelection()` (clears any non-popover `selectedId` when idle with no dock, preserving existing bare-inspect idempotence)
  - `App.svelte:727-734` (`handleCancelOrEscape`) already restores focus to the shelf trigger (or Trips card) only when `activeCommandDestination` transitions from non-null to `null`.
- **`P` pause/resume shortcut (`src/ui/shortcuts.ts`, `src/App.svelte`, `src/components/Topbar.svelte`):**
  - Add `export const PAUSE_KEY = "p";` in `src/ui/shortcuts.ts`.
  - Handle `P` in `App.svelte` `handleWindowKeydown` alongside the other letter shortcuts (`B/R/T/D/V`, `App.svelte:843-868`), reusing the existing `!event.metaKey && !event.ctrlKey && !event.altKey && !targetIsInput` guard plus `!showNewCity && snapshot?.persistence.activeCity != null && !event.repeat`: call `event.preventDefault(); handleTogglePause();`.
  - Leave `src/runtime/createGameHost.ts` untouched: Space's map-only target rule exists only because Space activates focused buttons and scrolls scroll regions, whereas `P` does neither and should still pause after clicking a Topbar or dock button.
  - Update `Topbar.svelte` Pause/Resume button `title` to `"Pause (Space / P)"` / `"Resume (Space / P)"` and `aria-keyshortcuts="Space P"`.

### 4. Hover placement reasons and wrong-zone toast (L1)

- **Read-only placement failure helper reusing `RejectionCode` (`src/render/placementValidation.ts`):**
  - Do not introduce a second error vocabulary; return `GameplayRejection | null` (using Rust's existing `RejectionCode` values and optional `context.requiredArea`) from pure functions matching `caelum-core`'s real click paths (`buildings.rs`, `transit.rs`, `areas.rs`):
    - Upgrade the shared `hasAdjacentRoad(state, footprint)` helper to mirror Rust's `stop_access::usable_road` (`crates/caelum-core/src/stop_access.rs:20-28,47-58`) using the already-projected `roadConnections` and `oneWay` fields (`src/domain/types.ts:203-209`): an adjacent road tile is usable only when `tile.kind === "road"`, `tile.roadStructureId === undefined`, and at least one canonical heading `h` satisfies `laneAccepts(tile.oneWay, h)` (`tile.oneWay === undefined || tile.oneWay === h`) with a reciprocal `roadConnections` edge to an adjacent road tile. Both the hover chip and the WebGPU/Canvas2D footprint preview consume this fix via the boolean wrappers.
    - `buildingPlacementFailure(state, type, origin, rotation)` (geometry only, so `canPlaceBuilding` stays economy-independent and delegates to `=== null`):
      - **When `type === "metroStation"`** (mirrors `add_metro_station_costed` in `crates/caelum-core/src/transit.rs:358-387,1639-1651`):
        1. `tile === null` → `outOfBounds`
        2. `!tile.hasTrack` → `trackRequired` (**wins even on a structure-owned or occupied tile**, matching Rust)
        3. Present station already at `origin` → `nodeAlreadyExists`
        4. `tile.roadStructureId !== undefined` or `(tile.kind !== "empty" && tile.kind !== "road")` or `isBuildingOccupied(state, origin)` → `blockedTile`
      - **For all other buildings** (mirrors `crates/caelum-core/src/buildings.rs:55-58,83-200`):
        1. **Pass 1 — bounds & blockers per tile in row-major footprint order (`y` outer, `x` inner):** for each `point` in `footprint`, check `tile === null` → `outOfBounds`, then `tile.roadStructureId !== undefined || tile.kind !== "empty" || tile.hasTrack === true || isBuildingOccupied(state, point) || isTransitNodeAt(state, point)` → `blockedFootprint`.
        2. **Pass 2 — matching zone:** if `definition.allowedArea !== undefined`, for each `point` in `footprint`, if `tile.area !== definition.allowedArea` → `buildingRequiresMatchingZone` with `context: { requiredArea: definition.allowedArea }`.
        3. **Pass 3 — connected road access:** if `type === "busTerminal"` and `!hasAdjacentRoad(state, footprint)` → `noRoadAccess`.
    - `busStopPlacementFailure(state, anchor)` (`canPlaceBusStop` delegates to `=== null`, mirroring `crates/caelum-core/src/transit.rs:304-325`):
      1. `tile === null` → `outOfBounds`
      2. `tile.kind === "road"` → `stopMustBeBesideRoad`
      3. `tile.kind !== "empty" || tile.hasTrack === true || tile.roadStructureId !== undefined || isBuildingOccupied(state, anchor) || isTransitNodeAt(state, anchor)` → `blockedTile`
      4. `!hasAdjacentRoad(state, [anchor])` → `noRoadAccess`
    - `areaPaintFailure(state, point)` (`isAreaPaintable` delegates to `=== null`):
      1. `tile === null` → `outOfBounds`
      2. Non-empty / `hasTrack` / `roadStructureId` / occupied → `blockedTile`
  - In `mapTextOverlay.ts`, check `!isBuildingAffordableForPresentation(state, type)` first (matching Rust's `_costed` budget-first order) to emit `{ code: "insufficientBudget", context: {} }` in Standard mode; otherwise use the geometry failure above.
- **Short hover reason table (`src/runtime/rejectionMessages.ts`):**
  - Add one pure `placementFailureReason(rejection: GameplayRejection): string` beside `rejectionMessage`, keyed by `RejectionCode`:
    - `insufficientBudget` → `"Not enough money"`
    - `outOfBounds` → `"Outside the map"`
    - `blockedFootprint` | `blockedTile` → `"Tile is blocked"`
    - `stopMustBeBesideRoad` → `"Place beside a road, not on it"`
    - `trackRequired` → `"Needs metro track"`
    - `nodeAlreadyExists` → `"Station already here"`
    - `buildingRequiresMatchingZone` → `context.requiredArea !== undefined ? \`Needs ${AREA_LABELS[context.requiredArea]} zone\` : "Needs matching zone"` (e.g., `"Needs Industrial zone"`)
    - `noRoadAccess` → `"Needs a connected road nearby"`
- **Hover chip rendering (`src/render/mapTextOverlay.ts`, `src/components/MapTextOverlay.svelte`, `src/styles.css`):**
  - Extend the `cursorBadge` variant of `MapTextOverlayItem` with optional `reason?: string` and `tone?: "warning" | "danger"`.
  - When a local placement failure exists, lead with `⊘` (replacing `⦿`), set `reason: placementFailureReason(failure)`, `tone: "danger"`, and set `a11yText` to plain spoken text without `⊘` (e.g., `"Factory, $16,000, Needs Industrial zone"`).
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
  - Replace `formatActiveTool` with `selectActiveMode(ui)` built on `activeBuildItem(ui)` returning `{ eyebrow, label, buildToolActive }`, exposed on `ShellCommandState`:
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

## Key trade-offs and risks (YAGNI / KISS)

| Risk / Trade-off | Mitigation |
| --- | --- |
| **Hover/click drift** between read-only TS `placementValidation.ts` and Rust `caelum-core` | Reuse `RejectionCode` directly (no second error vocabulary) and add one real-WASM parity test in `tests/runtime/` asserting `tsFailure?.code === (await backend.dispatch(intent)).rejection?.code` across all probe cases. Keep nothing blocking the small deferred fallback (routing building/stop/station probes through `roadMutationForUi` / `preview_network_candidate` if parity ever becomes painful). |
| **17 Playwright specs call `selectBuildLeaf`** (136 call sites asserting `command-panel` closes) | Update `selectBuildLeaf` in CP2 (pick → assert Build stays open → click `×` → `settleLayout`, never Escape) and run `bun run test:e2e` immediately at the end of CP2 so e2e never stays red across later checkpoints. |
| **Extending `RejectionContext` vs adding a new `RejectionCode`** | Optional `skip_serializing_if` fields on `RejectionContext` keep the enum and exhaustive switches small with zero snapshot schema change. |
| **Flattening Buildings removes per-zone section headers** | Build the flat list via `areaSections.flatMap((section) => section.items)` and append the required zone to `armedFactsSummary` (`3 × 2 · $16,000 · 6 jobs · Industrial zone`). |

## Acceptance summary

Rust tests verify `BuildingRequiresMatchingZone` populates `building_type`, `required_area`, and `found_area` (wrong-zone vs unzoned). A real-WASM parity test locks `placementValidation.ts` `RejectionCode`s to `caelum-core` across all hover/click cases, alongside per-reason label tests and runtime/UI tests for Build staying open, Escape order, `P` pause/resume, and player-facing labels. Real-browser Playwright E2E verifies all interactive Done-when items and card-bounded single-line tile meta at 1440×900 and 1024×768; a focused browser-MCP screenshot pass confirms visual parity with `r4-build.png` and `r4-feedback.png`, with CI green.
