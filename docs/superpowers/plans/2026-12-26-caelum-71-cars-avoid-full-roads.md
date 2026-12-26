# CAELUM-71 implementation plan — cars take another road when theirs is full

**Goal:** a second road relieves the first one.
**Ticket:** [CAELUM-71](https://app.plane.so/cwchanap/browse/CAELUM-71/) (HPA-947) · **Design:** [spec](../specs/2026-12-26-caelum-71-cars-avoid-full-roads-design.md) · **Base:** `64a5147`

One PR, in `crates/caelum-core` and the docs. No change to `src/`, the hosts, saves or the schema. No new dependency, art or sound.

Each checkpoint ends with the core tests passing.

## Single-PR implementation plan

### CP1 — Cheaper road search for cars (D3)

- [x] Add a second scene to `tests/route_choice_scale.rs`: a large map with a street grid and many different trips. The current scene has one road, so it can't show the cost of searching or a second road. The new scene steps ordinary 100 ms ticks at 4× speed through the hour in which 2,000 commuters leave, as in D3, and prints the average and the worst tick. The current rows keep timing one batch.
- [x] The new scene checks its own load, outside the timing. It takes workers the way the current fixture does (with a job, not on a day off), starts without trips, and spreads their departures evenly over the 50 s of that hour. At the end 2,000 people have left and at least 1,500 of them drive. Print both numbers and the number of different trips next to the times.
- [x] Run both on the unchanged core first and note the times for the PR.
- [x] `road_topology.rs`: a crate-private access-tile search for cars that ranks paths without the lists of names and directions. The car planner uses it for the usual road. `find_path_between_access_tiles` keeps its signature and order for lines. Both share one implementation, which refers to road steps instead of copying them.
- [x] Test in `tests/route_preview.rs`, in preview and commit: two-way streets (8,9) → (8,5) → (6,5) → (6,6), then (8,8) → (5,8) → (5,6), with a shuttle between stops at (8,10) and (6,7). All four legs connect. Without the old order for lines, this shuttle is refused.
- [x] No test for the order of the tiles in memory. The search reads sorted maps, so such a test can't fail. The run that compares the same city twice covers it (CP3).

### CP2 — One place for road time (D1)

- [x] `traffic.rs`: one congestion rule behind `effective_road_step_seconds` and the car planner. No behaviour changes in this step, so the traffic, trip and router tests pass unedited.

### CP3 — Cars pick their road (D2)

- [x] `road_topology.rs`: the search for cars takes the cost of a step from its caller. The returned path always stores empty-road times.
- [x] `traffic.rs`: the whole-number cost, from the rule of CP2, for the search and for comparing the two roads. The car planner searches in traffic only when the usual path has a full tile, keeps the other road and the count of cars as in D2, and returns the faster of the two.
- [x] `route_choice.rs`: count a car for its trip only when the car is really chosen, and add the number of searches in traffic to the batch counts.
- [x] Tests:
  - two equal roads: the first 4 cars share one, the next ones use the other, and 20 cars split 10 and 10;
  - another road 4 tiles longer: 12 cars split 6 and 6, which fails if a search that finds the usual road forgets the other one;
  - a much longer road stays empty while the full one is still quicker;
  - a new road is used by the next car that sets off, while cars already driving keep theirs;
  - many cars on one trip cause at most one search for every 4 cars, and none while there is room. The same holds when no other road exists;
  - when the other road is quicker than walking or the bus, and the usual road is slower than both: the person drives on the other road, arrives at the time of that road, and the next person sees this car on it;
  - with a full road and a faster bus or walk, people who don't take the car neither count towards the 4 nor cause another search;
  - with 5 cars on a mix of street and avenue tiles, the search's cost of a path equals its time in traffic;
  - two roads that take exactly the same time in traffic, with their street and avenue tiles in a different order: the car keeps the usual one. Use 8 cars counting the one that chooses, because with 5 the avenue times are round numbers and hide the error;
  - the path of a car on the other road stores empty-road times;
  - the same city gives the same choices twice, and one long tick gives the same result as many short ones.
- [x] The planner test that says "without another dijkstra" gets a name that is still true.
- [x] Comments in `route_choice.rs` and `trips.rs` say that a batch chooses exactly like one car after another planned on its own. With the reuse for 4 cars that holds only where there is no other road, as in the test that checks it. Say so there.

### CP4 — Evidence and docs

- [x] Run both scenes of the scale test again. Put the times before and after in the PR.
- [x] `docs/architecture.md`: how cars pick their road, and the one place for road time.
- [x] Run the full local gate once: check, lint, format, unit tests, build, Playwright, and the Rust workspace tests, clippy and format.

## Risks

| Risk | Mitigation |
| --- | --- |
| Rush hour gets slower on large maps. | CP1 comes first, and the new grid scene is measured before and after. It must not be slower than main. |
| Traffic times end up in a stored path, and the car is slowed twice. | A test checks the stored times of a car on the other road. |
| A bus line gets another path and can't turn around at a stop. | Lines keep today's order. CP1 tests a shuttle that would break. No existing line or path test may be edited. |

## E2E acceptance criteria (MCP)

An agent runs all checks through automated suites and browser MCP tools, on the browser build only. Nothing here is specific to the desktop app.

1. **Core flow (Rust, through `GameEngine`):** build a medium map with a home street and a work street joined by two equal roads, with 14 small houses on one side and 12 supermarkets on the other, and no transit. Run two game days with ordinary ticks. In both morning rushes, both roads carry cars at the same time and neither has more than twice the cars of the other. On main one road carries all 15.
2. **Scale test:** `cargo test --release -p caelum-core --test route_choice_scale -- --ignored --nocapture` passes. In the grid scene, 2,000 people leave, at least 1,500 drive, and the average tick is no slower than it was on main, in the same scene and build.
3. **Browser check (browser MCP, real WASM):** build the same city in Creative through the UI, run it at 4× to the first morning rush, and turn on the Traffic overlay. The screenshot shows both roads tinted. Demolish one tile of one road and run to the next morning: only the other road is tinted. Attach both captures to the PR. No mockup comparison is needed, because no screen changes.
4. **CI is green.**
