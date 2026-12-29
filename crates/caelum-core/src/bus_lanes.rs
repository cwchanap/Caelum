//! Bus lanes on avenues (CAELUM-75).
//!
//! A bus lane is a mark on an avenue tile that says what its outer lane is for.
//! The lanes still decide what is an avenue ([`crate::avenues`]), which also
//! drops the mark where a tile stops being one. What the mark does to traffic
//! is in [`crate::traffic`].

use crate::heading::{offset, oncoming_side, opposite};
use crate::model::{GameMap, Heading, Point};
use crate::road::same_axis;

/// The price of the bus lanes on one tile of avenue, both sides together.
pub const BUS_LANES_COST: i32 = 100;

/// Put bus lanes on every tile of an avenue stroke, or take them out. Returns
/// the tiles that changed. Junction tiles never have one.
pub(crate) fn mark_stroke(
    map: &mut GameMap,
    rows: &[Vec<Point>; 2],
    bus_lanes: bool,
) -> Vec<Point> {
    let mut changed = Vec::new();
    for &point in rows.iter().flatten() {
        let Some(tile) = map.tile_mut(point) else {
            continue;
        };
        if tile.road_structure_id.is_none() && tile.bus_lane != bus_lanes {
            tile.bus_lane = bus_lanes;
            changed.push(point);
        }
    }
    changed
}

/// What the bus lanes a stroke adds cost: the price of one tile for every pair
/// of tiles across the stroke that gets them.
pub(crate) fn added_cost(before: &GameMap, after: &GameMap, rows: &[Vec<Point>; 2]) -> i32 {
    let marked = |map: &GameMap, point: Point| map.tile(point).is_some_and(|tile| tile.bus_lane);
    let gains = |point: Point| marked(after, point) && !marked(before, point);
    rows[0]
        .iter()
        .zip(&rows[1])
        .map(|(&near, &far)| i32::from(gains(near) || gains(far)) * BUS_LANES_COST)
        .sum()
}

/// Whether a tile that a junction gave back to the road, as a lane in
/// `direction`, has the bus lane of the avenue around it. The other half of the
/// avenue decides, and without one the lane on both sides of the tile.
pub(crate) fn comes_back(map: &GameMap, point: Point, direction: Heading) -> bool {
    if let Some(other_half) = map.tile(offset(point, oncoming_side(direction, map.driving_side))) {
        if other_half.one_way == Some(opposite(direction)) {
            return other_half.bus_lane;
        }
    }
    let mut ways = [direction, opposite(direction)]
        .into_iter()
        .filter_map(|way| next_lane_has_mark(map, point, way))
        .peekable();
    ways.peek().is_some() && ways.all(|marked| marked)
}

/// The mark of the first tile with an arrow that the road reaches from `start`.
fn next_lane_has_mark(map: &GameMap, start: Point, way: Heading) -> Option<bool> {
    let mut point = start;
    // A road without an arrow can't be longer than the map.
    for _ in 0..map.width.max(map.height) {
        if !map.tile(point)?.road_connections.contains(&way) {
            return None;
        }
        point = offset(point, way);
        let tile = map.tile(point)?;
        if let Some(arrow) = tile.one_way {
            return same_axis(arrow, way).then_some(tile.bus_lane);
        }
    }
    None
}
