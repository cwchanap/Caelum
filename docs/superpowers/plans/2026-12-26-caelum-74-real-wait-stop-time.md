# CAELUM-74 implementation plan — riders count the real wait, and stops take time

**Goal:** buying another bus wins riders, and every extra stop costs a line some time.
**Ticket:** [CAELUM-74](https://app.plane.so/cwchanap/browse/CAELUM-74/) (HPA-950) · **Design:** [spec](../specs/2026-12-26-caelum-74-real-wait-stop-time-design.md) · **Base:** `3796f98`

One PR: `crates/caelum-core`, one line in the Lines panel with its data, and the docs. No new dependency, art or sound. Both hosts pick the change up from the core.

## Single-PR implementation plan

### CP1 — Vehicles stand at stops (D1, D2)

- [ ] `transit.rs`: the two stop times in one place, and one helper that says how long a leg starts with a stand.
- [ ] `model.rs`: the time a vehicle has stood, on `Vehicle`. Schema 17 in Rust and TypeScript, no migration. The save check accepts only a finite value between zero and the vehicle's stop time.
- [ ] `transit.rs`: the vehicle stands before a service leg, people get off on arrival and on at departure. The function that tells the tick where to split reports the end of a stand as well as an arrival. Give it a name that is still true.
- [ ] `route_lifecycle.rs`: the places that put a vehicle back at the start of a leg share one reset, which also clears the time it has stood.
- [ ] `trips.rs`: the substep budget still covers two events per stop, because a stand is longer than the shortest leg. Update its comment.
- [ ] Tests:
  - a bus stands 2 s and a train 3 s, then leaves;
  - a loop with 4 stops and a shuttle with 3 stops both stand 4 times per round;
  - a rider who arrives while the bus stands gets on, and one who arrives after it left waits for the next;
  - one long tick equals many short ones, with commuters, for a bus loop and a metro shuttle;
  - a save made while a bus stands continues the same way after loading.

### CP2 — The stand counts in every line number (D1)

- [ ] `service_control.rs`: round trip, the position of a vehicle within its round, and the placement of new vehicles all include the stands. "Every", the recommended fleet and the fleet quote in the route editor follow from the round trip.
- [ ] Tests:
  - the same road with more stops has a longer round trip;
  - a new fleet is evenly spaced when one of its places falls inside a stand;
  - on a road without traffic, vehicles pass a stop at the "Every" interval on day 5 as on day 1.

### CP3 — Riders count the real wait (D3)

- [ ] `service_control.rs`: one function for the wait. The line numbers carry its result.
- [ ] `router.rs`: the planner uses it for each line of a trip and adds the stands between boarding and leaving. The fixed waits are deleted.
- [ ] Tests:
  - twice the vehicles, half the wait, for bus and metro;
  - a trip with a change counts the wait of both lines;
  - traffic on a bus line makes its wait longer;
  - a person who drives with two buses on the line takes the bus with four.

### CP4 — Existing tests

In the trial, 47 existing core tests fail. All of them state the old behaviour: boarding on arrival, times without stands, the fixed wait, or schema 16. They are in `golden_sequences`, `model_wire_format`, `persistence_snapshot`, `road_cut_diagnosis`, `router_planning`, `sandbox_factory`, `service_control`, `shuttle_service`, `transit_build`, `transit_router`, `trip_lifecycle`, and the unit tests of `service_control`, `route_choice` and `trips`.

- [ ] Correct each one to the new rule in the checkpoint that changes it. Where a test only needs a vehicle that is about to leave, start it with its stand finished instead of changing all its times.
- [ ] Two fixtures need another map or fleet, because the car no longer wins there: the route choice test for unchanged traffic, and the batch test that looks for the traffic level at which people switch.
- [ ] Don't loosen a check to make it pass.

### CP5 — Line card and docs (D4)

- [ ] `domain/types.ts`, `runtimeSelectors.ts` and `LinesPanel.svelte`: "Riders wait about …" under "Every", only while the line is running.
- [ ] UI test: a running line shows the wait in game time, and a paused line and one without vehicles show none.
- [ ] `docs/architecture.md` and `CLAUDE.md`: the stand, the moment of boarding, the wait rule and the new schema number.
- [ ] Run the full local gate once: check, lint, format, unit tests, build, Playwright, and the Rust workspace tests, clippy and format.

## Risks

| Risk | Mitigation |
| --- | --- |
| Long and short ticks give different results. | Boarding has one fixed moment, and the tick is split there. CP1 tests it with commuters. |
| One place forgets the stand, so "Every" is wrong or new vehicles bunch up. | CP2 measures real passing times against the card. |
| A real mistake hides among the many changed tests. | CP4 says why each one changes. A failure outside that list is a bug until explained. |

## E2E acceptance criteria (MCP)

An agent runs all checks through automated suites and browser MCP tools, on the browser build only. Nothing here is specific to the desktop app.

1. **Core flow (Rust, through `GameEngine`):** a medium map with a ring road, homes on one side, shops on the other, a bus loop with 8 stops, 60 commuters and 2 buses. Run one game day, buy 2 more buses, and run a second day. Run it again without buying. On the second day the run with 4 buses has more bus trips and fewer car trips than the run with 2. On main both runs are equal.
2. **Standing vehicles (browser MCP, real WASM):** build a bus loop with 4 stops and deploy one bus at 1× speed. Two captures taken 1 s apart while it stands show it at the same place beside the stop, and a third one 2 s later shows it further on. Repeat with a train.
3. **Line card (browser MCP):** at 1440×900, the card of that bus line matches the [mockup](../assets/2026-12-26-caelum-74-stops-mockup.png): "Riders wait about …" under "Every" and above "Fleet", in green, with about half the time of "Every". After adding a second bus both values roughly halve. Compare the screenshots with the mockup and attach them to the PR. The numbers differ from the mockup because the road is another one.
4. **CI is green.**
