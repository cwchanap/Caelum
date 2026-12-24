# CAELUM-72 implementation plan — 4-lane avenues

**Goal:** a faster main road, and widening a street by dragging along it while its lines keep running.
**Ticket:** [CAELUM-72](https://app.plane.so/cwchanap/browse/CAELUM-72/) (HPA-948) · **Design:** [spec](../specs/2026-12-24-caelum-72-avenues-design.md) · **Base:** `6555e2a`

One PR. The rules are in `crates/caelum-core`. `src/` gets the drawing, names and messages. There is no new host method, dependency, art or sound. The schema goes to 16.

Each checkpoint updates the tests it changes and ends with the tests of the area it touched passing.

## Single-PR implementation plan

### CP1 — Avenue type and driving time (D1, D2)

- [ ] New `avenues.rs` with the pair rule, and `avenue_side` on the tile. `lane_pair` moves there from `turnarounds.rs`. The shared road-change sequence works the field out last.
- [ ] `sandbox.rs`: Crossroads and Small Town call the shared step instead of its parts.
- [ ] `persistence/map.rs`: `normalize_shell` works the field out again, for loading and saving.
- [ ] `engine.rs`: add the field to `tile_layer_changed` and to the check that a tick changes no road fields.
- [ ] Preview tiles carry the field: `AuthoredRoadTilePreview` in `preview.rs` and `src/runtime/backend/types.ts`.
- [ ] `road_topology.rs`: driving time from the tile the vehicle leaves, and for junctions from the road it comes from. Roundabouts keep the street time.
- [ ] Schema 16 in the core, TypeScript types and fixtures. Regenerate the reviewed sandbox fixture and check that only the new field and the version differ. `non_default_tiles` in `sandbox_factory.rs` lists road fields by hand, so add it there.
- [ ] Tests: the four rows of "The lanes decide the type" in the mockup; two avenues side by side pair correctly; one side demolished leaves a one-way street; the same trip is faster on an avenue; a roundabout takes the same time as before; a preview that turns a one-way street into half of an avenue includes that street's tiles; a city saved with a wrong or missing `avenue_side` loads with the right one.

### CP2 — Narrowing (D4)

- [ ] Take narrowings off and put them back together with turnarounds. Recognise them by what lies behind each tile, as in D4, never by shape alone. Join end tiles that have a side street, before the final junction rebuild.
- [ ] Tests: a street, a one-way street and a crossing after the avenue's end; an end one tile past a side street; a side street and a crossing avenue drawn onto a narrow end afterwards; both directions stay connected in each. Also a piece of 3 tiles with a side street in the middle.
- [ ] Tests that streets stay streets: two parallel two-way streets with joined ends, where one goes on, keep all their tiles through a later road change. The same beside a crossing street.
- [ ] Extend the seeded random-building test in `turnarounds.rs` with streets and one-way streets, so its three checks also cover narrowings and the stored side. Add a fourth check: cities built only from streets have no avenue tiles and no arrows.

### CP3 — Widening (D3)

- [ ] `road.rs`: streets along an avenue stroke take the arrow of their row before the contact check. Refuse old streets in both rows, and a stroke with no room to narrow.
- [ ] Avenue strokes are all or nothing, in preview and commit, with causes in the order of D3: map edge, blocked tile, room to narrow, money.
- [ ] Rejections: `blocked_reason` with the value for a bus stop, and the new "no room to narrow" code, in Rust and TypeScript. Check stops before buildings. If CAELUM-62 has landed first, use its field.
- [ ] Tests, each in preview and commit:
  - widening the middle of a street with a running shuttle keeps it connected for a full game day, costs only the new tiles, and Undo restores the map;
  - dragging along the empty row widens to that side;
  - widening across side streets, up to a crossing and up to a street corner;
  - a refused stroke leaves map and budget unchanged: stop in one row, too little money, map edge, two tiles between streets, a lane of another avenue;
  - a bus terminal in the way reports a stop;
  - a stroke that is both blocked and too expensive reports the block, and one with no room to narrow never asks for money.
- [ ] Existing tests that change. Update each to the new rule, and don't loosen it:
  - `road_authoring.rs`: `dual_reverse_lane_overlap_preview_and_commit_share_rejection_and_footprint` and `dual_reverse_lane_road_contact_rejects_before_forward_authoring` used a street as the obstacle. `two_way_drag_repairs_a_gap_in_a_dual_carriageway` now reports five changed tiles, because the gap's ends had narrowings.
  - `transit_build.rs`: `lay_road_line_dual_bidirectional_skips_building_occupied_reverse_tile` becomes "refused as a whole". `lay_road_line_dual_bidirectional_rejects_occupied_reverse_lane_atomically` needs another obstacle.

### CP4 — Drawing (D5)

- [ ] `src/render/webgpu/mapBatch.ts`: one helper for open sides and corners that knows the avenue side, used by the map and the preview. Then yellow and dashed lines, the cut corner, arrows only on one-way streets, and junction arms without a grey line or grass notch where an avenue meets them. Canvas2D paints the same batch and needs no code of its own.
- [ ] `src/render/colors.ts`: the yellow of the centre line.
- [ ] `src/render/webgpu/overlayBatch.ts`: the preview as in the table in D5. This touches the green tiles, the patch and outline of reused streets, and the arrows.
- [ ] Render tests: no gap and no kerb between the two sides, also beside a junction; the yellow line sits on the shared edge only, with two avenues side by side; arrows on one-way streets only; the tile centre of a narrowing is on asphalt; a narrowing's corner is cut and a turnaround's is not; the preview over a reused street has no bar in the middle, no arrow and no gap.
- [ ] Visual check before CP5 starts: acceptance 3 for the map, without the Build panel. Fix what it finds here.

### CP5 — Names, messages and docs (D6)

- [ ] `buildGroups.ts`, `mapTextOverlay.ts` and `rejectionMessages.ts`. The widening price in the Avenue text and the Street price come from one constant in `buildGroups.ts`. `BuildPanel.svelte` does not change.
- [ ] Tests that contain the old names: `tests/e2e/handDrawnCross.spec.ts`, `tests/ui/buildPanel.test.ts`, `tests/ui/appShell.test.ts`, `tests/render/mapTextOverlay.test.ts`, `tests/runtime/roadDirectionFeedback.test.ts` and `tests/runtime/gameRuntime.test.ts`.
- [ ] `docs/architecture.md` and `CLAUDE.md`: road types follow from the lanes, narrowings are derived like turnarounds, avenue strokes are all or nothing, schema 16.
- [ ] One new Playwright flow (acceptance 2). Then run the full local gate once: check, lint, format, unit tests, build, Playwright, and the Rust workspace tests, clippy and format.

## Risks

| Risk | Mitigation |
| --- | --- |
| Widening cuts a line without warning. | The preview already names lines it would break. The connection tests in CP2 and CP3 cover the shapes a player draws. |
| Drawing is the one part that was not tried, and the preview has several layers. | D5 says what each tile shows while dragging. CP4 ends with the visual check, before anything is built on top. |
| A narrowing beside a junction is taken for a street, or a street for a narrowing. | D4 gives the rule and the reason it is safe. CP2 tests both, and the random-building test covers street-only cities. |
| `avenue_side` goes stale after some road change. | One shared step sets it for every path. The random-building test checks that working it out again changes nothing. |
| Faster avenues shift numbers in timing tests. | In the trial only the reviewed sandbox fixture changed in the core tests. Fix expected values only where the road really is an avenue. |
| All-or-nothing breaks test setups that draw avenues over obstacles or along the map edge. | Move the stroke in the setup. Don't add an exception. |

## E2E acceptance criteria (MCP)

An agent runs all checks through automated suites and browser MCP tools, on the browser build only. Nothing here is specific to the desktop app.

1. **Core flows (Rust):** the tests in CP1 to CP3 pass, including the shuttle that runs for a full game day on a street widened in the middle. All CI gates are green.
2. **Browser flow (Playwright, real WASM):**
   - Draw a street with two stops and a running line. Drag an avenue along its middle, across one side street. Before release, the chip shows "Avenue" with the price of the new tiles only. After release, the line is still connected and its bus moves in both directions.
   - Undo last build brings the street back. Widen again, save and load. The avenue and the line are still there.
   - Put a stop beside the street and drag an avenue over it. "A stop is in the way." appears, and the budget does not change.
   - Demolish one side of the avenue. The other side is a one-way street.
   - Search the Build panel, chip and messages used above for "1-Lane" and "2-Lane". There is no match.
3. **Visual parity (browser MCP):** at the end of CP4 for the map, and again at the end for everything. At 1440 × 900, capture the map with `debugCaptureFrame` and compare it with the mockup:
   - the drag before release;
   - the avenue after release, with both narrowings and the side street crossing;
   - the Build panel with Avenue selected, as a page screenshot.

   Also capture what the mockup does not show: two avenues crossing, an avenue corner, a turnaround, two avenues side by side, and a one-way street left after demolishing. There must be no grass gap, stray kerb or broken yellow line. Repeat the captures of the drag and after release with the Canvas2D fallback.

   The only accepted differences are those listed in D5 of the spec and the old Build icons. Fix anything else before the PR is marked ready, and attach the captures to the PR.
