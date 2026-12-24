//! Avenue type and the stored side (CAELUM-72 D1).
//!
//! An avenue lane is a one-way tile with the opposite arrow on the tile
//! beside it, on the oncoming side; a one-way tile without that partner is a
//! one-way street and a two-way tile is a street. The two-way end pieces of
//! an avenue — turnarounds today, narrowings later — count as avenue too,
//! and junction or roundabout tiles never carry the field. Each avenue tile
//! stores which side its other half is on in `avenue_side`, so the renderer
//! never works the pairs out again: two avenues can lie side by side with
//! inner lanes pointing opposite ways, which a bare "is avenue" flag could
//! not tell apart.
//!
//! The field is worked out again as the last map step of every road change
//! ([`crate::turnarounds::finish_road_change`]) and again on load and save
//! ([`crate::persistence`]); nobody sets it by hand and no lane rule reads
//! it, so demolishing one side leaves a one-way street without an extra
//! rule. This module also owns the 2-Lane end pair check that the turnaround
//! and roundabout code share, so pairs are recognised in one place.

use std::collections::{HashMap, HashSet, VecDeque};

use crate::heading::{heading_between, offset, opposite};
use crate::model::{GameMap, Heading, Point};
use crate::road::{reverse_lane_points, same_axis};

/// What the tile on a lane's oncoming side turns out to be.
#[derive(Clone, Copy, PartialEq, Eq)]
enum OncomingSide {
    /// The opposite arrow sits there: a proper pair.
    Lane,
    /// A structure tile (junction or roundabout) shadows the pair position.
    /// The lane stays avenue only when it leads to a pair along its own
    /// lane — a side street joining only the near half must not slow the
    /// far lane or open a grass gap in it.
    Structure,
    /// Anything else — empty land, a street, a same-way lane — is no
    /// partner, and the tile is a one-way street.
    None,
}

/// One eligible one-way tile's pairing facts, kept for the lane-component
/// walk that resolves [`OncomingSide::Structure`] tiles.
struct LaneMark {
    direction: Heading,
    /// Heading from this tile toward the oncoming-side position, stored
    /// even when the position is shadowed: the structure tile there still
    /// is this lane's other half.
    side: Heading,
    oncoming: OncomingSide,
}

/// Recompute `avenue_side` for every tile of the map. Junction and
/// roundabout tiles, non-road tiles and tiles with no derived side all end
/// up with `None`.
pub(crate) fn refresh_avenue_sides(map: &mut GameMap) {
    let mut sides: HashMap<Point, Heading> = HashMap::new();
    let mut lanes: HashMap<Point, LaneMark> = HashMap::new();

    for tile in &map.tiles {
        if tile.kind != "road" || tile.road_structure_id.is_some() {
            continue;
        }
        let point = Point {
            x: tile.x,
            y: tile.y,
        };
        match tile.one_way {
            Some(direction) => {
                let Some(&partner) = reverse_lane_points(&[point], direction).first() else {
                    continue;
                };
                let Some(side) = heading_between(point, partner) else {
                    continue;
                };
                let oncoming = classify_oncoming(map, partner, direction);
                if oncoming == OncomingSide::Lane {
                    sides.insert(point, side);
                }
                // Only paired and structure-shadowed tiles form lane runs.
                // An unpaired tile is a gap: it neither earns the field nor
                // carries it to structure-shadowed tiles beyond it, so a
                // one-way street beside an unrelated junction cannot reach a
                // distant pair through the street's unpaired stretch.
                if oncoming != OncomingSide::None {
                    lanes.insert(
                        point,
                        LaneMark {
                            direction,
                            side,
                            oncoming,
                        },
                    );
                }
            }
            // A stored turnaround pair is an avenue's two-way end piece.
            None => {
                if let Some(turnaround) = crate::turnarounds::stored_turnaround_from(map, point) {
                    if let Some(side) = heading_between(point, turnaround.b) {
                        sides.insert(point, side);
                    }
                }
            }
        }
    }

    // A lane tile beside a structure tile keeps its avenue side when its own
    // lane leads to a pair: flood each connected run of same-direction lane
    // tiles and share the pair with the shadowed members. Runs contain only
    // paired and structure-shadowed tiles — unpaired tiles are gaps, so a
    // shadowed tile separated from every pair by street stays a street.
    let mut visited = HashSet::new();
    for start in lanes.keys().copied().collect::<Vec<_>>() {
        if !visited.insert(start) {
            continue;
        }
        let mut component = Vec::new();
        let mut has_lane_pair = false;
        let mut queue = VecDeque::from([start]);
        while let Some(point) = queue.pop_front() {
            component.push(point);
            let mark = &lanes[&point];
            has_lane_pair |= mark.oncoming == OncomingSide::Lane;
            let Some(tile) = map.tile(point) else {
                continue;
            };
            for &edge in &tile.road_connections {
                if !same_axis(edge, mark.direction) {
                    continue;
                }
                let next = offset(point, edge);
                let Some(next_mark) = lanes.get(&next) else {
                    continue;
                };
                if next_mark.direction != mark.direction || !visited.insert(next) {
                    continue;
                }
                queue.push_back(next);
            }
        }
        if has_lane_pair {
            for point in component {
                let mark = &lanes[&point];
                if mark.oncoming == OncomingSide::Structure {
                    sides.insert(point, mark.side);
                }
            }
        }
    }

    for tile in &mut map.tiles {
        let point = Point {
            x: tile.x,
            y: tile.y,
        };
        tile.avenue_side = sides.get(&point).copied();
    }
}

/// Classify the tile at a lane's oncoming-side position: the opposite-arrow
/// lane makes a pair, a structure tile only shadows one, and everything else
/// is no partner at all.
fn classify_oncoming(map: &GameMap, partner: Point, direction: Heading) -> OncomingSide {
    let Some(tile) = map.tile(partner) else {
        return OncomingSide::None;
    };
    if tile.kind != "road" {
        return OncomingSide::None;
    }
    if tile.road_structure_id.is_some() || crate::roundabouts::is_roundabout_owned(map, partner) {
        return OncomingSide::Structure;
    }
    if tile.one_way == Some(opposite(direction)) {
        OncomingSide::Lane
    } else {
        OncomingSide::None
    }
}

/// The two lane tiles of the 2-Lane road ending side by side at `end_tile`:
/// D1's recognition conditions only — the tiles sit side by side pointing in
/// opposite directions with the oncoming lane on the driver's left, both
/// lane bodies extend the same way, and neither tile has any other
/// connection or belongs to a structure. Unlike `open_end_pair` in
/// `turnarounds.rs` this does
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
    // The same opposite-arrow recognition the avenue refresh uses: the
    // oncoming-side position must classify as a paired lane.
    if classify_oncoming(map, partner, direction) != OncomingSide::Lane {
        return None;
    }
    let partner_tile = map.tile(partner)?;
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
