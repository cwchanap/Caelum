use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};

use serde::{Deserialize, Serialize};

use crate::cost_policy::CostPolicy;
use crate::heading::{heading_between, offset, offset_components, oncoming_side, opposite};
use crate::intent::RoadPreset;
use crate::model::{
    track_conflicts_with_structure, DrivingSide, GameMap, GameSnapshot, Heading, JunctionControl,
    Point, RoadPort, RoadStructure, RoundaboutSize, Tile,
};
use crate::rejection::{BlockedTileReason, GameplayRejection, GameplayResult, RejectionCode};
use crate::transit::ROAD_COST;
use crate::transit_nodes::is_present_node;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RoadMutation {
    LayRoad {
        point: Point,
    },
    LayRoadLine {
        points: Vec<Point>,
        preset: RoadPreset,
    },
    CycleRoadDirection {
        point: Point,
    },
    PlaceRoundabout {
        origin: Point,
        size: RoundaboutSize,
    },
    RemoveAtTile {
        point: Point,
    },
    RemoveAtTiles {
        points: Vec<Point>,
    },
    LayTrack {
        point: Point,
    },
    LayTrackLine {
        points: Vec<Point>,
    },
}

pub struct RoadMutationResult {
    pub snapshot: GameSnapshot,
    pub changed_tiles: Vec<Point>,
    pub skipped_tiles: Vec<Point>,
    pub blocked_tiles: Vec<Point>,
    pub unaffordable_tiles: Vec<Point>,
    pub cost: i32,
}

pub fn apply_road_mutation(
    state: &GameSnapshot,
    mutation: &RoadMutation,
) -> GameplayResult<RoadMutationResult> {
    if let RoadMutation::PlaceRoundabout { origin, size } = mutation {
        return crate::roundabouts::place_roundabout(state, *origin, *size);
    }
    let followed = match mutation {
        RoadMutation::LayRoadLine { points, preset } if preset.is_avenue() => {
            Some(RoadMutation::LayRoadLine {
                points: follow_avenue(&state.map, points),
                preset: *preset,
            })
        }
        _ => None,
    };
    let mutation = followed.as_ref().unwrap_or(mutation);
    // Track is not a road change (D1): it never runs the sequence below, in
    // the preview or on release. The engine commits track through `transit::`
    // directly, so the preview returns before the road steps too.
    let track = matches!(
        mutation,
        RoadMutation::LayTrack { .. } | RoadMutation::LayTrackLine { .. }
    );
    // Step 1: take every turnaround off so the change and its validations
    // apply to plain lanes. `baseline` is the plain-lane view the stroke
    // reads; the player's `state` keeps the turnarounds and stays the step-8
    // no-op baseline.
    let mut baseline = state.clone();
    let pieces_off = if track {
        crate::turnarounds::PiecesTakenOff::default()
    } else {
        crate::turnarounds::take_turnarounds_off(&mut baseline.map)
    };
    // CAELUM-72 D3: an avenue stroke along one line takes over the street row
    // it covers. The plan widens the map the contact check and the building
    // step read, preflights the whole footprint in the spec's cause order,
    // and lists the taken-over tiles the finished map must keep as avenue or
    // junction. `None` for every other mutation, which keeps the legacy
    // tile-by-tile behaviour.
    let avenue = if track {
        None
    } else {
        avenue_stroke_plan(&baseline, mutation)?
    };
    let contact = RoadContactContext {
        map: &baseline.map,
        avenue_stroke: avenue.is_some(),
        arrow_overrides: avenue.as_ref().map(|plan| &plan.arrow_overrides),
    };
    let mut candidate = baseline.clone();
    if let Some(plan) = &avenue {
        // The pre-authoring contact view keeps these arrows as small
        // overrides; the candidate itself is the only widened map copy.
        for (&point, &direction) in &plan.arrow_overrides {
            if let Some(tile) = candidate.map.tile_mut(point) {
                tile.one_way = Some(direction);
            }
        }
    }
    let mut tile_report = RoadTileReport::default();
    let (mut cost, mut reused_one_way_tiles) = apply_linear_tiles_in_order(
        &baseline,
        &mut candidate,
        mutation,
        &mut tile_report,
        contact,
    )?;
    let RoadTileReport {
        mut changed_tiles,
        mut skipped_tiles,
        blocked_tiles,
        unaffordable_tiles,
    } = tile_report;
    if track {
        return Ok(RoadMutationResult {
            snapshot: candidate,
            changed_tiles,
            skipped_tiles,
            blocked_tiles,
            unaffordable_tiles,
            cost,
        });
    }
    if let Some(plan) = &avenue {
        // The preflight already refused every blocked tile, so a leftover
        // here is a logic regression; keep the all-or-nothing promise anyway.
        if let Some(point) = blocked_tiles.first() {
            return Err(GameplayRejection::at(RejectionCode::BlockedTile, *point));
        }
        // The reused-arrow promise covers only lanes that were an avenue
        // before the stroke; arrows the widening itself just gave may be
        // lost to a junction.
        reused_one_way_tiles.retain(|(point, direction)| {
            crate::avenues::is_paired_lane(&baseline.map, *point, *direction)
        });
        let marked = crate::bus_lanes::mark_stroke(&mut candidate.map, &plan.rows, plan.bus_lanes);
        changed_tiles.extend(marked);
        deduplicate_points(&mut changed_tiles);
        skipped_tiles.retain(|point| !changed_tiles.contains(point));
    }
    // A stroke that leaves the plain lanes untouched authored nothing. Check
    // before finalization: restoring turnarounds can change open ends outside
    // the stroke on a city saved before D1, which is not the player's edit.
    if let RoadMutation::LayRoadLine { points, .. } = mutation {
        if candidate.map == baseline.map {
            return Err(GameplayRejection::empty_stroke(
                RejectionCode::InvalidRoadStroke,
                points,
                &blocked_tiles,
                &unaffordable_tiles,
            ));
        }
    }
    // Steps 3–8: junctions, D5 arrow rule, reused-lane check, turnarounds,
    // roundabout ports, avenue sides — all recorded last from the finished map.
    // Only an avenue stroke refuses an end piece it cannot recognise again;
    // every other change downgrades that piece to plain lanes instead of
    // rejecting unrelated roadwork with the widening guidance.
    let unstable_narrowings = if avenue.is_some() {
        crate::turnarounds::UnstableNarrowingPolicy::Reject
    } else {
        crate::turnarounds::UnstableNarrowingPolicy::Downgrade
    };
    crate::turnarounds::finish_road_change(
        &mut candidate.map,
        &reused_one_way_tiles,
        &pieces_off,
        unstable_narrowings,
    )?;
    if let Some(plan) = &avenue {
        // D3/D4: every tile the stroke took over must finish as avenue or
        // junction; anything else means there was no room to narrow.
        // `finish_road_change` has just re-derived the stored sides from this
        // exact finished geometry, so reading them here does not trust input.
        for point in &plan.taken_over {
            let finished_tile = candidate.map.tile(*point);
            let finished = finished_tile
                .is_some_and(|tile| tile.road_structure_id.is_some() || tile.avenue_side.is_some());
            // A taken-over street dead end may survive as a dangling one-way
            // lane when the piece is too short for a turnaround. Direct pair
            // derivation still marks it as avenue, so check the end shape too.
            let stranded_dead_end = baseline
                .map
                .tile(*point)
                .is_some_and(|tile| tile.one_way.is_none() && tile.road_connections.len() == 1)
                && finished_tile
                    .is_some_and(|tile| tile.one_way.is_some() && tile.road_connections.len() < 2);
            if !finished || stranded_dead_end {
                return Err(GameplayRejection::at(RejectionCode::NoRoomToNarrow, *point));
            }
        }
        // Money is the last cause: the whole worked-out stroke is priced
        // once, after the map is known, not tile by tile while authoring.
        cost += crate::bus_lanes::added_cost(&state.map, &candidate.map, &plan.rows);
        let authorized = CostPolicy::from_snapshot(&baseline)
            .quote(cost, candidate.budget)
            .authorize()?;
        authorized.apply_to(&mut candidate.budget)?;
    }
    // Step 8: compare the final map with the player's map, turnarounds
    // included, so a change that finalization cancels out is still a no-op.
    if let RoadMutation::LayRoadLine { points, .. } = mutation {
        if candidate.map == state.map {
            return Err(GameplayRejection::empty_stroke(
                RejectionCode::InvalidRoadStroke,
                points,
                &blocked_tiles,
                &unaffordable_tiles,
            ));
        }
    }
    Ok(RoadMutationResult {
        snapshot: candidate,
        changed_tiles,
        skipped_tiles,
        blocked_tiles,
        unaffordable_tiles,
        cost,
    })
}

