# CAELUM-91 — Run the metro underground: design

- Plane: [CAELUM-91](https://app.plane.so/cwchanap/browse/CAELUM-91/), "Run the metro underground".
- Baseline: main at `e7f73da`.
- Mockup: five pictures on the Plane ticket, and the same five views as `underground-metro.html`, linked there. They are captures of a throwaway build, so the numbers, colours and sizes in them are real.
- Implementation: [plan](../plans/2027-01-02-caelum-91-underground-metro.md). One PR for the whole ticket.
- The rules and the view were tried in that throwaway build. "Trial" marks what it showed. The trial code is not part of this PR.

## Goal

The metro crosses a city that is already built. Track runs below everything, and only stations take room on the surface.

Today track lies on the surface. It is refused under buildings, junctions, roundabouts, stops and water, and it blocks zoning and growth on its own tiles. In the West End that leaves almost no place for a line.

## Scope

In scope:

1. Track under any tile of the map, and no surface rule that looks at track.
2. Stations on empty land only.
3. A "Remove track" item, and a Demolish that leaves track alone.
4. An underground view that follows the active tool, and a quieter metro in the normal view.
5. Schema 23 and new store names.

Not in scope: trams or other rail on the surface, tunnel depth, extra cost under water or buildings, trips with three lines, and new art. No migration of old saves.

## D1 — Track is a layer of its own

Track stays what it is, one mark on a tile. Only its meaning changes: it is below the surface, so it has nothing to do with what is on the tile.

- **Laying:** every tile inside the map takes track. The stroke skips a tile that has track already, for free, and stops charging when the money runs out, as today. The price stays $500 per tile.
- **Above it:** zones, buildings, growth, streets, avenues, bus lanes, junctions, roundabouts, bus stops and terminals no longer look at track. The load checks that refused track on a junction or roundabout go too.
- **Unchanged:** path finding, train speed, stand time, fares and costs.

Most of this is removing conditions. No new type, no second map, and no depth.

Trial: one stroke covered all 2,016 tiles of the West End, with 76 junction tiles, 21 water tiles and 24 tiles under buildings, and the city loaded again. On a blank map with track everywhere, a street, a crossing, an avenue with bus lanes, a roundabout, a zone, a house, a bus stop and a station could all be built. A line with five stations and two trains ran through the West End for four game days. Residents went from 42 to 93, and houses grew on top of the track.

## D2 — A station takes one empty tile

A station needs track below it and empty land: no road, water, building, stop or other station. Until now it could also stand on a street tile.

That exception goes because track may now lie under junctions and avenues. A station on a road would need rules for what happens when that road becomes a junction, gets wider or is demolished. Beside the street is enough, as for bus stops.

Bus stops need their own check here. Until now track kept stations and stops apart, because neither could be where the other was. With track below a stop, a station could be placed on top of it, and that city would not load again. The other surface rules already look for stops and stations themselves.

**What is on the tile is checked before track.** "Build track here first" is only shown where a station could stand once the track is there. Otherwise the player would pay for track below a street or a house and then be refused again.

A street gets its own rejection code, `stationNeedsEmptyLand`, like the one bus stops have for a road: "Place the station on empty land, not on a road." Buildings, stops and water keep the reasons they have. The load check asks for the same: empty land, with track.

## D3 — Removing track is its own tool

Demolish works on the surface only. On a street with track below, it now takes the street. On a tile that only has track, there is nothing for it to remove.

"Remove track" is a new item in Build, Transit, next to Track. It takes out track along the same kind of drag as Demolish, for free, and changes nothing else.

- It is one new action in the core, `removeTrack`, with the preview every other stroke has. So the player sees beforehand which lines would break.
- Undo treats it like Demolish: it can't be undone, and it ends the chance to undo the build before it.
- Track under a station is skipped. If nothing else is in the drag, the message says to demolish the station first. This needs one new blocked reason, `station`. Only this action sets it, so its text can speak about removing track.
- Where a drag finds no track at all, the preview doesn't look for something in the way. "You can't build on water" would make no sense for a removal. Demolish has the same exception today.
- The preview shows only the track that goes. It draws no roads, because the roads above don't change.

The choice against one tool for both: a player who clears a few houses would cut a metro line they can't see.

## D4 — The underground view follows the tool

The view is on while one of these is true: the Track, Remove track or Metro Station tool is active, or a metro line is being drawn or edited. There is no button and nothing to save. One function answers the question for the map, the lines and the vehicles.

| | Underground view | Normal view |
| --- | --- | --- |
| Surface | under a light veil | as today |
| Track | white casing with a purple dashed tunnel | not drawn |
| Metro lines and trains | full strength | faint; full strength when the line is selected |
| Stations | full strength | full strength |
| Bus lines, buses, stops | very faint | as today |

- The veil and the tunnels are drawn between the buildings and the lines. Previews and lines stay above them, so a stroke shows clearly over a house.
- Only the tunnel is dashed. A dashed metro _line_ already means a broken part, and that stays.
- "Faint" is the strength that lines already get when another line is selected.
- **Underground, the kind of line decides before the selection does.** Everything of a bus line is very faint, also when that line is selected: the line, its buses, and the face, ring and marks of its stops. Its halo, its direction arrows, the arrows from stops to the road, and its warnings on the map (marks for broken parts and crowded stops, and the text beside them) are left out. The Lines panel still shows them, and they are back on the map in the normal view. Warnings of a metro line stay in both views. Between metro lines, a selected or edited one stands out as today.
- **Stations never fade,** neither face nor ring, whatever is selected. Today the ring takes the strength of its line, so the two have to be separated.
- A Track preview leaves tiles that have track already as they are, instead of marking them red. Most strokes start at the end of existing track. Tiles the money doesn't reach stay red. That also holds when the whole stroke is refused. A Remove track preview is red, like Demolish.
- Selecting a metro line does not switch the view on. A line stays selected after "Save & run", and the city would stay veiled while the player watches it.

The rail pictures on the map, straight and corner, are no longer used and go away with their place in the sprite atlas and its special case for rail edges. The tunnel is plain geometry, so both renderers draw it from the same batch. Trees now stay on tiles with track.

## D5 — Saves

Schema 23, `caelum-city-saves-v18` with version 18, and `cities-v18`. Old cities are not loaded: one with a station on a street would break D2.

The unused single-tile `layTrack` action is removed in the same change. The game only sends strokes.

## Trade-offs

| Choice | Instead of | Why |
| --- | --- | --- |
| The same track mark, with fewer rules | A separate underground map | Everything that reads track keeps working. |
| The view follows the tool | A switch on the map | One thing less to find, and no state. |
| A flat price | More under water or buildings | One number the player can plan with. It is easy to change when balance needs it. |

## Deferred

- Balance. Track no longer has to go around things, so a metro is easier to fit, but it is still dear: five stations and one train cost $175,000 before track, and the West End chapter starts with $90,000.
- Colours for single tunnels, and choosing which track a line takes where tunnels cross. Lines take the shortest way, as today.
