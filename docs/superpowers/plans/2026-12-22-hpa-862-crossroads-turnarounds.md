# HPA-862 implementation plan — Make hand-drawn crossroads work

**Goal:** buses can use a hand-drawn cross, a T can become a cross, left turns curve, and roundabouts connect to road ends.
**Ticket:** [HPA-862](https://linear.app/cwchanap/issue/HPA-862/make-hand-drawn-crossroads-work-turnarounds-joining-a-junction-real) · **Design:** [spec](../specs/2026-12-22-hpa-862-crossroads-turnarounds-design.md) · **Base:** `a24abb0`

One PR. Most of it is in `crates/caelum-core`, plus the cursor badge and the drawing of shared lines in `src/render`. There is no new API, schema bump, dependency, art or sound.

Each checkpoint updates the tests it changes and ends with the core tests passing. CP2 and CP3 also run the render tests they touch.

## Single-PR implementation plan

### CP1 — Bends and turnarounds (D5, D1)

- [ ] Start with a failing test for the save bug: the two-stroke case from D5 must load again from its own snapshot.
- [ ] New `turnarounds.rs` module: take turnarounds off, put them back, and the arrow-needs-a-straight-tile rule.
- [ ] One shared sequence with the exact order from D1, used by all four places that rebuild roads today: `road.rs`, `roundabouts.rs`, and both roundabout removals in `transit.rs`. Roundabout ports are recorded once, from the finished map.
- [ ] Track previews return before the road steps, so they match what releasing does.
- [ ] Decide "nothing changed" for a stroke by comparing the final map with the player's map, so that redrawing an existing turnaround is still refused as a no-op.
- [ ] Crossroads template: delete the authored bends and use the shared rule. The template's map must not change.
- [ ] Tests: turnaround on each of the four sides; extending in two strokes equals one stroke; cutting mid-road gives both halves a turnaround and repairing restores the map; arms of one and two tiles; removing a stop or building leaves turnarounds alone; removing a roundabout by click and by drag brings them back.
- [ ] Tests for the review cases, each in preview and commit:
  - a One-Way stroke from (9,4) to (9,8) beside a compact roundabout at (10,8) gives a two-way port at once, and an unrelated edit does not change it;
  - an unrelated track drag in a city with plain 2-Lane ends changes only the track tiles, and the ends stay plain until the next road change;
  - from a 2-Lane road ending at (10,7), a One-Way stroke starting at (10,7) is refused with the turnaround intact, and one starting at (11,7) works.
- [ ] Update the seven existing tests this changes:
  - three expect arrows on the outermost tiles of a 2-Lane road and should check the tiles between the ends: `adjacent_same_direction_one_way_lanes_do_not_connect_laterally`, `lay_road_line_dual_bidirectional_reverse_lane_is_drag_order_invariant`, `lay_road_line_dual_bidirectional_vertical_uses_canonical_south`;
  - delete `unowned_l_corner_is_reused_without_rewriting_its_arrow_or_edges`, which tests a state that loading refuses;
  - in `direction_edit_endpoints_strip_upstream_and_keep_downstream_lateral_links` and both ring-edge tests in `loop_with_spur_repro.rs`, keep the edge checks and replace the hand-written arrow on a bend with a check that the bend is two-way.

### CP2 — Strokes onto junctions (D2)

- [ ] Treat automatic junction tiles as reusable road in the shared contact check. Keep roundabout tiles blocked.
- [ ] Tests: T to cross for all three road types in both drag directions, with price and all movements; repair up to a cross; road through a roundabout still refused with nothing changed; preview and commit agree.
- [ ] Update `road_line_contact_with_automatic_junction_is_rejected_atomically`: its stroke lies entirely on existing road, so it is still refused, now as "nothing changed" instead of "blocked". Keep it as that check under a fitting name. The T-to-cross tests above cover joining.
- [ ] `src/render/mapTextOverlay.ts`: "Joins junction" on the cursor badge with the exact rule from D2, and its spoken text. Tests: shown for a stroke onto a T; not shown when demolishing an arm, for a new crossing on plain road, or for a stroke that only runs over a junction.

### CP3 — Left-turn path (D3)

- [ ] `road_topology.rs`: the curve through a multi-tile junction, with the guard from D3. Travel times stay the same.
- [ ] `src/render/routeGeometry.ts`: the offset rule for 90° curves and the number comparison from D3.
- [ ] Tests: all four left turns on a 2-Lane cross stay on junction and lane tiles, consecutive path steps still meet, and right turns and one-tile junctions are unchanged. One uneven junction whose lanes meet off the asphalt keeps the straight line.
- [ ] Render tests, using the real line groups (`buildCorridorGroups` and `presentationForRoute`) across approach, curve and exit: when the same two lines share all of it, they meet at both ends of all four left turns and around a roundabout, with crossings only where D3 lists them; they keep their sides from tile 9 to 10. Lines that split or merge at the junction are out of scope (D3). The existing Bézier offset test changes its control point, because its curve is also a 90° one.

### CP4 — Roundabouts at road ends (D4)

- [ ] `roundabouts.rs`: attach roads that end at a port position after placement, with both lanes or neither for a 2-Lane end, using the pair lookup from `turnarounds.rs`.
- [ ] Tests for both sizes: aligned end can be entered and left; an end with only one lane aligned keeps its turnaround; a road passing alongside is not attached; removing the roundabout brings the turnaround back.

### CP5 — Browser flow and docs

- [ ] One new Playwright flow with the real WASM core (see acceptance 2). The two existing Crossroads cap flows in `routes.spec.ts` must pass unchanged.
- [ ] `docs/architecture.md` and `CLAUDE.md`: turnarounds are derived, automatic junctions accept road strokes, roundabouts connect to road ends.
- [ ] Run the full local gate once at the end: check, lint, format, unit tests, bundle, Playwright, and the Rust workspace tests, clippy and format.

## Risks

| Risk | Mitigation |
| --- | --- |
| A turnaround gets in the way of a later stroke. | Strokes never see one (D1). The two-strokes-equal-one test pins it. |
| A road-change path skips a step and loses or keeps a stale turnaround. | One shared sequence for all paths, plus a seeded random-building test: after each change the city loads, taking turnarounds off and putting them back changes nothing, and recording the ports again changes nothing. Keep it to a few seconds. |
| Making bends two-way opens a turn the player did not draw. | Only where the two roads were already joined on the map. The routing tests for dual crosses and T-junctions passed in the trial. |
| The new line offset changes how shared lines look at roundabouts. | The render tests check that lines meet there, and the visual check includes one. |

## E2E acceptance criteria (MCP)

All checks are run by an agent through automated suites and browser MCP tools, on the browser build only, because nothing here is specific to the desktop app.

1. **Core flows (Rust):** on Blank Grid, two 2-Lane roads dragged across each other with one stop per arm host a loop and a shuttle, and the buses keep moving for a full game day. The tests in CP1 to CP4 pass and all CI gates are green.
2. **Browser flow (Playwright, real WASM):**
   - Draw a T with 2-Lane roads and drag the fourth arm onto it. The badge shows the price of the new tiles and "Joins junction", and releasing makes a cross.
   - Add a stop per arm and run a loop. The bus moves through a left turn.
   - Demolish the arm next to the cross. The line reports the cut, and dragging back up to the cross repairs the same line.
   - Save and load the city. The line is still connected.
3. **Visual checks (browser MCP):** at 1440 × 900, capture the map with `debugCaptureFrame`.

   Compare with the three panels of `r5-cross.png`:
   - the loop with four left turns, showing curves that stay on the asphalt and a turnaround on every arm;
   - the stroke onto the T before release;
   - the cross after release, with a turnaround on the new arm.

   `debugCaptureFrame` leaves out the cursor badge, which is ordinary page content above the map. So while the mouse button is still down, also check the badge's exact price and "Joins junction" text, sample the road pixels, and attach a page screenshot. `roadRepair.spec.ts` already does this for a repair stroke, so reuse its approach in the Playwright flow above.

   Check against the rules in the spec, since the mockup does not show these:
   - an extended road, with nothing left behind at the old end;
   - two lines sharing all four left turns, and two lines through a roundabout, with no breaks.

   Repeat the first capture with the Canvas2D fallback. The only accepted difference is the neutral outline on existing junction tiles (D2). Fix anything else before the PR is marked ready, and attach the captures to the PR.