fn apply_linear_tiles_in_order(
    original: &GameSnapshot,
    candidate: &mut GameSnapshot,
    mutation: &RoadMutation,
    report: &mut RoadTileReport,
    contact: RoadContactContext<'_>,
) -> GameplayResult<(i32, Vec<(Point, Heading)>)> {
    let mut reused_one_way_tiles = Vec::new();
    let cost = match mutation {
        RoadMutation::LayRoad { point } => {
            let cost = lay_single_road(original, candidate, *point)?;
            report.changed_tiles.push(*point);
            cost
        }
        RoadMutation::LayRoadLine { points, preset } => {
            let outcome = lay_road_line(original, candidate, points, *preset, report, contact)?;
            report.blocked_tiles = outcome.blocked;
            report.unaffordable_tiles = outcome.unaffordable;
            reused_one_way_tiles = outcome.reused_one_way_tiles;
            outcome.cost
        }
        RoadMutation::CycleRoadDirection { point } => {
            if cycle_road_direction(candidate, *point)? {
                report.changed_tiles.push(*point);
            }
            0
        }
        RoadMutation::PlaceRoundabout { .. } => {
            // Roundabout mutations are handled atomically by a dedicated path
            // and never reach this per-tile reducer. Surface a typed rejection
            // instead of panicking so a future dispatch-routing regression does
            // not poison the Tauri engine Mutex.
            return Err(GameplayRejection::new(RejectionCode::BlockedTile));
        }
        RoadMutation::RemoveAtTile { point } => {
            remove_road(candidate, *point)?;
            report.changed_tiles.push(*point);
            0
        }
        RoadMutation::RemoveAtTiles { points } => {
            if points.is_empty() {
                return Err(GameplayRejection::new(RejectionCode::BlockedTile));
            }
            for point in points {
                if remove_road(candidate, *point).is_ok() {
                    report.changed_tiles.push(*point);
                } else {
                    report.skipped_tiles.push(*point);
                }
            }
            if report.changed_tiles.is_empty() {
                return Err(GameplayRejection::at(RejectionCode::BlockedTile, points[0]));
            }
            0
        }
        RoadMutation::LayTrack { point } => {
            let costed = crate::transit::lay_track_costed(original, point)?;
            *candidate = costed.into_snapshot();
            // The charge tracks the actual write: an already-laid tile is a
            // free no-op, a newly tracked tile reports the nominal cost.
            if original.map.tile(*point) != candidate.map.tile(*point) {
                report.changed_tiles.push(*point);
                crate::transit::TRACK_COST
            } else {
                report.skipped_tiles.push(*point);
                0
            }
        }
        RoadMutation::LayTrackLine { points } => {
            let outcome = crate::transit::lay_track_line_outcome(original, points)?;
            *candidate = outcome.snapshot;
            report.blocked_tiles = outcome.blocked_tiles;
            report.unaffordable_tiles = outcome.unaffordable_tiles;
            for point in points {
                if original.map.tile(*point) != candidate.map.tile(*point) {
                    report.changed_tiles.push(*point);
                } else {
                    report.skipped_tiles.push(*point);
                }
            }
            deduplicate_points(&mut report.changed_tiles);
            deduplicate_points(&mut report.skipped_tiles);
            report
                .skipped_tiles
                .retain(|point| !report.changed_tiles.contains(point));
            outcome.cost
        }
    };

    Ok((cost, reused_one_way_tiles))
}

fn lay_single_road(
    original: &GameSnapshot,
    candidate: &mut GameSnapshot,
    point: Point,
) -> GameplayResult<i32> {
    let authorized = CostPolicy::from_snapshot(original)
        .quote(ROAD_COST, original.budget)
        .authorize()?;
    if !is_valid_road_placement(original, point) {
        let code = if original.map.tile(point).is_none() {
            RejectionCode::OutOfBounds
        } else {
            RejectionCode::BlockedTile
        };
        return Err(GameplayRejection::at(code, point));
    }

    let cost = authorized.apply_to(&mut candidate.budget)?;
    // The tile's existence was checked above; `expect` would poison the Tauri
    // Mutex if a future regression invalidated the tile between the check and
    // this point. Surface an `OutOfBounds` rejection instead.
    let Some(tile) = candidate.map.tile_mut(point) else {
        return Err(GameplayRejection::at(RejectionCode::OutOfBounds, point));
    };
    initialize_road_tile(tile, None);
    connect_neighbor_endpoints(&mut candidate.map, point);
    connect_roundabout_endpoints(&mut candidate.map, &[point]);
    Ok(cost)
}

fn compatible_reuse_one_way_tiles(
    map: &GameMap,
    points: &[Point],
    stroke_axis: Heading,
    lane_direction: Option<Heading>,
    avenue_stroke: bool,
) -> Vec<(Point, Heading)> {
    let contact = RoadContactContext {
        map,
        avenue_stroke,
        arrow_overrides: None,
    };
    points
        .iter()
        .filter_map(|point| {
            if classify_road_contact(contact, *point, stroke_axis, lane_direction)
                != RoadContact::CompatibleReuse
            {
                return None;
            }
            map.tile(*point)
                .and_then(|tile| tile.one_way)
                .map(|direction| (*point, direction))
        })
        .collect()
}

/// The tile outcomes a linear mutation collects while it authors.
#[derive(Default)]
struct RoadTileReport {
    changed_tiles: Vec<Point>,
    skipped_tiles: Vec<Point>,
    blocked_tiles: Vec<Point>,
    unaffordable_tiles: Vec<Point>,
}

/// The pre-authoring road facts contact checks read. Avenue takeover arrows
/// stay as small overrides rather than a second cloned map; structure and
/// connection facts do not change, so every other fact comes from `map`.
#[derive(Clone, Copy)]
struct RoadContactContext<'a> {
    map: &'a GameMap,
    avenue_stroke: bool,
    arrow_overrides: Option<&'a HashMap<Point, Heading>>,
}

impl RoadContactContext<'_> {
    fn one_way_at(&self, tile: &Tile, point: Point) -> Option<Heading> {
        self.arrow_overrides
            .and_then(|overrides| overrides.get(&point))
            .copied()
            .or(tile.one_way)
    }
}

struct LayRoadLineOutcome {
    cost: i32,
    blocked: Vec<Point>,
    unaffordable: Vec<Point>,
    reused_one_way_tiles: Vec<(Point, Heading)>,
}

