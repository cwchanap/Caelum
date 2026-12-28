# CAELUM-74 — Riders count the real wait, and stops take time: design

- Plane: [CAELUM-74](https://app.plane.so/cwchanap/browse/CAELUM-74/), "Make riders count the real wait, and make stops take time" (HPA-950 on Linear). Nothing blocks it. CAELUM-66 (campaign goals) waits for it.
- Baseline: main at `3796f98`.
- Mockup: the `stops.png` attachment on the [Plane ticket](https://app.plane.so/cwchanap/browse/CAELUM-74/).
- Implementation: [plan](../plans/2026-12-26-caelum-74-real-wait-stop-time.md). One PR for the whole ticket.
- The core rules were tried in a throwaway copy of `caelum-core` at the baseline. "Trial" marks what that showed. The trial code is not part of this PR.

## Goal

Buying another bus wins riders, and every extra stop costs a line some time. Today neither is true: a rider always counts 90 s of waiting for a bus and 120 s for a train, and stopping is free.

## Scope

In scope:

1. A bus stands 2 s and a train 3 s at every stop of its line.
2. That time counts in everything built on travel time: round trip, "Every", recommended fleet, spacing of new vehicles, the fleet quote in the route editor, and rider estimates.
3. When people choose how to travel, they count half the line's interval as the wait, for the first line and for a change to a second one.
4. One line on the line card: "Riders wait about 41 min".

Not in scope: longer stops when many people get on, holding buses to even out gaps, timetables, skipping empty stops, trips with three lines, and how long people are willing to wait. No migration of old saves.

## D1 — A vehicle stands before it leaves a stop

A line is a chain of legs. **Every leg from one stop to the next starts with a stand at its first stop.** The turn at the end of a shuttle is a leg of its own and has no stand. This gives the ticket's counts without a special case: a loop with 4 stops stands 4 times per round, a shuttle with 3 stops also 4 times.

- The two times are constants, kept together in `transit.rs`.
- The vehicle remembers how long it has stood at its current stop. The value starts at zero on every new leg, and wherever an edit or repair puts a vehicle back at the start of a leg.
- The value stays within the leg's own stand: zero on a turn, and always the full stand once the vehicle has moved off. The save check rejects anything else.
- A leg with no road of its own still has its stand. That happens when two stops share one road tile.
- A vehicle at the very start of its leg stays there when a road edit gives the leg a new path. Today the edit looks for the nearest point on the new path. On a loop that passes its first stop again, this can move the vehicle to the end of the leg. It already happens on main to a bus deployed while paused, and stands would make it common.
- This value is part of a save, so the schema goes from 17 to 18 because CAELUM-65 took schema 17 on main. The browser store moves to `caelum-city-saves-v13` and the native one to `cities-v13`; schema-17 records stay in their v12 stores, unread and untouched. The value is not sent to the UI, which has no use for it. The renderers already draw a vehicle that doesn't move.
- A standing vehicle counts as a change in the city. Otherwise the tick would throw the elapsed time away and the vehicle would never leave.
- A standing bus doesn't hold up cars, because buses are not part of the road traffic today either.

Rejected: a pretend first step in the path for the stand. Paths are also used for drawing, costs and road repairs, and all of them would have to skip it.

## D2 — People get off on arrival and on at departure

Today both happen at the moment a vehicle arrives. With a stand they separate:

- **Off:** when the vehicle arrives, as today.
- **On:** once, at the moment the stand ends, in the order of the queue. Whoever reaches the stop while the bus stands there still gets on. This is the only place where people get on, so the check for a vehicle about to leave at the start of a tick goes away. With both, a bus could board twice at one departure, because the tick is split exactly there. A vehicle whose stand is already complete has taken its riders.

**Whoever gets on has waited up to that moment, and that wait counts once.** Vehicles move before trips are counted, and a person who has just boarded is no longer "waiting". Without a rule, the last piece of the wait is lost, and its size depends on the tick: a person who waits through a 2 s stand would be charged 0 s in one tick of 2 s, and 1 s in two ticks of 1 s. So a person who was waiting at the start of the piece and boards at its end is charged for it in all three places: the total wait, their remaining patience and the wait for this line. Two rules stay as they are. If patience runs out at the exact moment of departure, the person still gets on. And nobody walks in the piece of time in which they got off.

Boarding at one fixed moment has two benefits:

- **Long and short ticks agree by design.** The end of the stand becomes one of the moments at which a tick is split, next to the arrival. Boarding during the whole stand would depend on how often the game looks. For example, when a stop is over its room, people move up only at the next look.
- **The estimate adds up.** The wait runs until the bus leaves, and the ride starts there. So a ride counts the stands at the stops in between, and not the one where the rider gets on.

Trial: one game day run in ticks of 0.1, 0.7, 1, 3.3, 30 and 150 s ended with the same trips, vehicle positions and passengers, and the same total wait and remaining patience up to rounding. This was checked for 60 and 300 commuters on a bus loop and on a metro loop. Shuttle positions agreed too, including two stops that share one road tile. In a bus loop and a metro loop without traffic, vehicles passed a stop at the interval the card shows, over 5 game days.

## D3 — The wait is half the real interval

One function in `service_control.rs` gives the wait: round trip, divided by the vehicles on the line, divided by two. The trip planner and the line card both use it, so the card shows exactly what riders count.

- The round trip already follows road traffic for buses. The planner therefore refreshes the wait together with the ride times.
- There is no lower or upper limit.
- The fixed 90 s and 120 s are removed.

Trial, a ring road with 8 stops and 60 commuters, trips on the second day. Two vehicles run on the first day, and the extra ones are bought at its end:

| Buses on day 2 | Main: car / bus | Trial: car / bus |
| --- | --- | --- |
| 2 | 54 / 49 | 49 / 54 |
| 4 | 54 / 49 | 33 / 70 |
| 8 | 54 / 49 | 30 / 74 |

The round trip on that line grew from 132 to 148 s. A tick in rush hour took no longer than on main (3 to 4 ms with 400 commuters and 40 buses, native release build).

## D4 — The line card

The line sits under "Every" and above "Fleet", in green: "Riders wait about 41 min". The green is `--accent-deep`, because the lighter `--accent` has too little contrast for small text on the card (3.97 to 1, against 4.88). It uses the game clock, like "Every".

It shows only while the line is running, because only then does "Every" show a time. Rust sends the wait with the other line numbers. The UI does not halve the interval itself, so the rule stays in one place.

## Known limits

- **The wait is an average.** "Add vehicle" puts the new one in the middle of the largest gap, so 3 vehicles are not evenly spaced. Traffic also pushes buses together, as it does today: on main, three buses planned 44 s apart were 9 to 148 s apart in a busy trial city. Some riders then wait longer than they counted. Holding buses back is the later ticket named in "Not in scope".
- **A line with one bus attracts more riders than it can carry.** Half of a 140 s interval is less than the old fixed 90 s. In the trial 5 to 15 of about 220 trips were not served with a single bus, against 13 on main. A second bus removed them all.
- **Existing lines may recommend one more vehicle,** because the round trip is longer. The ticket expects this.
