# CAELUM-92 implementation plan — Let riders change lines twice

**Goal:** riders take the fastest trip with up to three lines, and each wait has its own patience.
**Ticket:** [CAELUM-92](https://app.plane.so/cwchanap/browse/CAELUM-92/) · **Design:** [spec](../specs/2027-01-02-caelum-92-two-changes-design.md) · **Base:** `6217150`

One PR: the trip planner, the patience rule, the save version and the docs. Gameplay code changes in `caelum-core` only. No new dependency, no new art, no new action, and nothing to wait for.

## Single-PR implementation plan

Each checkpoint ends with its own tests green. The full gate runs once, at the end of CP3.

### CP1 — The planner (D1, D2)

- [ ] `router.rs`: replace the list of trips with rounds, up to three rides. Arrivals are kept per stop of each line, not per stop. Exact ties are decided by the fixed-size key from the spec, without an allocation per person. Keep the cached ride times and their refresh when traffic changes. `find_route_plan` and `plan_route` keep their signatures, so `route_choice.rs` and `trips.rs` call them as before.
- [ ] Remove `RouteShape`, the identity keys and `transit_shape_count`, with the comment in `trips.rs` that explains the cost of the list.
- [ ] Rust tests in `router_planning.rs`:
  - bus, metro, bus is planned where it is fastest, with the lines in order and an estimate that adds all three waits, rides and walks;
  - the same city with a faster two-line trip keeps two lines;
  - at equal time the trip with fewer rides wins. Of two trips with two rides, `route-001` then `route-003` wins over `route-002` then `route-001`, whatever the order of lines in the snapshot;
  - at a stop shared by two lines, the line that arrives a little later is still used when only it allows the change;
  - a loop can be the first and the third ride.
- [ ] Delete `planner_counts_stay_stable_across_od_scores`. The other planner tests must pass unchanged: they show that trips with one or two lines stay the same.
- [ ] `route_choice_scale.rs`: drop the checks on the list. Add an ignored scene for acceptance 2.

### CP2 — Patience per wait (D3, D4)

- [ ] `trips.rs`: one function moves a trip to another leg and gives it full patience. Use it at all seven places that reset the counter today: the next leg, a collapsed walk, a new plan and a dropped ride in `trips.rs`, getting off and a line edit in `transit.rs`, and a worker's new destination in `population/schedule.rs`.
- [ ] `trips.rs`, `track_active_trip_boundary`: use the full patience for the next split of the tick when the trip has no plan, is a leftover ride without a vehicle, or is about to skip a walk of length zero.
- [ ] Remove `current_leg_wait_seconds` from the model, `types.ts`, the load check in `persistence/` and its error field. `service_control.rs` calls `elapsed_wait_seconds`, which the metrics use already. Leave `LOW_PATIENCE_SECONDS` and the boarding order in `platforms.rs` as they are.
- [ ] `trips.rs`: take the count and the average of current waits out of `update_metrics` into one function. Use it there, and after a line edit or removal that sent waiting riders back to planning. The top bar then shows the right average at once on pause. The total wait stays as it is.
- [ ] Charge the last piece of a wait to the patience only while the rider is still aboard. A rider who already got off is on the next leg.
- [ ] Schema 24 in Rust and TypeScript. Stores `caelum-city-saves-v19` with version 19, and `cities-v19`. Fixed numbers also stand in `model_wire_format.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/city_store.rs`, `wasmBackend.test.ts` and `indexedDbCitySaveStore.test.ts`. Write `sandbox_templates.json` again with `UPDATE_SANDBOX_FIXTURE`; only its three version numbers should change.
- [ ] Rust tests: a rider who waited 200 s for the first line has 240 s at the next stop, and gives up after 240 s there; the same result in one long tick and in many short ones, also for a loaded trip that starts with a walk of length zero and no patience left; a line edit gives waiting riders full patience; after an edit on pause with the only rider having waited 90 s, the frame of that edit shows an average wait of 0 and the total wait is unchanged (extend `a_route_edit_keeps_a_waiting_rider_boarding_at_the_departure_regardless_of_tick_size`); of two people at a stop, the one who came first boards first, even if the other waited longer at an earlier stop.
- [ ] One unit test in `trips.rs` on `track_active_trip_boundary` itself: the trip that starts with a walk of length zero, not yet moved on, with no patience left and a deadline far away. The next split is at now + 240 s, with nothing else competing. The comparison of long and short ticks can't show this alone: city growth splits that tick at 300 s anyway, and by then the rider waits with 40 s left, so the old code passes too.
- [ ] Adjust the tests that set a low patience before the waiting leg starts. In the trial these eight failed:
  - in `stop_stands.rs`: `a_due_now_arrival_exposes_a_shared_station_transfer_patience_boundary`, `a_rider_whose_grace_expires_at_the_departure_boards_regardless_of_tick_size`, `a_rider_whose_patience_expires_before_departure_does_not_board_regardless_of_tick_size`, `a_zero_length_walk_rider_who_expires_before_departure_does_not_board`, `an_exhausted_rider_is_not_boarded_by_an_edit_reset_departure`, `an_exhausted_transfer_waiter_does_not_board_regardless_of_tick_size`, `boarding_and_alighting_in_one_substep_leaves_no_wait_on_the_next_leg`;
  - in `trip_lifecycle.rs`: `zero_length_walk_then_wait_timeout_matches_across_tick_granularities`.

  Most check that long and short ticks agree. Keep that, and let the patience run out on the waiting leg itself. Delete a test only when its case can't happen any more, such as a rider without patience after a line edit.

- [ ] The tests about the removed counter. The trial kept the field, so they didn't show up there:
  - delete `current_leg_wait_seconds_is_independent_of_trip_wide_patience` in `trips.rs`, and the two load checks in `tests/service_control.rs` (`snapshot_restore_rejects_current_leg_wait_above_trip_wide_elapsed_wait` and `snapshot_restore_accepts_current_leg_wait_within_floating_point_tolerance`);
  - in `service_control.rs`, `waiting_health_does_not_inherit_previous_line_wait_across_transfer` gives its rider 239 s of patience instead of 109. In `waiting_location_health_splits_admitted_waiters_by_platform_for_a_targeted_line` the rider with 50 s left has now waited 190 s, so the longest wait there is 190 s and not 150 s;
  - in `presentation.rs`, drop the three lines that set the counter. The patience beside them already gives the same waits;
  - in `stop_stands.rs` and `trip_lifecycle.rs` the field also stands in assertions and in the tuples that compare long and short ticks. Drop it from the tuples, and keep the checks on patience, boarding and total wait. Where a test checked the wait of a leg, check the patience instead;
  - `a_rider_whose_grace_expires_at_the_departure_boards_regardless_of_tick_size` starts with 2 s of patience left and ends with none. The total wait grows by 2 s during the test, while the wait read from the patience is 240 s. Don't mix the two;
  - in plain fixtures the field is just deleted.

### CP3 — End to end, docs and full gate

- [ ] A Rust test through `GameEngine` (acceptance 1) and the new Playwright flow (acceptance 3).
- [ ] `CLAUDE.md` and `docs/architecture.md`: trips with up to three lines, how the planner works in two sentences, patience per wait, schema 24 and the v19 stores.
- [ ] Run the full local gate once: check, lint, format, unit tests, build, Playwright, and the Rust workspace tests, clippy and format. Playwright doesn't run on pull requests, so the local run is the one that counts.

## Risks

| Risk | Mitigation |
| --- | --- |
| The new planner picks other trips than today for one or two lines. | The existing planner tests stay unchanged. In the trial 1,303 trips took the same time as before. |
| A place that moves a trip on forgets to reset the patience. | One function does it, and the field that could disagree is gone. |
| Long and short ticks give different results again. | The tick is split with the patience the trip is about to get. The tick-size tests in `stop_stands.rs` keep their checks, and a new one covers a loaded trip without patience. |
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
3. **Browser flow (Playwright, real WASM):** on a New City with the West End map and Creative money, build the same network through the game's controls. Then:
   - Advance with `runtime.tick` in small steps to 8:00 on the first day and pause. Save and read as described below. The running game doesn't show single trips, and ticks alone don't save. If no trip has three lines, resume, advance a little, and save again. In the trial the first such trip started at 7:12, and about four of five later moments had one.
   - Each save in this flow: note `persistence.activeCity.savedAt`, press "Save Now", poll until it changes, as `cityLibrary.spec.ts` does, and read the IndexedDB record with that new `savedAt`. The label "saved" is not enough: a city that was just opened shows it already, and so does one where only time has passed.
   - The trip's three lines are a bus line, the metro line and another bus line.
   - Reload the page, open the city, and press "Save Now" again before time moves on. Read the record once more: it has the new `savedAt`, and the trip has the same id and the same plan.
   - Resume for six game hours and save again. That trip is gone from the record, nobody has given up, and all four lines are active.
4. **Screenshot check (browser MCP):** there is no mockup, because nothing on screen is new. In the city from check 3, capture the whole game at 1440 × 900 with nothing selected, with the metro line selected, and with a bus stop beside a station inspected. Nothing overlaps or is cut off, and the figures for waiting riders and average wait are shown. Attach the captures to the PR.
5. **The whole Playwright suite passes locally, and CI is green.**