fn lay_road_line(
    original: &GameSnapshot,
    candidate: &mut GameSnapshot,
    points: &[Point],
    preset: RoadPreset,
    report: &mut RoadTileReport,
    contact: RoadContactContext<'_>,
) -> GameplayResult<LayRoadLineOutcome> {
    if points.is_empty() {
        return Err(GameplayRejection::new(RejectionCode::InvalidRoadStroke));
    }
    // Direction helpers subtract consecutive stroke coordinates. Host-sent
    // points near i32 extremes can overflow before per-tile map validation.
    if stroke_direction_overflows(points) {
        return Err(GameplayRejection::at(
            RejectionCode::InvalidRoadStroke,
            points[0],
        ));
    }

    let forward = line_direction(points);
    // D3: the drag's own row carries the side-swapped arrow, so the reverse
    // row lands where it always did and only the arrows swap.
    let dual_direction = canonical_line_direction(points)
        .map(|direction| stroke_row_arrow(direction, original.map.driving_side));
    if preset.is_avenue() {
        if let Some(direction) = dual_direction {
            if reverse_lane_offset_overflows(points, direction, original.map.driving_side) {
                return Err(GameplayRejection::at(
                    RejectionCode::InvalidRoadStroke,
                    points[0],
                ));
            }
        }
    }
    let direction = match preset {
        RoadPreset::TwoWay => None,
        RoadPreset::OneWay => forward,
        RoadPreset::DualBidirectional | RoadPreset::DualBus => dual_direction,
    };
    let axis_direction = axis_resolved_stroke_direction(points);
    let axis_resolved = axis_direction.is_some();
    let reverse_points = if preset.is_avenue() {
        dual_direction
            .map(|canonical| reverse_lane_points(points, canonical, original.map.driving_side))
    } else {
        None
    };
    let mut reused_one_way_tiles = Vec::new();
    if let Some(stroke_axis) = axis_direction {
        // Preflight every actual lane before authoring either: the reverse
        // lane of a dual stroke has its own requested arrow. The contact
        // view is the widened one for avenue strokes (CAELUM-72 D3), the
        // original map otherwise.
        validate_road_line_contacts(contact, points, stroke_axis, direction)?;
        reused_one_way_tiles.extend(compatible_reuse_one_way_tiles(
            &original.map,
            points,
            stroke_axis,
            direction,
            contact.avenue_stroke,
        ));
        if let Some(reverse_points) = &reverse_points {
            let reverse_direction = dual_direction.map(opposite);
            validate_road_line_contacts(contact, reverse_points, stroke_axis, reverse_direction)?;
            reused_one_way_tiles.extend(compatible_reuse_one_way_tiles(
                &original.map,
                reverse_points,
                stroke_axis,
                reverse_direction,
                contact.avenue_stroke,
            ));
        }
    }
    if preset == RoadPreset::OneWay {
        if let Some(direction) = forward {
            validate_one_way_parallel_spacing(&original.map, points, direction)?;
        }
    }
    let mut roundabout_candidates = Vec::new();
    let forward = author_lane_tiles(
        candidate,
        original,
        points,
        axis_direction,
        direction,
        false,
        contact,
    )?;
    let mut cost = forward.cost;
    let mut blocked = forward.blocked;
    let mut unaffordable = forward.unaffordable;
    // Axis-locked reused tiles are not newly authored, but the stroke still
    // owns the seam between consecutive requested tiles; otherwise a surviving
    // gap in the authored edge set cannot be repaired. Bent host strokes keep
    // their legacy authored-point ordering.
    if axis_direction.is_some() {
        connect_authored_sequence(&mut candidate.map, &forward.connection_points);
    } else {
        connect_authored_sequence(&mut candidate.map, &forward.points);
    }
    for point in &forward.points {
        connect_neighbor_endpoints(&mut candidate.map, *point);
    }
    roundabout_candidates.extend(forward.points.iter().copied());
    record_line_results(original, candidate, points, &forward.points, report);

    if let Some(reverse_points) = &reverse_points {
        let authored = author_lane_tiles(
            candidate,
            original,
            reverse_points,
            axis_direction,
            dual_direction.map(opposite),
            !axis_resolved,
            contact,
        )?;
        cost += authored.cost;
        blocked.extend(authored.blocked.iter().copied());
        unaffordable.extend(authored.unaffordable.iter().copied());
        if axis_direction.is_some() {
            connect_authored_sequence(&mut candidate.map, &authored.connection_points);
        } else {
            connect_authored_sequence(&mut candidate.map, &authored.points);
        }
        for point in &authored.points {
            connect_neighbor_endpoints(&mut candidate.map, *point);
        }
        roundabout_candidates.extend(authored.points.iter().copied());
        record_line_results(
            original,
            candidate,
            reverse_points,
            &authored.points,
            report,
        );
    }

    connect_roundabout_endpoints(&mut candidate.map, &roundabout_candidates);

    deduplicate_points(&mut report.changed_tiles);
    deduplicate_points(&mut report.skipped_tiles);
    deduplicate_points(&mut blocked);
    deduplicate_points(&mut unaffordable);
    report
        .skipped_tiles
        .retain(|point| !report.changed_tiles.contains(point));
    Ok(LayRoadLineOutcome {
        cost,
        blocked,
        unaffordable,
        reused_one_way_tiles,
    })
}

struct AuthoredLane {
    /// New or explicitly merged tiles; these drive endpoint linking and the
    /// authored-tile report.
    points: Vec<Point>,
    /// Every tile participating in the lane, including compatible reuse.
    /// Blocked and unaffordable tiles stay out so they still break the seam.
    connection_points: Vec<Point>,
    cost: i32,
    blocked: Vec<Point>,
    unaffordable: Vec<Point>,
}

fn author_lane_tiles(
    candidate: &mut GameSnapshot,
    original: &GameSnapshot,
    points: &[Point],
    stroke_axis: Option<Heading>,
    direction: Option<Heading>,
    reverse_lane: bool,
    contact: RoadContactContext<'_>,
) -> GameplayResult<AuthoredLane> {
    let mut lane = AuthoredLane {
        points: Vec::new(),
        connection_points: Vec::new(),
        cost: 0,
        blocked: Vec::new(),
        unaffordable: Vec::new(),
    };
    for point in points {
        let Some(existing) = candidate.map.tile(*point).cloned() else {
            lane.blocked.push(*point);
            continue;
        };
        if crate::roundabouts::is_roundabout_owned(&candidate.map, *point) {
            lane.blocked.push(*point);
            continue;
        }
        if existing.kind == "road" {
            if let Some(axis) = stroke_axis {
                // Classify the authored facts, not earlier forward-pass
                // endpoint links: a reused tile may already have gained a
                // lateral edge whose perpendicular heading would otherwise
                // turn it into a crossing merge and clear its arrow.
                match classify_road_contact(contact, *point, axis, direction) {
                    // Built road is kept as-is: no merge, no arrow rewrite, no
                    // charge, and not a newly authored sequence point.
                    RoadContact::CompatibleReuse => {
                        lane.connection_points.push(*point);
                        continue;
                    }
                    RoadContact::Blocked(_) => {
                        lane.blocked.push(*point);
                        continue;
                    }
                    RoadContact::PerpendicularCrossing | RoadContact::NonRoad => {}
                }
            } else if reverse_lane && !can_overlay_reverse_lane(&existing, direction) {
                lane.blocked.push(*point);
                continue;
            }
            // `existing` was just fetched from this tile, so it is present; skip
            // defensively rather than panicking under the Tauri Mutex.
            let Some(tile) = candidate.map.tile_mut(*point) else {
                continue;
            };
            merge_lane_direction(tile, direction);
            lane.points.push(*point);
            lane.connection_points.push(*point);
            continue;
        }
        if !is_valid_road_placement(original, *point) {
            lane.blocked.push(*point);
            continue;
        }
        // Avenue strokes bill the whole stroke once the map is worked out
        // (CAELUM-72 D3): count the nominal price here, touch no budget.
        let nominal_cost = if contact.avenue_stroke {
            ROAD_COST
        } else {
            let quote = CostPolicy::from_snapshot(original).quote(ROAD_COST, candidate.budget);
            if !quote.affordable() {
                lane.unaffordable.push(*point);
                continue;
            }
            quote.authorize()?.apply_to(&mut candidate.budget)?
        };
        // `is_valid_road_placement` checked the point; skip defensively if a
        // future regression invalidates it between the check and this write.
        let Some(tile) = candidate.map.tile_mut(*point) else {
            continue;
        };
        initialize_road_tile(tile, direction);
        lane.points.push(*point);
        lane.connection_points.push(*point);
        lane.cost += nominal_cost;
    }
    Ok(lane)
}

fn can_overlay_reverse_lane(tile: &Tile, direction: Option<Heading>) -> bool {
    let Some(direction) = direction else {
        return false;
    };
    tile.road_structure_id.is_some()
        || tile
            .road_connections
            .iter()
            .any(|connection| !same_axis(*connection, direction))
}

fn initialize_road_tile(tile: &mut Tile, direction: Option<Heading>) {
    tile.kind = "road".to_string();
    tile.one_way = direction;
    tile.road_connections.clear();
    tile.road_structure_id = None;
}

