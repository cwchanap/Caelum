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
3. One curved left-turn path, shared by vehicles, travel times and the drawn line, including two or more lines that share the turn.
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
3. rebuild automatic junctions as today;
4. clear arrows that no longer fit their tile (D5);
5. run the existing check that a stroke did not rewrite the arrows of tiles it reused;
6. put turnarounds back wherever an open end now exists;
7. record each roundabout's ports from the finished map, once;
8. for a stroke, compare the final map with the player's map and refuse it if nothing changed.

Step 4 before step 5 means a stroke can never quietly remove the arrow of a road it only passes over. Trial: over 10,000 random strokes, the two possible orders of steps 4 and 5 accepted the same strokes and gave the same maps, so this order costs the player nothing.

The ports come last because they depend on the arrows. Today they are recorded before arrows can change. A One-Way stroke that ends sideways at a roundabout would then connect to it on the map, but vehicles could not use the connection until some later road change. Trial: 154 of 5,596 random changes left such a stale port with the ports recorded first, and none with them recorded last.

**Track is not a road change.** Laying track never runs this sequence, in the preview or on release. Today the track preview goes through the road rebuild and the commit does not. In a city saved before this change, a track preview would then show turnarounds and rerouted lines that releasing does not produce (reproduced in the trial). The track preview returns its result before the road steps.

Steps 3, 4, 6 and 7 are needed in four places: road strokes, placing a roundabout, and the two ways of removing one. They become one shared sequence that all four call, so preview and release always agree. The Crossroads template uses step 6.

This lives in one small new module, `turnarounds.rs`, with two operations (take off, put back). `road.rs` is already about 1,450 lines and has a different job. The "which side is the oncoming lane" rule sits in one function there, which is what HPA-890 (driving on the left) will need. The module also answers "which two tiles form an open 2-Lane end", and D4 uses that answer instead of working it out again.

The Crossroads template stops authoring its own bends and uses step 6. Its map stays the same.

Trial: extending a 2-Lane road from its end tile gives exactly the same map as drawing it in one stroke. On a hand-drawn cross all 56 stop-to-stop trips connect (40 fail today), a loop and a shuttle both connect, and a bus ran the loop for a full game day without stopping. The template's own tests pass unchanged.

Rejected: keeping turnarounds only in the compiled road topology. The map would stay plain, but the renderer, previews and stop access would each need to be told about them.

## D2 — Automatic junctions accept road strokes

An automatic junction tile counts as existing road that the stroke may reuse. It is not charged, and only the edges along the stroke are added. The junction is then rebuilt from its edges, as after any road change. Roundabout tiles still refuse the whole stroke, and track strokes keep their current rules.

This reverses HPA-982's "strokes onto automatic junctions fail" on purpose.

The preview keeps HPA-982's styling: new tiles are green, existing asphalt keeps its neutral outline. The mockup tints the junction tiles green too; the neutral outline is a deliberate difference, so that green always means "you pay for this". 
The cursor badge gains "Joins junction". It shows when all of these hold:

- the preview is an accepted road-laying stroke (not demolishing, a roundabout, track or a direction click);
- at least one of the preview's **changed** tiles belongs to an automatic junction that is on the map now.

Changed tiles are the right signal, in both directions. A stroke that starts inside a junction, ends on one, or stops on the tile beside one lists the junction's tiles as changed, because the junction gains an arm. A stroke that only runs over a junction along an existing arm lists them as skipped, and joins nothing. A brand-new crossing on plain road gets no label.

Trial: a T becomes a cross with 2-Lane, 1-Lane and One-Way strokes in both drag directions, at the price of the new tiles only. Cutting an arm beside the cross and dragging back up to it restores the original tiles and the line.

## D3 — One path for the left turn

When a 90° turn runs through a junction, the path is one quadratic curve from entry to exit, with the tile where the entry lane and exit lane meet as control point. This applies only when that tile is ahead of the entry, before the exit, and part of the junction. In every other case the turn stays the straight line it is today, which covers right turns on a 2-Lane cross and one-tile junctions.

The guard matters on uneven junctions, which D2 makes easier to draw. Trial: in 400 cities of random strokes, about 5% of the 90° turns had a meeting tile behind the entry, past the exit or off the junction.

