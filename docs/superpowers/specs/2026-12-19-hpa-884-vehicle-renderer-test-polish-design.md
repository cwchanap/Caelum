# HPA-884 design — HPA-991 follow-up: vehicle renderer and test polish bundle

- [Linear HPA-884 (Low)](https://linear.app/cwchanap/issue/HPA-884/hpa-991-follow-up-vehicle-renderer-and-test-polish-bundle): ten non-blocking items from the HPA-991 final reviews (PR #99).
- Baseline: `main` `c9bdcac7` (after HPA-991).
- Companion: [implementation plan](../plans/2026-12-19-hpa-884-vehicle-renderer-test-polish.md).
- Revised after [design review](https://github.com/cwchanap/Caelum/pull/100#pullrequestreview-6424006257):
  - D1 keeps a frame-local draw counter, uses a trimmed scratch and passes `angle` explicitly. The line-colour cache is dropped.
  - D5 exports the badge width constants and places track on the tested tile.
  - D7 checks once, at a single exit, against a general placeholder pattern.
  - D8 also fixes the footer fixture.
  - D9 is pinned in `visualFoundation.test.ts`.
- Revised after [design review round 2](https://github.com/cwchanap/Caelum/pull/100#pullrequestreview-6424089492):
  - The plan's raster fixture F is complete and hashable.
  - D8 fixtures use Rust's real train quotes and default target.
  - D9 pins contrast on the pill's actual background.
- One PR for design and implementation. No Rust, wire, snapshot schema, art or dependency changes. The only change a player can see is the no-fleet pill ink moving from `#8a5e0a` to the `--warning-ink` token (`#855b09`).

## Goal and scope

Close the ten review items. Item 2 is already on `main`. The other nine are cleanup in one renderer loop, four source helpers or constants, one CSS rule and six test files:

1. The Canvas2D vehicle loop draws in one pass. It reuses one trimmed scratch, needs no per-frame closure, and computes trig only on the translucent path.
2. ~~Rotated cull margin~~: already fixed by `914ee597` (`Math.hypot(halfLength, halfWidth)` at `vehicleInstances.ts:259`, pinned by the 45 px case in `tests/render/webgpuVehicleInstances.test.ts`). No work.
3. One count-aware `fleetNoun` helper replaces three copies.
4. `measureTextLine` and `measureTextLineGroup` share one page-side implementation.
5. The Inspector placement-boundedness test proves that the card stays mounted, grows and clamps on the right.
6. One badge test covers a note line that is longer than the main line.
7. The shared coverage snippet uses neutral `coverage-*` test ids.
8. `itemDescription` throws in dev/test when any placeholder survives substitution.
9. Every route-editor shortfall fixture uses the `$0/day` label that the selector actually produces.
10. The no-fleet pill uses `var(--warning-ink)`, and a test pins that.

### Non-goals

- **The line-colour string cache from the ticket's wording.** It was dropped in design review. Nothing measured it, and it is dwarfed by the `CanvasGradient` (four colour stops) that every opaque banded vehicle already allocates. If a profile ever flags it, the cache belongs inside `rgbString`.
- Caching `CanvasGradient` objects, `Path2D` reuse, or any other Canvas2D speed-up. The ticket reports that opaque cost is unchanged, so this is cleanup and does not need a benchmark target.
- Changes to the translucent sprite LRU, its key string or its composite maths.
- Any fleet wording change, or new copy.
- New e2e suites, or changes to Inspector placement logic (`inspectorPlacement.ts`).
- Production behaviour for an unfilled placeholder. It keeps today's literal passthrough; only dev/test throws.
- Item 2, hardening, and compatibility shims for the renamed test ids.

## Verified baseline (`c9bdcac7`)

| # | Code on `main` | Status |
| --- | --- | --- |
| 1 | `canvas2d/renderer.ts:385–523`: pass 1 pushes a 15-field `VehiclePaint` per vehicle into `paints[]`, with `cos`/`sin` computed for every vehicle. Pass 2 paints. `spriteFor` is a closure rebuilt every frame and copies `{ ...v, angle: 0 }` on a miss. `paintVehicle` reads only `ex, ey, angle, hx, hy, r, g, b, band, hasBand`. | Open |
| 2 | `vehicleInstances.ts:259` `Math.max(tileSize, Math.hypot(halfLength, halfWidth))` | **Done** (`914ee597`) |
| 3 | Same mode/count ternary in `runtimeSelectors.ts:143–150` (`selectShortfallView`), `LinesPanel.svelte:203–206` and `RouteEditor.svelte:49–52`. `LinesPanel.svelte:136` also has a singular-only `vehicleNoun(mode)`. | Open |
| 4 | `tests/e2e/textRanges.ts`: `measureTextLineGroup` (167–279) repeats `measureTextLine` (36–152) line for line, except for how it resolves the boundary. | Open |
| 5 | `tests/e2e/mapInspection.spec.ts:727–862` attaches a `MutationObserver` to the card and asserts `≤ 8` writes. If the card remounts, the observer watches a detached node, counts 0, and the test passes falsely. | Open |
| 6 | `MapTextOverlay.svelte:149–151` estimates width as `max(main + reason, note)`. `CHAR_PX`, `PAD_PX` and `EDGE_PX` (lines 63–65) are unexported instance-script constants. No test makes the note the longer line. | Open |
| 7 | `InspectPanel.svelte:108–122`: the `uncoveredCoverageHint` snippet (used by both building and zone cards) emits `zone-quiet` / `zone-guidance`. Consumers are `tests/ui/inspectPanel.test.ts` and `tests/e2e/mapInspection.spec.ts`. | Open |
| 8 | `buildGroups.ts:250–264` has three return paths. With `price` set and `vehicle === null`, `{vehiclePrice}` / `{vehicleDailyCost}` render literally. Both current callers (`BuildPanel.svelte:435,446`) pass vehicle quotes. | Open |
| 9 | `selectInitialFleetView` (`runtimeSelectors.ts:181–195`) keeps the Rust estimate but yields the label `"$0/day"` whenever `shortfall !== null`. Yet `tests/ui/routeEditor.test.ts:440–485` quote 3 trains and 1 train at bus prices (1,200 and 400 per day, labelled `$1,200/day` / `$400/day`) with a 600 s target. Rust quotes 2,500 per train per day (`operating_cost.rs::METRO_DAILY_OPERATING_COST`) and a 100 s default target (`service_control.rs::DEFAULT_TARGET_HEADWAY_SECONDS`). The footer override at 648–657 spreads `FLEET_QUOTE` (`$800/day`, 600 s) together with a shortfall. | Open |
| 10 | `styles.css:2185–2188` hardcodes `#8a5e0a`, while `--warning-ink` is `#855b09` (`styles.css:41`). `tests/ui/visualFoundation.test.ts:151–190` pins every other `--warning-ink` use, but not this pill. | Open |

## Design

### D1. Canvas2D vehicle loop in one pass (item 1)

All changes are in `src/render/canvas2d/renderer.ts`. Behaviour and `RenderStats` stay the same: instance order, fill/blit sequence and counts, and the alpha/degenerate skips are unchanged.

- **Explicit angle.** The signature becomes `paintVehicle(vctx, v, tx, ty, angle)`. The direct path passes the instance angle and sprite rasterization passes `0`, so the `{ ...v, angle: 0 }` copy goes away.
- **Trimmed scratch.** One renderer-scope scratch holds only what `paintVehicle` reads: `ex, ey, hx, hy, r, g, b, band, hasBand`. `VehiclePaint` shrinks to that shape.
- **One pass.** The instance loop:
  1. reads `alpha` and skips `alpha <= 0`;
  2. fills the scratch;
  3. paints opaque vehicles immediately;
  4. on the translucent path, applies the existing degenerate-geometry guard, then computes `cx`, `cy`, `cos` and `sin` as loop locals for the composite.

  `paints[]`, the second loop, and the per-vehicle trig on the opaque path go away.
- **Frame-local counter.** `let vehicleDraws = 0` stays inside `render()`, like `solidBatches`, `spriteDraws` and the other per-frame stats, so it holds no state in the closure. Hoist a miss-only `rasterizeVehicleSprite(v): { canvas, draws }` next to `vehicleSpriteCache`. The loop does the LRU lookup and refresh, calls the helper only on a miss, adds `draws`, and inserts and evicts as today. It allocates only on a miss.
- `rgbString(v.r, v.g, v.b)` and the per-vehicle gradient stay as they are (see non-goals).

The existing renderer tests (`tests/render/canvas2dRenderer.test.ts`: op order, gradient stops, sprite reuse and eviction) and the Canvas2D raster e2e (`tests/e2e/vehicleAlignment.spec.ts`) are the regression guard. There is no new unit test. The frame-local counter cannot carry stale stats across frames, and the repo's testing rule needs a reproduced bug before it adds internal branch tests.

### D2. One `fleetNoun` helper (item 3)

Add `fleetNoun(mode: TransitMode, count: number): "train" | "trains" | "bus" | "buses"` to `src/format.ts`, the existing shared formatter module for selectors and HUD panels. It keeps today's semantics: `metro` gives train(s), and anything else gives bus(es). Callers:

- `selectShortfallView` sets `vehicleNoun: fleetNoun(mode, vehicleCount)`.
- `LinesPanel.svelte` deletes its local `fleetNoun`, and the singular `vehicleNoun(mode)` becomes `fleetNoun(mode, 1)`.
- `RouteEditor.svelte` deletes its local `fleetNoun`.

The output is unchanged, so no new test is needed: the existing selector and panel tests pin the wording.

### D3. One page-side text-range implementation (item 4)

`tests/e2e/textRanges.ts` gets one self-contained, **unexported** function, `measureTextRanges`, with two TS overloads:

- `(element: Element, boundarySelector: string) => TextLineMeasurement`: the boundary is `element.closest(boundarySelector)`.
- `(boundary: Element, elementSelectors: string[]) => TextLineGroupResult`: each selector resolves under `boundary`, and the shared-line check stays as it is.

The per-element measurement (text fragments, union box, boundary content box, clip-ancestor walk) is an inner function declared inside the body, so Playwright's `fn.toString()` serialization still sees self-contained code. The public surface stays exactly `measureTextLine` and `measureTextLineGroup`, as typed aliases: `export const measureTextLine: (element: Element, boundarySelector: string) => TextLineMeasurement = measureTextRanges;`, and the same for the group. `routes.spec.ts` and `commandShelf.spec.ts` need no changes. Keep the thrown messages. The suites that consume the helpers are the guard.

### D4. Inspector placement oracle (item 5)

In `mapInspection.spec.ts` "keeps Inspector placement writes bounded…":

- Before the content swap, store the observed card node on `window` and record its `offsetHeight`.
- After the counter settles, assert that:
  - `document.querySelector('[data-testid="panel-inspect"]')` is the same node and `isConnected` (no remount);
  - the mutation count is `toBeGreaterThan(0)` (placement reacted on the live node) and stays `toBeLessThanOrEqual(8)`;
  - `offsetHeight` grew (the uncovered card adds the two hint paragraphs);
  - the card's right edge sits within 1 px of `game-stage` right − `INSPECTOR_POPOVER_EDGE` (`import … from "../../src/render/inspectorPlacement"`). This is the clamp the test claims to exercise.
- If the clamp assertion shows that the fixture no longer clamps, move the uncovered lot or the viewport width until it does. That gap is exactly the false pass the ticket describes. Do not loosen the assertion.

### D5. Note-longer badge test (item 6)

- **Export the constants.** Move `CHAR_PX`, `PAD_PX` and `EDGE_PX` from the instance script of `src/components/MapTextOverlay.svelte` into a `<script module lang="ts">` block and export them (`BuildPanel.svelte` already uses a module script). Nothing else changes in the component.
- **Pick a tracked tile.** On an untracked tile, the metro badge gains a danger reason (" · Needs metro track"). Its main line then becomes longer than the note and flips on its own, so the test would pass without exercising the note branch. The new case therefore uses `withTracks` on the hovered tile.
- **The test.** Add one case to `tests/ui/mapTextOverlay.test.ts`, under `pinOverlayBox()`. Hover a Standard metro-station badge on a tracked column, derived from the imported constants, where `main × CHAR_PX + PAD_PX ≤ spaceCenter < note × CHAR_PX + PAD_PX`. For example, column 3 gives a `spaceCenter` of 240 px, between main 203.5 px and note 256 px. Assert that:
  - the badge has no `.map-text-reason` and no danger class;
  - its note reads "Trains $50,000 each + $2,500/day";
  - it carries `map-text-side-left`, not centre.

### D6. Neutral coverage test ids (item 7)

In `InspectPanel.svelte`, `zone-quiet` becomes `coverage-quiet` and `zone-guidance` becomes `coverage-guidance`. Update `tests/ui/inspectPanel.test.ts` and `tests/e2e/mapInspection.spec.ts` (lines 635 and 841). No alias.

### D7. Placeholder assert (item 8)

Restructure `itemDescription` to resolve `const text` across the Creative, priced and vehicle-quote paths, then run one check before a single `return text`. In DEV, if `/\{[a-zA-Z]\w*\}/` matches, throw `itemDescription: unfilled placeholder in <item.id>`.

- The general pattern also catches any placeholder added later, and the Creative path where a placeholder description has no `creativeDescription`.
- No catalog description contains braces otherwise.
- This follows the dev-throw / production-passthrough precedent in `rejectionMessages.ts::assertNever`. `buildGroups.ts` is not imported by `scripts/`, so `import.meta.env.DEV` is safe.
- Add one test to `tests/runtime/buildGroups.test.ts`: Standard `metroStation` with a price and no vehicle quotes throws.

### D8. Shortfall fixtures (item 9)

Make every shortfall fixture in `tests/ui/routeEditor.test.ts` a reachable selector output. Separate the Rust estimate from the label the selector shows:

- **Three-train case (440–455):** `estimatedDailyOperatingCost: 7_500`, `runningCostLabel: "$0/day"`, `targetHeadwaySeconds: 100`.
- **One-train case (472–487):** `estimatedDailyOperatingCost: 2_500`, `runningCostLabel: "$0/day"`, `targetHeadwaySeconds: 100`.
- **`RouteEditorFooter` override (648–657):** add `runningCostLabel: "$0/day"` and `targetHeadwaySeconds: 100` over the spread `FLEET_QUOTE`. Its two-bus 800/day estimate is already Rust's bus price.

No new fixture builder, and `FLEET_QUOTE` itself is untouched. These tests assert none of the target or estimate values (the target shows only as the editor's "Every …" line), so no assertion changes are expected. If one depended on the old values, it was asserting an impossible state; fix it to match the selector.

### D9. No-fleet pill token (item 10)

`.route-status--pill.route-status--noFleet` uses `color: var(--warning-ink)` and `background: color-mix(in srgb, var(--warning-ink) 14%, transparent)`.

Pin both in `tests/ui/visualFoundation.test.ts`, next to the other `--warning-ink` assertions, and assert that `wcagContrast(ink, blendOver(ink, 0.14, token("--surface-raised"))) >= 4.5`. The pill sits in `.route-item-head` on the card's `--surface-raised` (`LinesPanel.svelte:336–392`, `styles.css:1698–1711`; the selected and inactive states do not change that background). Only the separate `.route-service` box uses `--surface`, so that surface is not pinned.

The change removes token drift and improves contrast from 4.63 to 4.84. The current pill already passes AA.

## Testing

- New: the D5 badge case, the D7 throw case, the D9 token and contrast pin, and the strengthened D4 oracle.
- Updated: test ids (D6) and fixtures (D8).
- Unchanged, and the guard for the refactors: the Canvas2D renderer unit tests, the `vehicleAlignment.spec.ts` Canvas2D raster cases, `canvasFallback.spec.ts`, the `routes.spec.ts` / `commandShelf.spec.ts` text-range checks, and the selector/panel wording tests.

## Risks

| Risk | Mitigation |
| --- | --- |
| The single-pass rewrite changes paint order or stats. | Order was already the loop order, and the existing op-sequence tests pin it. The draw counter stays frame-local. The plan also adds a before/after raster pixel-hash check through the e2e harness. |
| A shared scratch object leaks state between vehicles. | All nine scratch fields are rewritten from each instance row before any paint. The composite inputs are loop locals. |
| The overloaded `textRanges` alias breaks Playwright serialization. | The aliases point to the same function object, so `toString()` is unchanged in kind. The consuming e2e specs fail loudly if not. |
| The D4 clamp assertion exposes a fixture that does not clamp. | Intended. Fix the fixture as D4 describes. |
