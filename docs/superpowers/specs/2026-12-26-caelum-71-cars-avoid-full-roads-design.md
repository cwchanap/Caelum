# CAELUM-71 — Cars take another road when theirs is full: design

- Plane: [CAELUM-71](https://app.plane.so/cwchanap/browse/CAELUM-71/), "Let cars take another road when theirs is full" (HPA-947 on Linear). Nothing blocks it. CAELUM-73 (junction waits) and CAELUM-75 (bus lanes) build on it.
- Baseline: main at `64a5147`, with avenues (CAELUM-72) merged.
- Mockup: `cars.png`, attached to the Plane ticket. It shows the behaviour. No screen changes.
- Implementation: [plan](../plans/2026-12-26-caelum-71-cars-avoid-full-roads.md). One PR for the whole ticket.
- The rules were tried in a throwaway copy of `caelum-core` at the baseline. "Trial" marks what that showed. The trial code is not part of this PR.

## Goal

A second road relieves the first one. Today every car on the same trip takes the same road, however full it is, so a player who builds a relief road gets nothing for it.

## Scope

In scope:

1. Each car picks its road when it sets off, by the traffic at that moment.
2. One place that says how long a piece of road takes in the current traffic.
3. A cheaper road search for cars, because the ticket makes the game search more often and the search is already too slow on large maps (D3).

Not in scope: cars changing road on the way, drivers preferring roads for any reason other than time, junction waits, bus lanes, a different congestion scale. Bus lines keep the paths they get today. No change to the hosts, the UI, saves or the schema.

## D1 — One place for road time

Today the time of a road step in traffic is worked out twice in `traffic.rs`: in `effective_road_step_seconds`, which buses, trip estimates and line times already share, and again inside the car planner, which also counts the car itself. The new search would be a third copy.

All three will use one congestion rule in `traffic.rs`. It turns the cars on a tile into the number that slows it down, between 4 (room) and 12 (the cap). A car that is choosing adds itself to the count first. Two results come from that number:

- **For vehicles and estimates:** the time in seconds, as today.
- **For a car's road:** the step's empty-road milliseconds times that number. This is the time in quarter milliseconds, as a whole number. The search uses it, and so does the comparison of the usual road with the other one. Rounding to milliseconds would lose half a millisecond with 5, 7, 9 or 11 cars. Adding up decimal seconds can make two equal roads differ in the last digit, and a car would then leave its usual road on a tie.

A stored path keeps seconds, so its steps are turned back into whole milliseconds before the comparison. The winning total is turned into seconds for the car's travel time.

CAELUM-73 and CAELUM-75 will still change what this rule is given, such as a junction's wait or whether the vehicle is a bus. They then change it in one place instead of three. Nothing is prepared for them here.

## D2 — When a car looks for another road

A road tile has room for 4 cars. A car that is about to set off does this:

1. **Its usual road has room everywhere:** take it. It is the fastest road when empty, so nothing can beat it. This is the path that is already kept per trip today.
2. **A tile on it is full:** search for the fastest road in the current traffic, counting the car itself.
3. **Take the faster of the two** at this moment. On a tie the car keeps the usual road.

"The same trip" means the same start and end on the road, which is how paths are kept today. Both roads are timed again for every car, so a road found earlier is never taken when the usual one is quicker.

For each trip the planner keeps the last other road it found, and how many cars have set off since the last search:

- **It searches again after 4 cars,** whatever the last search found. So a trip with no better road doesn't search for every car.
- **A search that only finds the usual road again leaves the other road in place.** The two are often about equally quick at that moment, and the other one is the better choice again as soon as the next car takes the usual one.
- **Only people who really take the car count.** Someone who takes the bus or walks doesn't change the traffic.
- **Nothing is kept after the batch** of people who leave at the same moment.

Choosing between car, bus and walking stays as it is, with the time of the road the car would really take. The search therefore comes before that choice, also for someone who then walks. The other road can be the reason to drive at all. A car keeps its road and its arrival time once it has set off.

The path of a car keeps storing empty-road times, as every stored path does. The search must therefore add up the empty-road times for the path it returns, and not its own traffic times.

Trial, two roads between homes and work:

| Cars at once | Equal roads (usual / other) | Other road 4 tiles longer | Other road 8 tiles longer |
| --- | --- | --- | --- |
| 4 | 4 / 0 | 4 / 0 | 4 / 0 |
| 8 | 4 / 4 | 4 / 4 | 8 / 0 |
| 12 | 6 / 6 | 6 / 6 | 8 / 4 |
| 20 | 10 / 10 | 11 / 9 | 12 / 8 |

If the other road is forgotten when a search finds the usual one, 12 cars on the 4 tiles longer pair split 8 and 4, with cars 9 to 12 all on the usual road.

In a played city with 56 residents and the same two roads, the morning rush put 7 and 8 cars on them. On main it was 15 and 0. A large grid city, run twice, gave identical results.

Rejected:

- **Searching for every car.** Trial: 3,000 commuters needed 2,782 searches instead of 864, for the same average trip time.
- **Sharing cars out between roads by a fixed rule or at random.** It needs its own tuning, and time already decides.

## D3 — A cheaper road search for cars

The road search copies a growing list of names and directions at every step, only to break ties between equally fast paths. On a large map one search takes about 7 ms. That already makes the rush hour stutter today, and the ticket would double it.

**Cars** skip those lists, for the usual road and for the search in traffic. Their paths rank by time, number of steps and the preferred headings. Among paths that are still equal the search keeps the first one it finds. The order it works in is fixed, so the result is the same every time and does not depend on the order of the tiles in memory.

**Bus lines** keep the lists and so their exact order. It decides more than looks: two equally fast paths can reach a stop from different sides, and from one of them the bus can't turn around. Trial: without the lists, a shuttle on plain two-way streets that connects today was refused with "no legal entry heading".

For both, the search stops copying a road step, with its name, each time it finds a better way to a tile, and refers to the stored one instead.

Trial, a large map with a street grid, 4× speed, during the hour when everyone leaves. Times are per 100 ms tick in a native release build. The browser build was not measured. The worst tick varies by 20 to 30 ms between runs.

| | 600 commuters: average / worst | 2,000 commuters: average / worst |
| --- | --- | --- |
| Main | 46 / 142 ms | 143 / 379 ms |
| D2 with today's search | 89 / 260 ms | 276 / 702 ms |
| D2 with the cheaper search | 24 / 70 ms | 71 / 169 ms |

The existing search function keeps its signature and its results for lines and all tests. The search for cars is a second, crate-private function, and both share one implementation.

What it changes: where two roads are exactly equal, a car may prefer a different one than before. In the trial all existing core tests passed unedited.

Rejected:

- **The cheaper order for bus lines too.** It breaks lines, as above. Lines search only when the player edits a line or a road, not at every departure.
- **Keeping found paths between batches.** It would need clearing after every road change. The cheaper search is enough for now.

## Known limits

- **Very full roads look the same.** A tile gets no slower above 12 cars, which is today's limit. When both roads are past that point, cars go back to the usual one. Trial: 40 cars on two equal roads split 29 and 11.
- **A shared last street stays full.** If everyone ends on the same street, a second road elsewhere helps little. In the trial grid with 1,000 commuters the average car trip only fell from 322 to 320 s.
- **2,000 commuters leaving in one hour still exceed 100 ms in some ticks,** with 169 ms as the worst instead of 379 ms.
