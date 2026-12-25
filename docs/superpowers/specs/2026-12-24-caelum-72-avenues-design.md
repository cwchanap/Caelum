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

A side street that joins only the near half turns that one tile into a junction. The lane beside it has no partner there, but it stays avenue, because it leads to a pair along its own lane. Otherwise the avenue would get a slow tile, a grass gap and an arrow at every such side street. Trial: works.

Each avenue tile stores **which side its other half is on**, in one optional field, `avenue_side`. No value means the tile is not an avenue. One field answers every question that needs it:

- driving time: is this tile an avenue?
- drawing: where do the yellow line and the closed gap go?

The side is stored instead of a yes/no because two avenues can lie directly beside each other. Their inner lanes also point in opposite directions, so a renderer that only sees "avenue" would have to work out the pairs again, including the driving side.

The field is worked out again after every road change, as the last map step of the sequence that HPA-862 added. Nobody sets it by hand, and no rule reads it to decide what a lane is. Demolishing one side therefore leaves a one-way street without an extra rule.

Three other places have to know the field:

- **New cities.** The Crossroads and Small Town templates call parts of the sequence themselves today. They call the whole shared step instead. Trial: at all three map sizes the maps stay the same, apart from the new field.
- **Loading and saving.** The field is worked out again there too, next to the day and the clock, before the road topology is compiled. A wrong or missing value in a file is replaced, so it needs no validation error of its own. Trial: a city with the field missing or wrong on every tile loads as the original.
- **Change detection.** A tile whose only change is this field counts as changed. Otherwise the preview would leave out a one-way street that becomes half of an avenue.

Junction tiles never carry the field. CAELUM-73 will read it from the tiles outside a junction.

This lives in one new module, `avenues.rs`: the pair rule, the narrowing piece and the stored side. The existing `lane_pair` check for a 2-Lane end moves there and builds on the same pair rule, so pairs are recognised in one place. `turnarounds.rs` keeps the sequence and calls it, and `roundabouts.rs` calls the moved check. "Which side is oncoming" stays in the one function it is in today, which is what CAELUM-70 (driving on the left) needs.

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
- **A road tile that is taken over may lose its new arrow to a junction.** Today a stroke is refused when a reused tile loses its arrow. That check stays for lanes that were an avenue before the stroke. It does not cover the arrows that the stroke itself just gave. Trial: with the check on all tiles, a stroke that ends where a side street meets the new row was refused as "blocked".
- **A tile that is taken over must end up as avenue or junction.** If it does not, the stroke is refused with the message of D4. This happens when the new row touches the end of a street that runs right beside it.
- **A single street tile without neighbours counts as lying along the stroke.**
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

When a stroke has several problems, the player sees the first of these:

1. outside the map;
2. something in the way, including another avenue's lane and old streets in both rows;
3. no room to narrow;
4. too little money.

Money comes last, so a stroke that can never be built does not ask for money. This means that an avenue stroke is priced as a whole after it is worked out, not tile by tile.

"A stop is in the way." needs the cause on the rejection. CAELUM-62 plans "one more field on the existing rejection, with a closed set of values" but gives no name, and it is not built yet. The name is fixed here: `blocked_reason` on `RejectionContext`, with the type `BlockedTileReason`. On the wire it is `blockedReason: "busStop"`. This ticket adds only that value, and CAELUM-62 adds its own.

A bus terminal covers 3 × 2 tiles, but its stop is stored at one of them. A blocked tile is therefore first resolved to the building on it with the existing `canonical_node_anchor`. If a stop is there, the cause is the stop, for all six tiles.

The narrowing message gets its own rejection code, because it is a different rule and not a blocked tile.

## D4 — Narrowing

Where an avenue ends, look at its two end tiles:

| What goes on straight | What happens |
| --- | --- |
| Neither, and no side street | Turnaround, as today |
| One side only, and no side street | **Narrowing:** both tiles become two-way and are joined |
| One side or neither, with a side street on an end tile | Both tiles are joined and become a junction |
| Both sides | Nothing, the avenue simply goes on |

It makes no difference if the road goes on as a street, as a one-way street or straight into a crossing. Like the turnaround, a narrowing is taken off before each road change and put back after it, so a stroke only sees plain lanes.

**Recognising a narrowing.** The stored form is two ordinary two-way tiles side by side, joined to each other, where one also goes on straight. Its shape alone is not enough: two parallel streets whose ends are joined look the same. What lies behind the two tiles decides, for each tile on its own:

- **Its own lane.** The one-way tile behind it has the arrow of this side. Behind parallel streets there are no such arrows.
- **A junction.** An end may be one tile past a side street, where turnarounds keep their stricter rule. A pair that the player draws beside a junction never stays separate: the junction rebuild takes a joined pair that touches a junction into that junction. Narrowings are put back after the last rebuild, so only they can be there.

The arrows to put back follow from the direction of the end and the oncoming side. They are not read from the tile behind, because a junction tile has none.

Rejected: finding the arrows by looking through the junction to the lanes on its far side. Trial: it refuses a piece of 3 tiles with a side street in the middle, because the far side is then a narrowing too and has no arrows. That is an ordinary way to widen a street, and the rule above handles it.

Trial: 57,000 random changes in crowded cities built only from streets never produced an avenue tile or an arrow, with 28,000 sightings of an ordinary tile with three edges.

The third row was missing in the ticket's trial. Without it, a side street drawn onto the narrow end cut one direction of the line. The end tiles are joined after junctions are rebuilt, and junctions are then rebuilt once more, only if something was joined.

**Room to narrow.** A stroke that took over a street is refused when one side goes on at its end and the two sides could not be joined there. That gives the ticket's rule of three tiles between two streets. It also refuses a stroke whose row does not line up with the avenue right next to it. Making an existing avenue one tile longer is still allowed.

