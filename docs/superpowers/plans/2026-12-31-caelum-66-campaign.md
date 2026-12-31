# CAELUM-66 implementation plan — Campaign screen, goals and saved progress

**Goal:** a player can start the West End chapter, meet three goals, see the results card and keep playing the city.
**Ticket:** [CAELUM-66](https://app.plane.so/cwchanap/browse/CAELUM-66/) (HPA-886) · **Design:** [spec](../specs/2026-12-31-caelum-66-campaign-design.md) · **Base:** `87f08ea`

One PR: the core, the request type of both hosts, both save stores, the runtime, three new screens or cards, a small music player and the docs. No new dependency.

CP1 to CP4 don't need the asset tickets. They use short plain text, the capture of the starting map for the pictures, and a short generated tone in the music tests. CP5 needs CAELUM-67 (pictures), CAELUM-68 (music) and CAELUM-69 (text), and no stand-in may be left at the end.

**Do those three first.** Nothing blocks them, and all three are still Todo. The PR touches the save version, both stores, `App.svelte` and the game canvas, so it would conflict with most other work while it waits.

## Single-PR implementation plan

Each checkpoint ends with a green `cargo test --workspace && bun run check && bun run test`, and CP5 with the full gate.

### CP1 — Chapters and goals in the core (D1 to D4)

- [ ] `chapters.rs`: the West End chapter as data, the three kinds of goal, the check, and the jobs hint. Reuse `active_services`, `resolve_stop_access`, `map_names` and `Tile.avenue_side`. `router.rs` has to make the mode of a service readable.
- [ ] `model.rs`: the closed `ChapterId`, the optional chapter progress on the snapshot (id and met goals only), the day's trip counts next to `day_fares`, and the two counts on `ClosedDayEconomy`. Schema 22 in Rust and TypeScript.
- [ ] `trips.rs` and `operating_cost.rs`: count finished trips and transit trips where they finish, and close them with the day. Creative counts nothing.
- [ ] `trips.rs`: `advance_tick_substep` reports when a growth time was crossed. The tick loop runs the check once for it, after `apply_due_world_events`, so residents who move in at that moment count. When the last goal is met, pause and end the tick there, so that the clock stops at that moment for every tick size.
- [ ] `trips.rs`: a step that ends within `EPSILON` of a growth time ends exactly on it, before `sync_clock`. The day and growth then cross midnight together.
- [ ] `population`: `population_count` is only built for tests today. The check needs it, because the running snapshot has no residents in it.
- [ ] `growth.rs`: let the hint reuse the capacities and the site search, and stop at the first site.
- [ ] `persistence/map.rs`: refuse a chapter that doesn't match its own data, and more transit trips than trips.
- [ ] `sandbox.rs` and `engine.rs`: the creation request is a tagged type, a sandbox or a `ChapterId`. Reset keeps the chapter and clears its goals.
- [ ] `presentation.rs`: the chapter's goals with value and target, `finished`, and the hint, in the frame.
- [ ] TypeScript: the wire types, `presentationView.ts`, and both backend adapters. Still nine backend methods.
- [ ] Rust tests:
  - each goal: not met, met, and still met after the line is closed or the share drops;
  - streets: a corner stop counts for one street, both rows of a widened street count, and a metro line or a line without a bus doesn't count;
  - the chapter's street names exist on its map;
  - trip counts leave out unserved trips and start again at midnight;
  - the hint doesn't show before a stop is served, and goes away in the answer to the zoning itself, while the game is paused;
  - save and load in the middle keeps goals and counts, and reset clears them;
  - the 80th resident moves in exactly at a growth time with the other two goals met: goal, pause and the resident count change in the same tick;
  - with the transit share as the last goal, a tick that ends exactly at midnight and one that ends half an `EPSILON` before it both finish the chapter then, and `day_economy_rollover.rs` still passes;
  - one coarse tick and many fine ticks finish at the same moment with the same snapshot;
  - loading refuses a chapter with the wrong map, economy or number of goals;
  - an ordinary West End city has no chapter.
- [ ] Two Rust tests for the balance, with the loop from the table below: four buses finish within 7 days, and one bus doesn't meet goal 3 in 10 days. With ticks of 10 seconds a game day takes a bit over a second in a debug build.

### CP2 — Saved progress and starting a chapter (D4, D5)

- [ ] `citySaveStore.ts` with its three TypeScript stores, and `city_store.rs`: the `chapter` mark in the record, the list entry, create and update. Update replaces the old mark, and rename keeps it. Cover it once in the shared store contract test.
- [ ] Stores: `caelum-city-saves-v17` with version 17, and `cities-v17`, with the tests that check that old records stay untouched.
- [ ] `workingSaveRuntime.ts`: `startChapter`, for a new city and for Start over. The free name uses `findDuplicateCityName`, like New City. The runtime's host gets a way to ask the running game for its mark, and every save sends it.
- [ ] `createGameRuntime.ts`: when an accepted update changes the chapter from not finished to finished, mark the city as edited by the player, open the results card and start the save without waiting for it inside the tick. If the gate is taken, check once when it is released. This belongs beside the check for the end-of-day message, and the open card is part of `UiState`.
- [ ] `workingSaveRuntime.ts`: when Start over has written the new map but can't open it, let go of the open city if it is the same one.
- [ ] Runtime tests: the name gets a number when it is taken; Start over keeps the id, name and date of creation; another unsaved city is saved first; a failed list read or write changes nothing; the last goal is saved at once, without waiting for autosave; if that save fails, the leave prompt stays on; Start over on a finished chapter clears the mark; a tick that finishes the chapter while a rename holds the gate is still saved, once; when Start over is written but not opened, a following Save can't bring the old progress back, and an unrelated open city stays open.
- [ ] Native round trip in `src-tauri/src/lib.rs`, with the mock webview and temporary store that are there: build the chapter by its id, create the record, list it, update it as finished, read it and restore it. All through IPC.

### CP3 — The Campaign screen and the ways to it (D6)

- [ ] `src/domain/catalog/chapters.ts`: texts, pictures, start money and goal numbers of the West End, and the three "Later" entries. Test it against a chapter from the real WASM build.
- [ ] `CampaignScreen.svelte`: chapter list, details, the three states, the question before Start over, errors, and the map credit.
- [ ] A capture of the real starting map for the large picture, taken with `debugCaptureFrame` as the art README describes, and listed there.
- [ ] `App.svelte`: one value for the open menu instead of `showNewCity`. Shortcuts are off in every menu. Opening the campaign from a chapter's city with unsaved changes saves first. A successful Start over clears the city's failed-load mark and message.
- [ ] The three buttons: `CityLibraryScreen.svelte`, `NewCityScreen.svelte` on first launch, and `CityPanel.svelte`. The library and the panel use their existing steps that first store a name being typed.
- [ ] `CityList.svelte` and `Topbar.svelte`: the campaign labels.
- [ ] UI tests: each state shows its badge and buttons, "Later" can't be started, Start over needs the second click, each way in leads back to where it came from, a failed Continue followed by Start over leaves no "Can't open" badge, and a name being typed isn't lost.

### CP4 — Goals card, results card and music (D7, D8)

- [ ] `GoalsCard.svelte`: goals, progress bars, hint, and fold.
- [ ] `uiState.ts`: whether the card is folded, with a third value for "not chosen yet", which folds it by itself under 900 px.
- [ ] `boardTransform.ts`: a left inset as part of the board size, and one function that works it out. It has four users: `createGameHost.ts`, `MapTextOverlay.svelte`, `InspectPanel.svelte` with `inspectorPlacement.ts`, and `GoalsCard.svelte`.
  - `MapTextOverlay.svelte`: the inset also limits where street names and the cursor label may go.
  - `inspectorPlacement.ts`: the inset also moves the left edge of the free area.
  - `createGameHost.ts`: a new inset goes through `rebaseForResize`, like a new size. The canvas itself doesn't change size then, so no resize event comes.
- [ ] `ChapterResultsCard.svelte`: opens when the running game changes from not finished to finished, never on load. It holds the focus until a button is pressed. Its buttons are disabled while a save is running, and "Keep playing" sends an explicit "not paused" instead of a toggle. While the card is open, `onTogglePause` in `createGameRuntime.ts` does nothing, so the space bar can't start the clock.
- [ ] `tests/e2e/helpers.ts`: `boardView` also reads the chapter and the fold state, and the helper works out the inset with the same function from the measured canvas width. Without this every click with an open card misses its tile.
- [ ] `src/audio/chapterMusic.ts` and the button above the zoom buttons in `GameCanvas.svelte`. The choice is stored like `src/ui/lastPlayedCity.ts`.
- [ ] Tests: a click on the map hits the same tile that is drawn there, with the left inset and without it; map text and the Inspector card stay with their tile; a zoomed map doesn't move when the card is folded or opened; both buttons of the results card wait for a slow save and then work, also when it failed; space does nothing behind the results card, also after a click beside it; the results card doesn't return after a load; music starts, stops and stays off with a fake audio context.

### CP5 — Final assets and docs

- [ ] Pictures from CAELUM-67, music and loop points from CAELUM-68, and text from the Campaign page of the Notion wiki. That page may still say 40% in goal 3. If so, correct it there first, then copy.
- [ ] `CLAUDE.md` and `docs/architecture.md`: the campaign is back, `chapters.rs`, the chapter mark in the saved list, schema 22, the v17 stores, and the music module. Remove the sentence that calls a campaign a future decision.
- [ ] The new Playwright flow (acceptance 3). Then run the full local gate once: check, lint, format, unit tests, build, Playwright, and the Rust workspace tests, clippy and format. Playwright doesn't run on pull requests, so the local run is the one that counts.

## Risks

| Risk | Mitigation |
| --- | --- |
| The PR waits as a draft for the asset tickets and conflicts with other work. | Do CAELUM-67, 68 and 69 first. If the code has to start earlier, merge main in after each checkpoint. |
| A later change to waits or speeds makes the transit goal too easy or impossible. | The balance test plays the loop with one and with four buses on every run. |
| The left inset is missed in one camera function, and clicks land beside the tile. | It is part of the board size that all of them already take. CP4 tests clicks and map text together. |
| Start over destroys a city by mistake. | It asks first, and the new map is built before the old save is replaced. |
| The clock stops at a different moment with large ticks. | CP1 compares coarse and fine ticks. |

## E2E acceptance criteria (MCP)

An agent runs all checks through automated suites and browser MCP tools, with the browser build for everything on screen. The desktop app shares the core and the screens. Its own save store changes, so one native round trip covers that part.

1. **Core (Rust):** all tests of CP1 pass, with the balance test.
2. **Desktop (Rust, `src-tauri`):** the native round trip of CP2 passes.
3. **Browser flow (Playwright, real WASM):**
   - With no saved city, open the Campaign screen from New City and start the West End. The top bar shows $90,000 and "Campaign city", and the goals card shows three open goals.
   - With the open goals card, place the first stop with a real click and check its tile. Fold the card and do the same with the second stop.
   - Build the rest of the loop from the table below with four buses and start the clock. Goal 1 is ticked at the next six-hour mark.
   - Let the days pass with `runtime.tick`, as `routes.spec.ts` does. In real time they would take about 15 minutes.
   - Before the last goal is met, save, reload the page and choose Continue. Goals and progress are the same as before.
   - Play on until the chapter is finished. The clock stops and the results card shows the same day, residents and money as the top bar. Space doesn't start the clock, "Keep playing this city" does.
   - Start over. The campaign screen says In progress, with the same city name and $90,000 again. Build the loop and finish once more, and press "Back to campaign" at once. The screen says Done, without waiting for autosave, and still does after a reload.
   - Delete the city. The chapter says Ready.
   - With another city named "West End", the chapter's city is called "West End 2".
   - An ordinary New City on the West End map has no goals card, no music button and no chapter mark.
4. **Visual parity (browser MCP):**
   - Compare with the mockups on the [Plane ticket](https://app.plane.so/cwchanap/browse/CAELUM-66/) at 1440 × 900: campaign screen, city library, goals card, results card. Accepted differences: 50% instead of 40%, the final pictures and text, no street names in the large picture, and the real city on the map.
   - Compare with the three pictures in the spec: the started chapter, the question before Start over, and the folded goals card.
   - At 1280 × 720 and 1024 × 768 every button of the campaign screen, the first-launch New City screen and the results card is inside the window. The goals card doesn't cover the zoom and music buttons.
   - With the open goals card, select a building near the left edge of the map, both fitted and zoomed in. The Inspector points at it and isn't under the card.
   - Fit with the open goals card leaves the whole map to its right. With the folded card the map is centred again.
   - Capture the map with `debugCaptureFrame`, and repeat the goals card capture with the Canvas2D fallback.
   - Attach the captures to the PR.
5. **Music (browser MCP):**
   - Play the final file through two loop ends in an offline audio context, with the module's own loop points. There is no silent gap and no jump at either end.
   - Turn the music off, reload and continue the chapter. It stays off. Turn it on, and it stops when the campaign screen opens.
6. **CI is green.**

The loop was played in the throwaway core. Each stop touches one street.

| Line (Loop) | Stops in order | Cost |
| --- | --- | --- |
| Davie, Burrard, Robson, Denman | (6, 26), (17, 26), (28, 26), (41, 26), (53, 20), (53, 11), (50, 2), (34, 2), (17, 2), (3, 11), (3, 20) | $30,000 with one bus, $54,000 with four |

With four buses it had 85 residents and a 54% share at the midnight after day 3, so the results card should open there.