fn merge_lane_direction(tile: &mut Tile, direction: Option<Heading>) {
    if tile.road_structure_id.is_some() {
        tile.one_way = None;
        return;
    }
    let intersects_existing_axis = direction.is_some_and(|direction| {
        tile.road_connections
            .iter()
            .any(|connection| !same_axis(*connection, direction))
    });
    tile.one_way = if intersects_existing_axis {
        None
    } else {
        direction
    };
}

fn record_line_results(
    original: &GameSnapshot,
    candidate: &GameSnapshot,
    requested: &[Point],
    authored: &[Point],
    report: &mut RoadTileReport,
) {
    for point in requested {
        let changed =
            authored.contains(point) && original.map.tile(*point) != candidate.map.tile(*point);
        if changed {
            report.changed_tiles.push(*point);
        } else {
            report.skipped_tiles.push(*point);
        }
    }
}

fn connect_authored_sequence(map: &mut GameMap, points: &[Point]) {
    for pair in points.windows(2) {
        if let Some(heading) = heading_between(pair[0], pair[1]) {
            connect(map, pair[0], heading);
        }
    }
}

fn connect_neighbor_endpoints(map: &mut GameMap, point: Point) {
    let Some(current_tile) = map.tile(point) else {
        return;
    };
    let current_one_way = current_tile.one_way;
    let current_connections = current_tile.road_connections.clone();
    for heading in [Heading::North, Heading::East, Heading::South, Heading::West] {
        let neighbor_point = offset(point, heading);
        let Some(neighbor) = map.tile(neighbor_point) else {
            continue;
        };
        if neighbor.kind != "road" {
            continue;
        }
        if crate::roundabouts::is_roundabout_owned(map, neighbor_point) {
            // Port attachment is deferred until every lane in the stroke
            // exists, so the 2-Lane pair guard reads the finished end.
            continue;
        }
        if neighbor.road_structure_id.is_some() {
            // Automatic junctions are rebuilt from reciprocal edges; allow the
            // new arm to connect even when the junction tile already has degree ≥2.
            connect(map, point, heading);
            continue;
        }
        // Skip lateral connections between established parallel one-way lanes.
        // These perpendicular endpoint links turn lane endpoints into mixed-axis
        // automatic-junction candidates and can destroy the through road;
        // the invariant covers both same- and opposite-direction lanes. Creation
        // keeps the weak same-axis evidence: suppressing an endpoint link is
        // safe, and opposing lane ends legitimately lack arrow-aligned edges.
        if is_lateral_parallel_one_way_link(
            current_one_way,
            &current_connections,
            neighbor.one_way,
            &neighbor.road_connections,
            heading,
            false,
        ) {
            continue;
        }
        if neighbor.road_connections.len() >= 2
            && !neighbor
                .road_connections
                .iter()
                .any(|existing| same_axis(*existing, heading))
        {
            continue;
        }
        connect(map, point, heading);
    }
}

fn connect_roundabout_endpoints(map: &mut GameMap, points: &[Point]) {
    for point in points {
        for heading in [Heading::North, Heading::East, Heading::South, Heading::West] {
            if crate::roundabouts::is_roundabout_owned(map, offset(*point, heading)) {
                crate::roundabouts::attach_road_end_at_roundabout(map, *point, heading);
            }
        }
    }
}

fn connect(map: &mut GameMap, point: Point, heading: Heading) {
    let neighbor_point = offset(point, heading);
    if !matches!(map.tile(point), Some(tile) if tile.kind == "road")
        || !matches!(map.tile(neighbor_point), Some(tile) if tile.kind == "road")
        || crate::roundabouts::is_roundabout_owned(map, point)
        || crate::roundabouts::is_roundabout_owned(map, neighbor_point)
    {
        return;
    }
    if let Some(tile) = map.tile(point) {
        if tile.road_connections.contains(&heading) {
            return;
        }
    }
    if let Some(tile) = map.tile_mut(point) {
        tile.road_connections.push(heading);
    }
    if let Some(neighbor) = map.tile_mut(neighbor_point) {
        let reciprocal = opposite(heading);
        if !neighbor.road_connections.contains(&reciprocal) {
            neighbor.road_connections.push(reciprocal);
        }
    }
}

fn cycle_road_direction(candidate: &mut GameSnapshot, point: Point) -> GameplayResult<bool> {
    let Some(tile) = candidate.map.tile(point) else {
        return Err(GameplayRejection::at(RejectionCode::OutOfBounds, point));
    };
    if tile.kind != "road" {
        return Err(GameplayRejection::at(RejectionCode::RoadRequired, point));
    }
    if tile.road_structure_id.is_some() {
        return Ok(false);
    }

    let horizontal = has_axis(&tile.road_connections, true);
    let vertical = has_axis(&tile.road_connections, false);
    let axis = match (horizontal, vertical) {
        (true, false) => [Heading::East, Heading::West],
        (false, true) => [Heading::North, Heading::South],
        _ => {
            return Err(GameplayRejection::at(
                RejectionCode::RoadDirectionNeedsStraightRoad,
                point,
            ))
        }
    };
    let next = match tile.one_way {
        None => Some(axis[0]),
        Some(heading) if heading == axis[0] => Some(axis[1]),
        Some(heading) if heading == axis[1] => None,
        Some(_) => None,
    };
    let Some(tile) = candidate.map.tile_mut(point) else {
        return Err(GameplayRejection::at(RejectionCode::OutOfBounds, point));
    };
    tile.one_way = next;
    Ok(true)
}

fn remove_road(candidate: &mut GameSnapshot, point: Point) -> GameplayResult<()> {
    let Some(tile) = candidate.map.tile(point) else {
        return Err(GameplayRejection::at(RejectionCode::OutOfBounds, point));
    };
    if tile.kind != "road" {
        return Err(GameplayRejection::at(RejectionCode::BlockedTile, point));
    }
    if crate::roundabouts::is_roundabout_owned(&candidate.map, point) {
        return Err(GameplayRejection::at(RejectionCode::BlockedTile, point));
    }
    let connections = tile.road_connections.clone();
    for heading in connections {
        if let Some(neighbor) = candidate.map.tile_mut(offset(point, heading)) {
            neighbor
                .road_connections
                .retain(|edge| *edge != opposite(heading));
        }
    }
    // The tile's existence was checked at the top of this function; treat a
    // missing tile as already-removed (no-op) instead of panicking under the
    // Tauri Mutex.
    let Some(tile) = candidate.map.tile_mut(point) else {
        return Ok(());
    };
    tile.kind = "empty".to_string();
    tile.one_way = None;
    tile.road_connections.clear();
    tile.road_structure_id = None;
    Ok(())
}

pub fn author_scenario_road_line(map: &mut GameMap, points: &[Point], preset: RoadPreset) {
    if points.is_empty() {
        return;
    }
    let driving_side = map.driving_side;
    // D3: a dual stroke's own row carries the side-swapped arrow, so the
    // reverse row lands where it always did and only the arrows swap.
    let direction = match preset {
        RoadPreset::TwoWay => None,
        RoadPreset::OneWay => line_direction(points),
        RoadPreset::DualBidirectional | RoadPreset::DualBus => canonical_line_direction(points)
            .map(|direction| stroke_row_arrow(direction, driving_side)),
    };
    let bus_lanes = preset == RoadPreset::DualBus;
    for point in points {
        if let Some(tile) = map.tile_mut(*point) {
            if tile.kind == "road" {
                merge_lane_direction(tile, direction);
            } else {
                initialize_road_tile(tile, direction);
            }
            tile.bus_lane |= bus_lanes;
        }
    }
    connect_authored_sequence(map, points);

    if preset.is_avenue() {
        if let Some(direction) = direction {
            let reverse_points = reverse_lane_points(points, direction, driving_side);
            for point in &reverse_points {
                if let Some(tile) = map.tile_mut(*point) {
                    if tile.kind == "road" {
                        if can_overlay_reverse_lane(tile, Some(opposite(direction))) {
                            merge_lane_direction(tile, Some(opposite(direction)));
                        }
                    } else {
                        initialize_road_tile(tile, Some(opposite(direction)));
                    }
                    tile.bus_lane |= bus_lanes;
                }
            }
            connect_authored_sequence(map, &reverse_points);
        }
    }
    canonicalize_authored_roads(map);
}

