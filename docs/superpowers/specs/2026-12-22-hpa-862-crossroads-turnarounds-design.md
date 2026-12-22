# HPA-862 — Hand-drawn crossroads design

- Linear: [HPA-862](https://linear.app/cwchanap/issue/HPA-862/make-hand-drawn-crossroads-work-turnarounds-joining-a-junction-real) (UAT5 H1, H2, M1, L2). It blocks HPA-948 (avenues).
- Baseline: main at `a24abb0`.
- Visual references on the ticket: `r5-cross.png` and `uat5-fix-mockups.html?screen=cross`.
- Implementation: [plan](../plans/2026-12-22-hpa-862-crossroads-turnarounds.md). One PR for the whole ticket.
- The rules below were tried in a throwaway copy of `caelum-core` before writing this. "Trial" marks what that showed. The trial code is not part of this PR.

## Goal

A cross drawn by hand with 2-Lane roads works like the Crossroads template: buses can come back from every arm, a T can become a cross, left turns look like turns, and a roundabout placed against a road end connects to it.

## Scope

In scope:

1. A turnaround at every open 2-Lane end, kept up to date after each road change.
2. Road strokes onto, through and out of automatic junctions.
3. One curved left-turn path, shared by vehicles, travel times and the drawn line.
4. Roundabout placement that connects to roads ending at its edge.
5. **Added while planning:** a save bug on main in the same road-end code (D5).

Not in scope: traffic lights, right of way, lane changing, new road types or art, new API, migrations, and a lane merge where a 2-Lane road continues as a 1-Lane road (see Known limits).

## D1 — Turnarounds are derived from the lanes

A turnaround is the bend the Crossroads template already uses: the two end tiles become two-way and gain an edge between them. The tiles are stored in the map like any other road, so routing, stop access, rendering, saves and undo need no new concept.

An end gets one when all of these hold:

- the two lane tiles sit side by side, end at the same line and point in opposite directions, with the oncoming lane on the driver's left;
- neither tile has any other connection or belongs to a structure;
- the tile behind each one is an ordinary through tile of the same lane.

The last rule covers "an arm only one tile long gets no turnaround". It also means a stand-alone 2-Lane road needs three tiles before its ends get one.

**A turnaround must never block drawing.** This is the main risk of the ticket, and the answer is order of work, not special cases in the stroke rules:

1. take every turnaround off, which gives the end tiles their arrows back from the tile behind them;
2. apply the player's change to plain lanes, with today's rules;
3. rebuild roundabout ports and automatic junctions as today;
4. put turnarounds back wherever an open end now exists.

Preview and commit run the same function, so they cannot disagree. The existing check that a stroke did not rewrite reused arrows runs between steps 3 and 4.

This lives in one small new module, `turnarounds.rs`, with two operations (take off, put back). `road.rs` is already about 1,450 lines and has a different job. The "which side is the oncoming lane" rule sits in one function there, which is what HPA-890 (driving on the left) will need.

The Crossroads template stops authoring its own bends and uses step 4. Its map stays the same.

Trial: extending a 2-Lane road from its end tile gives exactly the same map as drawing it in one stroke. On a hand-drawn cross all 56 stop-to-stop trips connect (40 fail today), a loop and a shuttle both connect, and a bus ran the loop for a full game day without stopping. The template's own tests pass unchanged.

Rejected: keeping turnarounds only in the compiled road topology. The map would stay plain, but the renderer, previews and stop access would each need to be told about them.

## D2 — Automatic junctions accept road strokes

An automatic junction tile counts as existing road that the stroke may reuse. It is not charged, and only the edges along the stroke are added. The junction is then rebuilt from its edges, as after any road change. Roundabout tiles still refuse the whole stroke, and track strokes keep their current rules.

This reverses HPA-982's "strokes onto automatic junctions fail" on purpose. Its test changes to expect success.

The preview keeps HPA-982's styling: new tiles are green, existing asphalt keeps its neutral outline. The mockup tints the junction tiles green too; the neutral outline is a deliberate difference, so that green always means "you pay for this". The cursor badge gains "Joins junction", worked out from preview data that the UI already receives.

Trial: a T becomes a cross with 2-Lane, 1-Lane and One-Way strokes in both drag directions, at the price of the new tiles only. Cutting an arm beside the cross and dragging back up to it restores the original tiles and the line.

## D3 — One path for the left turn

When a turn through a junction has its entry lane and exit lane meeting at a tile other than the entry, the path is one quadratic curve from entry to exit with that meeting tile as control point. Other turns stay as they are. Travel time does not change, and no new geometry type or renderer correction is added. Vehicles, line drawing and stored route paths all read the same path from the core today.

## D4 — A roundabout connects to roads that end at its edge

After the stamp is placed, a road tile beside one of its port positions is attached if that road ends there, pointing at the roundabout. Roads that only pass alongside are left alone. This uses the same attach step as drawing a road up to a roundabout.

A 2-Lane end is attached only when **both** lanes meet a port position. Otherwise it keeps its turnaround. Trial: attaching just one lane broke the loop on that road.

## D5 — A lane arrow needs a straight tile (save bug on main)

Found while testing D1. On main, some ordinary drawings leave a one-way tile with an edge across its own direction. The game keeps running, but loading rejects that tile (`invalidOneWayAxis`), so **the saved city can no longer be opened**. Shortest case on Small Blank Grid: a 2-Lane road from (10,12) to (10,4), then a 2-Lane road from (2,13) to (9,13), so that the two ends touch at a corner.

Rule: after every road change, a tile with an edge across its arrow is a bend and becomes two-way. This is the same form a turnaround has, and it runs just before step 4 of D1. It is in this ticket because it is the same code, and because crossing and joining 2-Lane roads is what the ticket invites players to do.

Trial: with 400 cities of random building, 252 could not be loaded on main and 0 with the rule. Random strokes hit this far more often than a person would, so read it as "easy to reach", not as a rate.

Cities already saved in that state stay unloadable. No repair is planned, in line with the project rule on development saves.

## Saves

The save format does not change, so the schema stays at 15. A city saved before this change loads, and its open ends get turnarounds at the first road change.

## Known limits

- A 2-Lane road continued with a 1-Lane or One-Way road from its end loses the turnaround, as the ticket asks, and still has no way back for the second lane. That is today's behaviour. The preview already lists the lines it would break.
- Clicking an end tile with the One-Way tool turns its arrow, as on a plain end, and the turnaround goes away with it.
- Demolishing only one lane's end tile leaves uneven ends and no turnaround until the other lane is cut too.
