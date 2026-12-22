//! Turnarounds derived from the lanes (HPA-862).
//!
//! A turnaround is the bend at every open 2-Lane road end: the two end tiles
//! become two-way and gain an edge between them. It is stored in the map like
//! any other road, so routing, stop access, rendering, saves and undo need no
//! new concept. The shared road-change sequence (spec D1) takes turnarounds
//! off before a change and puts them back after it, so strokes and their
//! validations only ever see plain lanes, and a tile with an edge across its
//! arrow (D5) becomes a bend instead of an unloadable save.

use crate::heading::{heading_between, heading_rank, offset, opposite};
use crate::model::{GameMap, Heading, Point};
use crate::rejection::{GameplayRejection, GameplayResult, RejectionCode};
use crate::road::{reciprocal_connection, reverse_lane_points, same_axis};

/// Steps 3–7 of the shared road-change sequence (spec D1): rebuild automatic
/// junctions, clear arrows that no longer fit their tile (D5), keep the
/// stroke's promise that reused tiles kept their arrows, put turnarounds back
/// wherever an open 2-Lane end now exists, and record each roundabout's ports
/// once from the finished map. Road changes that are not strokes (roundabout
/// placement and removal) pass an empty `reused_one_way_tiles`, which skips
/// step 5.
pub(crate) fn finish_road_change(
    map: &mut GameMap,
    reused_one_way_tiles: &[(Point, Heading)],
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
/// pair, so the road change applies to plain lanes.
pub(crate) fn take_turnarounds_off(map: &mut GameMap) {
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
            restored.push(turnaround);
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
}

/// The two tiles forming an open 2-Lane end through `end_tile`, or `None`
/// when `end_tile` is not one lane's end tile of such a pair. All D1
/// conditions must hold: the lane tiles sit side by side pointing in opposite
/// directions with the oncoming lane on the driver's left, neither tile has
/// any other connection or belongs to a structure, and the tile behind each
/// one is an ordinary through tile of the same lane. The pair is sorted for
/// determinism; later checkpoints reuse this lookup.
pub(crate) fn open_end_pair(map: &GameMap, end_tile: Point) -> Option<(Point, Point)> {
    let tile = map.tile(end_tile)?;
    if tile.kind != "road" || tile.road_structure_id.is_some() {
        return None;
    }
    if crate::roundabouts::is_roundabout_owned(map, end_tile) {
        return None;
    }
    let direction = tile.one_way?;
    // The end tile's only connection points at the through tile behind it.
    let [behind_heading] = tile.road_connections.as_slice() else {
        return None;
    };
    through_lane_tile(map, end_tile, *behind_heading, direction)?;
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
    through_lane_tile(map, partner, *partner_behind_heading, opposite(direction))?;
    Some(if end_tile <= partner {
        (end_tile, partner)
    } else {
        (partner, end_tile)
    })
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
        if arrow_at_a != opposite(arrow_at_b)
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
