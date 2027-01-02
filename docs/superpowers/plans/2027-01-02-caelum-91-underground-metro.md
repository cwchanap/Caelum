# CAELUM-91 implementation plan — Run the metro underground

**Goal:** track runs below everything, only stations take room on the surface, and the player can see and remove what is underground.
**Ticket:** [CAELUM-91](https://app.plane.so/cwchanap/browse/CAELUM-91/) · **Design:** [spec](../specs/2027-01-02-caelum-91-underground-metro-design.md) · **Base:** `e7f73da`

One PR: the core rules, one new action on both hosts, the Build item, the underground view in both renderers, the save version and the docs. No new dependency, no new art, and nothing to wait for.

## Single-PR implementation plan

Each checkpoint ends with its own tests green. The full gate runs once, at the end of CP4.

### CP1 — Track and stations in the core (D1, D2, D5)

- [ ] `transit.rs`: track on any tile inside the map. Stations on empty land with track below, and not on a bus stop. What is on the tile is checked before track. `buildings.rs` has a second copy of the station rule, so change both.
- [ ] The code `stationNeedsEmptyLand` in `rejection.rs` and `types.ts`, with its message and its short form at the cursor in `rejectionMessages.ts`.
- [ ] `transit.rs`: a Track stroke that builds nothing because the money doesn't reach the first new tile is refused with the budget code, like a single purchase. Today it is refused as an invalid stroke, and the message then looks for a cause on the surface. Strokes over existing track only stay free, and partly paid strokes stay allowed.
- [ ] `placementValidation.ts` and the growth hint in `runtimeSelectors.ts`: the same rules and the same order as the core.
- [ ] Remove the track conditions from zoning, buildings, growth, stop anchors, roundabouts and junction forming, and from the load checks in `persistence/`. `track_conflicts_with_structure` goes away.
- [ ] `persistence/`: loading refuses a station that isn't on empty land with track.
- [ ] Remove the single-tile `layTrack` action.
- [ ] Schema 23 in Rust and TypeScript. Stores `caelum-city-saves-v18` with version 18, and `cities-v18`.
- [ ] Rust tests:
  - one stroke under a building, a junction, a roundabout, a stop and water lays and charges every new tile, and the city loads again;
  - each kind of surface build works on tiles with track, and city growth builds there;
  - a station is refused on a street with track and without it, both times with the new code, and on a house without track the house is named;
  - a station is refused on a bus stop above track, and `placementParity.test.ts` checks the same tile;
  - with $499, a stroke from existing track into water or under a house is refused for the money, in the preview and in the build;
  - a metro line under buildings runs and carries riders, and keeps running after save and load.
- [ ] Replace the old tests. In the trial 19 core tests failed. Most state the old rules: delete or turn them around. Some only place a station on a street in their setup: move it beside the street. `driving_side_mirror_tests.rs` and `model_wire_format.rs` also use the removed action and the schema number.

### CP2 — Remove track (D3)

- [ ] `transit.rs`, `intent.rs`, `engine.rs`, `preview.rs`, `build_undo.rs`: the `removeTrack` action, its preview, and its place beside Demolish for Undo. Demolish no longer touches track. `preview.rs` has its own list of removals that don't name a cause: add the action there too. Its preview returns no road tiles, as for Track; otherwise green road strokes appear on the red preview.
- [ ] `rejection.rs`: the blocked reason `station`, set by `removeTrack` itself and not by the general search for what is in the way. Text in `rejectionMessages.ts`.
- [ ] The wire types, and the drag tool everywhere Demolish's drag is listed: `createGameHost.ts`, `uiState.ts`, `roadMutations.ts` and `createGameRuntime.ts`. A single click or tap removes one tile. Still nine backend methods.
- [ ] `overlayBatch.ts` and `mapTextOverlay.ts`: the preview is red like Demolish's, and plain hovering shows no refusal.
- [ ] `buildGroups.ts` and `BuildPanel.svelte`: the item after Track, with the Track picture (there is no file of its own to look up) and a red cross badge. It says "1×1 · Free". Key 2, so the later items move by one and the hint says 1–5. T stays for Track. The active badge says "Removing".
- [ ] Texts: Track's description, and the message for a single tap, which still says to avoid buildings and junctions.
- [ ] Tests: Demolish across a street, a house and a stop above a tunnel leaves all track; Remove track leaves the surface; track under a station stays; the preview names the line that breaks; a drag over water or a house without track doesn't speak of building; the preview is red, and a cut below a connected street returns the tile and the broken line but no road tiles; one click removes one tile; Undo after Remove track has nothing to undo.

### CP3 — The underground view (D4)

- [ ] `src/render/webgpu/`: one new module with the question "is the view on?" and the drawing of veil and tunnels. `overlayBatch.ts` draws it below previews and lines.
- [ ] `transitBatch.ts` and `vehicleInstances.ts`: the strengths and the order of rules from the spec. Stop faces and the marks at stops have their own strength today, and station rings take that of their line, so each needs its own change. The key that decides when lines are drawn again has to include the view.
- [ ] `mapBatch.ts`, `spriteLayers.ts`, `spriteAtlas.ts`: no rail pictures, and no special case for rail edges in the atlas. Delete the two files and their lines in the art README. Tests that count atlas layers or expect rails change with it: `spriteAtlas`, `webgpuMapBatch`, `webgpuOverlayBatch` and `webGpuHost`.
- [ ] `overlayBatch.ts`: a Track preview doesn't mark existing track red, and still marks tiles the money doesn't reach. A refused preview lists the whole stroke as changed, so existing track has to be read from the map.
- [ ] `overlayBatch.ts` and `mapTextOverlay.ts`: in the underground view, no marks for broken parts or crowded stops of a selected bus line, and no text beside them.
- [ ] Tests: the view for each tool and for a metro draft, and off for a bus draft and a selected metro line; line and train strengths; with a bus line selected underground, all of it is very faint and the metro is not; a selected bus line with a missing stop shows its marks and text in the normal view only, and a broken metro line in both; a refused $499 stroke leaves its first tile, which has track, unmarked; stations at full strength with any line selected, in both views; lines are drawn again when only the tool changes; the tunnel joins straight, corner, T and single tiles; the Canvas2D fallback draws the same batch.

### CP4 — Docs and full gate

- [ ] `CLAUDE.md` and `docs/architecture.md`: track is below the surface and nothing blocks it, stations need empty land, Demolish and Remove track, the underground view, schema 23 and the v18 stores.
- [ ] The new Playwright flow (acceptance 2), and the existing metro flows in `routes.spec.ts`, `trackTouch.spec.ts`, `mapSprites.spec.ts` and `canvasFallback.spec.ts` adjusted to the new rules. The last two share `transitSpriteScene.ts` and `oneWayTrackArrows.ts`: rail checks become tunnel checks, and the test for one-way arrows above rails goes, because nothing is drawn over them now.
- [ ] Run the full local gate once: check, lint, format, unit tests, build, Playwright, and the Rust workspace tests, clippy and format. Playwright doesn't run on pull requests, so the local run is the one that counts.

## Risks

| Risk | Mitigation |
| --- | --- |
| A surface rule still refuses a tile with track. | CP1 builds every kind of thing above track. The parity test covers the TypeScript copy. |
| A new way to place two things on one tile makes a city that can't be loaded. | The core test for a station on a stop, and the parity test. |
| Lines keep the strength of the old view after a tool change. | The key for drawing lines includes the view, with a test for it. |
| The player doesn't find the tunnels in the normal view. | Lines and trains stay visible, only fainter, and the Track tool shows every tunnel. |

## E2E acceptance criteria (MCP)

An agent runs all checks through automated suites and browser MCP tools. The browser build is enough, because both hosts share the core and the screens. The native store only changes its folder name, which its Rust tests cover.

1. **Core and native store (Rust):** all workspace tests pass, with the new ones from CP1 and CP2.
2. **Browser flow (Playwright, real WASM):** on a New City with the West End map and Standard money:
   - Drag Track from (2, 33) to (2, 20). No tile is refused, and the money falls by $7,000. Drag on to (50, 20): 48 new tiles for $24,000.
   - Drag from (26, 20) to (26, 8), under the houses at (26, 15) and (26, 19). The preview says $6,000 and shows no red tile, and the build costs the same.
   - In a second city, the same but Creative, lay the same track and place stations at (6, 20), (23, 20) and (40, 20). One at (9, 20), on Bidwell Street, is refused with the text about empty land. So is one at (9, 23), a street tile without track.
   - Create and run a metro line over the three stations. Advance two full days with `runtime.tick` in small steps, and look at the trains after each step. At least once a train of this line has `passengerCount` above 0. Trips can't be counted here, because Creative doesn't count them. One day is too short: in the trial the first riders boarded on the second day. At the end the line is active and not broken.
   - Demolish the house at (26, 19) and the street tile at (15, 20). The track count is the same, and the line still runs.
   - Place a house and a bus stop on free tiles above the track.
   - Save, reload the page and open the city. Track, stations and line are the same, and the line is active and connected.
   - Drag Remove track over (30, 20) to (32, 20). The preview names the line, and after the release the track is gone and the line shows as broken. The surface is unchanged. Remove track on the station tile alone is refused with the text about the station.
3. **Visual parity (browser MCP):**
   - Repeat the five views of the mockup on the [Plane ticket](https://app.plane.so/cwchanap/browse/CAELUM-91/) at 1440 × 900 and compare them: the Track tool with a held stroke, Remove track in the Build panel, a metro line being drawn, the line selected after saving, and the normal view. Use `debugCaptureFrame` for the map.
   - Repeat the Track tool view and the normal view with the Canvas2D fallback.
   - At 1024 × 768 all five Transit items are inside the Build panel.
   - Attach the captures to the PR.
4. **The whole Playwright suite passes locally, and CI is green.**
