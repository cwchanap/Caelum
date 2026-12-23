//! Turnarounds derived from the lanes (HPA-862).
//!
//! A turnaround is the bend at every open 2-Lane road end: the two end tiles
//! become two-way and gain an edge between them. It is stored in the map like
//! any other road, so routing, stop access, rendering, saves and undo need no
//! new concept. The shared road-change sequence (spec D1) takes turnarounds
//! off before a change and puts them back after it, so strokes and their
//! validations only ever see plain lanes, and a tile with an edge across its
//! arrow (D5) becomes a bend instead of an unloadable save.

use std::collections::HashSet;

use crate::heading::{heading_between, heading_rank, offset, opposite};
use crate::model::{GameMap, Heading, Point};
use crate::rejection::{GameplayRejection, GameplayResult, RejectionCode};
use crate::road::{reciprocal_connection, reverse_lane_points, same_axis};

/// Steps 3–7 of the shared road-change sequence (spec D1): rebuild automatic
/// junctions, clear arrows that no longer fit their tile (D5), keep the
/// stroke's promise that reused tiles kept their arrows, restore the arrow of
/// a bend the change returned to a single axis, put turnarounds back wherever
/// an open 2-Lane end now exists, and record each roundabout's ports once from
/// the finished map. Road changes that are not strokes (roundabout placement
/// and removal) pass an empty `reused_one_way_tiles`, which skips step 5.
pub(crate) fn finish_road_change(
    map: &mut GameMap,
    reused_one_way_tiles: &[(Point, Heading)],
    bends_before_change: &HashSet<Point>,
) -> GameplayResult<()> {
    crate::road::refresh_all_automatic_junctions(map)?;
    clear_arrows_across_edges(map);
    for (point, direction) in reused_one_way_tiles {
        if map
            .tile(*point)
            .is_none_or(|tile| tile.one_way != Some(*direction))
        {
            return Err(GameplayRejection::at(RejectionCode::BlockedTile, *point));
        }
    }
    crate::road::restore_unowned_lane_directions(map, bends_before_change);
    put_turnarounds_back(map);
    crate::roundabouts::sync_roundabout_ports(map);
    Ok(())
}

/// D5: after every road change, a tile with an edge across its arrow is a
/// bend and becomes two-way. This mirrors the loader's `invalidOneWayAxis`
/// rejection, so a saved city never carries such a tile.
fn clear_arrows_across_edges(map: &mut GameMap) {
    for tile in &mut map.tiles {
        if tile.kind != "road" {
            continue;
        }
        if let Some(direction) = tile.one_way {
            if tile
                .road_connections
                .iter()
                .any(|edge| !same_axis(*edge, direction))
            {
                tile.one_way = None;
            }
        }
    }
}

/// D1 step 6: put turnarounds back wherever an open 2-Lane end exists.
pub(crate) fn put_turnarounds_back(map: &mut GameMap) {
    let mut pairs = Vec::new();
    for tile in &map.tiles {
        if tile.kind != "road" {
            continue;
        }
        let point = Point {
            x: tile.x,
            y: tile.y,
        };
        // Each pair is found from both of its tiles; record it once.
        if let Some(pair) = open_end_pair(map, point) {
            if pair.0 == point {
                pairs.push(pair);
            }
        }
    }
    for (a, b) in pairs {
        let Some(heading) = heading_between(a, b) else {
            continue;
        };
        bend_tiles_two_way(map, a, b, heading);
    }
}

/// D1 step 1: take every turnaround off, which gives the end tiles their
/// arrows back from the tile behind them and removes the edge between the
/// pair, so the road change applies to plain lanes. Returns the unowned bends
/// left in the plain-lane map; when the change removes such a bend's side
/// edge, the finish step uses those points to restore the lane arrow it lost.
pub(crate) fn take_turnarounds_off(map: &mut GameMap) -> HashSet<Point> {
    let mut restored = Vec::new();
    for tile in &map.tiles {
        if tile.kind != "road" || tile.one_way.is_some() || tile.road_structure_id.is_some() {
            continue;
        }
        let point = Point {
            x: tile.x,
            y: tile.y,
        };
        if crate::roundabouts::is_roundabout_owned(map, point) {
            continue;
        }
        if let Some(turnaround) = stored_turnaround_from(map, point) {
            // Recognition succeeds from either end tile; keep only the
            // ordered pair anchored at the smaller tile so each turnaround
            // restores once.
            if point <= turnaround.b {
                restored.push(turnaround);
            }
        }
    }
    for turnaround in restored {
        let Some(heading) = heading_between(turnaround.a, turnaround.b) else {
            continue;
        };
        if let Some(tile) = map.tile_mut(turnaround.a) {
            tile.one_way = Some(turnaround.arrow_at_a);
            tile.road_connections.retain(|edge| *edge != heading);
        }
        if let Some(tile) = map.tile_mut(turnaround.b) {
            tile.one_way = Some(turnaround.arrow_at_b);
            tile.road_connections
                .retain(|edge| *edge != opposite(heading));
        }
    }
    unowned_bends(map)
}

