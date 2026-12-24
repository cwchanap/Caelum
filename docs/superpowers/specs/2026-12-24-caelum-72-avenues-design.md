# CAELUM-72 — 4-lane avenues design

- Plane: [CAELUM-72](https://app.plane.so/cwchanap/browse/CAELUM-72/), "Add 4-lane avenues: faster main roads, and widen a street by dragging" (HPA-948 on Linear). It blocks CAELUM-73 (junction waits) and CAELUM-75 (bus lanes).
- Baseline: main at `6555e2a`. The blocker, CAELUM-61 (HPA-862, turnarounds and crossroads), is merged.
- Mockup: [avenue mockup](../assets/2026-12-24-caelum-72-avenue-mockup.png), copied from the Linear ticket.
- Implementation: [plan](../plans/2026-12-24-caelum-72-avenues.md). One PR for the whole ticket.
- The lane rules were tried in a throwaway copy of `caelum-core` at the baseline. "Trial" marks what that showed. The trial code is not part of this PR. Drawing was not tried.

## Goal

The player can build a main road that is worth its price, and can turn a street into one by dragging along it, without demolishing anything and without breaking the lines that use it.

## Scope

In scope:

1. Avenues, streets and one-way streets as three road types that follow from the lanes.
2. Avenue driving time: 0.8 s per tile instead of 1.25 s.
3. Avenue strokes along a street or one-way street, with price and preview matching the build.
4. A narrowing piece where one side of an avenue goes on and the other cannot.
5. New look for avenues and one-way streets, and new names in the Build panel, cursor chip and messages.

Not in scope: cars choosing another road (CAELUM-71), waiting at junctions (CAELUM-73), bus lanes (CAELUM-75), new Build icons (CAELUM-63), the "1 wide" and "2 wide" labels and the other blocked-tile sentences (CAELUM-62), turning an avenue back into a street, migrations.

## D1 — The lanes decide the type, and the tile remembers it

An avenue lane is a one-way tile with the opposite arrow on the tile beside it, on the oncoming side. A one-way tile without that partner is a one-way street. A two-way tile is a street. The end pieces of an avenue (turnarounds and narrowings) are two-way, but count as avenue.

Each avenue tile stores **which side its other half is on**, in one optional field, `avenue_side`. No value means the tile is not an avenue. One field answers every question that needs it:

- driving time: is this tile an avenue?
- drawing: where do the yellow line and the closed gap go?

The side is stored instead of a yes/no because two avenues can lie directly beside each other. Their inner lanes also point in opposite directions, so a renderer that only sees "avenue" would have to work out the pairs again, including the driving side.

The field is worked out again after every road change, as the last map step of the sequence that HPA-862 added. Nobody sets it by hand. Demolishing one side therefore leaves a one-way street without an extra rule.

Junction tiles never carry the field. CAELUM-73 will read it from the tiles outside a junction.

This lives in one new module, `avenues.rs`: the pair rule, the narrowing piece and the stored side. `turnarounds.rs` keeps the sequence and calls it. "Which side is oncoming" stays in the one function it is in today, which is what CAELUM-70 (driving on the left) needs.

Rejected: a road-type field that the player's stroke sets. It could disagree with the lanes after a demolition or a direction click, and would need its own repair rules.

## D2 — Driving time

| Where | Time per tile |
| --- | --- |
| Street and one-way street | 1.25 s |
| Avenue, including its end pieces | 0.8 s |
| Crossing a junction | the speed of the road the vehicle comes from |
| Roundabout | 1.25 s |

Extra time for turns and for entering a roundabout does not change. The time is set where the road topology is compiled, so buses, cars, trip estimates and previews all follow. Room for cars stays at 4 per tile.

Trial: the same trip of 17 tiles takes 21.2 s on a street and 13.6 s on an avenue. The way back takes 25.6 s, because the stop is on the other side and the bus turns at the end of the avenue. The ticket accepts this.

## D3 — Widening

An avenue stroke covers two rows. Before it is checked, each street or one-way tile that **lies along the stroke** takes the arrow of its row. After that the stroke is an ordinary avenue stroke: the old road is reused for free, and only new tiles are charged. This happens on plain lanes, after HPA-862 has taken the end pieces off.

- **Either row may be the old street,** so the player picks the side by the row they drag along. A one-way street changes direction if its row needs it.
- **Only one of the two rows may hold an old street.** With old streets in both rows, each one would lose a direction. Trial: allowing it cut trips where streets ran side by side.
- **A corner of a street may be the end of the stroke.** The corner becomes a junction, and both directions stay connected.
- **Side streets that cross or touch the old street stay joined.**
- **A lane of another avenue is never taken.** The stroke is refused. Extending an avenue from its own end works.

### Completely or not at all

An avenue stroke along one line is refused as a whole when any tile of either row cannot be built, on empty land too. This covers something in the way, too little money, and a second row that falls outside the map. Streets and one-way streets keep building what they can, as today.

A refused stroke changes nothing and costs nothing, and the preview shows the same reason.

| Cause | Message |
| --- | --- |
| A bus stop | "A stop is in the way." |
| Too little money | today's message, with the price of the whole stroke |
| Outside the map | today's message |
| No room to narrow (D4) | "The avenue doesn't fit the road here. Widen at least 3 tiles in a row." |
| Anything else | "That tile is blocked." |

"A stop is in the way." needs the cause on the rejection. CAELUM-62 plans one field for that, with a closed set of values. Whichever ticket lands first adds the field. This ticket needs only the value for a bus stop. The narrowing message gets its own rejection code, because it is a different rule and not a blocked tile.

## D4 — Narrowing

Where an avenue ends, look at its two end tiles:

| What goes on straight | What happens |
| --- | --- |
| Neither, and no side street | Turnaround, as today |
| One side only, and no side street | **Narrowing:** both tiles become two-way and are joined |
| One side or neither, with a side street on an end tile | Both tiles are joined and become a junction |
| Both sides | Nothing, the avenue simply goes on |

It makes no difference if the road goes on as a street, as a one-way street or straight into a crossing. Like the turnaround, a narrowing is taken off before each road change and put back after it, so a stroke only sees plain lanes.

A narrowing also works when the tile behind it is a junction, so an end may be one tile past a side street. Turnarounds keep their stricter rule. A narrowing can be told apart from any road the player can draw, because an ordinary tile with three edges is always a junction.

The third row was missing in the ticket's trial. Without it, a side street drawn onto the narrow end cut one direction of the line. The end tiles are joined after junctions are rebuilt, and junctions are then rebuilt once more, only if something was joined.

**Room to narrow.** A stroke that took over a street is refused when one side goes on at its end and the two sides could not be joined there. That gives the ticket's rule of three tiles between two streets. It also refuses a stroke whose row does not line up with the avenue right next to it. Making an existing avenue one tile longer is still allowed.

Trial, all on the baseline:

- A street from x 3 to 24, widened from 10 to 18, costs 9 new tiles. A shuttle with two buses ran for a full game day, and Undo restored the exact map.
- Stops keep their trips when the widened piece crosses side streets, ends one tile past one, ends right beside a crossing or on it, ends at a street corner, or runs up to a roundabout.
- 400 cities of random strokes, roundabouts and demolitions always loaded. Taking the end pieces off and putting them back never changed a map.
- 888 random widenings in crowded cities: 6 lost a trip between two stops. In 3 of them a stop was left touching only junction tiles, which cannot serve it. The other 3 were an avenue end one tile past a junction, or streets packed side by side. The player sees "This will break the saved route." before releasing. These cases are left as they are.

## D5 — Look

Both renderers paint the same tessellated map, so there is one drawing change.

- **Avenue:** one piece of asphalt with no grass gap between the sides, a double yellow centre line, and a dashed white lane line in the middle of each tile.
- **One-way street:** its arrow, plus a dashed white lane line.
- **Street:** as today.
- **Arrows only on one-way streets.** The mockup shows none on avenues. The yellow line already says that traffic goes both ways.
- **Junctions:** no lane or yellow line inside the crossing on the avenue's arms.
- **Narrowing:** the outer corner of the tile that ends is cut diagonally, from the middle of one edge to the middle of the next. The tile centre stays on asphalt, so vehicles and lines do not run over the kerb.

The renderer reads `avenue_side` and the tile's edges. It never works out lanes or pairs. The stroke preview carries the field too, so the road looks the same before and after release.

Accepted differences from the mockup:

- Vehicles and line colours keep using tile centres, so a line makes two square turns at a narrowing instead of a diagonal.
- In the preview, reused street tiles keep HPA-862's neutral outline. Green always means "you pay for this".
- "1 wide" and "2 wide" appear if CAELUM-62 has landed.

## D6 — Names

| Now | New name | Description |
| --- | --- | --- |
| 1-Lane | Street | "Two-way street with one lane each way." |
| 1-Lane One-Way | One-way street | "Two lanes in one direction. Traffic follows the drag." |
| 2-Lane | Avenue | "Main road with two lanes each way. Traffic moves about 1.6 times as fast as on a street." |

The avenue also says "Drag along a street to widen it for $100/tile". In Creative it says the same without the price. The cursor chip uses the type name, such as "Avenue · $1,300", instead of "Road ⇄". The two messages about one-way roads say "streets". Item ids and icon file names stay, because CAELUM-63 replaces the files in place.

## Saves

The tile gains a field and route steps carry new times, so the schema goes from 15 to 16. Older cities no longer load, as the project rules allow. No migration.

## Known limits

- Filling a gap in an avenue with the **Street** tool leaves a two-way tile in the lane, as it does today. That spot drives and looks like a street. Filling it with the Avenue tool restores the avenue.
- A street drawn up to the near lane of an avenue joins that lane only, as today. Drawing it across both lanes joins both.
- An avenue end one tile past a junction gets no turnaround, as today.
