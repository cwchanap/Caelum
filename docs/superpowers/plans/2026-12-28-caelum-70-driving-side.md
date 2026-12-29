# CAELUM-70 implementation plan — cities that drive on the left

**Goal:** a player can create a city that drives on the left, and every road rule and sign follows.
**Ticket:** [CAELUM-70](https://app.plane.so/cwchanap/browse/CAELUM-70/) (HPA-890) · **Design:** [spec](../specs/2026-12-28-caelum-70-driving-side-design.md) · **Base:** `52a76f2`

One PR: `crates/caelum-core`, the request types of both hosts, one renderer file, the New City screen, and the docs. No new dependency, art or sound.

## Single-PR implementation plan

### CP1 — The map knows its side (D1)

No road rule changes yet, so existing tests change only for the new field and the new version numbers.

- [ ] `model.rs`: the `DrivingSide` type and the required field on `GameMap`. Schema 21 in Rust and TypeScript.
- [ ] `sandbox.rs`: the side in the creation request, its check with a new error code, and the refusal of a left-side West End. The default request drives on the right.
- [ ] `engine.rs` and `sandbox.rs`: reset takes the side from the current map.
- [ ] TypeScript: `GameMap`, `SandboxCreationRequest` and the error code in `src/domain/types.ts`, `src/runtime/backend/types.ts` and `sandboxErrors.ts`. `NewCityRequest` and `workingSaveRuntime.ts` pass the side on. Until CP4, New City always sends `right`.
- [ ] Stores: `caelum-city-saves-v16` with version 16, and `cities-v16`, with the tests that check that old records stay untouched.
- [ ] Test helpers and fixtures get the field. In `sandbox_templates.json` only the schema number and the new field may change.
- [ ] Tests: a left-side city keeps its side through save, load and reset; an unknown side and a left-side West End are refused.

### CP2 — The road rules follow the side (D2, D3)

- [ ] New `driving_side.rs`: `oncoming_side` with the driving side as input, moved from `road.rs`. Its callers in `avenues.rs`, `bus_lanes.rs` and `road.rs` pass the side of the map they already have.
- [ ] `road.rs`: the arrow of the dragged row swaps with the side, so the second row stays where it is. The overflow check uses `oncoming_side` instead of its own table.
- [ ] `road_topology.rs`: turn times and both U-turn curves come from the oncoming side. `base_travel_millis` is used only by a test, so remove it.
- [ ] `roundabouts.rs`: the ring order follows the side. Rename `counterclockwise_ring`, which is no longer always true.
- [ ] Mirror test: one fixed city with every kind of road, and 10 random ones from a fixed seed. Build each one on the right, and mirrored on the left. Answers, budget, tiles, junctions, all driving steps and a sample of trips must match.
  - Compare the full list of steps. `transition_for` returns only the first step in a direction, and a junction can have two exits on one side. In the trial this gave 18 false differences.
  - A mirrored north-south avenue starts one column over, because its second row always goes east. Keep avenues in the test off the far side of another avenue, where a drag follows that avenue instead.
- [ ] Test: the same strokes without mirroring cover the same tiles at the same price on both sides, and only the arrows differ.
- [ ] Tests for one of each on the left side: turn times, a U-turn, a roundabout driven clockwise, and a side street that gives way to an avenue.

### CP3 — Crossroads and the signs (D4, D6)

- [ ] `sandbox.rs`: the lanes of Crossroads and the check after building follow the side.
- [ ] Test: in a left-side Crossroads, a first bus line opens and its bus completes a round.
- [ ] `src/render/webgpu/junctionSigns.ts`: signs and stop lines on the driver's side of the road.
- [ ] `tests/render/junctionSigns.test.ts`: on the left side, the sign and the stop line sit on the other side of a street and of an avenue lane.
- [ ] `mapBatch.ts`: correct the comment that calls the ring counterclockwise. The drawing stays.

### CP4 — New City (D5) and docs

- [ ] `NewCityScreen.svelte` and `src/styles.css`: the new group, the flipped Crossroads pictures, and the shared button row with smaller gaps in windows up to 800 px high.
- [ ] UI tests: Right is chosen at first; Left reaches the request; the West End hides the group and sends `right`, and the earlier pick returns with another map.
- [ ] `tests/e2e/menuMockups.spec.ts`: 11 choices instead of 9. The three window sizes stay as they are.
- [ ] `docs/architecture.md` and `CLAUDE.md`: the side on the map, the one function that knows it, roundabouts that are no longer always counterclockwise, schema 21 and the v16 stores.
- [ ] The new Playwright flow (acceptance 2). Then run the full local gate once: check, lint, format, unit tests, build, Playwright, and the Rust workspace tests, clippy and format. Playwright no longer runs on pull requests, so the local run is the one that counts.

## Risks

| Risk | Mitigation |
| --- | --- |
| One place still assumes the right side. | The mirror test compares every step, not only a few trips. In the trial it caught each missing rule. |
| The second row of an avenue jumps to the other side of the drag. | CP2 has a test for exactly that. |
| Right-side cities change without anyone noticing. | CP1 allows only two changes in the template fixture. Acceptance 3 compares pictures from before and after. |
| The new group pushes the buttons out of the window. | The layout was measured in all three window sizes, and the existing test covers them. |

## E2E acceptance criteria (MCP)

An agent runs all checks through automated suites and browser MCP tools, on the browser build only. The native host gets the side through the same core, and its store has its own Rust tests.

1. **Core (Rust):** the mirror test and the other tests of CP1 to CP3 pass. Blank Grid, Crossroads and Small Town build on both sides in every size.
2. **Browser flow (Playwright, real WASM):**
   - In New City choose Crossroads and Left, and create the city. The upper lane of the east-west avenue runs east and the lower one west.
   - Draw a second avenue across an existing one, a street that joins an avenue, and a roundabout at the end of a road. Prices and tiles are the same as in a right-side city with the same strokes.
   - Place two stops, open a line and unpause. The bus drives a full round.
   - Save, reload the page and load the city. The side, the roads and the line are still there.
   - Choose Left and then the West End. The "Drive on the" group is gone, and the created city drives on the right.
3. **Visual parity (browser MCP):**
   - New City at 1440 × 900 and 1280 × 720 matches the two pictures in the spec. The Crossroads picture shows the same lane directions, on the same tiles, as the city that opens.
   - The left-side city from step 2 matches the "Left, new" half of `4-driving-side.png` on the [Plane ticket](https://app.plane.so/cwchanap/browse/CAELUM-70/): vehicles on the left half of the avenue, the direction through the roundabout, and both turns. The accepted differences are the missing arrows on the ring and the mockup's extra cars.
   - Signs and stop lines are on the left of every lane that waits, at a give-way and at traffic lights. Buses run in the outer lane of an avenue with bus lanes.
   - Capture the map with `debugCaptureFrame`, and repeat one capture with the Canvas2D fallback.
   - A right-side Crossroads with the same strokes looks the same on main and on this branch, pixel for pixel.
   - Attach the captures to the PR.
4. **CI is green.**