fn unowned_bends(map: &GameMap) -> HashSet<Point> {
    map.tiles
        .iter()
        .filter(|tile| {
            if tile.kind != "road" || tile.road_structure_id.is_some() || tile.one_way.is_some() {
                return false;
            }
            let horizontal = tile
                .road_connections
                .iter()
                .any(|edge| matches!(edge, Heading::East | Heading::West));
            let vertical = tile
                .road_connections
                .iter()
                .any(|edge| matches!(edge, Heading::North | Heading::South));
            horizontal && vertical
        })
        .map(|tile| Point {
            x: tile.x,
            y: tile.y,
        })
        .collect()
}

/// The two lane tiles of the 2-Lane road ending side by side at `end_tile`:
/// D1's recognition conditions only — the tiles sit side by side pointing in
/// opposite directions with the oncoming lane on the driver's left, both
/// lane bodies extend the same way, and neither tile has any other
/// connection or belongs to a structure. Unlike [`open_end_pair`] this does
/// not require the tile behind each end to be an ordinary through tile, so a
/// short road's bare end still counts as a pair for D4's
/// both-lanes-or-neither attach — it is just not turnaround-eligible. The
/// pair is sorted for determinism.
pub(crate) fn lane_pair(map: &GameMap, end_tile: Point) -> Option<(Point, Point)> {
    let tile = map.tile(end_tile)?;
    if tile.kind != "road" || tile.road_structure_id.is_some() {
        return None;
    }
    if crate::roundabouts::is_roundabout_owned(map, end_tile) {
        return None;
    }
    let direction = tile.one_way?;
    // The end tile's only connection points at the tile behind it.
    let [behind_heading] = tile.road_connections.as_slice() else {
        return None;
    };
    // Side by side, opposite directions, oncoming lane on the driver's left.
    let partner = reverse_lane_points(&[end_tile], direction)[0];
    let partner_tile = map.tile(partner)?;
    if partner_tile.kind != "road"
        || partner_tile.road_structure_id.is_some()
        || crate::roundabouts::is_roundabout_owned(map, partner)
    {
        return None;
    }
    if partner_tile.one_way != Some(opposite(direction)) {
        return None;
    }
    let [partner_behind_heading] = partner_tile.road_connections.as_slice() else {
        return None;
    };
    // Both bodies must extend the same way: the pair is one 2-Lane road
    // ending side by side, so an unrelated opposite-direction lane whose
    // body extends the other way is not this end's partner — two opposing
    // road ends whose bodies point away from each other are two separate
    // ends, not the end of one paired road.
    if *partner_behind_heading != *behind_heading {
        return None;
    }
    Some(if end_tile <= partner {
        (end_tile, partner)
    } else {
        (partner, end_tile)
    })
}

/// The two tiles forming an open, turnaround-eligible 2-Lane end through
/// `end_tile`, or `None` when `end_tile` is not one lane's end tile of such
/// a pair. [`lane_pair`]'s recognition plus D1's eligibility rule: the tile
/// behind each end must be an ordinary through tile of the same lane, which
/// gives 1-tile arms no turnaround and a stand-alone road no turnaround
/// under 3 tiles. The pair is sorted for determinism; later checkpoints
/// reuse this lookup.
pub(crate) fn open_end_pair(map: &GameMap, end_tile: Point) -> Option<(Point, Point)> {
    let (end_tile, partner) = lane_pair(map, end_tile)?;
    let direction = map.tile(end_tile)?.one_way?;
    let [behind_heading] = map.tile(end_tile)?.road_connections.as_slice() else {
        return None;
    };
    through_lane_tile(map, end_tile, *behind_heading, direction)?;
    let [partner_behind_heading] = map.tile(partner)?.road_connections.as_slice() else {
        return None;
    };
    through_lane_tile(map, partner, *partner_behind_heading, opposite(direction))?;
    Some((end_tile, partner))
}

