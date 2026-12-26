# CAELUM-71 implementation plan — cars take another road when theirs is full

**Goal:** a second road relieves the first one.
**Ticket:** [CAELUM-71](https://app.plane.so/cwchanap/browse/CAELUM-71/) (HPA-947) · **Design:** [spec](../specs/2026-12-26-caelum-71-cars-avoid-full-roads-design.md) · **Base:** `64a5147`

One PR, in `crates/caelum-core` and the docs. No change to `src/`, the hosts, saves or the schema. No new dependency, art or sound.

Each checkpoint ends with the core tests passing.

## Single-PR implementation plan

### CP1 — Cheaper road search (D3)

- [ ] Add a second scene to `tests/route_choice_scale.rs`: a large map with a street grid and many different trips. The current scene has one road, so it can't show the cost of searching or a second road. Run both scenes on the unchanged core first and note the times for the PR.
- [ ] `road_topology.rs`: rank paths without the lists of names and directions.
- [ ] The tie test in `tests/road_topology.rs` keeps its check that the tile order doesn't matter, and drops the one for "north first".

### CP2 — One place for road time (D1)

- [ ] `traffic.rs`: one function for the time of a road step in traffic. Buses, trip estimates and the car planner use it. No behaviour changes in this step, so the traffic, trip and router tests pass unedited.

### CP3 — Cars pick their road (D2)

- [ ] `road_topology.rs`: the access-tile search takes the cost of a step from its caller. Lines and the usual car path pass the empty-road time. The returned path always stores empty-road times.
- [ ] `traffic.rs`: the car planner searches in traffic only when the usual path has a full tile, reuses the result for 4 cars on the same trip, and returns the faster of the two.
- [ ] `route_choice.rs`: count a car for its trip only when the car is really chosen, and add the number of searches in traffic to the batch counts.
- [ ] Tests:
  - two equal roads: the first 4 cars share one, the next ones use the other;
  - a much longer road stays empty while the full one is still quicker;
  - a new road is used by the next car that sets off, while cars already driving keep theirs;
  - many cars on one trip cause at most one search for every 4 cars, and none while there is room;
  - the path of a car on the other road stores empty-road times;
  - the same city gives the same choices twice, and one long tick gives the same result as many short ones.
- [ ] The planner test that says "without another dijkstra" gets a name that is still true.

### CP4 — Evidence and docs

- [ ] Run both scenes of the scale test again. Put the times before and after in the PR.
- [ ] `docs/architecture.md`: how cars pick their road, and the one place for road time.
- [ ] Run the full local gate once: check, lint, format, unit tests, build, Playwright, and the Rust workspace tests, clippy and format.

## Risks

| Risk | Mitigation |
| --- | --- |
| Rush hour gets slower on large maps. | CP1 comes first, and the new grid scene is measured before and after. It must not be slower than main. |
| Traffic times end up in a stored path, and the car is slowed twice. | A test checks the stored times of a car on the other road. |
| Equal roads now give a different path, and a test elsewhere expected the old one. | In the trial only the "north first" test changed. Change an expected path only where both roads take the same time. |

## E2E acceptance criteria (MCP)

An agent runs all checks through automated suites and browser MCP tools, on the browser build only. Nothing here is specific to the desktop app.

1. **Core flow (Rust, through `GameEngine`):** build a medium map with a home street and a work street joined by two equal roads, with 14 small houses on one side and 12 supermarkets on the other, and no transit. Run two game days with ordinary ticks. In both morning rushes, both roads carry cars at the same time and neither has more than twice the cars of the other. On main one road carries all 15.
2. **Scale test:** `cargo test --release -p caelum-core --test route_choice_scale -- --ignored --nocapture` passes. In the grid scene, route choice takes no longer than it did on main.
3. **Browser check (browser MCP, real WASM):** build the same city in Creative through the UI, run it at 4× to the first morning rush, and turn on the Traffic overlay. The screenshot shows both roads tinted. Demolish one tile of one road and run to the next morning: only the other road is tinted. Attach both captures to the PR. No mockup comparison is needed, because no screen changes.
4. **CI is green.**
