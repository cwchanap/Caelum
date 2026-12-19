# HPA-884 design — HPA-991 follow-up: vehicle renderer and test polish bundle

- [Linear HPA-884 (Low)](https://linear.app/cwchanap/issue/HPA-884/hpa-991-follow-up-vehicle-renderer-and-test-polish-bundle): ten non-blocking items from the HPA-991 final reviews (PR #99).
- Baseline: `main` `c9bdcac7` (after HPA-991).
- Companion: [implementation plan](../plans/2026-12-19-hpa-884-vehicle-renderer-test-polish.md).
- One PR for design and implementation. No Rust, wire, snapshot schema, art or dependency changes. The only change a player can see is the no-fleet pill ink moving from `#8a5e0a` to the `--warning-ink` token (`#855b09`).

## Goal and scope

Close the ten review items. Item 2 is already on `main`. The other nine are cleanup in one renderer loop, three source helpers, one CSS rule and four test files:

1. The Canvas2D vehicle loop draws in one pass, with no per-vehicle object, no per-frame closure and cached line-colour strings.
2. ~~Rotated cull margin~~: already fixed by `914ee597` (`Math.hypot(halfLength, halfWidth)` at `vehicleInstances.ts:259`, pinned by the 45 px case in `tests/render/webgpuVehicleInstances.test.ts`). No work.
3. One count-aware `fleetNoun` helper replaces three copies.
4. `measureTextLine` and `measureTextLineGroup` share one page-side implementation.
5. The Inspector placement-boundedness test proves that the card stays mounted, grows and clamps on the right.
6. One badge test covers a note line that is longer than the main line.
7. The shared coverage snippet uses neutral `coverage-*` test ids.
8. `itemDescription` throws in dev/test when a placeholder survives substitution.
9. The route-editor shortfall fixtures use the `$0/day` label that the selector actually produces.
10. The no-fleet pill uses `var(--warning-ink)`.

### Non-goals

- Caching `CanvasGradient` objects, `Path2D` reuse, or any other Canvas2D speed-up the ticket does not name. The ticket reports that opaque cost is unchanged, so this is cleanup and does not need a benchmark target.
- Changes to the translucent sprite path: its LRU, its key string or its composite maths.
- Any fleet wording change, or new copy.
- New e2e suites, or changes to Inspector placement logic (`inspectorPlacement.ts`).
- Production behaviour for an unfilled placeholder. It keeps today's literal passthrough; only dev/test throws.
- Item 2, hardening, and compatibility shims for the renamed test ids.

## Verified baseline (`c9bdcac7`)

| # | Code on `main` | Status |
| --- | --- | --- |
| 1 | `canvas2d/renderer.ts:385–523`: pass 1 pushes a 15-field `VehiclePaint` per vehicle into `paints[]`. Pass 2 paints. `spriteFor` is a closure rebuilt every frame. `paintVehicle` calls `rgbString(v.r, v.g, v.b)` and `createLinearGradient` for every banded vehicle. | Open |
| 2 | `vehicleInstances.ts:259` `Math.max(tileSize, Math.hypot(halfLength, halfWidth))` | **Done** (`914ee597`) |
| 3 | Same mode/count ternary in `runtimeSelectors.ts:143–150` (`selectShortfallView`), `LinesPanel.svelte:203–206` and `RouteEditor.svelte:49–52`. `LinesPanel.svelte:136` also has a singular-only `vehicleNoun(mode)`. | Open |
| 4 | `tests/e2e/textRanges.ts`: `measureTextLineGroup` (167–279) repeats `measureTextLine` (36–152) line for line, except for how it resolves the boundary. | Open |
| 5 | `tests/e2e/mapInspection.spec.ts:727–862` attaches a `MutationObserver` to the card and asserts `≤ 8` writes. If the card remounts, the observer watches a detached node, counts 0, and the test passes falsely. | Open |
| 6 | `MapTextOverlay.svelte:149–151` estimates width as `max(main, note)`. No test in `tests/ui/mapTextOverlay.test.ts` makes the note the longer line. | Open |
| 7 | `InspectPanel.svelte:108–122`: the `uncoveredCoverageHint` snippet (used by both building and zone cards) emits `zone-quiet` / `zone-guidance`. Consumers are `tests/ui/inspectPanel.test.ts` and `tests/e2e/mapInspection.spec.ts`. | Open |
| 8 | `buildGroups.ts:250–264`: with `price` set and `vehicle === null`, `{vehiclePrice}` / `{vehicleDailyCost}` render literally. Both current callers (`BuildPanel.svelte:435,446`) pass vehicle quotes. | Open |
| 9 | `tests/ui/routeEditor.test.ts:453,485`: shortfall fixtures use `$1,200/day` / `$400/day`. `selectInitialFleetView` (`runtimeSelectors.ts:190–194`) yields `"$0/day"` whenever `shortfall !== null`. | Open |
| 10 | `styles.css:2185–2188` hardcodes `#8a5e0a`, while `--warning-ink` is `#855b09` (`styles.css:41`). | Open |

## Design

### D1. Canvas2D vehicle loop in one pass (item 1)

All changes are in `src/render/canvas2d/renderer.ts`. Behaviour and `RenderStats` stay the same: instance order, fill/blit sequence and counts, and the alpha/degenerate skips are unchanged.

- **One reusable `VehiclePaint` scratch** at renderer scope. The instance loop writes the parsed fields into it and paints immediately: the opaque path draws directly, the translucent path blits a sprite. `paints[]` and the second loop go away. `spriteFor` keeps its `{ ...v, angle: 0 }` copy, but only on a cache miss, which the LRU bounds.
- **Hoist `spriteFor`** next to `vehicleSpriteCache`. Today it bumps the frame-local `vehicleDraws` on a miss. To keep that, make `vehicleDraws` a renderer-scope counter that resets at the start of the vehicle stage. No new indirection.
- **Line-colour string cache:** `lineColorCache: Map<number, string>`, keyed by packed 8-bit RGB with the same `Math.round(c * 255)` rounding as `rgbString`, filled on a miss and cleared in `destroy()`. Vehicle colours come from line palette colours or the two mode defaults (`encodeVehicleInstances`), so the map stays palette-sized. Mark it with a `ponytail:` comment: it is unbounded only in theory, and needs a bound if free-form line colours ever arrive.
- The gradient stays per opaque banded vehicle (see non-goals).

The existing renderer tests (`tests/render/canvas2dRenderer.test.ts`: op order, gradient stops, sprite reuse and eviction) and the Canvas2D raster e2e (`tests/e2e/vehicleAlignment.spec.ts`) are the regression guard. An internal refactor gets no new test (testing rule).

### D2. One `fleetNoun` helper (item 3)

Add `fleetNoun(mode: TransitMode, count: number): "train" | "trains" | "bus" | "buses"` to `src/format.ts`, the existing shared formatter module for selectors and HUD panels. It keeps today's semantics: `metro` gives train(s), and anything else gives bus(es). Callers:

- `selectShortfallView` sets `vehicleNoun: fleetNoun(mode, vehicleCount)`.
- `LinesPanel.svelte` deletes its local `fleetNoun`, and the singular `vehicleNoun(mode)` becomes `fleetNoun(mode, 1)`.
- `RouteEditor.svelte` deletes its local `fleetNoun`.

The output is unchanged, so no new test is needed: the existing selector and panel tests pin the wording.

### D3. One page-side text-range implementation (item 4)

`tests/e2e/textRanges.ts` gets one self-contained function, `measureTextRanges`, with two TS overloads:

- `(element: Element, boundarySelector: string) => TextLineMeasurement`: the boundary is `element.closest(boundarySelector)`.
- `(boundary: Element, elementSelectors: string[]) => TextLineGroupResult`: each selector resolves under `boundary`, and the shared-line check stays as it is.

The per-element measurement (text fragments, union box, boundary content box, clip-ancestor walk) is an inner function declared inside the body, so Playwright's `fn.toString()` serialization still sees self-contained code. Keep the existing names as typed aliases, `export const measureTextLine: (element: Element, boundarySelector: string) => TextLineMeasurement = measureTextRanges;` and the same for `measureTextLineGroup`, so `routes.spec.ts` and `commandShelf.spec.ts` need no changes. Keep the thrown messages. The suites that consume the helpers are the guard.

### D4. Inspector placement oracle (item 5)

In `mapInspection.spec.ts` "keeps Inspector placement writes bounded…":

- Before the content swap, store the observed card node on `window` and record its `offsetHeight`.
- After the counter settles, assert that:
  - `document.querySelector('[data-testid="panel-inspect"]')` is the same node and `isConnected` (no remount);
  - the mutation count is `toBeGreaterThan(0)` (placement reacted on the live node) and stays `toBeLessThanOrEqual(8)`;
  - `offsetHeight` grew (the uncovered card adds the two hint paragraphs);
  - the card's right edge sits within 1 px of `game-stage` right − `INSPECTOR_POPOVER_EDGE` (imported from `src/render/inspectorPlacement.ts`). This is the clamp the test claims to exercise.
- If the clamp assertion shows that the fixture no longer clamps, move the uncovered lot or the viewport width until it does. That gap is exactly the false pass the ticket describes. Do not loosen the assertion.

### D5. Note-longer badge test (item 6)

Add one case to `tests/ui/mapTextOverlay.test.ts`. A Standard metro-station badge ("Trains $50,000 each + $2,500/day" is longer than the main line) hovers on a column where `main × CHAR_PX + PAD_PX ≤ spaceCenter < note × CHAR_PX + PAD_PX`. Assert that it takes a side class (`map-text-side-left` or `-right`, whichever has more room) instead of centring. Compute the column from the component constants in the test instead of hard-coding pixels.

### D6. Neutral coverage test ids (item 7)

In `InspectPanel.svelte`, `zone-quiet` becomes `coverage-quiet` and `zone-guidance` becomes `coverage-guidance`. Update `tests/ui/inspectPanel.test.ts` and `tests/e2e/mapInspection.spec.ts` (lines 635 and 841). No alias.

### D7. Placeholder assert (item 8)

At the end of `itemDescription` (every return path), add a DEV-only throw when `/\{(?:price|vehiclePrice|vehicleDailyCost)\}/` still matches the text, with the message `itemDescription: unfilled placeholder in <item.id>`. This follows the existing dev-throw / production-passthrough precedent in `rejectionMessages.ts::assertNever`. Add one test to `tests/runtime/buildGroups.test.ts`: Standard `metroStation` with a price and no vehicle quotes throws.

### D8. Shortfall fixtures (item 9)

In `tests/ui/routeEditor.test.ts:453,485`, set `runningCostLabel: "$0/day"`. No assertion changes are expected. If one depended on the old labels, it was asserting an impossible state; fix it to match the selector.

### D9. No-fleet pill token (item 10)

`.route-status--pill.route-status--noFleet` uses `color: var(--warning-ink)` and `background: color-mix(in srgb, var(--warning-ink) 14%, transparent)`. `#855b09` is darker than `#8a5e0a`, so contrast only improves.

## Testing

- New: the D5 badge case, the D7 throw case, and the strengthened D4 oracle.
- Updated: test ids (D6) and fixtures (D8).
- Unchanged, and the guard for the refactors: the Canvas2D renderer unit tests, the `vehicleAlignment.spec.ts` Canvas2D raster cases, `canvasFallback.spec.ts`, the `routes.spec.ts` / `commandShelf.spec.ts` text-range checks, and the selector/panel wording tests.

## Risks

| Risk | Mitigation |
| --- | --- |
| The single-pass rewrite changes paint order or stats. | Order was already the loop order, and the existing op-sequence tests pin it. The plan also adds a before/after raster pixel-hash check through the e2e harness. |
| A shared scratch object leaks state between vehicles. | Every field is rewritten per instance (all 15 are derived from the instance row). Sprite rasterization copies on a miss. |
| The overloaded `textRanges` alias breaks Playwright serialization. | The aliases point to the same function object, so `toString()` is unchanged in kind. The consuming e2e specs fail loudly if not. |
| The D4 clamp assertion exposes a fixture that does not clamp. | Intended. Fix the fixture as D4 describes. |
