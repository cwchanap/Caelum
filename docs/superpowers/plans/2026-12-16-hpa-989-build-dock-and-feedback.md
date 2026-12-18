# HPA-989 implementation plan — Keep Build open and say why a build fails

**Goal:** Resolve UAT round 4 findings M2, L6, L2, L9, L1, and L7 in a single PR.  
**Ticket:** [HPA-989](https://linear.app/cwchanap/issue/HPA-989/keep-build-open-and-say-why-a-build-fails) · **Design:** [spec](../specs/2026-12-16-hpa-989-build-dock-and-feedback-design.md) · **Base:** `e3c5e7f8`.  
Scope fits cleanly in one PR; keep all checkpoints on this branch. Follow `AGENTS.md`, Bun, existing WASM build hooks, and existing CI gates. No new art, dependencies, or snapshot schema version.

## Single-PR Implementation Plan

### CP1 — Wrong-zone rejection context in Rust & toast formatting (L1 backend + toast)

- [ ] Extend `RejectionContext` in `crates/caelum-core/src/rejection.rs` with three optional `#[serde(skip_serializing_if = "Option::is_none")]` fields: `building_type: Option<String>`, `required_area: Option<String>`, and `found_area: Option<String>`. Mirror them as optional camelCase fields (`buildingType?: BuildingType`, `requiredArea?: AreaKind`, `foundArea?: AreaKind`) on `RejectionContext` in `src/domain/types.ts`.
- [ ] Update `crates/caelum-core/src/buildings.rs` (`can_place_building` lines 173–190) so a `BuildingRequiresMatchingZone` rejection attaches `building_type`, `required_area`, and `found_area` (the first non-matching `Some(area)` among mismatched footprint tiles, or `None` when all mismatched tiles are unzoned).
- [ ] Add Rust tests in `crates/caelum-core/tests/areas_buildings.rs` verifying:
  - placing `factory` on `residential` land rejects with `BuildingRequiresMatchingZone` carrying `building_type: Some("factory")`, `required_area: Some("industrial")`, `found_area: Some("residential")`;
  - placing `factory` on unzoned land carries `building_type: Some("factory")`, `required_area: Some("industrial")`, `found_area: None`.
- [ ] Update `rejectionMessage` in `src/runtime/rejectionMessages.ts` (`case "buildingRequiresMatchingZone"`) to format wrong-zone rejections as `"A factory needs Industrial land. Paint an Industrial zone here first, or pick a home for Residential land."` (covering all buildings and all six zones with proper `a`/`an` articles and suggestions) while preserving `"Buildings need zoned land. Paint a matching zone here first."` when `foundArea` is absent.
- [ ] Add unit tests in `tests/runtime/rejectionMessages.test.ts` covering wrong-zone messages (including `factory` on `residential` and an `"An ..."` building like `officeTower`) and the unzoned fallback.
- [ ] Run `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, and `cargo fmt --all --check`. Rebuild WASM via existing Bun hooks (`bun run wasm:build`).

### CP2 — Build dock persistence, Escape order, `P` pause shortcut, and e2e helper fix (M2 runtime, L2, L9)

- [ ] Export `selectInspector(state, ui)` (the existing `buildInspector` helper) from `src/runtime/runtimeSelectors.ts`.
- [ ] In `src/runtime/createGameRuntime.ts`, extract one `keepBuildDock(current)` helper returning `{ activeCommandDestination, activeBuildGroup }` and spread it into `nextToolUiState`, `nextAreaUiState`, and `nextBuildingUiState` so picking any Build item (or switching to `inspect`/`remove` while Build is open) preserves `activeCommandDestination: "build"` and `activeBuildGroup`. Keep `activeCommandDestination` intact on `inspect` for all docks, keep `busRoute`/`metroLine` opening `"lines"`, and keep `setCommandDestination(null | other)` clearing `activeBuildGroup`.
- [ ] Reorder `handleEscape` in `src/runtime/createGameRuntime.ts` to:
  1. `ui.drag !== null` → `api.cancelDrag()`
  2. `ui.routeDraft !== null` → `cancelRouteDraft()`
  3. `selectInspector(state, ui) !== null` → `clearSelection()`
  4. `!isSelectMode(ui)` → `invalidateRoadPreview(); commit(state, nextToolUiState("inspect", ui))` (keeping Build + its open group open)
  5. `ui.activeCommandDestination !== null` → close dock (`activeCommandDestination: null, activeBuildGroup: null`)
  6. `clearSelection()` (idle fallback)
- [ ] Add `PAUSE_KEY = "p"` to `src/ui/shortcuts.ts` and handle it next to `B/R/T/D/V` in `src/App.svelte:843-868` (reusing the existing `!event.metaKey && !event.ctrlKey && !event.altKey && !targetIsInput` guard plus `!showNewCity && snapshot?.persistence.activeCity != null && !event.repeat`). Leave `src/runtime/createGameHost.ts` untouched. Update `Topbar.svelte`'s Pause button `title` (`Pause (Space / P)` / `Resume (Space / P)`) and `aria-keyshortcuts="Space P"`.
- [ ] Delete the obsolete `ROAD_PRESET_KEYS` table (`src/ui/shortcuts.ts:17-21`) and global road-preset fallback (`src/App.svelte:891-897`) along with their obsolete tests (`tests/ui/appShell.test.ts:2597-2608`, `tests/runtime/buildGroups.test.ts:221`; update `tests/ui/buildPanel.test.ts:433-446` to assert Roads `1`–`5` directly).
- [ ] Update `selectBuildLeaf` in `tests/e2e/helpers.ts:326-338` in this same checkpoint so all 17 e2e specs stay green: pick the item → assert `command-panel` (`data-command-panel="build"`) is **still open** (verifying M2 on every call) → click `Close Build` (`×`, never Escape) → `settleLayout(page)`.
- [ ] Update existing runtime/UI tests that assumed Build auto-closed or tested the old Escape order (`tests/runtime/gameRuntime.test.ts`, `tests/ui/appShell.test.ts`) and add dedicated tests for:
  - picking Residential keeps Build open on Zones and picking Commercial switches the tool in one action;
  - Escape with Lines open + stop Inspect popover visible closes popover first and Lines second;
  - Escape with Build > Zones open + Residential active stops painting first (keeping Build > Zones open) and closes Build second;
  - `P` toggles pause/resume during active gameplay and does not fire while typing in a text field;
  - `1–6` switches zones while Residential is actively painting and does nothing once Build is closed.
- [ ] Run `bun run test` and `bun run test:e2e` to confirm all 17 existing Playwright specs stay green before starting CP3.

### CP3 — `RejectionCode`-backed hover reasons, WASM parity test, and single active-item selector (L1 hover, L7)

- [ ] Refactor `src/render/placementValidation.ts` to reuse `GameplayRejection` / `RejectionCode` (no second error enum):
  - Upgrade `hasAdjacentRoad` to mirror Rust's `stop_access::usable_road` (`crates/caelum-core/src/stop_access.rs:20-28,47-58`) using projected `roadConnections` and `oneWay` so an isolated road tile fails with `noRoadAccess` on both the hover chip and footprint preview;
  - Add `buildingPlacementFailure`, `busStopPlacementFailure`, and `areaPaintFailure` returning `GameplayRejection | null`:
    - `buildingPlacementFailure` checks bounds + blockers per tile in row-major order (`y` outer, `x` inner) returning `outOfBounds` / `blockedFootprint`, then `buildingRequiresMatchingZone` (`context: { requiredArea }`), then `noRoadAccess` for `busTerminal` (`crates/caelum-core/src/buildings.rs:55-58,83-200`), and routes `type === "metroStation"` through `add_metro_station_costed`'s order (`outOfBounds → trackRequired → nodeAlreadyExists → blockedTile`, `crates/caelum-core/src/transit.rs:358-387,1639-1651`);
    - `busStopPlacementFailure` mirrors `add_bus_stop_costed` (`outOfBounds → stopMustBeBesideRoad → blockedTile → noRoadAccess`, `crates/caelum-core/src/transit.rs:304-325`);
    - Keep `canPlaceBuilding`, `canPlaceBusStop`, and `isAreaPaintable` as thin `=== null` wrappers so `overlayBatch.ts` consumes the connected-road and metro-station parity fixes automatically.
- [ ] Add `placementFailureReason(rejection: GameplayRejection): string` beside `rejectionMessage` in `src/runtime/rejectionMessages.ts` mapping `insufficientBudget`, `outOfBounds`, `blockedFootprint`/`blockedTile`, `stopMustBeBesideRoad`, `trackRequired`, `nodeAlreadyExists`, `buildingRequiresMatchingZone` (`Needs <Zone> zone`), and `noRoadAccess` (`Needs a connected road nearby`).
- [ ] Update `src/render/mapTextOverlay.ts` and `src/components/MapTextOverlay.svelte` (plus `.map-text-danger` / `.map-text-reason` right beside `.map-text-warning` in `src/styles.css:563-566` using existing `--danger` / `--danger-ink` + `color-mix` tokens):
  - Check `isBuildingAffordableForPresentation` first (Standard budget shortfall → `{ code: "insufficientBudget", context: {} }`), then geometry failure;
  - Render invalid local placement badges as `⊘ <label> · <price> · <reason>` with `.map-text-danger` border and `.map-text-reason` span (and plain spoken `a11yText` without `⊘`);
  - Update zone hover wording to `⦿ Residential zone · Free` (and `⊘ Residential zone · Free · Tile is blocked` when blocked);
  - Omit `0°` on unrotated building hover chips (`⦿ Factory · $16,000`) and format rotated chips as `⦿ Factory · 90° · $16,000`.
- [ ] Move `BuildPanel.svelte:146-175`'s `isItemActive` into pure `src/ui/activeBuildItem.ts` (`isBuildItemActive`, `activeBuildItem`). Replace `formatActiveTool` in `src/runtime/runtimeSelectors.ts` with `selectActiveMode(ui)` built on `activeBuildItem(ui)` returning `{ eyebrow, label, buildToolActive }`, and expose `activeModeEyebrow`, `activeModeLabel`, and `buildToolActive` on `ShellCommandState` (`src/runtime/types.ts`). Update `CommandShelf.svelte` to render `{command.activeModeEyebrow}` + `{command.activeModeLabel}` and keep `Build` lit when `command.activeDestination === "build" || command.buildToolActive` (keeping `aria-expanded` tied to `activeDestination === "build"`).
- [ ] Add **one real-WASM parity test** in `tests/runtime/placementParity.test.ts` (loading `createWasmBackend()`, matching `tests/runtime/wasmArtifact.smoke.test.ts`): build one fixture city via `dispatch` (residential zone, lone road tile, connected road, track, existing station, road-structure tile) and probe factory on residential, factory on unzoned land, factory starting on a blocked last-column tile, bus stop beside the lone road, bus stop on a road, station off track, station on an existing station, station on a structure tile without track, and one over-budget case — asserting `tsFailure?.code === (await backend.dispatch(intent)).rejection?.code` on every probe.
- [ ] Update `tests/render/placementValidation.test.ts` (update lone-road fixtures to connected roads via `tests/helpers/mapFixtures.ts:34-60` and add isolated-vs-connected road checks), add one-test-per-reason label coverage in `tests/runtime/rejectionMessages.test.ts` and `tests/render/mapTextOverlay.test.ts`, and update `tests/runtime/runtimeSelectors.test.ts` and `tests/ui/commandShelf.test.ts` verifying zero `"Area Residential"`, `"AREA RESIDENTIAL"`, `"FACTORY 0"`, or bare rotation numbers.

### CP4 — Build panel polish (M2 UI, L6)

- [ ] Flatten the `buildings` group in `src/domain/catalog/buildGroups.ts` via `areaSections.flatMap((section) => section.items)` (`id: "buildings", label: null`), preserving zone order and `1–9` shortcut bindings automatically.
- [ ] Update `src/components/hud/panels/BuildPanel.svelte`:
  - Reuse `isBuildItemActive` from `src/ui/activeBuildItem.ts`; style `.build-item.active` with `var(--accent)` border/ring and render the green `✓ Painting` (zones) / `✓ Placing` (all other Build items) badge pill (`data-testid="build-item-active-badge"`) with an `aria-hidden="true"` inline check SVG, styled with `color-mix(in srgb, var(--accent) ...)` and `var(--accent-deep)`;
  - Append the required zone (`${AREA_LABELS[armedDefinition.allowedArea]} zone`) to `armedFactsSummary` when `armedDefinition.allowedArea !== undefined` (e.g., `3 × 2 · $16,000 · 6 jobs · Industrial zone`);
  - Render `.rotate-control` when `activeGroup.id === "buildings"` or the open group's active item is a building (`activeItem?.action.kind === "building"`, currently Transit's `Bus Terminal`); otherwise render the soft-accent `.build-group-tip` (`data-testid="build-group-tip"`, styled via `color-mix` on `--accent` and `--accent-deep`) in its place on Roads, Transit, and Zones (beneath Zones' existing `build-hint`);
  - Wrap footprint + `·` + price in a single non-wrapping `.build-item__meta-line`, drop `" each"` from fixed-cost `costLabel`, and format footprints compactly (`2×2`, `3×2`, `1×1`, `Paint`) so tile meta stays on one line inside each card's content bounds at 1440 and 1024 wide;
  - Lower the `@container` 2-column fallback in `.build-items` from `320px` to `260px` so all four Build groups stay three columns at 1440 and 1024 wide.
- [ ] Update `tests/ui/buildPanel.test.ts`: remove the obsolete per-zone Buildings heading assertion, update Rotate/meta/armed-facts expectations, and add assertions for `Painting` vs `Placing` tile badge, Rotate appearing on Buildings and for Transit's armed Bus Terminal, group tips otherwise on Roads/Transit/Zones, and flat 11-item Buildings order with `1–9` hotkeys intact.

### CP5 — Playwright Done-when E2E, mockup screenshot parity, and CI verification

- [ ] Add focused real-WASM Playwright E2E coverage (in `tests/e2e/commandShelf.spec.ts` or `tests/e2e/smoke.spec.ts`) covering all Done-when items:
  - Build staying open on Zones across Residential → Commercial one-click switch and `2` hotkey switch while painting, with `Painting` badge, lit Build shelf button, and `Painting` / `Residential zone` mode label;
  - Rotate visible on Buildings and for Transit's armed Bus Terminal, 3-column Buildings grid geometry (`3` distinct x-columns in the first row), and card-bounded single-line tile meta on **Transit** (longest per-tile price `$500/tile`) and **Buildings** (longest fixed price `$25,000`/`$18,000`) at both `1440×900` and `1024×768`: assert `metaLine.getClientRects().length === 1` AND `metaBox.left >= cardContentLeft - 1` and `metaBox.right <= cardContentRight + 1` (computed from the parent `.build-item` bounding rect minus computed padding/border, borrowing the containment check from `tests/e2e/helpers.ts:49-70`);
  - Escape order with Lines open + stop Inspect popover visible (1st Esc closes popover, 2nd Esc closes Lines);
  - `P` toggles pause/resume and clock advances/stops;
  - Hovering Factory over Residential land shows `⊘ Factory · $16,000 · Needs Industrial zone` before clicking, and clicking shows the toast `"A factory needs Industrial land. Paint an Industrial zone here first, or pick a home for Residential land."`, with no player-facing element containing `"Area Residential"`, `"AREA RESIDENTIAL"`, `"FACTORY 0"`, or a bare rotation number.
- [ ] Run full local CI gate suite (`bun run check`, `bun run lint`, `bun run format:check`, `bun run test`, `bun run build`, `bun run test:e2e`, `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all --check`).

## Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| **Hover/click drift** between read-only TS validation and `caelum-core` | Reuse `RejectionCode` directly and run a real-WASM parity test (`tests/runtime/placementParity.test.ts`) comparing TS codes against `backend.dispatch` on one shared fixture city. Keep the design compatible with routing building/stop/station probes through `previewRoadMutation` later if needed. |
| **E2E helper breakage** (`selectBuildLeaf` has 136 call sites across 17 specs asserting Build closes) | Update `selectBuildLeaf` in CP2 (pick → assert open → click `×` → `settleLayout`) and run `bun run test:e2e` at the end of CP2 so regressions in CP3–CP4 are never masked. |

## E2E Acceptance Criteria (MCP)

All acceptance criteria are executed automatically via Playwright, Rust/Vitest, and browser MCP tools (single platform: browser/WASM, because `RejectionContext` serialization is shared across both thin hosts and no Tauri-specific native changes are introduced). Zero human QA or manual review items.

1. **Automated backend, parity, and Playwright E2E suites (Rust + real WASM):**
   - `cargo test --workspace` passes including `areas_buildings` tests asserting `BuildingRequiresMatchingZone` carries `building_type`, `required_area`, and `found_area` (wrong zone vs unzoned).
   - `bun run test` passes including `tests/runtime/placementParity.test.ts` (TS hover `RejectionCode` equals real-WASM `backend.dispatch` `RejectionCode` across all placement probes) and per-reason label/runtime/UI tests.
   - `bun run test:e2e` passes against real WASM covering all Done-when flows (one-click & hotkey zone switching with Build open, Escape priority with Lines + stop popover, `P` pause/resume, Factory-on-Residential hover chip + toast, zero technical labels, Rotate scoped to Buildings and Transit's armed Bus Terminal, 3-column Buildings, and card-bounded single-line tile meta in Transit and Buildings at `1440×900` and `1024×768`).
2. **Visual parity check against Linear mockups (browser MCP screenshots):**
   - Start `bun run dev` and use browser MCP to capture screenshots and visually compare against the Linear mockups (no redundant replay of flows already automated in Playwright):
     - **Build-open Zones state at `1440×900`** vs Linear `r4-build.png` (`uat4-fix-mockups.html?screen=build`): green-bordered Residential tile with `✓ Painting` pill, growth hint + soft-teal placement tip replacing Rotate, lit `Build` shelf button, `PAINTING` / `Residential zone` mode label, and `⦿ Residential zone · Free` hover chip.
     - **Factory-on-Residential feedback state at `1440×900`** vs Linear `r4-feedback.png` (`uat4-fix-mockups.html?screen=feedback`): danger-bordered hover chip `⊘ Factory · $16,000 · Needs Industrial zone` with danger-ink reason, error toast naming Industrial land, and `PLACING` / `Factory · 0°` mode label.
     - **Build → Buildings state at `1440×900` and `1024×768`**: three clean columns, single-line tile meta within card bounds, required zone in the armed footer, and Rotate row present.
   - Resolve any visual discrepancy before marking the PR ready; attach screenshot comparison evidence to the PR.