pub fn refresh_all_automatic_junctions(map: &mut GameMap) -> GameplayResult<()> {
    refresh_automatic_junctions(map)
}

/// Recompute every automatic junction on the map.
///
/// This performs a whole-map scan (not a localized rebuild): junctions can
/// span multiple tiles and merge/split as adjacent roads change, so the
/// affected region is not bounded by the edited tiles. `GameMap::tile` is an
/// O(N) linear scan, so this is ~O(N²) in the tile count — acceptable at the
/// current 28x18 scenario size; revisit if the map grows.
fn refresh_automatic_junctions(map: &mut GameMap) -> GameplayResult<()> {
    canonicalize_authored_roads(map);

    let automatic_ids: HashSet<String> = map
        .road_structures
        .iter()
        .filter(|structure| structure.is_automatic_junction())
        .map(|structure| structure.id().to_string())
        .collect();
    let former_automatic_footprint: HashSet<Point> = map
        .road_structures
        .iter()
        .filter(|structure| structure.is_automatic_junction())
        .flat_map(|structure| structure.footprint().iter().copied())
        .collect();
    for tile in &mut map.tiles {
        if tile
            .road_structure_id
            .as_ref()
            .is_some_and(|id| automatic_ids.contains(id))
        {
            tile.road_structure_id = None;
        }
    }
    map.road_structures
        .retain(|structure| !structure.is_automatic_junction());

    // Loop invariant: each iteration either discovers junction structures
    // and breaks, disconnects a set of `prune_edges` (internal edges of an
    // incomplete junction artifact that has boundary ports on one axis but
    // not the other) and continues, or skips every candidate as a closed
    // component (no boundary ports) and falls through to the `break`.
    // Disconnecting an edge removes it from both the tile and its reciprocal
    // neighbor, strictly shrinking the candidate set (a tile with a pruned
    // edge can no longer satisfy `has_axis` for both axes, or its reciprocal
    // neighbor can't). The candidate set is finite (bounded by the map), so
    // the loop terminates in at most as many iterations as there are road
    // tiles. The cap below catches a regression that could hang a dispatch:
    // debug_assert in dev, release degrades by stopping the loop (same
    // pattern as trips::tick substep cap).
    let mut iteration = 0usize;
    let max_iterations = map.tiles.len().saturating_add(1);
    loop {
        if iteration >= max_iterations {
            // Release degradation: leave the map without further automatic
            // junctions rather than hang every road dispatch. Former automatic
            // junctions were already cleared above; restore directions below.
            debug_assert!(false, "refresh_automatic_junctions exceeded iteration cap");
            break;
        }
        iteration += 1;
        let candidates: BTreeSet<Point> = map
            .tiles
            .iter()
            .filter(|tile| {
                tile.kind == "road"
                    && tile.road_structure_id.is_none()
                    && has_axis(&tile.road_connections, true)
                    && has_axis(&tile.road_connections, false)
            })
            .map(|tile| Point {
                x: tile.x,
                y: tile.y,
            })
            .collect();

        let mut visited = HashSet::new();
        let mut structures = Vec::new();
        let mut prune_edges = Vec::new();
        for start in &candidates {
            if visited.contains(start) {
                continue;
            }
            let mut queue = VecDeque::from([*start]);
            let mut footprint = Vec::new();
            while let Some(point) = queue.pop_front() {
                if !visited.insert(point) {
                    continue;
                }
                footprint.push(point);
                let Some(tile) = map.tile(point) else {
                    continue;
                };
                for heading in &tile.road_connections {
                    let neighbor = offset(point, *heading);
                    if candidates.contains(&neighbor)
                        && reciprocal_connection(map, point, *heading)
                        && !visited.contains(&neighbor)
                    {
                        queue.push_back(neighbor);
                    }
                }
            }
            footprint.sort_by_key(|point| (point.y, point.x));
            let footprint_set: HashSet<_> = footprint.iter().copied().collect();
            let mut port_keys = Vec::new();
            for point in &footprint {
                // Footprint tiles were just walked; a missing tile here is a
                // logic regression. Skip rather than panic under the Tauri Mutex.
                let Some(tile) = map.tile(*point) else {
                    continue;
                };
                for heading in &tile.road_connections {
                    if !footprint_set.contains(&offset(*point, *heading))
                        && reciprocal_connection(map, *point, *heading)
                    {
                        port_keys.push((*point, *heading));
                    }
                }
            }
            port_keys.sort();
            port_keys.dedup();
            let has_horizontal_ports = port_keys
                .iter()
                .any(|(_, edge)| matches!(edge, Heading::East | Heading::West));
            let has_vertical_ports = port_keys
                .iter()
                .any(|(_, edge)| matches!(edge, Heading::North | Heading::South));
            // A component with no external ports is a closed loop (e.g. a 2x2
            // road ring used by a Loop route) — every edge is internal and
            // valid. Pruning here would sever the loop and disconnect the
            // network. The cleanup below targets incomplete junction artifacts
            // that have at least one boundary port but are missing an axis, so
            // skip closed components entirely.
            if port_keys.is_empty() {
                continue;
            }
            if !has_horizontal_ports || !has_vertical_ports {
                // The prune dissolves two kinds of single-axis artifacts:
                //   1. Dissolved automatic-junction remnants — a former
                //      junction whose external approaches on one axis were
                //      removed, leaving internal edges of that axis orphaned.
                //   2. Incidental connections between separately authored
                //      parallel roads (e.g. L-shaped corner tiles linking two
                //      horizontal segments) — these are trees (no cycle).
                // A cyclic component that was NEVER an automatic junction is an
                // authored loop feature (e.g. a 2x2 road ring with a single-axis
                // spur used by a Loop route). Pruning it would sever the ring
                // and disconnect the network, so preserve it. Detect a cycle by
                // counting internal reciprocal edges: a connected component
                // with N nodes has a cycle iff undirected internal edges >= N
                // (each reciprocal pair contributes 2 directed edges, so the
                // directed count must reach 2*N).
                let was_former_junction = footprint
                    .iter()
                    .any(|point| former_automatic_footprint.contains(point));
                let mut internal_directed_edges = 0usize;
                for point in &footprint {
                    let Some(tile) = map.tile(*point) else {
                        continue;
                    };
                    for heading in &tile.road_connections {
                        let neighbor = offset(*point, *heading);
                        if footprint_set.contains(&neighbor)
                            && reciprocal_connection(map, *point, *heading)
                        {
                            internal_directed_edges += 1;
                        }
                    }
                }
                let has_cycle = internal_directed_edges >= footprint.len() * 2;
                // A reciprocal two-tile bridge whose ends each retain an
                // authored connection is a valid endpoint-to-endpoint join
                // (for example, the ends of two parallel two-way strokes),
                // not a lateral mid-block lane link. Preserve it alongside
                // authored cycles; only incomplete junction remnants and
                // incidental longer trees should be pruned.
                let is_endpoint_join = footprint.len() == 2
                    && internal_directed_edges == 2
                    && footprint.iter().all(|point| {
                        map.tile(*point)
                            .is_some_and(|tile| tile.road_connections.len() >= 2)
                    });
                if (has_cycle || is_endpoint_join) && !was_former_junction {
                    continue;
                }
                for point in &footprint {
                    let Some(tile) = map.tile(*point) else {
                        continue;
                    };
                    for heading in &tile.road_connections {
                        let horizontal = matches!(heading, Heading::East | Heading::West);
                        if footprint_set.contains(&offset(*point, *heading))
                            && ((horizontal && !has_horizontal_ports)
                                || (!horizontal && !has_vertical_ports))
                        {
                            prune_edges.push((*point, *heading));
                        }
                    }
                }
                continue;
            }
            if port_keys.len() < 3 {
                continue;
            }
            let id = junction_id(&footprint, &port_keys);
            let ports = port_keys
                .iter()
                .map(|(point, edge)| RoadPort {
                    id: format!(
                        "{id}-port-{}-{}-{}",
                        point.x,
                        point.y,
                        crate::heading::heading_key(*edge)
                    ),
                    point: *point,
                    edge: *edge,
                    direction: None,
                })
                .collect();
            structures.push(RoadStructure::AutomaticJunction {
                id,
                footprint,
                ports,
                // Depends on the avenue sides, which come last.
                control: JunctionControl::None,
                waiting_port_ids: Vec::new(),
            });
        }

        if !prune_edges.is_empty() {
            for (point, heading) in prune_edges {
                disconnect(map, point, heading);
            }
            canonicalize_authored_roads(map);
            continue;
        }

        for structure in &structures {
            for point in structure.footprint() {
                // Footprint was validated before structure construction; skip a
                // missing tile defensively instead of panicking under the Mutex.
                let Some(tile) = map.tile_mut(*point) else {
                    continue;
                };
                tile.road_structure_id = Some(structure.id().to_string());
                tile.one_way = None;
                // Ownership would make this track tile unrestorable; reject the
                // whole mutation instead of leaving a track-bearing structure.
                if track_conflicts_with_structure(tile) {
                    return Err(GameplayRejection::at(RejectionCode::BlockedTile, *point));
                }
            }
        }
        map.road_structures.extend(structures);
        break;
    }

    map.road_structures
        .sort_by(|left, right| left.id().cmp(right.id()));
    restore_unowned_lane_directions(map, &former_automatic_footprint);
    Ok(())
}

