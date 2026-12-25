//! Avenue type and the stored side (CAELUM-72 D1).
//!
//! An avenue lane is a one-way tile with the opposite arrow on the tile
//! beside it, on the oncoming side; a one-way tile without that partner is a
//! one-way street and a two-way tile is a street. The two-way end pieces of
//! an avenue — turnarounds and narrowings alike — count as avenue too,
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

use crate::heading::{canonical_headings, heading_between, offset, opposite};
use crate::model::{GameMap, Heading, Point};
use crate::road::{reciprocal_connection, reverse_lane_points, same_axis};

/// What the tile on a lane's oncoming side turns out to be.
#[derive(Clone, Copy, PartialEq, Eq)]
enum OncomingSide {
    /// The opposite arrow sits there: a proper pair.
    Lane,
    /// A structure tile (junction or roundabout) shadows the pair position.
    /// The lane stays avenue only when it leads to a pair or a recognised
    /// end piece along its own lane — a side street joining only the near
    /// half must not slow the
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
    let sides = derive_avenue_sides(map);
    for tile in &mut map.tiles {
        let point = Point {
            x: tile.x,
            y: tile.y,
        };
        tile.avenue_side = sides.get(&point).copied();
    }
}

/// The avenue sides the map derives geometrically — paired and
/// junction-shadowed lanes plus the stored end pieces — without writing
/// the field. [`refresh_avenue_sides`] stores exactly this on
/// `avenue_side`; lane rules read this form so a stale or hand-edited
/// field cannot change them (D1).
pub(crate) fn derive_avenue_sides(map: &GameMap) -> HashMap<Point, Heading> {
    let mut sides = derive_lane_sides(map);

    // A stored turnaround or narrowing pair is an avenue's two-way end
    // piece; junction-owned pairs never match, so junction tiles still
    // carry no side.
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
        if let Some(turnaround) = crate::turnarounds::stored_turnaround_from(map, point) {
            if let Some(side) = heading_between(point, turnaround.b) {
                sides.insert(point, side);
            }
        } else if let Some(narrowing) = stored_narrowing_from(map, point) {
            if let Some(side) = heading_between(point, narrowing.b) {
                sides.insert(point, side);
            }
        }
    }

    sides
}

/// The avenue lanes of the map as D1 derives them, read-only: each paired
/// or pair/end-piece-reaching lane tile mapped to the heading of its
/// oncoming side.
/// End pieces are not lanes and are not represented here. This is the
/// geometric lane-membership evidence lane rules use; the stored
/// `avenue_side` field is its materialization for the renderer.
pub(crate) fn derive_lane_sides(map: &GameMap) -> HashMap<Point, Heading> {
    let mut sides: HashMap<Point, Heading> = HashMap::new();
    let mut lanes: HashMap<Point, LaneMark> = HashMap::new();
    let mut end_piece_lane_arrows: HashMap<Point, Heading> = HashMap::new();

    for tile in &map.tiles {
        if tile.kind != "road" || tile.road_structure_id.is_some() {
            continue;
        }
        let point = Point {
            x: tile.x,
            y: tile.y,
        };
        let Some(direction) = tile.one_way else {
            if crate::roundabouts::is_roundabout_owned(map, point) {
                continue;
            }
            // A geometrically recognised end piece is lane-pair evidence
            // even though its stored tiles are two-way: its arrows are the
            // lanes it will have again whenever the piece comes off.
            if let Some(turnaround) = crate::turnarounds::stored_turnaround_from(map, point) {
                if point <= turnaround.b {
                    end_piece_lane_arrows.insert(turnaround.a, turnaround.arrow_at_a);
                    end_piece_lane_arrows.insert(turnaround.b, turnaround.arrow_at_b);
                }
            } else if let Some(narrowing) = stored_narrowing_from(map, point) {
                if point <= narrowing.b {
                    end_piece_lane_arrows.insert(narrowing.a, narrowing.arrow_at_a);
                    end_piece_lane_arrows.insert(narrowing.b, narrowing.arrow_at_b);
                }
            }
            continue;
        };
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

    // A lane tile beside a structure tile keeps its avenue side when its own
    // lane leads to a pair or a recognised end piece: flood each connected
    // run of same-direction lane tiles and share that evidence with the
    // shadowed members. Runs contain only
    // paired and structure-shadowed tiles — unpaired tiles are gaps, so a
    // shadowed tile separated from every pair by street stays a street.
    let mut visited = HashSet::new();
    for start in lanes.keys().copied().collect::<Vec<_>>() {
        if !visited.insert(start) {
            continue;
        }
        let mut component = Vec::new();
        let mut has_lane_pair = false;
        let mut touches_end_piece = false;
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
                if end_piece_lane_arrows.get(&next) == Some(&mark.direction)
                    && reciprocal_connection(map, point, edge)
                {
                    touches_end_piece = true;
                }
                let Some(next_mark) = lanes.get(&next) else {
                    continue;
                };
                if next_mark.direction != mark.direction || !visited.insert(next) {
                    continue;
                }
                queue.push_back(next);
            }
        }
        if has_lane_pair || touches_end_piece {
            for point in component {
                let mark = &lanes[&point];
                if mark.oncoming == OncomingSide::Structure {
                    sides.insert(point, mark.side);
                }
            }
        }
    }

    sides
}

