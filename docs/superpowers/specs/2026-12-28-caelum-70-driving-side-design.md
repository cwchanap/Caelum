# CAELUM-70 — Cities that drive on the left: design

- Plane: [CAELUM-70](https://app.plane.so/cwchanap/browse/CAELUM-70/), "Add cities that drive on the left" (HPA-890 on Linear). Its only blocker, CAELUM-73, is done.
- Baseline: main at `52a76f2`, after avenues, junction waits and bus lanes.
- Mockups: `4-driving-side.png` (the map) on the [Plane ticket](https://app.plane.so/cwchanap/browse/CAELUM-70/). For the New City screen, the two pictures under D5 replace `5-new-city-driving-side.png`, which was drawn before the West End was added.
- Implementation: [plan](../plans/2026-12-28-caelum-70-driving-side.md). One PR for the whole ticket.
- The road rules and the New City layout were tried in a throwaway copy at the baseline. "Trial" marks what that showed. The trial code is not part of this PR.

## Goal

A player can make a city that drives on the left, like Tokyo, Hong Kong or London. The campaign chapters for those cities need it first.

## Scope

In scope:

1. New City has a "Drive on the" choice, Right or Left. Right is the default.
2. The city keeps its side for good: through save, load and reset.
3. Lanes, turn times, U-turns and roundabouts follow the side, and so do the signs and stop lines. Bus lanes follow by themselves.
4. The Crossroads map and its picture follow the side.

Not in scope: changing the side of an existing city, a border between two sides, the Tokyo, Hong Kong and London maps, and new vehicle, building or menu art. No migration of old saves.

## D1 — The map stores the side

`GameMap` gets a required `driving_side`, `right` or `left`. The renderer and most road rules already receive the map. Two places don't, and get the side from it:

- `RoadTopology` is built from the map and then used without it. It keeps the side it was built with, because it draws the U-turn at the end of a line itself.
- `roundabout_template` and `compile_roundabout_transitions` take the side as an input. Their callers have the map.

The rest of the decision:

- The map holds the only saved copy. Reset builds the city again from its rules, which don't know the side, so reset takes it from the current map.
- The request for a new city names the side, and Rust checks it like the other choices, with one new error code for an unknown side.
- The West End always drives on the right. Rust refuses that map with the left side, in the same way it refuses the wrong map size.
- The schema goes from 20 to 21. The browser store moves to `caelum-city-saves-v16` and the native one to `cities-v16`. Older records stay where they are, unread.

Rejected: keeping the side in the sandbox rules next to the map size. The road rules only get the map, so the side would then be stored twice.

## D2 — One function knows the side

Today one function, `oncoming_side`, says on which side of a lane the traffic comes towards you. It takes the driving side as a second input and moves to `heading.rs`, next to `opposite`. Almost everything follows from its answer:

| Rule | How it follows |
| --- | --- |
| Lanes of an avenue, its ends, the avenue a drag follows, bus lanes that come back | They already ask this function. |
| Turn times | The turn towards the oncoming side crosses traffic and costs 1 s. The other costs 0.5 s. |
| U-turns | The curve swings to the oncoming side. |
| Roundabouts | The ring is driven in the opposite order. |

A left turn is still called a left turn on both sides. Only its time changes. So the two turn times are named after what the turn does, `NEAR_TURN_MILLIS` and `CROSS_TURN_MILLIS`, instead of right and left.

Who waits at a junction and how long does not depend on the side. The stored `avenue_side` is worked out from the lanes as before.

Trial: all four rules are needed, and no fifth one was found.

- 150 random cities were built with 3,300 strokes, roundabouts and demolitions, once as they are and once mirrored on the left side. They held avenues, bus lanes, narrow ends, 257 roundabouts and 643 junctions with signs or lights.
- Every answer and price, every tile and every junction matched. So did all 109,339 driving steps, in time, wait and curve. Of 33,166 sampled trips between two road tiles, with and without a preferred heading, the 10,525 with a way through took the same time, and the rest had no way on either side.
- Leaving out any one of the four rules made steps differ.

## D3 — Building feels the same

The same drag covers the same tiles for the same price on both sides. The second row of an avenue still goes north of an east-west drag and east of a north-south drag. Only the arrows of the two rows swap.

The trap is that the row is placed with `oncoming_side` today. If only that function changed, the second row would jump to the other side of the drag. So the arrow of the dragged row has to swap together with it. The overflow check in `road.rs` has its own copy of the same table and uses the function instead.

## D4 — What is painted on the road

The renderer draws the lanes, the yellow line and the bus lanes from what Rust stores, so they need no change. The buses in a bus lane are placed the same way.

Signs and stop lines are the one exception: `junctionSigns.ts` puts them to the driver's right. It reads the side from the map and mirrors that one position. WebGPU and Canvas2D share this code.

The ring of a roundabout has no arrows in the game, on either side. The white arrows in the mockup only explain the direction, and this ticket doesn't add them. The direction shows in the vehicles and in the lines drawn through it.

## D5 — New City

![New City with the left side chosen, 1440 × 900](../assets/2026-12-28-caelum-70-new-city-1440x900.png)

- "Drive on the" is a fourth group under Economy: "Right, Like Vancouver" and "Left, Like Tokyo or London".
- For the West End the group is not shown and the city drives on the right. The player's own pick returns with another map, as it does for the map size.
- In a left-side city the Crossroads picture is flipped, both the small and the large one. The other maps have only 1-tile streets, which look the same on both sides, so their pictures stay.
- **The picture is flipped top to bottom, not sideways.** The crossing is not in the middle of the map from left to right, but it is from top to bottom. A sideways flip, as in the ticket's mockup, would show the north-south road two tiles away from where the city has it.

The fourth group makes the form taller. Trial: at 1280 × 720 it no longer fits when Cancel is there, and an existing test requires that it does. So in windows up to 800 px high, Create and Cancel share one row in equal halves and the gaps shrink from 8 to 6 px. Without Cancel, as on first launch, Create keeps the full width. With that, everything fits without scrolling at 1024 × 768, 1280 × 720 and 1440 × 900, with and without a name.

![The same screen at 1280 × 720](../assets/2026-12-28-caelum-70-new-city-1280x720.png)

## D6 — The Crossroads map

Today the template draws four one-way lanes and gives each its direction by hand. It draws two avenues instead, one per axis, with the function it already uses to place roads. That function already follows the side, so the four lanes lie on the same tiles and run in the opposite direction, and the template needs no rule of its own. Only the check that runs after building the map expects the turns of the chosen side.

Trial: with two avenues, the whole city is identical to the one from four lanes, on both sides and in all three sizes.

Trial: Crossroads builds on the left side in all three sizes. In the small one, a first bus line with two stops opens and its bus keeps running. The two legs take the same times as on the right, swapped. Small Town is the same map on both sides.

## Known limits

- **Mirrored travel times hold from road tile to road tile, not from stop to stop.** A stop between two streets uses the first one it finds in the order north, east, south, west. That order is not mirrored, so the stop in the mirrored city can use the other street, and a line that opens in one city may not open in the other. The trial copy showed this with two unconnected streets. This is how stops work today, and a player never compares two mirrored cities, so it stays.
- **On 1-tile streets the side doesn't show,** because vehicles drive down the middle. The ticket says so too.
- **Equal routes can be chosen differently.** When two ways take exactly the same time, the game picks by compass direction. A mirrored city can then pick the other one. Travel times are the same, but traffic can spread differently over a day.
- **The Crossroads picture still shows the old road style,** with grass between the lanes. It is older than this ticket and needs an art ticket of its own.
