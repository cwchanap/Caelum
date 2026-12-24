//! Turnarounds and narrowings derived from the lanes (HPA-862, CAELUM-72).
//!
//! A turnaround is the bend at every open 2-Lane road end: the two end tiles
//! become two-way and gain an edge between them. A narrowing is the same
//! stored form where one lane goes on past the end — a street, a one-way
//! street or a crossing — and end tiles carrying a side street join into a
//! junction instead. All are stored in the map like any other road, so
//! routing, stop access, rendering, saves and undo need no new concept. The
//! shared road-change sequence (spec D1) takes end pieces off before a
//! change and puts them back after it, so strokes and their validations
//! only ever see plain lanes, and a tile with an edge across its arrow (D5)
//! becomes a bend instead of an unloadable save.

use std::collections::{BTreeSet, HashMap, HashSet};

use crate::heading::{canonical_headings, heading_between, heading_rank, offset, opposite};
use crate::model::{GameMap, Heading, Point};
use crate::rejection::{GameplayRejection, GameplayResult, RejectionCode};
use crate::road::{reciprocal_connection, reverse_lane_points, same_axis};

/// What taking end pieces off leaves for the finish step: the unowned
/// bends of the plain-lane map (for lane-direction restoration) and the
/// paired-lane arrows the map carried once the pieces were stripped —
/// the strongest provenance the junction row can ask for, captured
/// before the change's authoring can clear arrows or rebuild ownership.
#[derive(Default)]
pub(crate) struct PiecesTakenOff {
    pub(crate) bends: HashSet<Point>,
    pub(crate) lane_arrows: HashMap<Point, Heading>,
}

