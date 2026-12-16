# HPA-989 implementation plan — Keep Build open and say why a build fails

**Goal:** Resolve UAT round 4 findings M2, L6, L2, L9, L1, and L7 in a single PR.  
**Ticket:** [HPA-989](https://linear.app/cwchanap/issue/HPA-989/keep-build-open-and-say-why-a-build-fails) · **Design:** [spec](../specs/2026-12-16-hpa-989-build-dock-and-feedback-design.md) · **Base:** `e3c5e7f8`.  
Scope fits cleanly in one PR; keep all checkpoints on this branch. Follow `AGENTS.md`, Bun, existing WASM build hooks, and existing CI gates. No new art, dependencies, or snapshot schema version.

## Single-PR Implementation Plan

### CP1 — Wrong-zone rejection context in Rust & toast formatting (L1 backend + toast)

- [ ] Extend `RejectionContext` in `crates/caelum-core/src/rejection.rs` with three optional `#[serde(skip_serializing_if = "Option::is_none")]` fields: `building_type: Option<String>`, `required_area: Option<String>`, and `found_area: Option<String>`. Mirror them as optional camelCase fields (`buildingType?: BuildingType`, `requiredArea?: AreaKind`, `foundArea?: AreaKind`) on `RejectionContext` in `src/domain/types.ts`.
- [ ] Update `crates/caelum-core/src/buildings.rs` (`can_place_building` lines 173–190) so a `BuildingRequiresMatchingZone` rejection attaches `building_type`, `required_area`, and `found_area` (the first non-matching `Some(area)` among mismatched footprint tiles, or `None` when all mismatched tiles are unzoned).
- [ ] Add Rust tests in `crates/caelum-core/tests/areas_buildings.rs` (and wire round-trip coverage in `model_wire_format.rs` if needed) verifying:
  - placing `factory` on `residential` land rejects with `BuildingRequiresMatchingZone` carrying `building_type: Some("factory")`, `required_area: Some("industrial")`, `found_area: Some("residential")`;
  - placing `factory` on unzoned land carries `building_type: Some("factory")`, `required_area: Some("industrial")`, `found_area: None`.
- [ ] Update `rejectionMessage` in `src/runtime/rejectionMessages.ts` (`case "buildingRequiresMatchingZone"`) to format wrong-zone rejections as `"A factory needs Industrial land. Paint an Industrial zone here first, or pick a home for Residential land."` (covering all buildings and all six zones with proper `a`/`an` articles and suggestions) while preserving `"Buildings need zoned land. Paint a matching zone here first."` when `foundArea` is absent.
- [ ] Add unit tests in `tests/runtime/rejectionMessages.test.ts` covering wrong-zone messages (including `factory` on `residential` and an `"An ..."` building like `officeTower`) and the unzoned fallback.
- [ ] Run `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, and `cargo fmt --all --check`. Rebuild WASM via existing Bun hooks (`bun run wasm:build`).

### CP2 — Build dock persistence, Escape order, and `P` pause shortcut (M2 runtime, L2, L9)

- [ ] Add `isBuildToolActive(ui: UiState): boolean` in `src/ui/uiState.ts`.
- [ ] Export `selectInspector(state, ui)` (the existing `buildInspector` helper) from `src/runtime/runtimeSelectors.ts`.
- [ ] Update `nextToolUiState`, `nextAreaUiState`, and `nextBuildingUiState` in `src/runtime/createGameRuntime.ts` so picking any Build item (or switching to `inspect` / `remove` while Build is open) preserves `activeCommandDestination: "build"` and `activeBuildGroup` instead of closing Build. Ensure `busRoute`/`metroLine` still open `"lines"` and `setCommandDestination(null | other)` still clears `activeBuildGroup`.
- [ ] Reorder `handleEscape` in `src/runtime/createGameRuntime.ts` to:
  1. `ui.drag !== null` → `api.cancelDrag()`
  2. `ui.routeDraft !== null` → `cancelRouteDraft()`
  3. `selectInspector(state, ui) !== null` → `clearSelection()`
  4. `!isSelectMode(ui)` → `invalidateRoadPreview(); commit(state, nextToolUiState("inspect", ui))` (keeping Build + its open group open)
  5. `ui.activeCommandDestination !== null` → close dock (`activeCommandDestination: null, activeBuildGroup: null`)
  6. `clearSelection()` (idle fallback)
- [ ] Add `PAUSE_KEY = "p"` to `src/ui/shortcuts.ts`, handle `P` in `App.svelte` `handleWindowKeydown` under active gameplay (ignoring modifiers, repeats, text inputs, and `<select>`), and update `Topbar.svelte`'s Pause button `title` (`Pause (Space / P)` / `Resume (Space / P)`) and `aria-keyshortcuts="Space P"`.
- [ ] Update existing runtime/UI tests that assumed Build auto-closed or tested the old Escape order (`tests/runtime/gameRuntime.test.ts`, `tests/ui/appShell.test.ts`) and add dedicated tests for:
  - picking Residential keeps Build open on Zones and picking Commercial switches the tool in one action;
  - Escape with Lines open + stop Inspect popover visible closes popover first and Lines second;
  - Escape with Build > Zones open + Residential active stops painting first (keeping Build > Zones open) and closes Build second;
  - `P` toggles pause/resume during active gameplay and is ignored while typing in an input or on New City / Library screens;
  - `1–6` switches zones while Residential is actively painting and does nothing once Build is closed.

### CP3 — Read-only hover placement reasons and player-facing labels (L1 hover, L7)

- [ ] Refactor `src/render/placementValidation.ts` to add `PlacementFailure`, `buildingPlacementFailure`, `busStopPlacementFailure`, `areaPaintFailure`, and `placementFailureLabel` in Rust-mirrored fixed rule order; keep `canPlaceBuilding`, `canPlaceBusStop`, and `isAreaPaintable` as thin `=== null` wrappers so `overlayBatch.ts` stays unchanged.
- [ ] Update `src/render/mapTextOverlay.ts` and `src/components/MapTextOverlay.svelte` (plus `.map-text-danger` / `.map-text-reason` in `src/styles.css`):
  - Check `isBuildingAffordableForPresentation` first (Standard budget shortfall → `"Not enough money"`), then geometry failure;
  - Render invalid local placement badges as `⊘ <label> · <price> · <reason>` with danger border and danger-ink reason span (and plain spoken `a11yText` without `⊘`);
  - Update zone hover wording to `⦿ Residential zone · Free` (and `⊘ Residential zone · Free · Tile is blocked` when blocked);
  - Omit `0°` on unrotated building hover chips (`⦿ Factory · $16,000`) and format rotated chips as `⦿ Factory · 90° · $16,000`.
- [ ] Replace `formatActiveTool` in `src/runtime/runtimeSelectors.ts` with `selectActiveMode(ui)` returning `{ eyebrow, label }` and expose `activeModeEyebrow`, `activeModeLabel`, and `buildToolActive` on `ShellCommandState` (`src/runtime/types.ts`). Update `CommandShelf.svelte` to render `{command.activeModeEyebrow}` + `{command.activeModeLabel}` and keep `Build` lit when `command.activeDestination === "build" || command.buildToolActive` (keeping `aria-expanded` tied to `activeDestination === "build"`).
- [ ] Add unit tests in `tests/render/placementValidation.test.ts` (one test per `PlacementFailure` reason: `insufficientBudget` via overlay, `outOfBounds`, `blockedTile`, `stopOnRoad`, `trackRequired`, `needsZone`, `needsAdjacentRoad`), `tests/render/mapTextOverlay.test.ts`, `tests/runtime/runtimeSelectors.test.ts`, and `tests/ui/commandShelf.test.ts` verifying zero `"Area Residential"`, `"AREA RESIDENTIAL"`, `"FACTORY 0"`, or bare rotation numbers.

### CP4 — Build panel polish (M2 UI, L6)

- [ ] Flatten the `buildings` group in `src/domain/catalog/buildGroups.ts` into one section (`id: "buildings", label: null`) keeping the exact 11-building order and `1–9` shortcut bindings.
- [ ] Update `src/components/hud/panels/BuildPanel.svelte`:
  - Style `.build-item.active` with the mockup's `var(--accent)` border/ring and render the green `✓ Painting` (zones) / `✓ Placing` (all other Build items) badge pill (`data-testid="build-item-active-badge"`) with an `aria-hidden="true"` inline check SVG;
  - Render `.rotate-control` only when `activeGroup.id === "buildings"`; render the soft-accent `.build-group-tip` (`data-testid="build-group-tip"`) in its place on Roads, Transit, and Zones (beneath Zones' existing `build-hint`);
  - Wrap footprint + `·` + price in a single non-wrapping `.build-item__meta-line`, drop `" each"` from fixed-cost `costLabel`, and format footprints compactly (`2×2`, `3×2`, `1×1`, `Paint`) so tile meta stays on one line at 1440 and 1024 wide;
  - Lower the `@container` 2-column fallback in `.build-items` from `320px` to `260px` so all four Build groups stay three columns at 1440 and 1024 wide.
- [ ] Update `tests/ui/buildPanel.test.ts`: remove the obsolete per-zone Buildings heading assertion, update Rotate/meta expectations, and add assertions for `Painting` vs `Placing` tile badge, Rotate appearing only on Buildings, group tips on Roads/Transit/Zones, and flat 11-item Buildings order with `1–9` hotkeys intact.

### CP5 — Playwright E2E, MCP acceptance, and CI verification

- [ ] Update `selectBuildLeaf` in `tests/e2e/helpers.ts` to expect Build to stay open on its group (and avoid redundant Back/group clicks when already on that group); update any existing Playwright spec that relied on Build closing after `selectBuildLeaf` (e.g., closing Build explicitly only where an undocked canvas is required).
- [ ] Add focused real-WASM Playwright E2E coverage (in `tests/e2e/commandShelf.spec.ts` or `tests/e2e/smoke.spec.ts`) covering:
  - Build staying open on Zones across Residential → Commercial one-click switch and `2` hotkey switch while painting, with `Painting` badge, lit Build shelf button, and `Painting` / `Residential zone` mode label;
  - Rotate visible only on Buildings, 3-column Buildings grid geometry (`>= 3` distinct x-columns), and single-line tile meta (`getClientRects().length === 1` / height check) at both `1440×900` and `1024×768`;
  - Escape order with Lines open + stop Inspect popover visible (1st Esc closes popover, 2nd Esc closes Lines);
  - `P` toggles pause/resume and clock advances/stops;
  - Hovering Factory over Residential land shows `⊘ Factory · $16,000 · Needs Industrial zone` before clicking, and clicking shows the toast `"A factory needs Industrial land. Paint an Industrial zone here first, or pick a home for Residential land."`.
- [ ] Run full local CI gate suite (`bun run check`, `bun run lint`, `bun run format:check`, `bun run test`, `bun run build`, `bun run test:e2e`, `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all --check`).

## E2E Acceptance Criteria (MCP)

All acceptance criteria are executed automatically via Playwright and browser MCP tools (single platform: browser/WASM, because `RejectionContext` serialization is shared across both thin hosts and no Tauri-specific native changes are introduced). Zero human QA or manual review items.

1. **Automated backend & full-stack E2E tests (Rust + Playwright real WASM):**
   - `cargo test --workspace` passes including `areas_buildings` tests asserting `BuildingRequiresMatchingZone` carries `building_type`, `required_area`, and `found_area` (wrong zone vs unzoned).
   - `bun run test` (runtime, render, UI) and `bun run test:e2e` (Playwright against real WASM) pass with zero failures, exercising:
     - one-click zone switching (Residential → Commercial → Industrial → Office) with Build staying open;
     - hotkey `2` switching from Residential to Commercial while Zones is open and painting;
     - Escape priority (Lines + stop Inspect popover → 1st Esc closes popover, 2nd Esc closes Lines; Build > Zones + Residential → 1st Esc stops painting, 2nd Esc closes Build);
     - `P` pause/resume and text-input suppression;
     - hover chip showing `"Needs Industrial zone"` (and other placement reasons) before click and click toast naming `"Industrial land"` vs unzoned `"Buildings need zoned land"`.
2. **Browser MCP interactive & geometry verification (1440×900 and 1024×768):**
   - Start `bun run dev` and drive the running browser app via browser MCP:
     - At `1440×900`: open Build → Zones → click Residential, verify Build stays open with `✓ Painting`, press `2` to switch to Commercial, paint Residential & Commercial, verify shelf `Build` stays lit and mode readout reads `Painting` / `Residential zone` (then `Commercial zone`).
     - Open Build → Buildings at both `1440×900` and `1024×768`: evaluate bounding boxes via MCP to confirm Buildings renders in 3 columns (`3` distinct left-x columns in the first row), Rotate appears only on Buildings (absent on Roads, Transit, Zones), and every `.build-item__meta-line` stays on a single line (`height <= 18px`, `scrollWidth <= clientWidth`).
     - With a stop placed and Lines open, click the stop to show its Inspect popover; send `Escape` once and assert the popover closes while Lines stays open; send `Escape` a second time and assert Lines closes.
     - Press `P` and verify simulation unpauses (clock advances); press `P` again and verify it pauses.
     - Select Factory, hover over painted Residential land, assert hover chip displays `⊘ Factory · $16,000 · Needs Industrial zone` before clicking; click and assert the toast reads `"A factory needs Industrial land. Paint an Industrial zone here first, or pick a home for Residential land."` and mode readout reads `Placing` / `Factory · 0°`.
     - Verify via DOM text check that no player-facing element contains `"Area Residential"`, `"AREA RESIDENTIAL"`, `"FACTORY 0"`, or a bare rotation number without `°`.
3. **Visual parity check against Linear mockups (browser MCP screenshots at 1440×900):**
   - Capture browser MCP screenshots of:
     - **Build-open Zones state** and visually compare against Linear attachment `r4-build.png` (`uat4-fix-mockups.html?screen=build`): green-bordered Residential tile with `✓ Painting` pill, growth hint + soft-teal placement tip replacing Rotate, lit `Build` shelf button, `PAINTING` / `Residential zone` mode label, and `⦿ Residential zone · Free` hover chip.
     - **Factory-on-Residential feedback state** and visually compare against Linear attachment `r4-feedback.png` (`uat4-fix-mockups.html?screen=feedback`): danger-bordered hover chip `⊘ Factory · $16,000 · Needs Industrial zone` with danger-ink reason, error toast naming Industrial land, and `PLACING` / `Factory · 0°` mode label.
     - **Build → Buildings state** at `1440×900` and `1024×768` confirming three clean columns, single-line tile meta, and Rotate row present.
   - Resolve any visual discrepancy before marking the PR ready; attach screenshot comparison evidence to the PR.
