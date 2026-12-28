# CAELUM-74 implementation plan — riders count the real wait, and stops take time

**Goal:** buying another bus wins riders, and every extra stop costs a line some time.
**Ticket:** [CAELUM-74](https://app.plane.so/cwchanap/browse/CAELUM-74/) (HPA-950) · **Design:** [spec](../specs/2026-12-26-caelum-74-real-wait-stop-time-design.md) · **Base:** `49346e47` (rebased; originally `3796f98`)

One PR: `crates/caelum-core`, one line in the Lines panel with its data, and the docs. No new dependency, art or sound. Both hosts pick the change up from the core.

## Single-PR implementation plan

### CP1 — Vehicles stand at stops, and every line number counts it (D1, D2)

Movement, wait accounting and the placement of new vehicles land together. A new vehicle is often placed in the middle of a leg, and the save check refuses it there without its finished stand.

- [ ] `transit.rs`: the two stop times in one place, and one helper that says how long a leg starts with a stand.
- [ ] `model.rs`: the time a vehicle has stood, on `Vehicle`. Schema 18 in Rust and TypeScript, because CAELUM-65 took schema 17 on main; no migration. In TypeScript only the saved vehicle, `RustVehicle` in `src/runtime/backend/types.ts`, gets the field.
- [ ] Store namespaces: move `CITY_DIRECTORY` in `src-tauri/src/city_store.rs` to `cities-v13`, and `DEFAULT_DATABASE_NAME`/`DATABASE_VERSION` in `src/persistence/indexedDbCitySaveStore.ts` to `caelum-city-saves-v13`/13. Update both stores' tests; schema-17 records stay in v12, unread and untouched.
- [ ] `persistence/entities.rs`: the save check accepts a value from zero to the stand of the vehicle's own leg, and only the full stand when the vehicle is past the start of the leg. It reuses the existing "progress out of range" error.
- [ ] `transit.rs`: the vehicle stands before a service leg. People get off on arrival. They get on only at the moment the stand ends, and the boarding check at the start of `tick_vehicles` is deleted. The stand is handled before the shortcut for legs without steps. The function that tells the tick where to split reports the end of a stand as well as an arrival. Give it a name that is still true.
- [ ] `route_lifecycle.rs`: the places that put a vehicle back at the start of a leg share one reset, which also clears the time it has stood.
- [ ] `route_lifecycle.rs`: a vehicle at the start of its leg stays at the start when a road edit changes the path.
- [ ] `service_control.rs`: round trip, the position of a vehicle within its round, and the placement of new vehicles all include the stands, also on a leg without steps. Both ways to buy a vehicle, the first fleet and "Add vehicle", also set the time it has stood. "Every", the recommended fleet and the fleet quote in the route editor follow from the round trip.
- [ ] `trips.rs`: a person who waited through a piece of the tick and boards at its end is charged for it once: total wait, patience and the wait for this line.
- [ ] `trips.rs`: the substep budget gets two extra events per vehicle, and its comment says why. The rate alone is too small for a short tick in which many vehicles end their stand and also arrive.
- [ ] Tests for movement and waiting:
  - a bus stands 2 s and a train 3 s, then leaves;
  - a loop with 4 stops and a shuttle with 3 stops both stand 4 times per round;
  - a rider who arrives while the bus stands gets on, and one who arrives after it left waits for the next;
  - one person waits through a fresh 2 s stand, once in one tick of 2 s and once in two of 1 s. Right at departure both runs have the same person on the bus, 2 s more total wait, 238 s of patience left and 2 s of wait for this line. This extends the test for boarding and leaving in `trip_lifecycle`;
  - a person whose patience ends exactly at departure still gets on;
  - on a stop shared by two lines, with more people than its platform holds, a bus takes riders once per departure, also when the tick is split there. Riders of the second line must fill the platform: it holds 50, more than one bus, so a single line would not show the fault;
  - 20 trains that end their stand and arrive within one tick of 0.8 s stay inside the substep budget (on main, 20 trains that arrive within such a tick already stop a debug build);
  - two stops on one road tile each get their stand;
  - a road edit leaves a standing bus at its stop with the time it has stood, also on a loop that passes the stop again;
  - the save check refuses a stand on a turn, and a moving vehicle with an unfinished stand;
  - one long tick equals many short ones, with commuters, for a bus loop and a metro shuttle, including total wait and patience;
  - a save made while a bus stands continues the same way after loading.
- [ ] Tests for the line numbers:
  - the same road with more stops has a longer round trip;
  - on a line with legs of different length, a new vehicle lands in the middle of a leg and another one inside a stand. The city is saved right after buying, still paused, and the loaded copy continues exactly like the original. Both ways to buy are covered;
  - a new fleet is evenly spaced when one of its places falls inside a stand;
  - the round trip, and the position of a vehicle in it, are right when two stops share one road tile;
  - on a road without traffic, vehicles pass a stop at the "Every" interval on day 5 as on day 1.

### CP2 — Riders count the real wait (D3)

- [ ] `service_control.rs`: one function for the wait. The line numbers carry its result.
- [ ] `router.rs`: the planner uses it for each line of a trip and adds the stands between boarding and leaving. The fixed waits are deleted.
- [ ] Tests:
  - twice the vehicles, half the wait, for bus and metro;
  - a trip with a change counts the wait of both lines;
  - traffic on a bus line makes its wait longer;
  - a person who drives with two buses on the line takes the bus with four.

### Existing tests (part of CP1 and CP2)

In the trial, 47 existing core tests fail. The ones I looked at state the old behaviour: boarding on arrival, times without stands, the fixed wait, or schema 16. Each checkpoint corrects its own. The exception is a test that compares a trip estimate with the real ride: it turns green only in CP2, when the estimate counts the stands.

| Checkpoint | Test files |
| --- | --- |
| CP1 | `golden_sequences`, `model_wire_format`, `persistence_snapshot`, `road_cut_diagnosis`, `sandbox_factory` with `tests/fixtures/sandbox_templates.json`, `service_control` and the unit tests in `service_control.rs`, `shuttle_service`, `transit_build`, `transit_router`, `trip_lifecycle` |
| CP2 | `router_planning`, the trip estimate in `shuttle_service`, and the unit tests in `route_choice.rs` and `trips.rs` |

- A test about movement may start its vehicle with the stand finished. That vehicle has already taken its riders, so a test about boarding starts at zero and lets the stand run.
- Two fixtures need another map or fleet, because the car no longer wins there: the route choice test for unchanged traffic, and the batch test that looks for the traffic level at which people switch.
- Don't loosen a check to make it pass. A failure in a file outside this list is a bug until explained.

### CP3 — Line card and docs (D4)

- [ ] The wait in `ServiceMetrics` (`src/domain/types.ts`), `ShellServiceState` (`src/runtime/types.ts`), `runtimeSelectors.ts` and the test helper `createTestServiceMetrics`.
- [ ] `src/components/hud/panels/LinesPanel.svelte` and `src/styles.css`: "Riders wait about …" under "Every", in `--accent-deep`, only while the line is running.
- [ ] UI test: a running line shows the wait in game time, and a paused line and one without vehicles show none.
- [ ] `docs/architecture.md` and `CLAUDE.md`: the stand, the moment of boarding, the wait rule and the new schema number.
- [ ] Run the full local gate once: check, lint, format, unit tests, build, Playwright, and the Rust workspace tests, clippy and format.

## Risks

| Risk | Mitigation |
| --- | --- |
| Long and short ticks give different results. | Boarding has one fixed moment, and the tick is split there. CP1 tests it with commuters, including how long they waited. |
| One place forgets the stand, so "Every" is wrong or new vehicles bunch up. | CP1 measures real passing times against the card. |
| A real mistake hides among the many changed tests. | Each checkpoint corrects only its own files from the list, and a failure outside the list is a bug until explained. |

## E2E acceptance criteria (MCP)

An agent runs all checks through automated suites and browser MCP tools, on the browser build only. Nothing here is specific to the desktop app.

1. **Core flow (Rust, through `GameEngine`):** a medium map with a ring road, homes on one side, shops on the other, a bus loop with 8 stops, 60 commuters and 2 buses. Run one game day and keep that state. From it, run the second day twice: once after buying 2 more buses, once without. The run with 4 buses has more bus trips and fewer car trips than the run with 2. On main both runs are equal.
   - A trip counts once, when its ID with the second day in it first appears, by the way the person chose: car, or a plan with a bus.
   - The test ticks in steps shorter than the shortest trip, because finished trips disappear from the city. Before the day ends it checks that it saw as many IDs as the city's own trip counter gave out.
   - Done in `crates/caelum-core/tests/real_wait_acceptance.rs`.
2. **Standing vehicles (browser MCP, real WASM):** build a bus loop with 4 stops and deploy one bus at 1× speed. Move time with the runtime's own tick and pause, as `tests/e2e/routes.spec.ts` does, not by waiting. Take three captures: right after deploying, 1 s later, and half a second after the stand ends (2.5 s for a bus, 3.5 s for a train). The first two show it at the same place beside the stop, the third further on.
   - With each capture, read the city's time and the same vehicle's position in its leg. The second must still be inside the stand, and the third past it.
   - The first leg must have road under it, so not two stops on one road tile. Repeat with a train.
3. **Line card (browser MCP):** at 1440×900, the card of that bus line matches the [mockup](https://app.plane.so/cwchanap/browse/CAELUM-74/) (the `stops.png` attachment on the Plane ticket): "Riders wait about …" under "Every" and above "Fleet", in green, with about half the time of "Every". After adding a second bus both values roughly halve. Compare the screenshots with the mockup and attach them to the PR. The numbers differ from the mockup because the road is another one.
4. **CI is green.**
