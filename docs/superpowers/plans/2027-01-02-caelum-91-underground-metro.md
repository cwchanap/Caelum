# CAELUM-91 implementation plan — Run the metro underground

**Goal:** track runs below everything, only stations take room on the surface, and the player can see and remove what is underground.
**Ticket:** [CAELUM-91](https://app.plane.so/cwchanap/browse/CAELUM-91/) · **Design:** [spec](../specs/2027-01-02-caelum-91-underground-metro-design.md) · **Base:** `e7f73da`

One PR: the core rules, one new action on both hosts, the Build item, the underground view in both renderers, the save version and the docs. No new dependency, no new art, and nothing to wait for.

## Single-PR implementation plan

Each checkpoint ends with its own tests green. The full gate runs once, at the end of CP4.

### CP1 — Track and stations in the core (D1, D2, D5)

- [ ] `transit.rs`: track on any tile inside the map. Stations on empty land with track below.
- [ ] Remove the track conditions from zoning, buildings, growth, stop anchors, roundabouts and junction forming, and from the load checks in `persistence/`. `track_conflicts_with_structure` goes away.
- [ ] `persistence/`: loading refuses a station that isn't on empty land with track.
- [ ] Remove the single-tile `layTrack` action.
- [ ] Schema 23 in Rust and TypeScript. Stores `caelum-city-saves-v18` with version 18, and `cities-v18`.
- [ ] Rust tests:
  - one stroke under a building, a junction, a roundabout, a stop and water lays and charges every new tile, and the city loads again;
  - each kind of surface build works on tiles with track, and city growth builds there;
  - a station is refused on a street and without track;
  - a metro line under buildings runs and carries riders, and keeps running after save and load.
- [ ] Replace the old tests. In the trial 19 core tests failed. Most state the old rules: delete or turn them around. Some only place a station on a street in their setup: move it beside the street.

### CP2 — Remove track (D3)

- [ ] `transit.rs`, `intent.rs`, `engine.rs`, `preview.rs`, `build_undo.rs`: the `removeTrack` action, its preview, and its place beside Demolish for Undo. Demolish no longer touches track.
- [ ] `rejection.rs`: the blocked reason `station`, with its text in `rejectionMessages.ts`. Also the text for a station on a street.
- [ ] The wire types and the drag tool in TypeScript. Still nine backend methods.
- [ ] `buildGroups.ts` and `BuildPanel.svelte`: the item after Track, with the Track picture and a red cross badge. Key 2, so the later items move by one and the hint says 1–5. T stays for Track. The active badge says "Removing".
- [ ] Texts: Track's description, and the message for a single tap, which still says to avoid buildings and junctions.
- [ ] Tests: Demolish across a street, a house and a stop above a tunnel leaves all track; Remove track leaves the surface; track under a station stays; the preview names the line that breaks; Undo after Remove track has nothing to undo.

### CP3 — The underground view (D4)

- [ ] `src/render/webgpu/`: one new module with the question "is the view on?" and the drawing of veil and tunnels. `overlayBatch.ts` draws it below previews and lines.
- [ ] `transitBatch.ts` and `vehicleInstances.ts`: the strengths from the table in the spec. The key that decides when lines are drawn again has to include the view.
- [ ] `mapBatch.ts`, `spriteLayers.ts`, `spriteAtlas.ts`: no rail pictures. Delete the two files and their lines in the art README.
- [ ] `placementValidation.ts` and the growth hint in `runtimeSelectors.ts`: the same rules as the core. `placementParity.test.ts` compares them.
- [ ] `overlayBatch.ts`: a Track preview doesn't mark existing track red.
- [ ] Tests: the view for each tool and for a metro draft, and off for a bus draft and a selected metro line; line and train strengths; lines are drawn again when only the tool changes; the tunnel joins straight, corner, T and single tiles; the Canvas2D fallback draws the same batch.

### CP4 — Docs and full gate

- [ ] `CLAUDE.md` and `docs/architecture.md`: track is below the surface and nothing blocks it, stations need empty land, Demolish and Remove track, the underground view, schema 23 and the v18 stores.
- [ ] The new Playwright flow (acceptance 2), and the existing metro flows in `routes.spec.ts`, `trackTouch.spec.ts` and `mapSprites.spec.ts` adjusted to the new rules.
- [ ] Run the full local gate once: check, lint, format, unit tests, build, Playwright, and the Rust workspace tests, clippy and format. Playwright doesn't run on pull requests, so the local run is the one that counts.

## Risks

| Risk | Mitigation |
| --- | --- |
| A surface rule still refuses a tile with track. | CP1 builds every kind of thing above track. The parity test covers the TypeScript copy. |
| Lines keep the strength of the old view after a tool change. | The key for drawing lines includes the view, with a test for it. |
| The player doesn't find the tunnels in the normal view. | Lines and trains stay visible, only fainter, and the Track tool shows every tunnel. |

## E2E acceptance criteria (MCP)

An agent runs all checks through automated suites and browser MCP tools. The browser build is enough, because both hosts share the core and the screens. The native store only changes its folder name, which its Rust tests cover.

1. **Core and native store (Rust):** all workspace tests pass, with the new ones from CP1 and CP2.
2. **Browser flow (Playwright, real WASM):** on a New City with the West End map and Standard money:
   - Drag Track from (2, 33) to (2, 20). No tile is refused, and the money falls by $7,000. Drag on to (50, 20): 48 new tiles for $24,000.
   - Drag from (26, 20) to (26, 8), under the houses at (26, 15) and (26, 19). The preview says $6,000 and shows no red tile, and the build costs the same.
   - In a second city, the same but Creative, lay the same track and place stations at (6, 20), (23, 20) and (40, 20). One at (9, 20), on Bidwell Street, is refused with the text about empty land.
   - Create and run a metro line over the three stations. Let a day pass with `runtime.tick`. Trips were finished, and the line is not broken.
   - Demolish the house at (26, 19) and the street tile at (15, 20). The track count is the same, and the line still runs.
   - Place a house and a bus stop on free tiles above the track.
   - Save, reload the page and open the city. Track, stations and line are the same.
   - Drag Remove track over (30, 20) to (32, 20). The preview names the line, and after the release the track is gone and the line shows as broken. The surface is unchanged. Remove track on the station tile alone is refused with the text about the station.
3. **Visual parity (browser MCP):**
   - Repeat the five views of the mockup on the [Plane ticket](https://app.plane.so/cwchanap/browse/CAELUM-91/) at 1440 × 900 and compare them: the Track tool with a held stroke, Remove track in the Build panel, a metro line being drawn, the line selected after saving, and the normal view. Use `debugCaptureFrame` for the map.
   - Repeat the Track tool view and the normal view with the Canvas2D fallback.
   - At 1024 × 768 all five Transit items are inside the Build panel.
   - Attach the captures to the PR.
4. **The whole Playwright suite passes locally, and CI is green.**