Travel time does not change and no new geometry type is added. Vehicles, line drawing and stored route paths all read the same path from the core today.

### Lines that share a turn

The renderer draws lines that share a road side by side, 4 px apart. On straight roads each line keeps one fixed side of the map: the first line is always south on east-west roads and always west on north-south roads. The offset for curves (`offsetBezier`) gets this wrong for 90° curves. Measured with today's code on the new left turns:

| Turn | Today | Rule below |
| --- | --- | --- |
| East to north | one crossing, lines squeezed | one crossing, lines meet |
| South to east | one crossing **and** a 4 px break at the exit | no crossing, lines meet |
| West to south | a 4 px break at the exit | one crossing, lines meet |
| North to west | lines squeezed | no crossing, lines meet |

Rule: each end of a 90° curve is offset to the side that the straight road at that end uses, and the control point is moved by both offsets together, so the gap stays even around the corner.

East to north and west to south keep one crossing. It follows from the fixed sides on straight roads: the southern line has to become the western one. Keeping one side through the whole curve removes the crossing, but then the lines miss the next straight by 4 px on exactly these two turns, and nothing covers that break. Avoiding both would mean changing how lines are ordered on every road, which is not part of this ticket.

**What this covers.** Lines meet exactly as long as the same lines share the road before, through and after the turn. Where another line joins or branches off at the junction, the group gets larger or smaller and every line in it moves by 2 px at that point. For example, two lines that turn left while a third goes straight step 2 px sideways where the curve starts. Lines do the same today wherever a line joins or leaves, and it stays that way: lining up splits and merges is not part of this ticket.

Two effects outside the junction:

- Roundabout curves use the same function and have the same 4 px breaks today. The rule closes them too. U-turn curves keep their current offset.
- The side of a straight road is decided by comparing coordinates as text, so "10" sorts before "9" and two shared lines swap sides for one tile between 9 and 10 (and 99 and 100). The Crossroads arms pass there. Comparing numbers fixes it.

## D4 — A roundabout connects to roads that end at its edge

After the stamp is placed, a road tile beside one of its port positions is attached if that road ends there and runs straight at that edge of the roundabout. The lane direction does not matter: two-way, towards and away all count. Roads that only pass alongside are left alone. This uses the same attach step as drawing a road up to a roundabout.

A 2-Lane end is attached only when **both** lanes meet a port position. Otherwise it keeps its turnaround. The pair comes from the turnaround module (D1). Trial: attaching just one lane broke the loop on that road.

## D5 — A lane arrow needs a straight tile (save bug on main)

Found while testing D1. On main, some ordinary drawings leave a one-way tile with an edge across its own direction. The game keeps running, but loading rejects that tile (`invalidOneWayAxis`), so **the saved city can no longer be opened**. Shortest case on Small Blank Grid: a 2-Lane road from (10,12) to (10,4), then a 2-Lane road from (2,13) to (9,13), so that the two ends touch at a corner.

Rule: after every road change, a tile with an edge across its arrow is a bend and becomes two-way. This is the same form a turnaround has, and it is step 4 of D1. It is in this ticket because it is the same code, and because crossing and joining 2-Lane roads is what the ticket invites players to do.

Trial: with 400 cities of random building, 252 could not be loaded on main and 0 with the rule. Random strokes hit this far more often than a person would, so read it as "easy to reach", not as a rate.

Cities already saved in that state stay unloadable. No repair is planned, in line with the project rule on development saves.

## Saves

The save format does not change, so the schema stays at 15. A city saved before this change loads, and its open ends get turnarounds at the first road change.

## Known limits

- A 2-Lane road continued with a 1-Lane or One-Way road loses the turnaround, as the ticket asks, and still has no way back for the second lane. That is today's behaviour. The preview already lists the lines it would break.
- A One-Way road that continues a 2-Lane road must start on the tile **after** the end. Starting on the end tile itself is refused as too close to the other lane, and the turnaround stays. The game already refuses this stroke today, because One-Way roads must keep their distance from parallel lanes, and that rule does not change. A 1-Lane road can start on either tile.
- Clicking an end tile with the One-Way tool turns its arrow, as on a plain end, and the turnaround goes away with it.
- Demolishing only one lane's end tile leaves uneven ends and no turnaround until the other lane is cut too.