fn disconnect(map: &mut GameMap, point: Point, heading: Heading) {
    if let Some(tile) = map.tile_mut(point) {
        tile.road_connections.retain(|edge| *edge != heading);
    }
    if let Some(neighbor) = map.tile_mut(offset(point, heading)) {
        neighbor
            .road_connections
            .retain(|edge| *edge != opposite(heading));
    }
}

pub(crate) fn restore_unowned_lane_directions(
    map: &mut GameMap,
    candidate_points: &HashSet<Point>,
) {
    // Written after the walk, so that no tile reads one that is itself coming
    // back.
    let mut restored = Vec::new();
    for point in candidate_points.iter().copied() {
        let Some(tile) = map.tile(point) else {
            continue;
        };
        if tile.kind != "road"
            || tile.road_structure_id.is_some()
            || tile.one_way.is_some()
            || tile.road_connections.is_empty()
            || !(has_axis(&tile.road_connections, true) ^ has_axis(&tile.road_connections, false))
        {
            continue;
        }
        let mut inferred = BTreeSet::new();
        for heading in &tile.road_connections {
            if let Some(direction) = find_lane_direction(map, point, *heading) {
                inferred.insert(direction);
            }
        }
        if inferred.len() == 1 {
            if let Some(direction) = inferred.first().copied() {
                let bus_lane = crate::bus_lanes::comes_back(map, point, direction);
                restored.push((point, direction, bus_lane));
            }
        }
    }
    for (point, direction, bus_lane) in restored {
        if let Some(tile) = map.tile_mut(point) {
            tile.one_way = Some(direction);
            tile.bus_lane = bus_lane;
        }
    }
}

fn find_lane_direction(map: &GameMap, start: Point, initial: Heading) -> Option<Heading> {
    let horizontal = matches!(initial, Heading::East | Heading::West);
    let mut previous = start;
    let mut current = offset(start, initial);
    let mut visited = HashSet::from([start]);
    while visited.insert(current) {
        let tile = map.tile(current)?;
        if let Some(direction) = tile.one_way {
            if same_axis(direction, initial) {
                return Some(direction);
            }
        }
        let next = tile.road_connections.iter().copied().find(|heading| {
            matches!(*heading, Heading::East | Heading::West) == horizontal
                && offset(current, *heading) != previous
        });
        let Some(next) = next else {
            break;
        };
        previous = current;
        current = offset(current, next);
    }
    None
}

fn canonicalize_authored_roads(map: &mut GameMap) {
    for tile in &mut map.tiles {
        if tile.kind != "road" {
            tile.one_way = None;
            tile.road_connections.clear();
        } else {
            tile.road_connections
                .sort_by_key(|heading| road_connection_rank(*heading));
            tile.road_connections.dedup();
        }
    }
    let connections: Vec<_> = map
        .tiles
        .iter()
        .map(|tile| {
            (
                Point {
                    x: tile.x,
                    y: tile.y,
                },
                tile.one_way,
                tile.road_connections.clone(),
            )
        })
        .collect();
    for (point, current_one_way, headings) in connections {
        let valid: Vec<_> = headings
            .iter()
            .copied()
            .filter(|heading| {
                if !reciprocal_connection(map, point, *heading) {
                    return false;
                }
                let Some(neighbor) = map.tile(offset(point, *heading)) else {
                    return false;
                };
                !is_lateral_parallel_one_way_link(
                    current_one_way,
                    &headings,
                    neighbor.one_way,
                    &neighbor.road_connections,
                    *heading,
                    true,
                )
            })
            .collect();
        if let Some(tile) = map.tile_mut(point) {
            tile.road_connections = valid;
        }
    }
}

pub(crate) fn reciprocal_connection(map: &GameMap, point: Point, heading: Heading) -> bool {
    map.tile(offset(point, heading)).is_some_and(|neighbor| {
        neighbor.kind == "road" && neighbor.road_connections.contains(&opposite(heading))
    })
}

pub(crate) fn junction_id(footprint: &[Point], port_keys: &[(Point, Heading)]) -> String {
    let mut sorted_footprint = footprint.to_vec();
    sorted_footprint.sort();
    let footprint = sorted_footprint
        .iter()
        .map(|point| format!("{},{}", point.x, point.y))
        .collect::<Vec<_>>()
        .join(";");
    let ports = port_keys
        .iter()
        .map(|(point, heading)| {
            format!(
                "{},{}:{}",
                point.x,
                point.y,
                crate::heading::heading_key(*heading)
            )
        })
        .collect::<Vec<_>>()
        .join(";");
    format!("junction-{footprint}-{ports}")
}

fn road_connection_rank(heading: Heading) -> u8 {
    match heading {
        Heading::North => 0,
        Heading::East => 1,
        Heading::South => 2,
        Heading::West => 3,
    }
}

fn line_direction(points: &[Point]) -> Option<Heading> {
    if points.len() < 2 {
        return None;
    }
    heading_between(points[0], points[1])
}

fn axis_resolved_stroke_direction(points: &[Point]) -> Option<Heading> {
    let mut pairs = points.windows(2);
    let first = pairs.next()?;
    let direction = heading_between(first[0], first[1])?;
    pairs
        .all(|pair| heading_between(pair[0], pair[1]) == Some(direction))
        .then_some(direction)
}

const MIN_PARALLEL_ONE_WAY_SPACING_TILES: i32 = 3;

