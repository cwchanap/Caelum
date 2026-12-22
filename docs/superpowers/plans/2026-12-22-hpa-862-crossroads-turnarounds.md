# HPA-862 implementation plan — Make hand-drawn crossroads work

**Goal:** buses can use a hand-drawn cross, a T can become a cross, left turns curve, and roundabouts connect to road ends.
**Ticket:** [HPA-862](https://linear.app/cwchanap/issue/HPA-862/make-hand-drawn-crossroads-work-turnarounds-joining-a-junction-real) · **Design:** [spec](../specs/2026-12-22-hpa-862-crossroads-turnarounds-design.md) · **Base:** `a24abb0`

One PR. Almost all of it is in `crates/caelum-core`. There is no new API, schema bump, dependency, art or sound.

## Single-PR implementation plan

### CP1 — Bends and turnarounds (D5, D1)

- [ ] Start with a failing test for the save bug: the two-stroke case from D5 must load again from its own snapshot.
- [ ] New `turnarounds.rs` module: take turnarounds off, put them back, and the arrow-needs-a-straight-tile rule.
- [ ] Use the four-step order from D1 in every road change: strokes, direction clicks, demolishing, placing a roundabout and removing one.
- [ ] Decide "nothing changed" for a stroke by comparing the final map with the player's map, so that redrawing an existing turnaround is still refused as a no-op.
- [ ] Crossroads template: delete the authored bends and use the shared rule. The template's map must not change.
- [ ] Tests: turnaround on each of the four sides; extending in two strokes equals one stroke; cutting mid-road gives both halves a turnaround and repairing restores the map; arms of one and two tiles; removing a stop or building leaves turnarounds alone.

### CP2 — Strokes onto junctions (D2)

- [ ] Treat automatic junction tiles as reusable road in the shared contact check. Keep roundabout tiles blocked.
- [ ] Tests: T to cross for all three road types in both drag directions, with price and all movements; repair up to a cross; road through a roundabout still refused with nothing changed; preview and commit agree.
- [ ] `src/render/mapTextOverlay.ts`: "Joins junction" on the cursor badge for an accepted road stroke that touches an automatic junction, with its spoken text. One test.

### CP3 — Left-turn path (D3)

- [ ] `road_topology.rs`: the curve through a multi-tile junction. Travel times stay the same.
- [ ] Tests: all four left turns on a 2-Lane cross stay on junction and lane tiles, consecutive path steps still meet, and right turns and one-tile junctions are unchanged.

### CP4 — Roundabouts at road ends (D4)

- [ ] `roundabouts.rs`: attach roads that end at a port position after placement, with both lanes or neither for a 2-Lane end.
- [ ] Tests for both sizes: aligned end can be entered and left; an end with only one lane aligned keeps its turnaround; a road passing alongside is not attached; removing the roundabout brings the turnaround back.

### CP5 — Existing tests, browser flow and docs

- [ ] Update the eight existing tests that the trial showed must change:
  - `road_line_contact_with_automatic_junction_is_rejected_atomically` now expects success;
  - three tests that expect arrows on the outermost tiles of a 2-Lane road should check the tiles between the ends: `adjacent_same_direction_one_way_lanes_do_not_connect_laterally`, `lay_road_line_dual_bidirectional_reverse_lane_is_drag_order_invariant`, `lay_road_line_dual_bidirectional_vertical_uses_canonical_south`;
  - four tests that write an arrow onto a bend by hand, a state loading refuses, should keep their edge checks and expect a two-way tile: both ring-edge tests in `loop_with_spur_repro.rs`, `unowned_l_corner_is_reused_without_rewriting_its_arrow_or_edges`, `direction_edit_endpoints_strip_upstream_and_keep_downstream_lateral_links`.
- [ ] One new Playwright flow with the real WASM core (see acceptance 2). The two existing Crossroads cap flows in `routes.spec.ts` must pass unchanged.
- [ ] `docs/architecture.md` and `CLAUDE.md`: turnarounds are derived, automatic junctions accept road strokes, roundabouts connect to road ends.
- [ ] Run the full local gate once at the end: check, lint, format, unit tests, bundle, Playwright, and the Rust workspace tests, clippy and format.

## Risks

| Risk | Mitigation |
| --- | --- |
| A turnaround gets in the way of a later stroke. | Strokes never see one (D1). The two-strokes-equal-one test pins it. |
| A road-change path skips a step and loses or keeps a stale turnaround. | One shared sequence for all paths, plus a seeded random-building test: after each change the city loads, and taking turnarounds off and putting them back changes nothing. Keep it to a few seconds. |
| Making bends two-way opens a turn the player did not draw. | Only where the two roads were already joined on the map. The routing tests for dual crosses and T-junctions passed in the trial. |
| Curved lines look wrong when several lines share a corner. | Covered by the visual check below, with two lines on the same turn. |

## E2E acceptance criteria (MCP)

All checks are run by an agent through automated suites and browser MCP tools, on the browser build only, because nothing here is specific to the desktop app.

1. **Core flows (Rust):** on Blank Grid, two 2-Lane roads dragged across each other with one stop per arm host a loop and a shuttle, and the buses keep moving for a full game day. The tests in CP1 to CP4 pass and all CI gates are green.
2. **Browser flow (Playwright, real WASM):**
   - Draw a T with 2-Lane roads and drag the fourth arm onto it. The badge shows the price of the new tiles and "Joins junction", and releasing makes a cross.
   - Add a stop per arm and run a loop. The bus moves through a left turn.
   - Demolish the arm next to the cross. The line reports the cut, and dragging back up to the cross repairs the same line.
   - Save and load the city. The line is still connected.
3. **Visual parity (browser MCP):** at 1440 × 900, capture these with `debugCaptureFrame` and compare them with `r5-cross.png`:
   - the loop with four left turns, showing curves that stay on the asphalt and a turnaround on every arm;
   - the stroke onto the T before release;
   - the cross after release, with a turnaround on the new arm;
   - an extended road, with nothing left behind at the old end;
   - two lines sharing one left turn.

   Repeat the first capture with the Canvas2D fallback. The only accepted difference is the neutral outline on existing junction tiles (D2). Fix anything else before the PR is marked ready, and attach the captures to the PR.
