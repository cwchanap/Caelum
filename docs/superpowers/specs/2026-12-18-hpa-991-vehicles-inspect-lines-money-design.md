# HPA-991 design — Make vehicles, Inspect cards and Lines money easier to read

- [Linear HPA-991 (Low)](https://linear.app/cwchanap/issue/HPA-991/make-vehicles-inspect-cards-and-lines-money-easier-to-read): UAT round 4 findings L3, L4, L5, L8 and L11.
- Baseline: `main` `c6dc490a` (after HPA-989, #98).
- Companion: [implementation plan](../plans/2026-12-18-hpa-991-vehicles-inspect-lines-money.md).
- Revised after [design review](https://github.com/cwchanap/Caelum/pull/99#pullrequestreview-6417656385): zero-scale guard and renderer-neutral vehicle sizes (D1), `metricLabel` removed (D2), card description id and the missing-estimate warning kept (D3), catalog stays free of runtime formatters, two-line badge layout and `--warning-ink` (D4).
- Revised after [review round 2](https://github.com/cwchanap/Caelum/pull/99#pullrequestreview-6417754596): money copy follows Rust's whole-fleet quote and the "Fares add…" note is dropped (D3, D4); test fixtures and measurements tightened (Testing).
- One PR for design and implementation. No Rust, wire, snapshot schema, new art or dependency changes. Prices stay as they are.

## Goal and scope

Read-only polish on the map, the Inspect popover and the Lines dock:

- **Vehicles (L3):** each vehicle draws as a white body with a line-coloured nose and a dark rim, and never smaller than about 12 × 26 CSS px on screen, in both renderers (WebGPU and the Canvas2D fallback).
- **Inspect (L4):** a building card is compact and says how it is doing ("Home · 4 of 4 residents", a bar, "Served by Bus 1 at Stop A" or the coverage hint). A stop or station with one platform shows one queue.
- **Train price up front (L11):** the Metro Station tile and its map hover chip show the train price ($50,000 each, plus $2,500 a day) before any metro spending.
- **Shortfall card (L5):** a money shortfall is one amber card, shared by the route editor ("Saves without a train") and the line card ("Not enough money for a train"), holding the price, the balance and, on the line card, the disabled Deploy.
- **Lines spacing (L8):** a gap under the create buttons before the line count; Every and Target values stay on one line at 1024 wide.

### Non-goals

- Vehicle sprites, new vehicle types, a zoom-dependent road/track width, or a larger vehicle pick area (picking stays centre-based and tile-gated).
- Inspect content for roads, track and zones beyond today; a "next bus in N min" ETA (no such data exists; stops keep the current wait text).
- Economy rebalancing, loans, starting money; bus prices or the bus first-vehicle flow.
- Escape closing order (HPA-989, merged).
- Hardening and edge cases beyond the Done-when list; no compatibility shims for the view fields this change replaces.

## Verified baseline

| Finding | Code on `main` | Consequence |
| --- | --- | --- |
| L3 | `encodeVehicleInstances` (`src/render/webgpu/vehicleInstances.ts`) writes fixed 9 × 5 world-px half extents and the line colour as the body. Both renderers paint a 0.75 world-px dark band, a 1.5 world-px white rim, then the line-colour body (`VEHICLE_SHADER` in `webgpu/renderer.ts`, nested rings in `canvas2d/renderer.ts`). | At 1440 × 900 Fit is about 0.59 CSS px per world px on Medium and 0.40 on Large, so a vehicle is about 11 × 6 (Medium) or 7 × 4 (Large) CSS px, coloured like the line under it. |
| L4 | `selectInspector` builds a building card with only `metricLabel`, `occupancy`, `capacity` (plus work-pattern rows). `.inspection-card` is a fixed `min(360px, …)` wide. `InspectPanel.svelte` always renders the summary queue and a per-platform row. | A Small House card is a 360 px box saying "Residents 4 / 4". A one-platform stop shows "Queue 0/50" twice. |
| L11 | Train price lives only in Rust (`transit.rs::METRO_COST`, `operating_cost.rs`) and reaches the shell through route-preview and service-metric quotes, which exist only once a line is drafted. The TS catalog (`src/domain/catalog/buildings.ts`) mirrors station prices, not vehicle prices. | The player sees $50,000 only after spending about $58,000 on stations and track. |
| L5 | `selectInitialFleetView` and the line-card service view each build a sentence (`shortfallReason`, `deployShortfallReason`: "Needs $X; only $Y is available…"). `RouteEditor.svelte` renders it as red `.route-shortfall`; `LinesPanel.svelte` as amber text under the estimate row, with Deploy elsewhere. | An expected state reads as an error, and the guard, price and button are scattered. |
| L8 | `.lines-count` has no top margin under `.lines-create`; the Every/Target split row lets `.route-service-value` wrap. | Count touches the buttons; "1 h 29 min" and "2 h" wrap at 1024 wide. |

## Design

### D1. Vehicle look and minimum on-screen size (L3)

**Clamp size, not zoom.** The host already knows the drawn tile size (`tileCssPx` in `createGameHost.buildFrame`). It passes `cssPxPerWorldPx = tileCssPx / tileSize` into `encodeVehicleInstances`, which writes per-axis clamped half extents: length `max(9, 13 / k)`, width `max(5, 6 / k)` world px. Zoomed in, the base size wins. The host supports zero-fit frames (`board.scale === 0`), so a scale that is not finite and positive falls back to the base size instead of writing `Infinity`. The cull margin grows to cover the clamped half-diagonal (a rotated vehicle's farthest reach). The base half extents (`VEHICLE_HALF_LENGTH`, `VEHICLE_HALF_WIDTH`) move from `webgpu/vehicleInstances.ts` to the renderer-neutral `gameplayRenderer.ts`, next to the new `VEHICLE_MIN_SCREEN_LENGTH_PX = 26` and `VEHICLE_MIN_SCREEN_WIDTH_PX = 12`, because both renderers now read them. The 11-float instance layout, the projection, interpolation, picking and painter order are unchanged, and because both renderers consume the same `RenderFrame`, the clamp reaches the Canvas2D fallback for free.

**New silhouette, same instance.** Inside the existing extents, both renderers paint three disjoint regions at the instance alpha: a dark rim (`VEHICLE_OUTLINE_COLOR`) at the edge, a white body, and a line-coloured nose over the leading `VEHICLE_NOSE_FRACTION` (about 0.35) of the length, on the +x side that the heading already points along. Band widths scale with the clamp, derived from the instance itself (`extents.y / VEHICLE_HALF_WIDTH`), so the rim stays visible at Fit without a new instance field. `VEHICLE_RIM_PX` (the old white rim) is deleted; the outline width is retuned against the mockup. Parked and unrouted vehicles keep angle 0, so their nose points east; that is acceptable.

Trade-off: at Fit on Large a clamped vehicle covers about two tiles and vehicles on a shared corridor can overlap. The mockup accepts this; zoomed in nothing changes.

### D2. Compact Inspect cards (L4)

**Coverage reuse, no new Rust data.** The zone popover's coverage helper (`zoneTransitHint`) is generalised to take a list of tiles: a building is covered when any occupied tile falls inside a present node's Chebyshev coverage square, using the same radii (`stopCoverageRadius`, `METRO_STATION_COVERAGE_RADIUS`) and the same order (stops before stations, first running line wins). `ShellZoneRunningHint` gains the serving node's label, so a card can say "Served by Bus 1 at Stop A".

**Building view.** `ShellBuildingInspectorState` carries a kind label ("Home" for resident capacity, "Workplace" for jobs) with its unit noun (residents or jobs), occupancy and capacity, and the same coverage shape as the zone view. The old `metricLabel` field is removed in the same change. The card shows the kind and occupancy ("Home · 4 of 4 residents"), a bar, and either the served-by line (route chip plus stop or station label) or the zone popover's "Outside running transit coverage." hint and guidance. Workplace status and pattern rows stay. The uncovered hint markup is shared with the zone card through one Svelte snippet, not copied.

**One queue for one platform.** The transit subtitle reads "Bus stop · 1 platform". With one platform the per-platform head row (label and second queue) is omitted, the summary queue bar remains, and the platform's route rows (chip, waiting count, wait) render directly. Multi-platform cards are unchanged.

**Width.** `.inspection-card` becomes content-sized with a floor and the current cap (about 240 px to `min(360px, 100% - 32px)`). Placement already measures the card, so no placement change.

### D3. One shared shortfall card (L5)

**Structured view instead of sentences.** The selectors stop building "Needs …; only …" strings. Both the route editor's initial fleet view and the line card's service view expose one `shortfall` object or `null` (Standard only, through the existing `budgetShortfall`): vehicle count and mode noun, price label and balance label.

**Whole-fleet wording.** Rust authorizes the whole initial fleet before adding any vehicle (`service_control.rs` `deploy_initial_fleet`); a metro line can need three trains ($150,000). So the cards quote Rust's fleet count and total, never one vehicle's price: with $60,000 and a three-train quote the player can afford a train but still cannot start the line, and the copy must say so. It replaces `shortfall: boolean` + `shortfallReason` and `deployShortfallReason`; every caller (Save label and deferred style, Deploy guard) checks `shortfall !== null`.

**One component.** A small `ShortfallCard.svelte` (amber surface from the existing `--warning` token, text in `--warning-ink` for AA contrast) takes a title, a body line, an optional action snippet and an optional `descriptionId` placed on the body, so a button inside or outside the card can point `aria-describedby` at it.

- Route editor: title "Saves without a train" (count 1) or "Saves without its 3 trains" (count > 1; bus wording likewise), body "Needs $50,000; you have $45,300. Deploy from the line card later." with the quoted total. It replaces the red paragraph. The "Save without fleet" button stays as is.
- Line card (no-fleet state): title "Not enough money for a train" (count 1) or "Not enough money for 3 trains" (count > 1), body "First train $50,000 · you have $45,300" or "3 trains $150,000 · you have $60,000", and the disabled Deploy fleet button inside the card. No "Fares add…" note: the Money card's figure is net of running costs, and the topbar already shows it. When affordable, the card is absent and Deploy stays in the estimate row as today. The Deploy button's `aria-describedby` target (`route-deploy-shortfall-<id>`) always exists: in the shortfall branch it is the card's `descriptionId`, otherwise it is the existing note paragraph.

The red `.route-shortfall` style is removed with its markup. `.route-deploy-shortfall--warning` stays, now only for the missing-estimate note ("No estimate yet. Set a target interval."), so its existing unit and contrast tests keep passing. Creative never shows the card, as today.

### D4. Train price before metro spending (L11)

**Catalog mirror, like station prices.** The read-only transit catalog (`src/domain/catalog/transit.ts`) gains the metro train price and daily running cost, mirroring `transit.rs::METRO_COST` and `operating_cost.rs::METRO_DAILY_OPERATING_COST`, pinned by the existing catalog price test the same way the station prices are. Rust stays authoritative on every charge; the shell only quotes.

- **Catalog stays pure.** `domain/catalog/` never imports runtime formatters (`formatQuote` and `formatBudget` live in `runtimeSelectors.ts`). `BuildMenuItem` gains an optional `vehicleCost: { purchase, daily }`, set only on the Metro Station item from the transit catalog. The Standard description uses `{vehiclePrice}` and `{vehicleDailyCost}` placeholders that `itemDescription` fills from quotes `BuildPanel.svelte` formats, the same way `{price}` works today. No `item.id === "metroStation"` check in the panel.
- **Build tile:** in Standard, any item with `vehicleCost` adds one amber line, "Trains $50,000", which must stay on one line inside the card at 1440 and 1024 wide. The Metro Station description (footer and screen-reader text) reads "Metro platform served by running track lines. Trains $50,000 each, plus $2,500 a day. Deploy the full fleet to start service." The ticket's "The line runs once you can afford one" is not used, because a line may need more than one train. Creative keeps the price-free text.
- **Map hover chip:** the metro station cursor badge gains an optional `note`, "Trains $50,000 each + $2,500/day", folded into the spoken text. Standard only. `MapTextOverlay.svelte` renders the main line and the note as two block lines inside the item, adds one line height to the rise used for the top-edge flip, and estimates width from the longer of the two lines for the side flip.
- **Contrast:** the small amber text on the tile and the badge note uses `--warning-ink`, not `--warning`, which fails AA at these sizes.

### D5. Lines dock spacing (L8)

CSS only: a gap of about 10 px between `.lines-create` and `.lines-count`, and Every/Target values held on one line (`white-space: nowrap` on the split row's values, with the flex spacer and gaps absorbing the squeeze at the 1024 dock width).

> **Implementation amendment (2026-12-19):** the squeeze arithmetic above proved infeasible — the longest combination ("1 h 29 min" Every beside a "1 h 30 min" Target) measures ~273px of labels, values, steppers and gaps, ~253px even at zero gaps, against the 242px row at the 1024 dock. As shipped, the Target label and its −/value/+ stepper moved into a `.route-service-target` inline-flex wrapper inside a `flex-wrap: wrap` split row, so the whole group drops to a second line (right-aligned via `margin-left: auto`) only when both values cannot fit; neither value is ever truncated.

## Testing

Following the repo's testing rule (player operations plus one representative failure, no mirror matrices):

- Render unit test: encoded extents meet the 26 × 12 CSS px minimum at a Medium Fit scale, fall back to the base size when zoomed in, and stay finite at scale 0.
- Existing dual-renderer vehicle probe (`tests/e2e/vehicleAlignment.*`): the white-pixel bounding box no longer finds the centre once the nose is coloured, so the probe measures opposing outer (dark rim) edges with a search radius covering the clamped half-diagonal plus raster slack, and uses their midpoint for the existing 1.75 px alignment check. It samples white body, line-colour nose and dark rim, and measures CSS length and width on one isolated straight vehicle at a small scale, for WebGPU and Canvas2D.
- Selector and UI tests: house card (kind, occupancy, served-by), an uncovered house (coverage hint), a one-platform stop (one queue, no platform head), shortfall card in the route editor and on the line card (price, balance, disabled Deploy inside) for one vehicle and for a three-train quote at $60,000, Metro Station tile and hover chip train price in Standard and absent in Creative.
- Playwright: keep existing fixtures for what they test and add separate ones where the new assertion conflicts. The uncovered house in `mapInspection.spec.ts` stays for the coverage hint; a second house near a running stop checks "Served by" and compact width. The affordable metro save in `routes.spec.ts` stays; a separate low-budget save reuses its draft setup. `smoke.spec.ts` occupancy assertions move to the new copy. Single-line checks measure text ranges and containment (the pattern in `commandShelf.spec.ts`), not element client rects, for "1 h 29 min", "2 h", the target stepper and the Metro Station train line.

## Acceptance summary

At Fit on a Medium map every running train and bus is visible and distinct from its line, in both renderers. A house card shows kind, occupancy and the serving line or the coverage hint, sized to its content; a one-platform stop shows one queue row. The Metro Station tile and hover chip show the train price before placement. With less than the quoted fleet total (for example $45,300 against one $50,000 train, or $60,000 against three trains) the route editor and the metro line card show the amber card with the quoted count, total, balance and a disabled Deploy. At 1024 × 768 the line count has space under the buttons and no Every or Target value wraps. CI is green.
