# CAELUM-92 — Let riders change lines twice: design

- Plane: [CAELUM-92](https://app.plane.so/cwchanap/browse/CAELUM-92/), "Let riders change lines twice".
- Baseline: main at `6217150`.
- Implementation: [plan](../plans/2027-01-02-caelum-92-two-changes.md). One PR for the whole ticket.
- No mockup: no button, panel or picture changes.
- The rules were tried in a throwaway build. "Trial" marks what it showed. The trial code is not part of this PR.

## Goal

A rider can take a bus to the metro and another bus after it. Today a trip has at most two lines, so the metro only helps people who can walk to a station at one end.

## Scope

In scope:

1. Trips with up to three lines, of any kind and in any order.
2. A planner that works ride by ride instead of from a list of all trips.
3. Patience that counts for each wait.
4. Schema 24 and new store names.

Not in scope: showing a rider's trip on the map, counts of changes at a stop, transfer fares, timetables, holding a vehicle for a connection, and driving to a station. No migration of old saves.

## D1 — Up to three rides

The fastest trip wins, as today. It can now hold three rides, each on another line than the one before it. Taking the first line again after the metro is allowed: a long loop can serve both ends.

- **Limit:** one constant, three rides. Bus, metro, bus is the case that matters, and each further ride adds another wait.
- **No penalty for changing.** A change already costs the walk between the stops and the wait for the next line.
- **Equal times:** fewer rides win, and walking wins over any ride. Between trips with the same number of rides, the first ride decides: the lower line id, then the earlier place to get on and to get off in the line's order. If the first rides are the same, the second ride decides, and so on. That is today's order, apart from fewer rides coming first.

Nothing after the planner changes. Walking, boarding, riding, fares, the transit share and the load check already take a trip with any number of legs. A trip still pays one fare when it arrives.

## D2 — Plan by rounds over the stops

Today `RoutePlanner` lists every ride and every pair of rides before the first person is planned, and then goes through the whole list for each person. With seven lines and 39 stops that list has 256,512 entries. A third ride would multiply it again, so the list goes.

The planner keeps the best arrival for **each stop of each line**, for one round per ride. Two lines that share a stop have an entry each. With one entry per stop, a slightly later arrival by another line would be lost, and with it a change that only that line allows, because the next ride has to be on a different line.

1. Start with the walk from home to each entry.
2. For each ride of each line: arrival = time at the boarding stop + wait + ride. Keep the best per entry.
3. Walk from each entry to the entries of other lines. At a shared stop that walk is zero. That is the start of the next round.
4. After every round, compare the best arrival plus the last walk with the best trip so far.

Three rounds give the best trip with up to three rides, and the way back through the kept choices gives its legs. So the result is the best trip, not an estimate of it.

The walks between stops are worked out once per batch. Ride times and waits stay cached as today and are refreshed when traffic changes. Services are sorted by line id.

The order of the loops can't decide ties. It would compare the last ride first. So every entry also carries its rides so far as a small fixed-size key of line, place to get on and place to get off. It is compared only when two times are exactly equal: for an arrival, for the best change into an entry, and for the final trip.

This replaces `RouteShape`, its two variants and its identity keys. The count of listed trips in `RouteChoiceBatchStats` has no meaning any more and goes too.

Trial:

| | Today | By rounds, 2 rides | By rounds, 3 rides |
| --- | --- | --- | --- |
| Prepare, 7 lines and 39 stops | about 50 ms per batch | under 0.1 ms | under 0.1 ms |
| Plan one person | about 2 ms | about 0.005 ms | about 0.01 ms |
| 20,000 people at once, 8 lines | 1.8 s | not run | 0.2 s |

With two rides, all 1,303 trips compared took the same time as today. Of the core tests, only the one that counts listed trips failed with the new planner.

## D3 — Each wait has its own patience

A rider gives up after 240 s of waiting. Today that is one budget for the whole trip. With three waits it runs out too often: the planner promises a fast trip, and the person gives up at the last stop.

From now on patience starts again at 240 s whenever a trip moves on to its next leg, and when its plan is thrown away because a line was edited or removed. So a rider who waits 200 s for the bus still has 240 s for the train.

Then the separate counter for the wait on the current leg, `current_leg_wait_seconds`, always equals 240 s minus the patience left. It goes, together with its load check and the tolerance that check needs. The health of a line reads the wait from the patience, with the helper `elapsed_wait_seconds` that the metrics already use.

- **One place moves a trip to its next leg** and resets its patience. Today seven places reset the counter by hand.
- **A rider who boards and gets off in the same piece of time** keeps full patience for the next wait. The wait before boarding still goes into the total once.
- **Who boards first changes, for the better.** People with the least patience left board first. Today that puts riders who waited at an earlier stop ahead of people who have waited longer at this one. From now on it is first come, first served at each stop. The code for it stays.
- **The tick has to know about the new patience beforehand.** It is split at the moment a person gives up, and that moment is worked out before the trip moves on to its next leg. For a trip that is about to start a leg or to get a new plan, it has to use the full 240 s and not the patience left over. Otherwise a loaded trip with no patience left gives up at the end of a long tick, and after 240 s in short ones.
- **Unchanged:** the 240 s, the trip deadline, and the "low patience" mark of a line with its limit of 60 s. That mark still matters for lines with a target interval of 180 s or more.
- **The average wait** in the top figures now covers only the wait at the current stop, not earlier ones of the same trip. It is also worked out again when a line edit sends waiting riders back to planning. Today that happens only when time moves on, so after an edit on pause the top bar still shows the wait of people who no longer wait. The total wait doesn't change.

Trial, a Large grid city with one metro line and four bus lines, four vehicles each. People who gave up in the first four days:

| | One patience per trip | Patience per wait |
| --- | --- | --- |
| Up to 2 rides | 99 | 37 |
| Up to 3 rides | 160 | 44 |

## D4 — Saves

Schema 24, `caelum-city-saves-v19` with version 19, and `cities-v19`. The trip loses a field and its patience changes meaning.

## What the player gets

Trial, West End on Standard: a metro line with three stations, a bus stop right beside each station, a bus line along each of those streets, and four vehicles per line.

| Trips by transit | Day 3 | Day 4 | Day 5 | Day 6 |
| --- | --- | --- | --- | --- |
| Today | 34% | 36% | 37% | 38% |
| With D1 to D3 | 45% | 44% | 46% | 46% |

Two limits, so nobody expects more:

- **Stops must be close to stations.** Walking costs 20 s per tile. With the bus lines four or five tiles away from the stations, the share didn't change.
- **The Large grid city stayed at about 55%** with two or three rides. The trial didn't look into why.

The West End chapter's goal stays at 50%. Its usual answer is one bus line, and a city with one line plans exactly as today.

## Trade-offs

| Choice | Instead of | Why |
| --- | --- | --- |
| Rounds over the stops | A third kind of entry in the list | The list grows with every pair of rides. Rounds are faster already for two lines, and it is less code. |
| Patience per wait | A larger budget for the whole trip | One rule that is easy to explain, and one counter less. |
| A limit of three rides | No limit | More rides rarely win, and the limit bounds the work. |

## Deferred

- Showing where people change, for example in the stop card. It is worth a ticket once players ask why a stop is busy.
- Balance of fares for long trips.
