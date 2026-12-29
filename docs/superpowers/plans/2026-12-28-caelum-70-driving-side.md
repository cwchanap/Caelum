# CAELUM-70 implementation plan — cities that drive on the left

**Goal:** a player can create a city that drives on the left, and every road rule and sign follows.
**Ticket:** [CAELUM-70](https://app.plane.so/cwchanap/browse/CAELUM-70/) (HPA-890) · **Design:** [spec](../specs/2026-12-28-caelum-70-driving-side-design.md) · **Base:** `52a76f2`

One PR: `crates/caelum-core`, the request types of both hosts, one renderer file, the New City screen, and the docs. No new dependency, art or sound.

## Single-PR implementation plan

Each checkpoint ends with a green `cargo test --workspace && bun run check && bun run test`, and CP4 with the full gate.

### CP1 — The map knows its side (D1)

No road rule changes yet, so existing tests change only for the new field and the new version numbers.

- [ ] `model.rs`: the `DrivingSide` type and the required field on `GameMap`. Schema 21 in Rust and TypeScript.
- [ ] `sandbox.rs`: the side in the creation request, its check with a new error code, and the refusal of a left-side West End. The default request drives on the right.
- [ ] `engine.rs` and `sandbox.rs`: reset takes the side from the current map.
- [ ] TypeScript: `GameMap`, `SandboxCreationRequest` and the error code in `src/domain/types.ts`, `src/runtime/backend/types.ts` and `sandboxErrors.ts`. `NewCityRequest` and `workingSaveRuntime.ts` pass the side on. Until CP4, New City always sends the default.
- [ ] Stores: `caelum-city-saves-v16` with version 16, and `cities-v16`, with the tests that check that old records stay untouched.
- [ ] Test helpers and fixtures get the field. `template_review()` in `tests/sandbox_factory.rs` lists its fields by hand, so add `drivingSide` to it. In `sandbox_templates.json` only the schema number and that field may change.
- [ ] `src/scenario/sandbox.ts`: `drivingSide: "right"` in `NEW_CITY_DEFAULTS`, which New City reads its first choices from.
- [ ] Tests: a left-side city keeps its side through save, load and reset; an unknown side and a left-side West End are refused.
- [ ] Native round trip in `src-tauri/src/lib.rs`, with the mock webview, temporary store and command helper that are there: build a Crossroads with `drivingSide: "left"` through `game_build_sandbox_snapshot`, save and read it through the city store, restore it into the managed engine, and check `scene.map.drivingSide`. All through IPC.

### CP2 — The road rules and Crossroads follow the side (D2, D3, D6)

- [ ] `heading.rs`: `oncoming_side` with the driving side as input, moved from `road.rs`. Its callers in `avenues.rs`, `bus_lanes.rs` and `road.rs` pass the side of the map they already have.
- [ ] `road.rs`: the arrow of the dragged row swaps with the side, so the second row stays where it is. The overflow check uses `oncoming_side` instead of its own table.
- [ ] `road_topology.rs`: turn times and both U-turn curves follow the side.
  - `RIGHT_TURN_MILLIS` and `LEFT_TURN_MILLIS` become `NEAR_TURN_MILLIS` and `CROSS_TURN_MILLIS`. `movement_extra_millis` takes the side and becomes private, as nothing outside the file calls it.
  - `RoadTopology` keeps the side of the map it was compiled from. `find_terminal_reversal` has no map and needs it for the U-turn at the end of a line. The empty topology uses `Right`.
  - `base_travel_millis` is used only by a test, so remove it.
- [ ] `roundabouts.rs`: `roundabout_template` and `compile_roundabout_transitions` take the side, and the ring order follows it. Rename `counterclockwise_ring`, which is no longer always true. The calls in six test files change with them: `roundabouts.rs`, `roundabouts_coverage.rs`, `road_topology.rs`, `road_topology_compile_error.rs`, `road_topology_coverage.rs` and `avenues.rs`.
- [ ] `sandbox.rs`: Crossroads is two `DualBidirectional` strokes instead of four `OneWay` ones: along `y = center.y + 1` and along `x = center.x`, in both cases with the second row where the other lane is today. The strokes need no branch for the side. Only the check after building expects the turns of the chosen side. The template fixture must not change here.
- [ ] Mirror test, in a test-only child module of `road_topology.rs`, so that it can read the private steps without a new API. One fixed city with every kind of road, and 10 random ones from a fixed seed. Build each one on the right, and mirrored on the left. Answers, budget, tiles, junctions and the full set of driving steps must match. Don't compare with `transition_for`: it returns only the first of two exits on one side.
  - Sampled trips go from road tile to road tile with `find_path_between_access_tiles`, with the points and the preferred headings mirrored. Compare whether there is a way and how many milliseconds it takes. Don't compare trips between stops (see the known limits in the spec).
  - A mirrored north-south avenue starts one column over, because its second row always goes east. Keep avenues in the test off the far side of another avenue, where a drag follows that avenue instead.
- [ ] Test: the same strokes without mirroring cover the same tiles at the same price on both sides, and only the arrows differ.
- [ ] Tests for one of each on the left side: turn times, a U-turn on the road, the U-turn of a shuttle at its last stop, a roundabout driven clockwise, and a side street that gives way to an avenue.
- [ ] The native round trip of CP1 also checks the arrow of one lane.
- [ ] Test: in a left-side Crossroads, a first bus line opens and its bus completes a round.

### CP3 — The signs (D4)

- [ ] `src/render/webgpu/junctionSigns.ts`: signs and stop lines on the driver's side of the road.
- [ ] `tests/render/junctionSigns.test.ts`: on the left side, the sign and the stop line sit on the other side of a street and of an avenue lane.
- [ ] `mapBatch.ts`: correct the comment that calls the ring counterclockwise. The drawing stays.

### CP4 — New City (D5) and docs

- [ ] `NewCityScreen.svelte` and `src/styles.css`: the new group, the flipped Crossroads pictures, and the shared button row with smaller gaps in windows up to 800 px high. The row uses `grid-auto-flow: column` with `grid-auto-columns: 1fr`, so a lone Create button keeps the full width.
- [ ] UI tests: Right is chosen at first; Left reaches the request; the West End hides the group and sends `right`, and the earlier pick returns with another map.
- [ ] `tests/e2e/menuMockups.spec.ts`: the new group and its two `drivingSide` inputs in the per-group counts, and 11 choice tiles instead of 9. The test with Create and Cancel runs at 1024 × 768 as well as 1280 × 720.
- [ ] `docs/architecture.md` and `CLAUDE.md`: the side on the map, the one function that knows it, roundabouts that are no longer always counterclockwise, schema 21 and the v16 stores.
- [ ] The new Playwright flow (acceptance 3). Then run the full local gate once: check, lint, format, unit tests, build, Playwright, and the Rust workspace tests, clippy and format. Playwright no longer runs on pull requests, so the local run is the one that counts.

## Risks

| Risk | Mitigation |
| --- | --- |
| One place still assumes the right side. | The mirror test compares every step, not only a few trips. In the trial it caught each missing rule. |
| The second row of an avenue jumps to the other side of the drag. | CP2 has a test for exactly that. |
| Right-side cities change without anyone noticing. | CP1 allows only two changes in the template fixture. Acceptance 4 compares pictures from before and after. |
| The new group pushes the buttons out of the window. | The layout was measured in all three window sizes, with and without Cancel. The tests cover the two small ones with Cancel and all three without. |

## E2E acceptance criteria (MCP)

An agent runs all checks through automated suites and browser MCP tools, with the browser build for everything on screen. The desktop app shares the core and the screens, so one native round trip through its commands and its store covers it.

1. **Core (Rust):** the mirror test and the other tests of CP1 to CP3 pass. Blank Grid, Crossroads and Small Town build on both sides in every size.
2. **Desktop (Rust, `src-tauri`):** the native round trip of CP1 and CP2 passes.
3. **Browser flow (Playwright, real WASM):**
   - In New City choose Crossroads, Small and Left, and create the city. The upper lane of the east-west avenue runs east and the lower one west.
   - Build the two lines below. The preview of each leg shows the listed steps.
   - East of the crossing, draw a second avenue across the first one, a street that joins an avenue, and a roundabout at the end of a road. Prices and tiles are the same as in a right-side city with the same strokes.
   - Unpause. Each bus drives a full round.
   - Save, reload the page and load the city. The side, the roads and the lines are still there.
   - Choose Left and then the West End. The "Drive on the" group is gone, and the created city drives on the right.
4. **Visual parity (browser MCP):**
   - New City at 1440 × 900 and 1280 × 720 matches the two pictures in the spec. The Crossroads picture shows the same lane directions, on the same tiles, as the city that opens.
   - Capture a bus in the bus lane in each direction, in each of the two turns, and on the lower half of the ring. The captures match the "Left, new" half of `4-driving-side.png` on the [Plane ticket](https://app.plane.so/cwchanap/browse/CAELUM-70/). The accepted differences are the missing arrows on the ring and the mockup's extra cars.
   - Capture a bus in the bus lane of a right-side city too. In both cities it runs in the outer lane.
   - Signs and stop lines are on the left of every lane that waits, at a give-way and at traffic lights.
   - Capture the map with `debugCaptureFrame`, and repeat one capture with the Canvas2D fallback.
   - A right-side Crossroads with the same strokes looks the same on main and on this branch, pixel for pixel.
   - Attach the captures to the PR.
5. **CI is green.**

The two lines were tried in the throwaway core, and both buses kept running. Each stop touches only one road tile.

| Line (Loop) | Roads | Stops | Steps on the left side |
| --- | --- | --- | --- |
| Avenue | "Avenue + bus lanes" from (3, 9) to (11, 9), in the left-side and the right-side city | (5, 7) and (13, 5) | Out: left turn at (14, 8). Back: right turn at (15, 8). Both legs use the bus lanes. |
| Ring | Streets from (2, 3) to (6, 3) and from (9, 3) to (12, 3), then a compact roundabout at (7, 3) | (3, 2) and (11, 2) | Out: (7, 3), (8, 3). Back: (8, 3), (8, 4), (7, 4), (7, 3), which is clockwise. |

Check the order of the ring positions, not the names of the movements, which are the same in both directions. On the right side the order is (7, 3), (7, 4), (8, 4), (8, 3) on the way out. `busLanes.spec.ts` has the stroke and the colour probes to reuse, and `roundabouts.spec.ts` the ring steps.