fn perpendicular_point(point: Point, direction: Heading, delta: i32) -> Option<Point> {
    match direction {
        Heading::East | Heading::West => Some(Point {
            x: point.x,
            y: point.y.checked_add(delta)?,
        }),
        Heading::North | Heading::South => Some(Point {
            x: point.x.checked_add(delta)?,
            y: point.y,
        }),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RoadContact {
    NonRoad,
    CompatibleReuse,
    PerpendicularCrossing,
    Blocked(BlockedTileReason),
}

/// D2: an automatic junction tile counts as existing road the stroke may
/// reuse. It is not charged and never re-arrowed (junctions carry no
/// arrow); only the edges along the stroke are added, and the shared
/// sequence's step 3 rebuilds the junction from its edges. This reverses
/// HPA-982's "strokes onto automatic junctions fail" on purpose.
fn is_automatic_junction_tile(map: &GameMap, point: Point) -> bool {
    let Some(id) = map
        .tile(point)
        .and_then(|tile| tile.road_structure_id.as_deref())
    else {
        return false;
    };
    map.road_structures
        .iter()
        .any(|structure| structure.is_automatic_junction() && structure.id() == id)
}

/// Classify an existing tile as seen by one axis-locked road lane.
///
/// `stroke_axis` is the requested stroke direction. `lane_direction` is the
/// arrow this lane would author (`None` for a two-way lane, which reuses an
/// unarrowed or same-axis-arrowed road without rewriting its arrow). An
/// ordinary road touching the requested axis, or an isolated one, is reusable
/// only when its arrow agrees.
/// Roundabout tiles always block the whole stroke; automatic-junction tiles
/// are reusable road (D2); a purely perpendicular ordinary road keeps the
/// explicit junction-authoring path.
fn classify_road_contact(
    contact: RoadContactContext<'_>,
    point: Point,
    stroke_axis: Heading,
    lane_direction: Option<Heading>,
) -> RoadContact {
    let map = contact.map;
    let Some(tile) = map.tile(point) else {
        return RoadContact::NonRoad;
    };
    if tile.kind != "road" {
        return RoadContact::NonRoad;
    }
    if is_automatic_junction_tile(map, point) {
        return RoadContact::CompatibleReuse;
    }
    if crate::roundabouts::is_roundabout_owned(map, point) {
        return RoadContact::Blocked(BlockedTileReason::Roundabout);
    }
    // CAELUM-72 D3: on an avenue stroke a tile with a side edge — a street
    // corner — takes no arrow and counts as a crossing; the junction
    // rebuild joins it once the lanes land.
    if contact.avenue_stroke
        && tile
            .road_connections
            .iter()
            .any(|edge| !same_axis(*edge, stroke_axis))
    {
        return RoadContact::PerpendicularCrossing;
    }
    let on_stroke_axis = has_axis(
        &tile.road_connections,
        matches!(stroke_axis, Heading::East | Heading::West),
    );
    if !on_stroke_axis && !tile.road_connections.is_empty() {
        return RoadContact::PerpendicularCrossing;
    }
    let existing_direction = contact.one_way_at(tile, point);
    let compatible_direction = match lane_direction {
        Some(direction) => existing_direction == Some(direction),
        None => existing_direction.is_none_or(|direction| same_axis(direction, stroke_axis)),
    };
    if compatible_direction {
        RoadContact::CompatibleReuse
    } else {
        RoadContact::Blocked(BlockedTileReason::DifferentRoad)
    }
}

fn validate_road_line_contacts(
    contact: RoadContactContext<'_>,
    points: &[Point],
    stroke_axis: Heading,
    lane_direction: Option<Heading>,
) -> GameplayResult<()> {
    for point in points {
        if let RoadContact::Blocked(reason) =
            classify_road_contact(contact, *point, stroke_axis, lane_direction)
        {
            return Err(GameplayRejection::blocked_by(reason, *point));
        }
    }

    Ok(())
}

fn validate_one_way_parallel_spacing(
    map: &GameMap,
    points: &[Point],
    direction: Heading,
) -> GameplayResult<()> {
    for point in points {
        for distance in 1..MIN_PARALLEL_ONE_WAY_SPACING_TILES {
            for delta in [-distance, distance] {
                let Some(nearby_point) = perpendicular_point(*point, direction, delta) else {
                    continue;
                };
                let Some(nearby) = map.tile(nearby_point) else {
                    continue;
                };
                if nearby.kind == "road"
                    && nearby
                        .one_way
                        .is_some_and(|existing| same_axis(existing, direction))
                {
                    return Err(GameplayRejection::at(
                        RejectionCode::OneWayParallelTooClose,
                        *point,
                    ));
                }
            }
        }
    }
    Ok(())
}

fn stroke_direction_overflows(points: &[Point]) -> bool {
    points.windows(2).any(|pair| {
        pair[1].x.checked_sub(pair[0].x).is_none() || pair[1].y.checked_sub(pair[0].y).is_none()
    })
}

fn reverse_lane_offset_overflows(
    points: &[Point],
    direction: Heading,
    driving_side: DrivingSide,
) -> bool {
    let (offset_x, offset_y) = offset_components(oncoming_side(direction, driving_side));
    points.iter().any(|point| {
        point.x.checked_add(offset_x).is_none() || point.y.checked_add(offset_y).is_none()
    })
}

fn canonical_line_direction(points: &[Point]) -> Option<Heading> {
    if points.len() < 2 {
        return None;
    }
    let dx = points[1].x.checked_sub(points[0].x)?;
    let dy = points[1].y.checked_sub(points[0].y)?;
    if dx != 0 {
        Some(Heading::East)
    } else if dy != 0 {
        Some(Heading::South)
    } else {
        None
    }
}

pub(crate) fn same_axis(left: Heading, right: Heading) -> bool {
    matches!(left, Heading::North | Heading::South)
        == matches!(right, Heading::North | Heading::South)
}

fn is_lateral_parallel_one_way_link(
    current: Option<Heading>,
    current_connections: &[Heading],
    neighbor: Option<Heading>,
    neighbor_connections: &[Heading],
    heading: Heading,
    require_arrow_continuation: bool,
) -> bool {
    fn has_lane_axis_edge(connections: &[Heading], axis: Heading) -> bool {
        connections.iter().any(|edge| same_axis(*edge, axis))
    }
    // Retention (canonicalization) additionally demands arrow-aligned lane
    // continuation on both sides. Any same-axis edge is not enough there: loop
    // or corner cells cycled to transient arrows carry same-axis edges that
    // belong to unrelated ring segments, and trusting those stripped real
    // through-edges permanently.
    //
    // This discriminator is deliberately direction-asymmetric and cannot be
    // made symmetric: a downstream-end parallel-lane pair (arrows pointing off
    // the lane ends, lateral bridge kept) is a rotation of the protected 2x2
    // loop transient state (arrows across the ring, lateral ring edge kept).
    // The two worlds are the same arrow/edge-labeled graph, so no structural
    // rule can strip one bridge and preserve the other ring edge; only
    // unserialized stroke provenance could tell them apart. Kept bridges at
    // downstream lane ends are dead-end U-turn stubs — accepted cost of
    // preserving ring edges through direction cycles.
    // ponytail: intent-dependent rule; serialize stroke provenance if lane-end
    // cleanup ever matters more than loop preservation.
    match (current, neighbor) {
        (Some(current), Some(neighbor)) => {
            same_axis(current, neighbor)
                && !same_axis(heading, current)
                && has_lane_axis_edge(current_connections, current)
                && has_lane_axis_edge(neighbor_connections, neighbor)
                && (!require_arrow_continuation
                    || (current_connections.contains(&current)
                        && neighbor_connections.contains(&neighbor)))
        }
        _ => false,
    }
}

fn has_axis(connections: &[Heading], horizontal: bool) -> bool {
    connections
        .iter()
        .any(|heading| horizontal == matches!(heading, Heading::East | Heading::West))
}

/// The row an avenue stroke is laid from. A drag along the far side of an avenue
/// follows that avenue instead of starting a second row beside it (CAELUM-75),
/// so it moves over to the near side.
fn follow_avenue(map: &GameMap, points: &[Point]) -> Vec<Point> {
    if stroke_direction_overflows(points) || axis_resolved_stroke_direction(points).is_none() {
        return points.to_vec();
    }
    // D3: the drag's row arrow swaps with the side, so the avenue's near side
    // — and with it the row the drag follows — stays where it is.
    let Some(direction) = canonical_line_direction(points)
        .map(|direction| stroke_row_arrow(direction, map.driving_side))
    else {
        return points.to_vec();
    };
    let near_side = opposite(oncoming_side(direction, map.driving_side));
    // A junction tile has no side of its own. It is on the side of the lane that
    // leaves the junction along the drag.
    let is_far_side = |point: Point, way: Heading| {
        let mut point = point;
        while map.tile(point).is_some_and(|tile| {
            tile.road_structure_id.is_some() && tile.road_connections.contains(&way)
        }) {
            point = offset(point, way);
        }
        map.tile(point)
            .is_some_and(|tile| tile.avenue_side == Some(near_side))
    };
    if points
        .iter()
        .any(|&point| is_far_side(point, direction) || is_far_side(point, opposite(direction)))
    {
        points
            .iter()
            .map(|&point| offset(point, near_side))
            .collect()
    } else {
        points.to_vec()
    }
}

pub(crate) fn road_line_footprint(
    map: &GameMap,
    points: &[Point],
    preset: RoadPreset,
) -> Vec<Point> {
    let mut footprint = points.to_vec();
    if preset.is_avenue() {
        footprint = follow_avenue(map, points);
        if let Some(direction) = canonical_line_direction(&footprint)
            .map(|direction| stroke_row_arrow(direction, map.driving_side))
        {
            if !reverse_lane_offset_overflows(&footprint, direction, map.driving_side) {
                footprint.extend(reverse_lane_points(&footprint, direction, map.driving_side));
            }
        }
    }
    deduplicate_points(&mut footprint);
    footprint
}

/// D3: the arrow of a drag's own row swaps with the driving side, so the
/// second row — placed on the arrow's oncoming side — stays where it is and
/// only the two rows' arrows swap.
fn stroke_row_arrow(direction: Heading, driving_side: DrivingSide) -> Heading {
    match driving_side {
        DrivingSide::Right => direction,
        DrivingSide::Left => opposite(direction),
    }
}

pub(crate) fn reverse_lane_points(
    points: &[Point],
    direction: Heading,
    driving_side: DrivingSide,
) -> Vec<Point> {
    let (offset_x, offset_y) = offset_components(oncoming_side(direction, driving_side));
    // Callers validate reverse_lane_offset_overflows first; checked_add is a
    // defensive belt so host-sent extremes never panic in debug builds.
    points
        .iter()
        .filter_map(|point| {
            Some(Point {
                x: point.x.checked_add(offset_x)?,
                y: point.y.checked_add(offset_y)?,
            })
        })
        .collect()
}

fn is_valid_road_placement(state: &GameSnapshot, point: Point) -> bool {
    state.map.tile(point).is_some_and(|tile| {
        tile.kind == "empty"
            && tile.road_structure_id.is_none()
            && !state
                .buildings
                .iter()
                .any(|building| building.occupied_tiles.contains(&point))
            && !state
                .transit
                .stops
                .iter()
                .any(|stop| is_present_node(stop.status) && stop.position == point)
            && !state
                .transit
                .stations
                .iter()
                .any(|station| is_present_node(station.status) && station.position == point)
    })
}

/// What an avenue stroke along one line planned before authoring
/// (CAELUM-72 D3): the takeover arrows the contact check and the building
/// step read, and the taken-over tiles the finished map must keep as avenue
/// or junction.
struct AvenueStrokePlan {
    /// The stroke's two rows, tile for tile across from each other.
    rows: [Vec<Point>; 2],
    /// Whether the stroke puts bus lanes on its tiles or takes them out.
    bus_lanes: bool,
    /// The row arrows taken-over streets carry before authoring. Kept as
    /// point overrides so the contact check needs no cloned widened map.
    arrow_overrides: HashMap<Point, Heading>,
    /// Every tile that took a row arrow.
    taken_over: Vec<Point>,
}

/// Plan an avenue stroke's widening and all-or-nothing preflight. Returns
/// `None` for every mutation that is not an axis-locked dual-bidirectional
/// road line, which keeps the legacy per-tile behaviour. Rejections come in
/// the spec's cause order: outside the map, then something in the way —
/// another avenue's lane, old streets in both rows, stops, buildings —
/// while room-to-narrow and money are decided on the finished candidate.
fn avenue_stroke_plan(
    state: &GameSnapshot,
    mutation: &RoadMutation,
) -> GameplayResult<Option<AvenueStrokePlan>> {
    let RoadMutation::LayRoadLine { points, preset } = mutation else {
        return Ok(None);
    };
    if !preset.is_avenue() {
        return Ok(None);
    }
    // The direction helpers below subtract consecutive stroke coordinates;
    // host-sent extremes would overflow here before `lay_road_line`'s own
    // guard gets to reject the stroke. Leave the plan out so that guard
    // keeps its InvalidRoadStroke code and point.
    if stroke_direction_overflows(points) {
        return Ok(None);
    }
    let Some(axis) = axis_resolved_stroke_direction(points) else {
        return Ok(None);
    };
    let Some(canonical) = canonical_line_direction(points)
        .map(|direction| stroke_row_arrow(direction, state.map.driving_side))
    else {
        return Ok(None);
    };
    if reverse_lane_offset_overflows(points, canonical, state.map.driving_side) {
        // `lay_road_line` rejects this stroke as InvalidRoadStroke; leave the
        // plan out so that rejection keeps its own code and point.
        return Ok(None);
    }
    let reverse_points = reverse_lane_points(points, canonical, state.map.driving_side);
    let reverse_direction = opposite(canonical);

    // Cause 1 — outside the map — ahead of every other refusal.
    let mut footprint = points.clone();
    footprint.extend(reverse_points.iter().copied());
    deduplicate_points(&mut footprint);
    for point in &footprint {
        if state.map.tile(*point).is_none() {
            return Err(GameplayRejection::at(RejectionCode::OutOfBounds, *point));
        }
    }

    // Each street or one-way tile lying along the stroke takes the arrow of
    // its row before the contact check. A lane of another avenue is never
    // taken: paired lanes keep their arrow and the contact check refuses a
    // mismatched one. Only one row may hold old streets — with streets in
    // both, each would lose a direction.
    //
    // D1: lane membership is derived from the pre-stroke geometry once per
    // plan — the lane-component walk through junction shadows — never read
    // from the stored `avenue_side` field, which the public snapshot API
    // can hand this plan wrong.
    let lane_sides = crate::avenues::derive_lane_sides(&state.map);
    let mut taken_over = Vec::new();
    let mut assignments = Vec::new();
    let mut row_has_street = [false, false];
    for (row_index, (row_points, row_direction)) in [
        (points.as_slice(), canonical),
        (reverse_points.as_slice(), reverse_direction),
    ]
    .into_iter()
    .enumerate()
    {
        for point in row_points {
            let Some(tile) = state.map.tile(*point) else {
                continue;
            };
            if tile.kind != "road"
                || tile.road_structure_id.is_some()
                || crate::roundabouts::is_roundabout_owned(&state.map, *point)
            {
                continue;
            }
            // A lane of another avenue is never taken over — a direct pair
            // or a lane whose pair position a junction shadows alike, plus
            // the avenue's end-piece lanes (pieces are stripped to lanes in
            // this baseline view). Membership comes from the derivation
            // above, so an unpaired one-way street stays takeable.
            if lane_sides.contains_key(point) {
                continue;
            }
            // A tile lies along the stroke only when every edge stays on the
            // stroke axis. A tile with a side edge — a street corner — takes
            // no arrow: it counts as a crossing for the contact check.
            let lies_along = tile
                .road_connections
                .iter()
                .all(|edge| same_axis(*edge, axis));
            if !lies_along {
                continue;
            }
            row_has_street[row_index] = true;
            assignments.push((*point, row_direction));
            taken_over.push(*point);
        }
    }
    if row_has_street[0] && row_has_street[1] {
        return Err(GameplayRejection::blocked_by(
            BlockedTileReason::DifferentRoad,
            taken_over[0],
        ));
    }

    // Cause 2 — something in the way — on the widened contact view, in
    // authoring order: the forward row first, then the reverse row.
    let arrow_overrides: HashMap<Point, Heading> = assignments.iter().copied().collect();
    let contact = RoadContactContext {
        map: &state.map,
        avenue_stroke: true,
        arrow_overrides: Some(&arrow_overrides),
    };
    for (row_points, row_direction) in [
        (points.as_slice(), canonical),
        (reverse_points.as_slice(), reverse_direction),
    ] {
        for point in row_points {
            match contact.map.tile(*point) {
                Some(existing) if existing.kind == "road" => {
                    if let RoadContact::Blocked(reason) =
                        classify_road_contact(contact, *point, axis, Some(row_direction))
                    {
                        return Err(GameplayRejection::blocked_by(reason, *point));
                    }
                }
                Some(_) if !is_valid_road_placement(state, *point) => {
                    return Err(GameplayRejection::at(RejectionCode::BlockedTile, *point));
                }
                // Out-of-bounds was refused above.
                Some(_) | None => {}
            }
        }
    }

    Ok(Some(AvenueStrokePlan {
        rows: [points.clone(), reverse_points],
        bus_lanes: *preset == RoadPreset::DualBus,
        arrow_overrides,
        taken_over,
    }))
}

pub(crate) fn deduplicate_points(points: &mut Vec<Point>) {
    let mut seen = HashSet::new();
    points.retain(|point| seen.insert(*point));
}
