# CAELUM-66 — Campaign screen, goals and saved progress: design

- Plane: [CAELUM-66](https://app.plane.so/cwchanap/browse/CAELUM-66/), "Add the Campaign screen, goals and saved progress" (HPA-886 on Linear).
- Baseline: main at `87f08ea`, after the West End map, real waits, avenues, junction waits, bus lanes and driving on the left.
- Mockups: `1-chapter-select.png`, `2-goals-in-game.png`, `3-chapter-complete.png` and `6-city-library-campaign.png` on the Plane ticket. They still say 40% in goal 3; it is 50% (D3). The three pictures in this spec add states that the ticket doesn't show.
- Implementation: [plan](../plans/2026-12-31-caelum-66-campaign.md). One PR for the whole ticket.
- Still open: the pictures (CAELUM-67), the music (CAELUM-68) and the text (CAELUM-69). Everything else can be built without them, but all three should be done before the code PR starts, so that it doesn't sit open as a draft.
- The chapter was played in a throwaway copy of the core at the baseline. "Trial" marks what that showed. The trial code is not part of this PR.

## Goal

A player can start the West End chapter, follow three goals, see a results card when all are met, and keep playing the same city.

## Scope

In scope:

1. A Campaign screen with one playable chapter and three that are marked "Later".
2. Three goals, checked by the Rust core, with a goals card in the game and a results card at the end.
3. Progress that survives save and load, and a chapter mark in the saved-city list.
4. Looping chapter music with an on/off button.
5. The finished pictures, music and text from the three asset tickets.

Not in scope: maps for the later chapters, unlocking, stars or scores, difficulty levels, a way to lose, sound effects, a volume slider, music outside chapters. No migration of old saves.

## D1 — A chapter is data in the core

A new module, `chapters.rs`, holds what a chapter is and checks its goals. A chapter is a map, a start sum and a list of goals. There are three kinds of goal:

| Kind | West End value |
| --- | --- |
| One bus line serves all of these streets | Denman Street, Davie Street, Robson Street |
| Residents | 80 |
| Share of a day's finished trips made by transit | 50% |

The snapshot gets one optional `chapter` value: which chapter, and which goals have been met. An ordinary city has none, also on the West End map. Targets and the jobs hint are not saved. They are worked out from the chapter data and the city.

The chapter's id is a closed `ChapterId` type with one entry, `WestEnd`, like the type for map templates. The snapshot, the frame, the creation request and the native city store all use it, so an unknown id is refused when data is read and no later code has to deal with one.

Loading refuses a chapter that can't be right: another map, size, driving side or economy than the chapter's own, a wrong number of goals, or more transit trips than trips.

The core sends the UI what the card needs: for each goal its kind, whether it is met, the current value and the target, and for the whole chapter whether it is finished and whether growth is waiting for jobs. TypeScript only shows these values and never works a goal out again.

The chapter's texts, pictures and "Later" entries live in a TypeScript catalog, `src/domain/catalog/chapters.ts`, next to the other catalogs. The campaign screen shows start money and goals before any city exists, so the catalog repeats those few numbers. A test creates the chapter with the real WASM build and compares them.

## D2 — When goals are checked

Every six game hours, once everything that happens at that moment is done: the day is closed, the city has grown, and new residents who are due have moved in. The check also runs when nothing grew. A check directly after growth would be too early, because the first resident of a new house moves in at the same moment, but a step later.

The day and growth have to agree on when midnight is. Today a step that ends less than a millionth of a second before midnight already counts for growth but not for the day, so that day's transit share would be seen only at 06:00. A step that ends this close to a growth time is therefore moved onto it exactly, before the clock is read. Someone who arrives at 00:00 still counts for the new day.

- A goal stays met, even if the line is closed later.
- When the last goal is met, the core pauses the game at that moment. The results card can then read day, residents, share and money from the running game, and nothing extra has to be saved.

**A line serves a street** when it is an active bus line with a bus, and one of its stops lets riders on from a road tile of that street. The router already knows which lines are active and the stop already knows its road tile.

- The street tiles come from the street names on the map.
- For an avenue the tile's other half counts too.
- A tile where two streets meet belongs to the street listed first in the map. So a stop never counts for two streets.

**Trip counts.** The closed day gets two more numbers, all finished trips and those by transit. They are counted during the day next to the day's fares. Trips that nobody could make are not in the total. The Creative economy closes no day and counts nothing, so chapters are always Standard.

**The hint "Growth is waiting for jobs"** shows when at least one stop is served, there are more homes than jobs, no served stop has room for a workplace, and the residents goal is still open. It is worked out for every frame, not only every six hours. So it goes away as soon as the player zones shops near a stop, also while the game is paused.

Growth already looks for exactly this, so the hint reuses its capacities and its site search and stops at the first site it finds. Trial: in the worst case, with 11 stops and no site at all, one check took 0.06 ms in a release build. That is cheap enough at 10 updates a second.

## D3 — The transit goal is 50%

The ticket asks to set this number again, now that riders count the real wait. It should be out of reach for one bus and comfortable for four.

Trial: the plain loop on Denman, Davie, Burrard and Robson with 11 stops, on $90,000:

| Buses | Money spent | Days played | Transit share per day |
| --- | --- | --- | --- |
| 1 | $30,000 | 30 | 25 to 40%, never 50% |
| 2 | $38,000 | 20 | 37 to 52%, first over 50% on day 6 |
| 3 | $46,000 | 14 | 52% on day 3, then 47 to 59% |
| 4 | $54,000 | 20 | 54% on day 3, never under 50% after that |
| 6 | $70,000 | 10 | 58% on day 3, then 52 to 62% |

- 40% is too low: one bus reached it on day 9.
- The 11-stop loop passed 80 residents on day 3 with any number of buses, so with four buses the chapter ends at the midnight after day 3. That is well inside the ticket's "about a week".
- A loop with 6 or 8 stops stops growing at 64 residents. The jobs hint shows there from day 3 and points to the way out.

## D4 — Creating a chapter

The backend method that builds a sandbox candidate takes either a sandbox request or a chapter id. The request is a tagged type with a `kind`, like the road structures, so a wrong field still gives a clear error. The core fills in map, money, economy and driving side for a chapter. No tenth backend method is needed, and the hosts stay thin. Reset keeps the chapter and clears its goals.

The runtime gets one new operation, `startChapter`:

- **No city of that chapter yet:** build it, save it as "West End" and open it. If the name is taken, it becomes "West End 2" and so on.
- **There is one:** this is Start over. The same saved city, with its name and date of creation, gets the starting map. It is written first and opened after that, like New City.
- If Start over fails while writing, the old save and the open game stay as they are.
- If the new map was written but can't be opened, and the old game of that same city is still open, that game is no longer the open city. Otherwise the next save would put the old progress back over the new map. The list is read again, and the chapter offers Continue. An unrelated open city stays open.
- If another city is open with unsaved changes, it is saved first, as when switching cities.
- If the saved-city list can't be read, it stops with the usual message. Otherwise it could make a second city for the chapter.

Continue is the ordinary load. When it fails, the campaign screen shows the ordinary message, and Start over still works: the store reads the old record for its name and date, but nothing opens the old snapshot. A successful Start over also takes away the "Can't open" badge that the failed load left in the city list.

## D5 — Saved progress

Each saved city gets a `chapter` mark next to its name and template: the chapter's id and whether it is finished, or nothing for an ordinary city. Create writes it, and every update replaces it, in the browser and in the desktop app. The runtime takes it from the running game when it saves, and never by opening a snapshot.

**Finishing is saved at once.** Autosave runs once a minute, and only the player's own edits make the browser ask before the tab closes. Without more, a finished chapter would still read In progress for up to a minute, and could be lost. So when the running game changes to finished, the runtime marks the city as edited by the player and saves it.

- The save starts after the finishing tick and the tick doesn't wait for it, because a save itself waits for all ticks to end.
- If something else holds the gate at that moment, such as a rename, the runtime looks once more when the gate is free and saves if the finish isn't stored yet. After a failed save, autosave and the Retry button work as they do today.

Opening the campaign screen from a chapter's city with unsaved changes saves first too, in case that save failed or something else was being saved.

The campaign screen reads only the saved-city list:

| Saved city of the chapter | Badge | Buttons |
| --- | --- | --- |
| None | Ready | Start chapter |
| Not finished | In progress | Continue, Start over |
| Finished | Done | Continue, Start over |

Deleting the city returns the chapter to Ready. There is no separate progress file.

The schema goes from 21 to 22. The browser store moves to `caelum-city-saves-v17` and the native one to `cities-v17`. Older records stay where they are, unread.

## D6 — The Campaign screen

![A chapter that has been started](../assets/2026-12-31-caelum-66-saved-chapter.png)

- "Later" chapters can't be selected or started. All three use the one shared picture from CAELUM-67.
- The large picture is a capture of the real starting map. The New City picture of the West End is only 512 px and has bars, so it is too small here. Street names are not part of the capture, which is an accepted difference from the mockup.
- The OpenStreetMap credit is at the bottom left, with the same text as in New City.
- Start over asks first, in place of the two buttons:

![The question before starting over](../assets/2026-12-31-caelum-66-start-over.png)

**Ways in.** The ticket puts the Campaign button in the city library. That alone is not enough: the library shows only when no city is open, and on the very first launch the game goes straight to New City. So there are two more small buttons:

- on the New City screen of the first launch, in the free place where Cancel goes later;
- in the City panel, next to New City.

The link back at the top of the screen names where it goes: City library, New City, or the open city. `App.svelte` keeps one value for which menu is open instead of the present yes/no for New City. Like the other buttons in those two places, the new ones first store a city name that is still being typed.

Game shortcuts are off while a menu or the results card is open. That includes the space bar, which the game canvas handles by itself: behind the results card it would start the clock.

In the city list the chapter's city reads "Campaign · Vancouver" instead of its template name. In the top bar it reads "Campaign city".

## D7 — The goals card and the results card

The goals card is 300 px wide, under the top bar on the left, as in the mockup. It folds to one row:

![The folded goals card](../assets/2026-12-31-caelum-66-folded-goals.png)

- While it is open, Fit leaves room for it on the left. One function works out the left inset from the width of the map area, whether the city is a chapter, and whether the card is folded. The result travels with the board size, which every camera function already gets.
  - The canvas, the map text and the Inspector card all use it. So clicks, labels and the Inspector stay on their tiles, and street names and the Inspector are not placed under the card.
  - When the player has zoomed or moved the map, opening or folding the card leaves the map where it is, as opening a panel does today. Only a fitted map is fitted again.
  - Folded, it reserves nothing.
- In a map area under 900 px wide the card starts folded and reserves nothing when opened, as the map would get too small. This happens in a small window with a panel open.
- Whether it is folded is part of the UI state. It is not saved, and it starts fresh with each city.

The results card opens when the running game reports the chapter as finished for the first time. It covers the game like a dialog and takes the focus. Its two buttons are disabled while a save is running, because the game ignores commands during a save. "Keep playing this city" closes it and starts the clock again. "Back to campaign" opens the campaign screen with the city still loaded and paused. The chapter reads Done there, or the screen says that the city could not be saved. After a reload a finished city opens without the card, and the goals card shows three ticks.

## D8 — Music

A small module, `src/audio/chapterMusic.ts`, fetches the file, decodes it with Web Audio and loops it between the two points given in CAELUM-68's README. The loop of a plain audio element can leave a gap.

- Music plays only while a chapter's city is on screen. It stops in menus and in ordinary cities.
- It starts after the click that opens the city, so browsers allow it.
- The button sits above the zoom buttons. The choice is remembered on the device, in the same way as the last played city.
- If the file can't be played, the game goes on without music.

## Known limits

- The hint covers only missing jobs. If homes and jobs are equal and no stop has room for a home, growth stops without a hint. Trial: this happened at 72 residents when Davie was widened to an avenue along its whole length, because the second row takes building land near the stops.
- A finished chapter stays Done until Start over or delete, also when the city declines.