Trial, all on the baseline:

- A street from x 3 to 24, widened from 10 to 18, costs 9 new tiles. A shuttle with two buses ran for a full game day, and Undo restored the exact map.
- Stops keep their trips when the widened piece crosses side streets, ends one tile past one, ends right beside a crossing or on it, ends at a street corner, or runs up to a roundabout.
- 400 cities of random strokes, roundabouts and demolitions always loaded. Taking the end pieces off and putting them back never changed a map.
- 882 random widenings in crowded cities: 6 lost a trip between two stops. In 3 of them a stop was left touching only junction tiles, which cannot serve it. In the other 3, another street ends at the avenue or runs right beside it. These strokes are still built.

**When a line breaks.** The cursor chip shows "Bus 1 broken" while dragging, but only once the preview has answered. A quick release can build the stroke before that. So the preview is a help, not a guarantee, and there is a second message after the build:

- When a road stroke is built and a line that was connected is now broken, a warning names it: "Bus 1 became broken after this road change."
- This reuses the comparison that already runs after a direction click. It covers every road stroke, so it does not need to know whether the stroke widened something.
- Undo last build puts the line back, within its usual time.

Rejected: waiting for the preview before building. It would delay every quick drag for a rare case that Undo solves.

## D5 — Look

Both renderers paint the same tessellated map, so there is one drawing change.

- **Avenue:** one piece of asphalt with no grass gap between the sides, a double yellow centre line, and a dashed white lane line in the middle of each tile.
- **One-way street:** its arrow, plus a dashed white lane line.
- **Street:** as today.
- **Arrows only on one-way streets.** The mockup shows none on avenues. The yellow line already says that traffic goes both ways.
- **Junctions:** no lane or yellow line inside the crossing on the avenue's arms.
- **Narrowing:** the outer corner of the tile that ends is cut diagonally, from the middle of one edge to the middle of the next. The tile centre stays on asphalt, so vehicles and lines do not run over the kerb.

The renderer reads `avenue_side` and the tile's edges. It never works out pairs or the driving side. It looks at a neighbour in two cases only, because the tile itself does not have the answer:

- **A junction tile looks at the tiles beside it.** If the tile outside a port is an avenue, the junction has no centre line on that arm, and the corner between the avenue's two halves is asphalt instead of a notch of grass. If a lane beside it has this junction tile as its other half, there is no gap between the two, and the yellow line goes on.
- **The end tile of an avenue looks at its other half.** The end tiles of a turnaround and a narrowing carry the same fields. The other half has three edges at a narrowing and two at a turnaround. Only the narrowing's corner is cut.

A side that faces the other half counts as open, corners included. One shared helper works out the open sides and corners for the map and for the preview.

### Preview while dragging

The preview shows the shape of the road, not its markings:

| Tile | While dragging |
| --- | --- |
| New | Green, as today. Open towards the other half, so there is no gap between the rows. |
| Reused street | Neutral, as today. The gap on the inner side is filled with asphalt, and the outline has no bar down the middle. |
| Any tile that becomes avenue or junction | No arrow, neither the new one nor the one already on the map. |

The arrows on the map are a separate layer above the preview's patch, so a one-way street would keep showing its old arrow while it is being widened. The host already leaves out arrows for a selected line. While an accepted preview is shown, it leaves out the arrows of these tiles in the same way. All other arrows stay, and cancelling the drag brings them back.

The yellow line and the dashed lines appear on release. Until then a reused street keeps its grey centre line. The preview carries `avenue_side` for these shapes.

Accepted differences from the mockup:

- Vehicles and line colours keep using tile centres, so a line makes two square turns at a narrowing instead of a diagonal.
- In the preview, reused street tiles stay neutral instead of green. Green always means "you pay for this".
- "1 wide" and "2 wide" appear if CAELUM-62 has landed.

## D6 — Names

| Now | New name | Description |
| --- | --- | --- |
| 1-Lane | Street | "Two-way street with one lane each way." |
| 1-Lane One-Way | One-way street | "Two lanes in one direction. Traffic follows the drag." |
| 2-Lane | Avenue | "Main road with two lanes each way. Traffic moves about 1.6 times as fast as on a street." |

The avenue also says "Drag along a street to widen it for $100/tile". In Creative it says the same without the price. The panel fills in only the item's own price, which is $200 here, so the $100 is part of the text. Both the text and the Street item take it from one constant in the catalog. The cursor chip uses the type name, such as "Avenue · $1,300", instead of "Road ⇄".

**One tile is always a street.** A click, or a drag pulled back to its start, builds one street tile with every road tool, as today. The chip says what will be built, not which tool is selected: "Street · $100 · Drag for an avenue", or "Drag for a one-way street". From two tiles on it shows the selected type. Clicking an existing road with the One-way street tool still changes its direction and keeps that name.

The two messages about one-way roads say "streets". Item ids and icon file names stay, because CAELUM-63 replaces the files in place.

## Saves

The tile gains a field and route steps carry new times, so the schema goes from 15 to 16. Older cities no longer load, as the project rules allow. The browser store moves to `caelum-city-saves-v11` (version 11), and the native store to `cities-v11`. Old records stay in their v10 stores, unread and untouched. No migration.

## Known limits

- Filling a gap in an avenue with the **Street** tool leaves a two-way tile in the lane, as it does today. That spot drives and looks like a street. Filling it with the Avenue tool restores the avenue.
- A street dragged onto the near lane of an avenue joins that lane only, as today. Dragging it across both lanes joins both.
- An avenue end one tile past a junction gets no turnaround, as today.
