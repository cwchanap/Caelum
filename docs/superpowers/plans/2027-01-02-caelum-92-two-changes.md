# CAELUM-92 implementation plan — Let riders change lines twice

**Goal:** riders take the fastest trip with up to three lines, and each wait has its own patience.
**Ticket:** [CAELUM-92](https://app.plane.so/cwchanap/browse/CAELUM-92/) · **Design:** [spec](../specs/2027-01-02-caelum-92-two-changes-design.md) · **Base:** `6217150`

One PR: the trip planner, the patience rule, the save version and the docs. Gameplay code changes in `caelum-core` only. No new dependency, no new art, no new action, and nothing to wait for.

## Single-PR implementation plan

Each checkpoint ends with its own tests green. The full gate runs once, at the end of CP3.

### CP1 — The planner (D1, D2)

- [ ] `router.rs`: replace the list of trips with rounds over the stops, up to three rides. Keep the cached ride times and their refresh when traffic changes. `find_route_plan` and `plan_route` keep their signatures, so `route_choice.rs` and `trips.rs` call them as before.
- [ ] Remove `RouteShape`, the identity keys and `transit_shape_count`, with the comment in `trips.rs` that explains the cost of the list.
- [ ] Rust tests in `router_planning.rs`:
  - bus, metro, bus is planned where it is fastest, with the lines in order and an estimate that adds all three waits, rides and walks;
  - the same city with a faster two-line trip keeps two lines;
  - at equal time the trip with fewer rides wins, then the lower line id, whatever the order of lines in the snapshot;
  - a loop can be the first and the third ride.
- [ ] Delete `planner_counts_stay_stable_across_od_scores`. The other planner tests must pass unchanged: they show that trips with one or two lines stay the same.
- [ ] `route_choice_scale.rs`: drop the checks on the list. Add an ignored scene for acceptance 2.

### CP2 — Patience per wait (D3, D4)

- [ ] `trips.rs`: one function moves a trip to another leg and gives it full patience. Use it for the next leg, for a collapsed walk, for a new plan, and when people get off in `transit.rs`. A trip whose plan is dropped after a line edit gets full patience too.
- [ ] Remove `current_leg_wait_seconds` from the model, `types.ts`, the load check in `persistence/` and its error field. `service_control.rs` and the metrics read the wait from the patience.
- [ ] Charge the last piece of a wait to the patience only while the rider is still aboard. A rider who already got off is on the next leg.
- [ ] Schema 24 in Rust and TypeScript. Stores `caelum-city-saves-v19` with version 19, and `cities-v19`.
- [ ] Rust tests: a rider who waited 200 s for the first line has 240 s at the next stop, and gives up after 240 s there; the same result in one long tick and in many short ones; a line edit gives waiting riders full patience.
- [ ] Adjust the tests that set a low patience before the waiting leg starts. In the trial these eight failed:
  - in `stop_stands.rs`: `a_due_now_arrival_exposes_a_shared_station_transfer_patience_boundary`, `a_rider_whose_grace_expires_at_the_departure_boards_regardless_of_tick_size`, `a_rider_whose_patience_expires_before_departure_does_not_board_regardless_of_tick_size`, `a_zero_length_walk_rider_who_expires_before_departure_does_not_board`, `an_exhausted_rider_is_not_boarded_by_an_edit_reset_departure`, `an_exhausted_transfer_waiter_does_not_board_regardless_of_tick_size`, `boarding_and_alighting_in_one_substep_leaves_no_wait_on_the_next_leg`;
  - in `trip_lifecycle.rs`: `zero_length_walk_then_wait_timeout_matches_across_tick_granularities`.

  Most check that long and short ticks agree. Keep that, and let the patience run out on the waiting leg itself. Delete a test only when its case can't happen any more, such as a rider without patience after a line edit.

### CP3 — End to end, docs and full gate

- [ ] A Rust test through `GameEngine` (acceptance 1) and the new Playwright flow (acceptance 3).
- [ ] `CLAUDE.md` and `docs/architecture.md`: trips with up to three lines, how the planner works in two sentences, patience per wait, schema 24 and the v19 stores.
- [ ] Run the full local gate once: check, lint, format, unit tests, build, Playwright, and the Rust workspace tests, clippy and format. Playwright doesn't run on pull requests, so the local run is the one that counts.

## Risks

| Risk | Mitigation |
| --- | --- |
| The new planner picks other trips than today for one or two lines. | The existing planner tests stay unchanged. In the trial 1,303 trips took the same time as before. |
| A place that moves a trip on forgets to reset the patience. | One function does it, and the field that could disagree is gone. |
| Long and short ticks give different results again. | The tick-size tests in `stop_stands.rs` keep their checks. |
| Many lines make planning slow. | Acceptance 2 prints the time for 20,000 people and eight lines. |

## E2E acceptance criteria (MCP)

An agent runs all checks through automated suites and browser MCP tools. The browser build is enough, because both hosts share the core. The native store only changes its folder name, which its Rust tests cover.

1. **Whole trip in the core (Rust):** all workspace tests pass, with the new ones. One of them builds a city through player actions only, with two bus lines and a metro line between them. A person rides all three lines in order and arrives, the trip counts as one transit trip with one fare, and the city is saved and loaded while that person is on the metro.
2. **Share and speed (Rust, release build, ignored tests in `route_choice_scale.rs`):**
   - West End, Standard, $900,000. Track on row 20 from x 10 to 47, stations at (10, 20), (31, 20) and (47, 20) on one shuttle. Three shuttle bus lines with these stops:
     - (10, 3), (10, 8), (10, 13), (10, 19), (10, 23), (8, 28)
     - (29, 3), (31, 8), (31, 13), (31, 19), (31, 23), (29, 28)
     - (47, 3), (47, 8), (47, 13), (47, 19), (47, 23), (47, 28), (47, 33)

     Four vehicles on each line. On day 5 at least 40% of the finished trips used transit. In the trial it was 46%, and 37% without this ticket.
   - The existing row with 20,000 people and eight lines still passes. Put its planning time in the PR, next to the time on main. In the trial it fell from 1.8 s to 0.2 s.
3. **Browser flow (Playwright, real WASM):** on a New City with the West End map and Creative money, build the same network through the game's controls. Advance with `runtime.tick` in small steps to 8:00 on the first day, and then on until the saved city holds a trip with three lines. In the trial the first one started at 7:12, and about four of five later moments had one. Read the saved record from IndexedDB, as `newCity.spec.ts` does, and check that the trip's three lines are a bus line, the metro line and another bus line. Reload the page and open the city: the trip has the same plan. Six game hours later that trip is over, nobody has given up, and all four lines are active.
4. **Screenshot check (browser MCP):** there is no mockup, because nothing on screen is new. In the city from check 3, capture the whole game at 1440 × 900 with nothing selected, with the metro line selected, and with a bus stop beside a station inspected. Nothing overlaps or is cut off, and the figures for waiting riders and average wait are shown. Attach the captures to the PR.
5. **The whole Playwright suite passes locally, and CI is green.**