/// The ordinary through tile of the same lane behind an open end: `heading`
/// is the end tile's edge toward it; the tile must be unowned road pointing
/// the same way, joined reciprocally, with the lane continuing through it
/// (so an arm only one tile long gets no turnaround).
fn through_lane_tile(
    map: &GameMap,
    end: Point,
    heading: Heading,
    direction: Heading,
) -> Option<Point> {
    let behind = offset(end, heading);
    let tile = map.tile(behind)?;
    if tile.kind != "road"
        || tile.road_structure_id.is_some()
        || crate::roundabouts::is_roundabout_owned(map, behind)
        || tile.one_way != Some(direction)
        || !reciprocal_connection(map, end, heading)
        || !tile.road_connections.contains(&heading)
    {
        return None;
    }
    Some(behind)
}

/// A stored turnaround with the lane arrows its tiles get back when it is
/// taken off.
struct StoredTurnaround {
    a: Point,
    b: Point,
    arrow_at_a: Heading,
    arrow_at_b: Heading,
}

/// Recognize the stored turnaround form anchored at two-way tile `a`: both
/// tiles carry exactly the edge to each other and the edge to their through
/// tiles, and restoring the through tiles' arrows yields opposite lane arrows
/// side by side with the oncoming lane on the driver's left — the form
/// [`put_turnarounds_back`] and the Crossroads template author.
fn stored_turnaround_from(map: &GameMap, a: Point) -> Option<StoredTurnaround> {
    let tile = map.tile(a)?;
    if tile.road_connections.len() != 2 {
        return None;
    }
    for &partner_heading in &tile.road_connections {
        let Some(&behind_heading) = tile
            .road_connections
            .iter()
            .find(|edge| **edge != partner_heading)
        else {
            continue;
        };
        let b = offset(a, partner_heading);
        let Some(partner_tile) = map.tile(b) else {
            continue;
        };
        if partner_tile.kind != "road"
            || partner_tile.road_structure_id.is_some()
            || partner_tile.one_way.is_some()
            || crate::roundabouts::is_roundabout_owned(map, b)
        {
            continue;
        }
        if partner_tile.road_connections.len() != 2
            || !partner_tile
                .road_connections
                .contains(&opposite(partner_heading))
        {
            continue;
        }
        // Restoring each end tile's arrow from the through tile behind it;
        // the arrow runs along the lane axis in both end roles (exit ends
        // point into the end tile, entry ends point into the road).
        let behind_a = offset(a, behind_heading);
        let Some(arrow_at_a) = map.tile(behind_a).and_then(|tile| tile.one_way) else {
            continue;
        };
        if !same_axis(arrow_at_a, behind_heading) {
            continue;
        }
        let Some(&partner_behind_heading) = partner_tile
            .road_connections
            .iter()
            .find(|edge| **edge != opposite(partner_heading))
        else {
            continue;
        };
        let partner_behind = offset(b, partner_behind_heading);
        let Some(arrow_at_b) = map.tile(partner_behind).and_then(|tile| tile.one_way) else {
            continue;
        };
        if !same_axis(arrow_at_b, partner_behind_heading) {
            continue;
        }
        // The same-side rule as `lane_pair`: both through tiles sit on
        // the same side, so a pair of opposing road ends is never taken off
        // or re-bent.
        if arrow_at_a != opposite(arrow_at_b)
            || partner_behind_heading != behind_heading
            || through_lane_tile(map, a, behind_heading, arrow_at_a).is_none()
            || through_lane_tile(map, b, partner_behind_heading, arrow_at_b).is_none()
            || reverse_lane_points(&[a], arrow_at_a)[0] != b
        {
            continue;
        }
        return Some(StoredTurnaround {
            a,
            b,
            arrow_at_a,
            arrow_at_b,
        });
    }
    None
}

/// Turn the turnaround pair two-way, join them with an edge, and keep each
/// tile's connections in canonical (N, E, S, W) order so saves stay valid.
fn bend_tiles_two_way(map: &mut GameMap, a: Point, b: Point, heading: Heading) {
    if let Some(tile) = map.tile_mut(a) {
        tile.one_way = None;
        if !tile.road_connections.contains(&heading) {
            tile.road_connections.push(heading);
            tile.road_connections
                .sort_by_key(|edge| heading_rank(*edge));
        }
    }
    let reciprocal = opposite(heading);
    if let Some(tile) = map.tile_mut(b) {
        tile.one_way = None;
        if !tile.road_connections.contains(&reciprocal) {
            tile.road_connections.push(reciprocal);
            tile.road_connections
                .sort_by_key(|edge| heading_rank(*edge));
        }
    }
}

#[cfg(test)]
mod random_cities {
    use super::*;
    use crate::model::RoundaboutSize;
    use crate::{GameEngine, GameIntent, RoadPreset};

    /// Deterministic LCG so the test needs no `rand` dependency.
    struct Lcg(u64);

