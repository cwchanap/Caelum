# HPA-991 implementation plan — Make vehicles, Inspect cards and Lines money easier to read

**Goal:** resolve UAT round 4 findings L3, L4, L5, L8 and L11 in a single PR.
**Ticket:** [HPA-991](https://linear.app/cwchanap/issue/HPA-991/make-vehicles-inspect-cards-and-lines-money-easier-to-read) · **Design:** [spec](../specs/2026-12-18-hpa-991-vehicles-inspect-lines-money-design.md) · **Base:** `c6dc490a` · Revised after design review [round 1](https://github.com/cwchanap/Caelum/pull/99#pullrequestreview-6417656385) and [round 2](https://github.com/cwchanap/Caelum/pull/99#pullrequestreview-6417754596).
The scope fits one PR; keep every checkpoint on this branch. Bun, existing WASM hooks and CI gates. No Rust, wire, snapshot schema, art or dependency changes.

## Single-PR implementation plan

### CP1 — Vehicle look and minimum on-screen size (L3, both renderers)

- [ ] `src/render/gameplayRenderer.ts`: move `VEHICLE_HALF_LENGTH` / `VEHICLE_HALF_WIDTH` here from `webgpu/vehicleInstances.ts`; add `VEHICLE_MIN_SCREEN_LENGTH_PX` (26) and `VEHICLE_MIN_SCREEN_WIDTH_PX` (12) in CSS px and `VEHICLE_NOSE_FRACTION`; delete `VEHICLE_RIM_PX`; retune `VEHICLE_OUTLINE_PX` against the mockup.
- [ ] `src/render/webgpu/vehicleInstances.ts`: `encodeVehicleInstances` takes the drawn CSS-px-per-world-px scale and writes per-axis clamped half extents (spec D1), falling back to the base size when the scale is not finite and positive (zero-fit frames); the cull margin covers the clamped half length. `createGameHost.buildFrame` passes `tileCssPx / tileSize`.
- [ ] `VEHICLE_SHADER` (`webgpu/renderer.ts`) and the Canvas2D vehicle loop (`canvas2d/renderer.ts`): dark rim, white body, line-colour nose as disjoint regions at the instance alpha, band widths scaled by `extents.y / VEHICLE_HALF_WIDTH`. Update Canvas2D draw-count expectations.
- [ ] Tests: extend `tests/render/webgpuVehicleInstances.test.ts` (clamped at a Medium Fit scale, base size when zoomed in, finite base size at scale 0) and the Canvas2D renderer test; update `tests/e2e/vehicleAlignment.ts` / `.spec.ts`: replace the white-pixel bounding-box centre with opposing outer-edge (dark rim) detection over a search radius covering the clamped half-diagonal plus raster slack, keep the 1.75 px alignment check on that midpoint, sample white body, nose and dark rim, and measure CSS length and width on one isolated straight vehicle at a small scale, per renderer.

### CP2 — Compact Inspect cards (L4)

- [ ] `src/runtime/runtimeSelectors.ts`: generalise the zone coverage helper to a list of tiles; add the node label to `ShellZoneRunningHint`; the building view gains a kind label (Home / Workplace) with its unit noun and the zone-shaped coverage result, and drops `metricLabel` (`src/runtime/types.ts`).
- [ ] `InspectPanel.svelte`: building section shows "Home · 4 of 4 residents", a bar, then "Served by [chip] at Stop A" or the shared uncovered hint (one snippet used by both the building and zone cards). Transit subtitle "· 1 platform"; with one platform, drop the platform head row and its second queue and render route rows directly.
- [ ] `src/styles.css`: content-sized `.inspection-card` (floor about 240 px, existing cap); generalise the queue bar class so the building bar reuses it.
- [ ] Tests: `tests/runtime/runtimeSelectors.test.ts` (covered house names line and stop; multi-tile building covered through any tile; uncovered house) and `tests/ui/inspectPanel.test.ts` (house card copy, uncovered hint, one-platform stop has one queue and no platform head, two-platform stop unchanged).

### CP3 — One shared shortfall card (L5)

- [ ] Selectors: replace `initialFleet.shortfall` + `shortfallReason` and `service.deployShortfallReason` with one structured `shortfall` view or `null` (Rust-quoted vehicle count, mode noun, total price label, balance label). No net-income note. Update `src/runtime/types.ts`.
- [ ] New `src/components/hud/ShortfallCard.svelte` (title, body, optional action snippet, optional `descriptionId` on the body; amber surface from `--warning`, text in `--warning-ink`).
- [ ] `RouteEditor.svelte`: the card ("Saves without a train", or "Saves without its 3 trains" when the quote is for more; bus likewise) replaces the red paragraph. `RouteEditorFooter.svelte` and the `LinesPanel.svelte` Deploy guard switch to `shortfall !== null`.
- [ ] `LinesPanel.svelte`: in the no-fleet state with a shortfall, render the card ("Not enough money for a train" / "for 3 trains", "First train $X · you have $Y" / "3 trains $X · you have $Y") with the disabled Deploy fleet button inside and `descriptionId = route-deploy-shortfall-<id>`; otherwise keep today's estimate row and note paragraph with that id. Delete `.route-shortfall`; keep `.route-deploy-shortfall--warning` for the missing-estimate note only.
- [ ] Tests: update `tests/runtime/runtimeSelectors.test.ts`, `tests/ui/routeEditor.test.ts`, `tests/ui/linesPanel.test.ts` and `tests/ui/visualFoundation.test.ts`; one test each that the card shows count, total, balance and a disabled Deploy inside (one train at $45,300, and a three-train quote at $60,000), and that Creative shows no card.

### CP4 — Train price before metro spending (L11)

- [ ] `src/domain/catalog/transit.ts`: metro train price and daily cost mirroring Rust; pin both in `tests/runtime/buildingCatalog.test.ts` next to the station prices.
- [ ] `buildGroups.ts`: optional `vehicleCost: { purchase, daily }` on `BuildMenuItem`, set on the Metro Station item from the transit catalog; its Standard description ("… Trains {vehiclePrice} each, plus {vehicleDailyCost} a day. Deploy the full fleet to start service.") uses placeholders that `itemDescription` fills; Creative keeps the price-free text. No runtime imports in `domain/catalog/`.
- [ ] `BuildPanel.svelte`: format the vehicle quotes with `formatQuote` and pass them to `itemDescription`; in Standard, an item with `vehicleCost` shows one "Trains $50,000" meta line in `--warning-ink`.
- [ ] `src/render/mapTextOverlay.ts` + `MapTextOverlay.svelte`: optional `note` on the cursor badge, set only for the Standard metro station badge and folded into `a11yText`; render main line and note as two block lines, add one line height to the rise, estimate width from the longer line, note text in `--warning-ink`.
- [ ] Tests: `tests/ui/buildPanel.test.ts` (tile line and description in Standard, absent in Creative), `tests/render/mapTextOverlay.test.ts` (metro badge note) and one `tests/ui/mapTextOverlay.test.ts` case that a two-line badge near the top edge flips below the tile.

### CP5 — Lines spacing, E2E and visual parity (L8)

- [ ] `src/styles.css`: gap under `.lines-create` before `.lines-count`; Every/Target values on one line in the split row at the 1024 dock width.
- [ ] Playwright (real WASM, extending existing flows rather than adding a new suite):
  - `routes.spec.ts` "warns before save when the fleet is unaffordable…": assert the amber card in the route editor and, after saving, on the line card with price, balance and a disabled Deploy inside; no red shortfall text.
  - `routes.spec.ts` "create a metro line on laid track": keep the affordable save, vehicle count and debit assertions as they are; add a separate low-budget metro save that reuses its draft setup, sets the budget below the quote with `debugSetBudget`, and asserts the metro wording and quoted count/total in both cards.
  - `mapInspection.spec.ts` "inspects a stop, building and vacant zoned land": keep the uncovered house (x=26–27, outside the last stop's radius) for the coverage hint; inspect a second house near a running stop for "Served by" and a card narrower than 360 px; one queue row on a one-platform stop.
  - `smoke.spec.ts`: move the "Residents n / 4" and "Jobs n / 4" assertions to the new occupancy copy.
  - One Lines dock check at 1024 × 768: count sits at least 8 px under the create buttons; "1 h 29 min" and "2 h" each render on one line, measured with text ranges plus containment like `commandShelf.spec.ts`'s Build meta check (element client rects are not enough for flex items), and the target stepper stays inside its row.
  - Build → Transit at 1440 × 900 and 1024 × 768: the Metro Station train line passes the same text-range single-line and containment check.
- [ ] Run the full local gate (`bun run check`, `bun run lint`, `bun run format:check`, `bun run test`, `bunx vite build`, `bun run test:e2e`, `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all --check`).

## Risks

| Risk | Mitigation |
| --- | --- |
| Clamped vehicles overlap on shared corridors at Fit on Large. | Accepted by the ticket ("clamp size, not zoom"). Painter order is unchanged and zoomed-in views keep the base size. |
| Train price in the TS catalog drifts from Rust. | Same pattern and pinning test as station prices; Rust still charges and quotes the real amount in the editor and line card. |
| Dropping the sentence fields breaks callers silently. | It is a type change; `bun run check` flags every caller, and the Deploy guard has its existing unit test. |

## E2E acceptance criteria (MCP)

All checks run automatically through Playwright, Vitest and browser MCP tools. Single platform: browser/WASM, since nothing here is Tauri-specific. No human review items.

1. **Automated suites:** `bun run test` and `bun run test:e2e` pass, including the extended dual-renderer vehicle probe (white body, line-colour nose, dark rim, and the minimum size at a small scale for WebGPU and Canvas2D), the inspection flow, both shortfall flows, the Lines dock geometry at 1024 × 768 and the Metro Station tile geometry. `cargo test --workspace` and all CI gates stay green.
2. **Visual parity with the Linear mockups (browser MCP):** start `bun run dev`, create a Medium city with a bus loop, two houses and a metro line, and capture:
   - Medium map at Fit with buses and trains running, using `debugCaptureFrame` composited into the page (plain canvas screenshots are blank under headless WebGPU), compared with the vehicle inset of `r4-inspect.png`: vehicles read as white bodies with a line-coloured nose and dark rim, clearly visible against their line.
   - House and one-platform stop popovers compared with `r4-inspect.png` (`uat4-fix-mockups.html?screen=inspect`).
   - Lines dock with a metro line short of money, the route editor card and the Build → Transit Metro Station tile compared with `r4-lines.png` (`?screen=lines`), at 1440 × 900 and 1024 × 768. Two deliberate differences from the mockup: no "Fares add…" line, and the Build description ends "Deploy the full fleet to start service."
   - Resolve any visible difference before marking the PR ready; attach the comparison screenshots to the PR.