/// Whether `point` is one half of a direct lane pair right now: an unowned,
/// non-roundabout one-way tile carrying `direction`, with the opposite
/// arrow at its oncoming-side position. This is the O(1) revalidation form
/// of [`paired_lane_arrows`]; structure-shadowed lanes are not direct pairs.
pub(crate) fn is_paired_lane(map: &GameMap, point: Point, direction: Heading) -> bool {
    let Some(tile) = map.tile(point) else {
        return false;
    };
    if tile.kind != "road"
        || tile.road_structure_id.is_some()
        || crate::roundabouts::is_roundabout_owned(map, point)
        || tile.one_way != Some(direction)
    {
        return false;
    }
    let Some(&partner) = reverse_lane_points(&[point], direction).first() else {
        return false;
    };
    classify_oncoming(map, partner, direction) == OncomingSide::Lane
}

/// The arrows of the tiles that are one half of a lane pair right now:
/// each unowned one-way tile whose oncoming-side position holds the
/// opposite arrow, mapped to its arrow. End-piece joining captures this
/// before junction rebuilding and the D5 arrow rule strip arrows, so the
/// junction row can demand evidence that its candidates were genuine
/// avenue lanes — two-way street tiles and unrelated one-way streets
/// carry none. Only direct pairs count: a tile whose partner position
/// is shadowed by a structure is the rebuild's business, not evidence.
pub(crate) fn paired_lane_arrows(map: &GameMap) -> HashMap<Point, Heading> {
    let mut arrows = HashMap::new();
    for tile in &map.tiles {
        let point = Point {
            x: tile.x,
            y: tile.y,
        };
        if let Some(direction) = tile.one_way {
            if is_paired_lane(map, point, direction) {
                arrows.insert(point, direction);
            }
        }
    }
    arrows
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

/// Facts about a candidate avenue end pair (CAELUM-72 D4): `first` and
/// `second` are adjacent road tiles and `join` is the heading from `first`
/// to `second`, perpendicular to the lane axis. Recognition looks at what
/// lies behind each tile — never at the shape alone: behind each end must
/// be its own lane (the one-way tile with this side's arrow) or a
/// junction, which is what lets an end one tile past a side street count
/// while two parallel streets whose ends are joined never do.
pub(crate) struct AvenueEndFacts {
    /// `first`'s lane continues straight past the end.
    pub(crate) continues_first: bool,
    /// `second`'s lane continues straight past the end.
    pub(crate) continues_second: bool,
    /// `first` carries a side street.
    pub(crate) side_street_first: bool,
    /// `second` carries a side street.
    pub(crate) side_street_second: bool,
    /// The lane arrow `first`'s side carried, derived from the end's
    /// direction and the oncoming side — never read through a junction.
    pub(crate) arrow_at_first: Heading,
    /// The lane arrow `second`'s side carried.
    pub(crate) arrow_at_second: Heading,
    /// The axis direction both lane bodies extend toward the avenue —
    /// behind each end, where its own lane or a junction must sit.
    pub(crate) behind: Heading,
}

/// Recognise a candidate avenue end pair: two adjacent tiles `first` and
/// `second` (`join` runs `first` -> `second`, perpendicular to the lane
/// axis) whose lane bodies extend the same way, where behind each tile is
/// its own lane or a junction. Both-lanes-continue is a mid-block pair and
/// is rejected here; the callers split the rest into D4's rows — a side
/// street joins the pair into a junction, exactly one side continuing
/// narrows it, and neither continuing with no side street is the
/// turnaround's case.
pub(crate) fn avenue_end_facts(
    map: &GameMap,
    first: Point,
    second: Point,
    join: Heading,
) -> Option<AvenueEndFacts> {
    for point in [first, second] {
        let tile = map.tile(point)?;
        if tile.kind != "road" || crate::roundabouts::is_roundabout_owned(map, point) {
            return None;
        }
    }
    // The lane axis is perpendicular to the join between the end tiles.
    let axis: Vec<Heading> = canonical_headings()
        .into_iter()
        .filter(|heading| !same_axis(*heading, join))
        .collect();
    let [axis_first, axis_second] = axis.as_slice() else {
        return None;
    };
    // Per tile: which axis directions it connects along (bit 1 for
    // `axis_first`, bit 2 for `axis_second`), and whether a side street
    // leaves it past the join — `first`'s far side is `opposite(join)`,
    // `second`'s is `join`. A structure tile keeps its internal edges:
    // an end tile absorbed into the junction behind it still connects
    // that way, and hiding the edge would hide its behind from the rule
    // below. The behind check — own lane or junction, never shape — is
    // what keeps junction plumbing from inventing end pairs.
    let mut masks = [0u8; 2];
    let mut side_streets = [false; 2];
    for (index, (_, tile)) in [(first, map.tile(first)?), (second, map.tile(second)?)]
        .into_iter()
        .enumerate()
    {
        let connections = &tile.road_connections;
        masks[index] = connections.iter().fold(0u8, |mask, edge| {
            if *edge == *axis_first {
                mask | 1
            } else if *edge == *axis_second {
                mask | 2
            } else {
                mask
            }
        });
        let away = if index == 0 { opposite(join) } else { join };
        side_streets[index] = connections.contains(&away);
    }
    // Both lane bodies must extend the same way: exactly one axis direction
    // is shared, and it points behind each end. The other axis direction
    // is forward — a side whose mask carries it continues past the end.
    let shared = masks[0] & masks[1];
    if shared == 0 || shared == 3 {
        return None;
    }
    let behind = if shared == 1 {
        *axis_first
    } else {
        *axis_second
    };
    let forward = if behind == *axis_first {
        *axis_second
    } else {
        *axis_first
    };
    let forward_bit = if shared == 1 { 2 } else { 1 };
    let continues_first = masks[0] & forward_bit != 0;
    let continues_second = masks[1] & forward_bit != 0;
    if continues_first && continues_second {
        return None;
    }
    // Derive each side's lane arrow from the end's direction and the
    // oncoming side — the rule `lane_pair` uses — keeping it only when it
    // matches the arrow the tile still carries: a one-way lane end must
    // agree, a two-way tile (a side street already cleared its arrow)
    // accepts what the lanes say.
    let mut arrows = None;
    for arrow_first in [behind, forward] {
        let arrow_second = opposite(arrow_first);
        if reverse_lane_points(&[first], arrow_first)[0] != second
            || reverse_lane_points(&[second], arrow_second)[0] != first
        {
            continue;
        }
        let agrees_first = map
            .tile(first)
            .is_some_and(|tile| tile.one_way.is_none_or(|arrow| arrow == arrow_first));
        let agrees_second = map
            .tile(second)
            .is_some_and(|tile| tile.one_way.is_none_or(|arrow| arrow == arrow_second));
        if agrees_first && agrees_second {
            arrows = Some((arrow_first, arrow_second));
            break;
        }
    }
    let (arrow_at_first, arrow_at_second) = arrows?;
    // What lies behind each end decides, never the shape alone: the tile
    // immediately behind must be this side's own lane — the one-way tile
    // carrying the side's arrow — or a junction, which is what lets an
    // end one tile past a side street count while parallel streets whose
    // ends are joined never do. D4's rule is literal here: the lane need
    // not re-derive as a whole avenue (a side street on the far lane or
    // a stored piece beside it breaks that derivation without breaking
    // the end), and nothing is read through a junction — a player-drawn
    // joined pair beside one is absorbed by the rebuild before narrowings
    // are put back, so only genuine ends are recognised here.
    for (point, arrow) in [(first, arrow_at_first), (second, arrow_at_second)] {
        let behind_point = offset(point, behind);
        let tile = map.tile(behind_point)?;
        if tile.kind != "road" || crate::roundabouts::is_roundabout_owned(map, behind_point) {
            return None;
        }
        let own_lane = tile.road_structure_id.is_none() && tile.one_way == Some(arrow);
        let junction = tile.road_structure_id.is_some();
        // The end's edge toward behind is already proven by the masks;
        // the tile behind must link back for the end to have a behind.
        if !(own_lane || junction) || !reciprocal_connection(map, point, behind) {
            return None;
        }
    }
    Some(AvenueEndFacts {
        continues_first,
        continues_second,
        side_street_first: side_streets[0],
        side_street_second: side_streets[1],
        arrow_at_first,
        arrow_at_second,
        behind,
    })
}

/// A stored narrowing with the lane arrows its tiles get back when it is
/// taken off. `a`/`b` are the two end tiles; the avenue derivation reads
/// the pair to mark them as an avenue's two-way end pieces.
pub(crate) struct StoredNarrowing {
    pub(crate) a: Point,
    pub(crate) b: Point,
    pub(crate) arrow_at_a: Heading,
    pub(crate) arrow_at_b: Heading,
}

/// Whether the exact adjacent pair `a`/`b` is a stored narrowing: the
/// pair [`avenue_end_facts`] accepts with exactly one side continuing and
/// no side street. End-piece finalization uses the exact-pair form so a
/// tile beside several roads cannot validate one narrowing through another.
pub(crate) fn stored_narrowing_pair(map: &GameMap, a: Point, b: Point) -> Option<StoredNarrowing> {
    let tile = map.tile(a)?;
    if tile.kind != "road"
        || tile.road_structure_id.is_some()
        || tile.one_way.is_some()
        || crate::roundabouts::is_roundabout_owned(map, a)
    {
        return None;
    }
    let join = heading_between(a, b)?;
    if !tile.road_connections.contains(&join) {
        return None;
    }
    let partner_tile = map.tile(b)?;
    if partner_tile.kind != "road"
        || partner_tile.road_structure_id.is_some()
        || partner_tile.one_way.is_some()
        || crate::roundabouts::is_roundabout_owned(map, b)
        || !partner_tile.road_connections.contains(&opposite(join))
    {
        return None;
    }
    let facts = avenue_end_facts(map, a, b, join)?;
    // A narrowing continues on exactly one side and carries no side
    // street; neither-continuing is the turnaround's shape and
    // both-continuing is mid-block.
    if facts.continues_first == facts.continues_second
        || facts.side_street_first
        || facts.side_street_second
    {
        return None;
    }
    Some(StoredNarrowing {
        a,
        b,
        arrow_at_a: facts.arrow_at_first,
        arrow_at_b: facts.arrow_at_second,
    })
}

/// Recognise the stored narrowing form anchored at two-way tile `a`: the
/// two-way joined end piece an avenue leaves where one lane goes on as a
/// street, a one-way street or into a crossing. Also read by the avenue
/// derivation, which marks each recognised pair as an avenue's two-way end
/// piece.
pub(crate) fn stored_narrowing_from(map: &GameMap, a: Point) -> Option<StoredNarrowing> {
    let tile = map.tile(a)?;
    for &join in &tile.road_connections {
        let b = offset(a, join);
        if let Some(narrowing) = stored_narrowing_pair(map, a, b) {
            return Some(narrowing);
        }
    }
    None
}