    impl Lcg {
        fn below(&mut self, bound: u64) -> u64 {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            self.0 % bound
        }
    }

    fn blank_engine() -> GameEngine {
        let mut request = crate::canonical_default_request();
        request.template_id = "blankGrid".to_string();
        GameEngine::from_sandbox_request(request)
            .expect("blank grid fixture request should remain valid")
    }

    fn assert_road_change_invariants(engine: &mut GameEngine) {
        // (1) The city loads again from its own snapshot.
        let saved = engine.snapshot_for_save();
        GameEngine::from_snapshot(saved).expect("the city must load from its own snapshot");
        let map = engine.snapshot().map.clone();
        // (2) Taking turnarounds off and putting them back changes nothing.
        let mut roundtrip = map.clone();
        take_turnarounds_off(&mut roundtrip);
        put_turnarounds_back(&mut roundtrip);
        assert_eq!(
            roundtrip, map,
            "take-off + put-back must not change the map"
        );
        // (3) Recording the roundabout ports again changes nothing: the ports
        // were recorded once, from the finished map.
        let mut ports = map.clone();
        crate::roundabouts::sync_roundabout_ports(&mut ports);
        assert_eq!(ports, map, "recording the ports again must change nothing");
    }

    /// Seeded random building (brief Risks table / ruling R3): ten cities,
    /// four applied strokes, roundabout placements or demolition drags each
    /// (a drag sometimes targets a placed roundabout), the three invariants
    /// asserted after every applied change. Prints nothing on success and
    /// stays well inside a few seconds.
    #[test]
    fn random_strokes_and_roundabouts_stay_loadable_and_self_consistent() {
        let mut rng = Lcg(0x86_62);
        for _city in 0..10 {
            let mut engine = blank_engine();
            let mut applied = 0;
            let mut attempts = 0;
            while applied < 4 {
                attempts += 1;
                assert!(
                    attempts <= 60,
                    "fixture could not reach four applied changes"
                );
                // Ordinary road tiles are the demolition targets, so a
                // removal drag always has something to remove once a stroke
                // has landed.
                let removable_roads: Vec<Point> = engine
                    .snapshot()
                    .map
                    .tiles
                    .iter()
                    .filter(|tile| tile.kind == "road" && tile.road_structure_id.is_none())
                    .map(|tile| Point {
                        x: tile.x,
                        y: tile.y,
                    })
                    .collect();
                let change = if rng.below(5) == 0 {
                    GameIntent::PlaceRoundabout {
                        origin: Point {
                            x: 2 + rng.below(24) as i32,
                            y: 2 + rng.below(14) as i32,
                        },
                        size: if rng.below(4) == 0 {
                            RoundaboutSize::Standard3x3
                        } else {
                            RoundaboutSize::Compact2x2
                        },
                    }
                } else if rng.below(3) == 0 && !removable_roads.is_empty() {
                    // A drag sometimes targets a placed roundabout, so the
                    // roundabout branch of RemoveAtTiles (take-off before
                    // the removal, one finish after the loop) gets random
                    // coverage too.
                    let roundabout_tiles: Vec<Point> = engine
                        .snapshot()
                        .map
                        .road_structures
                        .iter()
                        .flat_map(|structure| match structure {
                            crate::model::RoadStructure::Roundabout { .. } => {
                                structure.footprint().to_vec()
                            }
                            _ => Vec::new(),
                        })
                        .collect();
                    let targets = if roundabout_tiles.is_empty() || rng.below(2) == 0 {
                        &removable_roads
                    } else {
                        &roundabout_tiles
                    };
                    let points = (0..1 + rng.below(3))
                        .map(|_| targets[rng.below(targets.len() as u64) as usize])
                        .collect();
                    GameIntent::RemoveAtTiles { points }
                } else if rng.below(2) == 0 {
                    let x0 = 2 + rng.below(19) as i32;
                    let y = 2 + rng.below(14) as i32;
                    let end = x0 + 3 + rng.below(5) as i32;
                    GameIntent::LayRoadLine {
                        points: (x0..end).map(|x| Point { x, y }).collect(),
                        preset: RoadPreset::DualBidirectional,
                    }
                } else {
                    let x = 2 + rng.below(24) as i32;
                    let y0 = 2 + rng.below(9) as i32;
                    let end = y0 + 3 + rng.below(5) as i32;
                    GameIntent::LayRoadLine {
                        points: (y0..end).map(|y| Point { x, y }).collect(),
                        preset: RoadPreset::DualBidirectional,
                    }
                };
                let result = engine.dispatch(change);
                if !result.applied {
                    continue;
                }
                applied += 1;
                assert_road_change_invariants(&mut engine);
            }
        }
    }
}