/// Steps 3–8 of the shared road-change sequence (spec D1): rebuild automatic
/// junctions, clear arrows that no longer fit their tile (D5), keep the
/// stroke's promise that reused tiles kept their arrows, restore the arrow of
/// a bend the change returned to a single axis, put turnarounds back wherever
/// an open 2-Lane end now exists, record each roundabout's ports once from
/// the finished map, and work the avenue sides out last from the finished
/// lanes (CAELUM-72 D1). Road changes that are not strokes (roundabout
/// placement and removal) pass an empty `reused_one_way_tiles`, which skips
/// step 5.
pub(crate) fn finish_road_change(
    map: &mut GameMap,
    reused_one_way_tiles: &[(Point, Heading)],
    taken_off: &PiecesTakenOff,
) -> GameplayResult<()> {
    // Lane-pair evidence comes from two captures, unioned: the pre-change
    // scan inside `take_turnarounds_off` (stored pieces already stripped
    // to lanes, before authoring can clear their arrows) and a scan of
    // the authored map here, before junction rebuilding and the D5 arrow
    // rule strip arrows and ownership — the latter covers lanes the
    // change itself just authored. The end-piece rules revalidate either
    // source against the final geometry; evidence only proves the tile
    // was an avenue lane, never that it still is one.
    let mut lane_arrows = taken_off.lane_arrows.clone();
    lane_arrows.extend(crate::avenues::paired_lane_arrows(map));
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
    crate::road::restore_unowned_lane_directions(map, &taken_off.bends);
    put_turnarounds_back(map, &lane_arrows)?;
    crate::roundabouts::sync_roundabout_ports(map);
    crate::avenues::refresh_avenue_sides(map);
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

/// D1 step 6: put end pieces back wherever an open 2-Lane end exists.
/// CAELUM-72 D4 splits the work around the last junction rebuild: end tiles
/// carrying a side street join first so the rebuild absorbs them into a
/// junction — a joined pair beside a junction never stays separate, so
/// only the pieces joined after the rebuild can sit next to one — then
/// turnarounds and narrowings join.
pub(crate) fn put_turnarounds_back(
    map: &mut GameMap,
    lane_arrows: &HashMap<Point, Heading>,
) -> GameplayResult<()> {
    // D4 row 3: end tiles with a side street join ahead of the last
    // junction rebuild, which then absorbs the pair.
    let (junction_pairs, _) = avenue_end_pairs(map, lane_arrows);
    let mut joined = false;
    for (a, b) in junction_pairs {
        if let Some(heading) = heading_between(a, b) {
            joined |= bend_tiles_two_way(map, a, b, heading);
        }
    }
    if joined {
        crate::road::refresh_all_automatic_junctions(map)?;
    }
    // After the last rebuild: turnarounds, then narrowings.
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
    let (_, narrowing_pairs) = avenue_end_pairs(map, lane_arrows);
    for (a, b) in narrowing_pairs {
        // A narrowing is stored unowned: a pair the rebuild just junctioned
        // is already connected and takes no piece.
        let unowned = [a, b].iter().all(|point| {
            map.tile(*point)
                .is_some_and(|tile| tile.road_structure_id.is_none())
        });
        if !unowned {
            continue;
        }
        let Some(heading) = heading_between(a, b) else {
            continue;
        };
        bend_tiles_two_way(map, a, b, heading);
    }
    Ok(())
}

/// An end-piece pair: the two tiles joined side by side, sorted.
type EndPair = (Point, Point);

/// D4 end-piece pairs found by [`crate::avenues::avenue_end_facts`], split
/// by the row they belong to: `junction` pairs carry a side street and join
/// before the last junction rebuild, `narrowing` pairs have exactly one
/// side continuing and no side street and join after it. Pairs are sorted
/// and deduplicated; neither-continuing pairs with no side street are the
/// turnaround's case and are left to [`open_end_pair`]. `lane_arrows` is the
/// paired-lane evidence captured before this change cleared arrows: the
/// junction row demands it, since a side street legitimately clears a
/// genuine end's arrow before the row runs while street tiles merely
/// sitting beside junctions never had one.
fn avenue_end_pairs(
    map: &GameMap,
    lane_arrows: &HashMap<Point, Heading>,
) -> (Vec<EndPair>, Vec<EndPair>) {
    let mut junction = BTreeSet::new();
    let mut narrowing = BTreeSet::new();
    for tile in &map.tiles {
        if tile.kind != "road" {
            continue;
        }
        let point = Point {
            x: tile.x,
            y: tile.y,
        };
        if crate::roundabouts::is_roundabout_owned(map, point) {
            continue;
        }
        for join in canonical_headings() {
            let second = offset(point, join);
            let Some(second_tile) = map.tile(second) else {
                continue;
            };
            if second_tile.kind != "road" || crate::roundabouts::is_roundabout_owned(map, second) {
                continue;
            }
            let Some(facts) = crate::avenues::avenue_end_facts(map, point, second, join) else {
                continue;
            };
            if facts.continues_first && facts.continues_second {
                continue;
            }
            let pair = if point <= second {
                (point, second)
            } else {
                (second, point)
            };
            if facts.side_street_first || facts.side_street_second {
                // Both end tiles must prove they are avenue ends: either
                // the tile itself was a paired lane carrying the derived
                // arrow (a stored piece's arrows restored before the
                // change, a lane the change authored, or a lane whose
                // arrow a side street has since cleared), or — for an
                // end the junction itself shadows, which never carries
                // an arrow at any capture time — the run behind it must
                // reach this side's paired lane. Street tiles beside
                // junctions have neither and stay streets.
                if end_lane_evidence(map, lane_arrows, point, facts.arrow_at_first, facts.behind)
                    && end_lane_evidence(
                        map,
                        lane_arrows,
                        second,
                        facts.arrow_at_second,
                        facts.behind,
                    )
                {
                    junction.insert(pair);
                }
            } else if facts.continues_first != facts.continues_second {
                // A narrowing is created only from plain lane ends: both
                // tiles must still carry the arrows the pair derives, so
                // two unjoined street ends beside a junction — which the
                // lenient recognition accepts for stored pieces — never
                // qualify. A side street clears an end's arrow, which is
                // why only this row demands them.
                if tile.one_way == Some(facts.arrow_at_first)
                    && second_tile.one_way == Some(facts.arrow_at_second)
                {
                    narrowing.insert(pair);
                }
            }
        }
    }
    (
        junction.into_iter().collect(),
        narrowing.into_iter().collect(),
    )
}

/// Whether an end tile proves it belongs to an avenue: the tile itself
/// was captured as a paired lane carrying `arrow`, or — when it never
/// carried one, as a junction-shadowed end does not — the run behind it
/// reaches that side's paired lane. Only structure tiles are looked
/// through: the first unowned tile on the run decides, so a two-way
/// street or an unpaired one-way street behind the end is no lane and
/// the walk ends there. Roundabout tiles and non-road always end it.
fn end_lane_evidence(
    map: &GameMap,
    lane_arrows: &HashMap<Point, Heading>,
    end: Point,
    arrow: Heading,
    behind: Heading,
) -> bool {
    if lane_arrows.get(&end) == Some(&arrow) {
        return true;
    }
    let mut cursor = offset(end, behind);
    loop {
        let Some(tile) = map.tile(cursor) else {
            return false;
        };
        if tile.kind != "road" || crate::roundabouts::is_roundabout_owned(map, cursor) {
            return false;
        }
        if tile.road_structure_id.is_none() {
            return lane_arrows.get(&cursor) == Some(&arrow);
        }
        cursor = offset(cursor, behind);
    }
}

/// D1 step 1: take every end piece off — turnarounds and narrowings — which
/// gives the end tiles their arrows back from the lanes behind them and
/// removes the edge between the pair, so the road change applies to plain
/// lanes. Returns the unowned bends left in the plain-lane map — when the
/// change removes such a bend's side edge, the finish step uses those
/// points to restore the lane arrow it lost — together with the paired-lane
/// arrows of that plain-lane map, the pre-change provenance the junction
/// row revalidates against the finished geometry.
pub(crate) fn take_turnarounds_off(map: &mut GameMap) -> PiecesTakenOff {
    let mut restored = Vec::new();
    let mut narrowed = Vec::new();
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
        } else if let Some(narrowing) = crate::avenues::stored_narrowing_from(map, point) {
            // Same once-only rule: the pair is recognised from either end
            // tile, so keep the anchor at the smaller point.
            if point <= narrowing.b {
                narrowed.push(narrowing);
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
    for narrowing in narrowed {
        let Some(heading) = heading_between(narrowing.a, narrowing.b) else {
            continue;
        };
        if let Some(tile) = map.tile_mut(narrowing.a) {
            tile.one_way = Some(narrowing.arrow_at_a);
            tile.road_connections.retain(|edge| *edge != heading);
        }
        if let Some(tile) = map.tile_mut(narrowing.b) {
            tile.one_way = Some(narrowing.arrow_at_b);
            tile.road_connections
                .retain(|edge| *edge != opposite(heading));
        }
    }
    PiecesTakenOff {
        bends: unowned_bends(map),
        // Captured on the stripped plain-lane map: stored end pieces show
        // up here as the paired lanes they are about to become again, so
        // the junction row can prove they were avenue ends even after the
        // change's authoring clears their arrows.
        lane_arrows: crate::avenues::paired_lane_arrows(map),
    }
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

/// The two tiles forming an open, turnaround-eligible 2-Lane end through
/// `end_tile`, or `None` when `end_tile` is not one lane's end tile of such
/// a pair. [`crate::avenues::lane_pair`]'s recognition plus D1's eligibility
/// rule: the tile
/// behind each end must be an ordinary through tile of the same lane, which
/// gives 1-tile arms no turnaround and a stand-alone road no turnaround
/// under 3 tiles. The pair is sorted for determinism; later checkpoints
/// reuse this lookup.
pub(crate) fn open_end_pair(map: &GameMap, end_tile: Point) -> Option<(Point, Point)> {
    let (end_tile, partner) = crate::avenues::lane_pair(map, end_tile)?;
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
/// taken off. `a`/`b` are the two end tiles; the avenue derivation reads the
/// pair to mark them as an avenue's end pieces.
pub(crate) struct StoredTurnaround {
    pub(crate) a: Point,
    pub(crate) b: Point,
    arrow_at_a: Heading,
    arrow_at_b: Heading,
}

/// Recognize the stored turnaround form anchored at two-way tile `a`: both
/// tiles carry exactly the edge to each other and the edge to their through
/// tiles, and restoring the through tiles' arrows yields opposite lane arrows
/// side by side with the oncoming lane on the driver's left — the form
/// [`put_turnarounds_back`] and the Crossroads template author. Also read
/// by the avenue derivation, which marks each recognised pair as an
/// avenue's two-way end piece.
pub(crate) fn stored_turnaround_from(map: &GameMap, a: Point) -> Option<StoredTurnaround> {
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

/// Turn the pair two-way, join them with an edge, and keep each tile's
/// connections in canonical (N, E, S, W) order so saves stay valid.
/// Returns whether the join edge was actually added.
fn bend_tiles_two_way(map: &mut GameMap, a: Point, b: Point, heading: Heading) -> bool {
    let mut joined = false;
    if let Some(tile) = map.tile_mut(a) {
        tile.one_way = None;
        if !tile.road_connections.contains(&heading) {
            tile.road_connections.push(heading);
            tile.road_connections
                .sort_by_key(|edge| heading_rank(*edge));
            joined = true;
        }
    }
    let reciprocal = opposite(heading);
    if let Some(tile) = map.tile_mut(b) {
        tile.one_way = None;
        if !tile.road_connections.contains(&reciprocal) {
            tile.road_connections.push(reciprocal);
            tile.road_connections
                .sort_by_key(|edge| heading_rank(*edge));
            joined = true;
        }
    }
    joined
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
        // (2) Taking end pieces off and putting them back changes nothing.
        let mut roundtrip = map.clone();
        let taken = take_turnarounds_off(&mut roundtrip);
        put_turnarounds_back(&mut roundtrip, &taken.lane_arrows)
            .expect("putting end pieces back must apply to a valid city");
        assert_eq!(
            roundtrip, map,
            "take-off + put-back must not change the map"
        );
        // (3) Recording the roundabout ports and re-deriving the avenue
        // sides again changes nothing: both were recorded once, from the
        // finished map — narrowings included, since the stored side is
        // derived, never authored.
        let mut derived = map.clone();
        crate::roundabouts::sync_roundabout_ports(&mut derived);
        crate::avenues::refresh_avenue_sides(&mut derived);
        assert_eq!(
            derived, map,
            "re-deriving ports and avenue sides must change nothing"
        );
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
                } else {
                    // CAELUM-72: streets and one-way streets join dual
                    // strokes in the mix so avenue ends narrow onto them.
                    let preset = match rng.below(4) {
                        0 => RoadPreset::TwoWay,
                        1 => RoadPreset::OneWay,
                        _ => RoadPreset::DualBidirectional,
                    };
                    if rng.below(2) == 0 {
                        let x0 = 2 + rng.below(19) as i32;
                        let y = 2 + rng.below(14) as i32;
                        let end = x0 + 3 + rng.below(5) as i32;
                        GameIntent::LayRoadLine {
                            points: (x0..end).map(|x| Point { x, y }).collect(),
                            preset,
                        }
                    } else {
                        let x = 2 + rng.below(24) as i32;
                        let y0 = 2 + rng.below(9) as i32;
                        let end = y0 + 3 + rng.below(5) as i32;
                        GameIntent::LayRoadLine {
                            points: (y0..end).map(|y| Point { x, y }).collect(),
                            preset,
                        }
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

    /// CAELUM-72: cities built only from streets (two-way strokes and
    /// removals — no dual lanes, no one-way arrows, no roundabouts) must
    /// never grow avenue tiles or arrows, even where street ends join
    /// into the narrowing shape: the end-piece rules recognise avenues by
    /// what lies behind each tile, and streets have no lane arrows behind.
    #[test]
    fn street_only_cities_have_no_avenue_tiles_and_no_arrows() {
        let mut rng = Lcg(0x51_29);
        for _city in 0..6 {
            let mut engine = blank_engine();
            let mut applied = 0;
            let mut attempts = 0;
            while applied < 4 {
                attempts += 1;
                assert!(
                    attempts <= 60,
                    "fixture could not reach four applied changes"
                );
                let change = if rng.below(4) == 0 {
                    // A demolition drag keeps removals in the mix.
                    let roads: Vec<Point> = engine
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
                    if roads.is_empty() {
                        continue;
                    }
                    GameIntent::RemoveAtTiles {
                        points: (0..1 + rng.below(3))
                            .map(|_| roads[rng.below(roads.len() as u64) as usize])
                            .collect(),
                    }
                } else if rng.below(2) == 0 {
                    let x0 = 2 + rng.below(19) as i32;
                    let y = 2 + rng.below(14) as i32;
                    let end = x0 + 3 + rng.below(5) as i32;
                    GameIntent::LayRoadLine {
                        points: (x0..end).map(|x| Point { x, y }).collect(),
                        preset: RoadPreset::TwoWay,
                    }
                } else {
                    let x = 2 + rng.below(24) as i32;
                    let y0 = 2 + rng.below(9) as i32;
                    let end = y0 + 3 + rng.below(5) as i32;
                    GameIntent::LayRoadLine {
                        points: (y0..end).map(|y| Point { x, y }).collect(),
                        preset: RoadPreset::TwoWay,
                    }
                };
                let result = engine.dispatch(change);
                if !result.applied {
                    continue;
                }
                applied += 1;
                for tile in &engine.snapshot().map.tiles {
                    if tile.kind == "road" {
                        assert_eq!(
                            tile.avenue_side, None,
                            "a street-only city must have no avenue tiles: {tile:?}"
                        );
                        assert_eq!(
                            tile.one_way, None,
                            "a street-only city must have no arrows: {tile:?}"
                        );
                    }
                }
            }
        }
    }
}
