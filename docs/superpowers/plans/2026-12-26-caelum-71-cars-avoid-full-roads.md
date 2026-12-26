# CAELUM-71 implementation plan — cars take another road when theirs is full

**Goal:** a second road relieves the first one.
**Ticket:** [CAELUM-71](https://app.plane.so/cwchanap/browse/CAELUM-71/) (HPA-947) · **Design:** [spec](../specs/2026-12-26-caelum-71-cars-avoid-full-roads-design.md) · **Base:** `64a5147`

One PR, in `crates/caelum-core` and the docs. No change to `src/`, the hosts, saves or the schema. No new dependency, art or sound.

Each checkpoint ends with the core tests passing.

## Single-PR implementation plan

### CP1 — Cheaper road search (D3)

- [ ] Add a second scene to `tests/route_choice_scale.rs`: a large map with a street grid and many different trips. The current scene has one road, so it can't show the cost of searching or a second road. The new scene steps ordinary 100 ms ticks at 4× speed through the hour in which 2,000 commuters leave, as in D3, and prints the average and the worst tick. The current rows keep timing one batch. Run both on the unchanged core first and note the times for the PR.
- [ ] `road_topology.rs`: rank paths without the lists of names and directions, and refer to road steps instead of copying them.
- [ ] The tie test in `tests/road_topology.rs` keeps its check that the tile order doesn't matter, and drops the one for "north first".

### CP2 — One place for road time (D1)

- [ ] `traffic.rs`: one congestion rule behind `effective_road_step_seconds` and the car planner. No behaviour changes in this step, so the traffic, trip and router tests pass unedited.

### CP3 — Cars pick their road (D2)

- [ ] `road_topology.rs`: a crate-private access-tile search that takes the cost of a step from its caller. `find_path_between_access_tiles` keeps its signature and calls it with the empty-road time, so lines and tests don't change. The returned path always stores empty-road times.
- [ ] `traffic.rs`: the whole-number cost for the search, from the rule of CP2. The car planner searches in traffic only when the usual path has a full tile, keeps the other road and the count of cars as in D2, and returns the faster of the two.
- [ ] `route_choice.rs`: count a car for its trip only when the car is really chosen, and add the number of searches in traffic to the batch counts.
- [ ] Tests:
  - two equal roads: the first 4 cars share one, the next ones use the other, and 20 cars split 10 and 10;
  - another road 4 tiles longer: 12 cars split 6 and 6, which fails if a search that finds the usual road forgets the other one;
  - a much longer road stays empty while the full one is still quicker;
  - a new road is used by the next car that sets off, while cars already driving keep theirs;
  - many cars on one trip cause at most one search for every 4 cars, and none while there is room. The same holds when no other road exists;
  - with a full road and a faster bus or walk, people who don't take the car neither count towards the 4 nor cause another search;
  - with 5 cars on a mix of street and avenue tiles, the search's cost of a path equals its time in traffic;
  - the path of a car on the other road stores empty-road times;
  - the same city gives the same choices twice, and one long tick gives the same result as many short ones.
- [ ] The planner test that says "without another dijkstra" gets a name that is still true.
- [ ] Comments in `route_choice.rs` and `trips.rs` say that a batch chooses exactly like one car after another planned on its own. With the reuse for 4 cars that holds only where there is no other road, as in the test that checks it. Say so there.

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
2. **Scale test:** `cargo test --release -p caelum-core --test route_choice_scale -- --ignored --nocapture` passes. In the grid scene, the average tick is no slower than it was on main, in the same scene and build.
3. **Browser check (browser MCP, real WASM):** build the same city in Creative through the UI, run it at 4× to the first morning rush, and turn on the Traffic overlay. The screenshot shows both roads tinted. Demolish one tile of one road and run to the next morning: only the other road is tinted. Attach both captures to the PR. No mockup comparison is needed, because no screen changes.
4. **CI is green.**
