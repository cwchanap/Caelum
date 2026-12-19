# HPA-884 implementation plan — HPA-991 follow-up: vehicle renderer and test polish bundle

**Goal:** close the open HPA-991 review items (1 and 3–10; item 2 is already on `main`) in a single PR.
**Ticket:** [HPA-884](https://linear.app/cwchanap/issue/HPA-884/hpa-991-follow-up-vehicle-renderer-and-test-polish-bundle) · **Design:** [spec](../specs/2026-12-19-hpa-884-vehicle-renderer-test-polish-design.md) · **Base:** `c9bdcac7` · Revised after design review [round 1](https://github.com/cwchanap/Caelum/pull/100#pullrequestreview-6424006257) and [round 2](https://github.com/cwchanap/Caelum/pull/100#pullrequestreview-6424089492)
One PR, with every checkpoint on this branch. Use Bun, the existing WASM hooks and the CI gates. No Rust, wire, snapshot schema, art or dependency changes.

## Single-PR implementation plan

### CP1 — Canvas2D vehicle loop in one pass (item 1, spec D1)

- [ ] **Before editing**, record the baseline for acceptance check 2: run the raster harness with the exact fixture **F** request on `c9bdcac7`, and save the pixel SHA-256 and the warm `bench2d` stats.
- [ ] `src/render/canvas2d/renderer.ts`:
  - Change the signature to `paintVehicle(vctx, v, tx, ty, angle)`, and trim `VehiclePaint` to `ex, ey, hx, hy, r, g, b, band, hasBand`. Add one renderer-scope scratch of that shape. Delete the `{ ...v, angle: 0 }` copy, because the sprite path now passes `0`.
  - Make the loop single-pass. Read `alpha` and skip `alpha <= 0`, fill the scratch, then paint opaque vehicles immediately. On the translucent path, after the degenerate guard, compute `cx`, `cy`, `cos` and `sin` as locals for the composite. Delete `paints[]` and the second loop.
  - Hoist a miss-only `rasterizeVehicleSprite(v): { canvas, draws }` next to `vehicleSpriteCache`. The loop keeps the LRU lookup, refresh, insert and evict. `let vehicleDraws = 0` stays frame-local in `render()`, and a miss adds `draws` to it.
  - Keep `rgbString`, the per-vehicle gradient, the sprite LRU, the skip rules and the reset order unchanged. No colour cache.
- [ ] Verify: `bunx vitest run tests/render/canvas2dRenderer.test.ts` and `bunx playwright test tests/e2e/vehicleAlignment.spec.ts tests/e2e/canvasFallback.spec.ts` pass with no expectation changes.

### CP2 — One `fleetNoun` helper (item 3, spec D2)

- [ ] `src/format.ts`: add `fleetNoun(mode: TransitMode, count: number): "train" | "trains" | "bus" | "buses"`.
- [ ] `src/runtime/runtimeSelectors.ts` `selectShortfallView`: `vehicleNoun: fleetNoun(mode, vehicleCount)`.
- [ ] `LinesPanel.svelte`: delete the local `fleetNoun`, and replace `vehicleNoun(mode)` with `fleetNoun(mode, 1)`. `RouteEditor.svelte`: delete the local `fleetNoun`. Both import from `../../../format`.
- [ ] Verify: `bun run check`; `bunx vitest run tests/runtime/runtimeSelectors.test.ts tests/ui/linesPanel.test.ts tests/ui/routeEditor.test.ts` pass unchanged.

### CP3 — Neutral coverage ids and the Inspector oracle (items 7 and 5, spec D6 and D4)

- [ ] `InspectPanel.svelte`: rename `zone-quiet` to `coverage-quiet` and `zone-guidance` to `coverage-guidance`. Update `tests/ui/inspectPanel.test.ts` and `tests/e2e/mapInspection.spec.ts` (lines 635 and 841).
- [ ] `mapInspection.spec.ts` "keeps Inspector placement writes bounded…":
  - Before the swap, store the card node on `window` and record its `offsetHeight`.
  - After the settle poll, assert the same node is still mounted and `isConnected`.
  - Assert mutations `toBeGreaterThan(0)` and still `toBeLessThanOrEqual(8)`.
  - Assert `offsetHeight` grew.
  - Assert the card's right edge is within 1 px of `game-stage` right − `INSPECTOR_POPOVER_EDGE` (`import { INSPECTOR_POPOVER_EDGE } from "../../src/render/inspectorPlacement"`).
  - If the clamp fails, adjust the fixture lot or viewport until it clamps. Do not loosen the assertion.
- [ ] Verify: `bunx vitest run tests/ui/inspectPanel.test.ts`; `bunx playwright test tests/e2e/mapInspection.spec.ts`.

### CP4 — Test and guard polish (items 4, 6, 8 and 9, spec D3, D5, D7 and D8)

- [ ] `tests/e2e/textRanges.ts`:
  - Add one self-contained, **unexported** `measureTextRanges` with two overloads: element + boundary selector, or boundary + selectors. The per-element measurement becomes an inner function.
  - `measureTextLine` and `measureTextLineGroup` become typed `const` aliases. Keep the error messages. Delete the duplicated body.
  - Callers do not change.
- [ ] `src/components/MapTextOverlay.svelte`: move `CHAR_PX`, `PAD_PX` and `EDGE_PX` into a `<script module lang="ts">` block and export them. Nothing else changes.
- [ ] `tests/ui/mapTextOverlay.test.ts`: add one case under `pinOverlayBox()`.
  - Use `withTracks` on the hovered tile, so the metro badge carries no "Needs metro track" reason; without track, that reason makes the main line longer than the note and the test passes vacuously.
  - Hover a Standard metro-station badge on a column derived from the imported constants where the main line fits centred but the note does not (column 3: `spaceCenter` 240 px, main 203.5 px, note 256 px).
  - Assert no `.map-text-reason` and no danger class, the note text, and `map-text-side-left`.
- [ ] `src/domain/catalog/buildGroups.ts` `itemDescription`: resolve `const text` across the three paths, then run one DEV-only check, `/\{[a-zA-Z]\w*\}/`, which throws `itemDescription: unfilled placeholder in <id>`, before a single `return text`. `tests/runtime/buildGroups.test.ts`: add one case where Standard `metroStation` with a price and `vehicle === null` throws.
- [ ] `tests/ui/routeEditor.test.ts` shortfall fixtures (spec D8):
  - three-train case: `estimatedDailyOperatingCost: 7_500`, `runningCostLabel: "$0/day"`, `targetHeadwaySeconds: 100`;
  - one-train case: `2_500`, `"$0/day"`, `100`;
  - `RouteEditorFooter` override (648–657): add `runningCostLabel: "$0/day"` and `targetHeadwaySeconds: 100`.

  `FLEET_QUOTE` is untouched.
- [ ] Verify: `bunx vitest run tests/ui/mapTextOverlay.test.ts tests/runtime/buildGroups.test.ts tests/ui/routeEditor.test.ts`; `bunx playwright test tests/e2e/routes.spec.ts tests/e2e/commandShelf.spec.ts`.

### CP5 — No-fleet pill token and the full gate (item 10, spec D9)

- [ ] `src/styles.css` `.route-status--pill.route-status--noFleet`: `color: var(--warning-ink)`; `background: color-mix(in srgb, var(--warning-ink) 14%, transparent)`.
- [ ] `tests/ui/visualFoundation.test.ts`: next to the other `--warning-ink` assertions, pin that block's ink and 14 % tint, and assert `wcagContrast(ink, blendOver(ink, 0.14, token("--surface-raised"))) >= 4.5`, the pill's actual card background (4.84; it was 4.63 with `#8a5e0a`).
- [ ] Run the full local gate: `bun run check`, `bun run lint`, `bun run format:check`, `bun run test`, `bun run build`, `bun run test:e2e`. No Rust changed, so CI's Rust jobs are the Rust gate.

## Risks

| Risk | Mitigation |
| --- | --- |
| The single-pass rewrite changes pixels or stats. | The existing op-order unit tests, the frame-local draw counter, and the before/after pixel hash in acceptance check 2. |
| The D4 clamp assertion shows the fixture does not clamp. | Intended. Fix the fixture (CP3). |
| The overloaded `textRanges` aliases break page serialization. | The aliases point at one function object. `routes.spec.ts` and `commandShelf.spec.ts` fail loudly if they break. |

## E2E acceptance criteria (MCP)

All checks run automatically through Vitest, Playwright and the Playwright browser MCP. **Single platform:** browser/WASM, because nothing here is Tauri-specific. No human review items.

1. **Automated suites:** `bun run test` and `bun run test:e2e` pass, including:
   - `vehicleAlignment.spec.ts` (Canvas2D raster cases), `canvasFallback.spec.ts`, and the strengthened `mapInspection.spec.ts` oracle;
   - the `routes.spec.ts` / `commandShelf.spec.ts` text-range checks;
   - the new badge, placeholder and no-fleet pill contrast unit tests.

   `bun run check`, `bun run lint`, `bun run format:check` and `bun run build` pass, and every CI job on the PR is green.
2. **Canvas2D pixel parity (Playwright MCP, `browser_run_code_unsafe`):**
   - **Fixture F.** Use this exact request on both revisions. The harness reads every field with no defaults (`tests/e2e/vehicleAlignment.ts:119–134,1443–1463`), so skipped rows still carry `cx`, `cy` and `rgb`.

     ```json
     {
       "width": 128,
       "height": 96,
       "vehicles": [
         { "cx": 24, "cy": 24, "ex": 2, "ey": 2, "angle": 0, "hx": 9, "hy": 5, "rgb": [0.1, 0.5, 0.8], "alpha": 1 },
         { "cx": 64, "cy": 24, "ex": 1.5, "ey": 1.5, "angle": 0.7, "hx": 9, "hy": 5, "rgb": [0.85, 0.3, 0.2], "alpha": 1 },
         { "cx": 104, "cy": 24, "ex": 2.5, "ey": 1.2, "angle": 1.5707963267948966, "hx": 9, "hy": 5, "rgb": [0.1, 0.5, 0.8], "alpha": 1 },
         { "cx": 30, "cy": 30, "ex": 2, "ey": 2, "angle": 1.1, "hx": 9, "hy": 5, "rgb": [0.2, 0.7, 0.3], "alpha": 0.5 },
         { "cx": 80, "cy": 68, "ex": 2, "ey": 2, "angle": 1.1, "hx": 9, "hy": 5, "rgb": [0.2, 0.7, 0.3], "alpha": 0.5 },
         { "cx": 104, "cy": 68, "ex": 2, "ey": 2, "angle": 1.1, "hx": 9, "hy": 5, "rgb": [0.2, 0.7, 0.3], "alpha": 0 },
         { "cx": 40, "cy": 72, "ex": 0, "ey": 2, "angle": 1.1, "hx": 9, "hy": 5, "rgb": [0.2, 0.7, 0.3], "alpha": 0.5 }
       ]
     }
     ```

     The rows are:
     - (a), (b) and (c): opaque. (c) reuses (a)'s colour at π/2 with an anisotropic scale.
     - (d): translucent, overlapping (a).
     - (e): a sprite hit with (d)'s key.
     - (f): `alpha 0`, skipped.
     - (g): `ex 0`, a degenerate skip.
   - **Run.** With `bun run dev` serving the **base** commit, `page.addInitScript` hides `navigator.gpu`. Open `http://127.0.0.1:5281/tests/e2e/vehicleAlignment.html` and wait for `window.__caelumVehicleAlignment`. Then:
     - Call `raster2d(F)`. Assert that vehicle pixels exist: some pixel differs from pixel (0, 0) by more than 12 in a channel, as in `vehiclePixelPositions` (`tests/e2e/vehicleAlignment.spec.ts:271–285`). Record the hex SHA-256 of `crypto.subtle.digest("SHA-256", Uint8Array.from(result.pixels))`; `pixels` is a plain array, so it must be converted.
     - Call `bench2d({ ...F, frames: 5 })`, which reports the last frame after 20 warm-ups. Expect `vehicleInstances` 7 and warm `vehicleDraws` 8: six opaque fills and two cached blits. The cold-miss count stays covered by `tests/render/canvas2dRenderer.test.ts:1208–1215`.
   - Repeat on the branch head. **Pass:** the hash and both `bench2d` stats are identical to base.
3. **No-fleet pill screenshot check (Playwright MCP):**
   - On `bun run dev` (branch head), reproduce the setup of `routes.spec.ts` "warns before save when the fleet is unaffordable and recovers without fleet": a Standard city, a road, bus stops, `__caelumRuntime.debugSetBudget` below the fleet quote, then Save. This leaves a saved line in the no-fleet state.
   - Take an element screenshot of the line card on base and on the branch. The only visible difference allowed is the slightly darker pill ink and tint. Attach both screenshots to the PR. (`visualFoundation.test.ts` pins the token and its AA contrast on `--surface-raised`.)
4. **Inspector card screenshot (Playwright MCP):** at 920 × 800 with the Lines dock open, inspect the uncovered house from the CP3 fixture. Assert that `[data-testid="coverage-quiet"]` is visible and the card's right edge is inside the stage. Attach the element screenshot to the PR. No visual change from base is expected (only the test ids changed).
