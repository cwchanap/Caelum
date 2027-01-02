use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::engine::{dispatch_context, RoutingContext};
use crate::model::{
    GameMap, GameSnapshot, Heading, MovementKind, Point, RoadStructure, RouteLegPath,
    RouteLegStatus, ServicePattern, TransitMode, TransitNodeStatus,
};
use crate::network::{
    resolve_route_legs, resolve_route_legs_with_diagnostic_cache, OneWayDiagnosticCache,
};
use crate::rejection::{BlockedTileReason, GameplayRejection, RejectionCode, RejectionContext};
use crate::road::{self, RoadMutation, RoadMutationResult};
use crate::road_topology::RoadTopology;
use crate::roundabouts::{attempted_roundabout_structure, roundabout_cost};
use crate::route_lifecycle::{merge_resolved_legs, route_legs_structurally_equal};
use crate::service_control::{initial_fleet, round_trip_seconds, DEFAULT_TARGET_HEADWAY_SECONDS};
use crate::transit;
use crate::transit_nodes::validate_present_compatible_node;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutePreviewRequest {
    pub mode: TransitMode,
    pub pattern: ServicePattern,
    pub waypoint_ids: Vec<String>,
    pub route_id: Option<String>,
    pub expected_revision: Option<u32>,
    pub generation: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnSummary {
    pub straight: u32,
    pub right_turn: u32,
    pub left_turn: u32,
    pub u_turn: u32,
    pub roundabout_entry: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WarningCode {
    TilesBlocked,
    TilesUnaffordable,
    ExistingBrokenLeg,
    RouteWillReroute,
    RouteWillBreak,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameplayWarning {
    pub code: WarningCode,
    pub context: RejectionContext,
}

/// Pre-save quote for a new draft's first fleet: the count Rust would deploy,
/// its default target headway, the nominal purchase price and the projected
/// daily operating cost. Estimates only; the selected Lines card shows actuals
/// after Save.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialFleetPreview {
    pub vehicles: usize,
    pub target_headway_seconds: u32,
    pub cost: i32,
    pub estimated_daily_operating_cost: i32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutePreviewResponse {
    pub generation: u64,
    pub legs: Vec<RouteLegPath>,
    pub total_travel_seconds: f64,
    pub turn_summary: TurnSummary,
    pub missing_waypoint_ids: Vec<String>,
    pub warnings: Vec<GameplayWarning>,
    pub rejection: Option<GameplayRejection>,
    /// Nominal first-fleet quote, including in Creative, rather than the
    /// amount deducted.
    pub initial_fleet: Option<InitialFleetPreview>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadMutationPreviewRequest {
    pub mutation: RoadMutation,
    pub generation: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RouteImpactKind {
    Rerouted,
    Broken,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteImpact {
    pub route_id: String,
    pub kind: RouteImpactKind,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthoredRoadTilePreview {
    pub point: Point,
    pub one_way: Option<Heading>,
    pub road_connections: Vec<Heading>,
    pub road_structure_id: Option<String>,
    pub avenue_side: Option<Heading>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bus_lane: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadMutationPreviewResponse {
    pub generation: u64,
    pub changed_tiles: Vec<Point>,
    pub authored_tiles: Vec<AuthoredRoadTilePreview>,
    pub generated_structures: Vec<RoadStructure>,
    pub cost: i32,
    pub skipped_tiles: Vec<Point>,
    pub route_impacts: Vec<RouteImpact>,
    pub warnings: Vec<GameplayWarning>,
    pub rejection: Option<GameplayRejection>,
}

#[derive(Clone, Copy)]
struct ExistingRoute<'a> {
    id: &'a str,
    revision: u32,
    legs: &'a [RouteLegPath],
}

pub fn preview_route(
    snapshot: &GameSnapshot,
    context: RoutingContext<'_>,
    request: RoutePreviewRequest,
) -> RoutePreviewResponse {
    let missing_waypoint_ids = missing_waypoint_ids(snapshot, &request);
    let mut response = RoutePreviewResponse {
        generation: request.generation,
        legs: Vec::new(),
        total_travel_seconds: 0.0,
        turn_summary: TurnSummary::default(),
        missing_waypoint_ids,
        warnings: Vec::new(),
        rejection: None,
        initial_fleet: None,
    };

    let existing = match existing_route(snapshot, &request) {
        Ok(existing) => existing,
        Err(rejection) => {
            response.rejection = Some(rejection);
            return response;
        }
    };
    if let (Some(existing), Some(expected_revision)) = (&existing, request.expected_revision) {
        if existing.revision != expected_revision {
            response.rejection = Some(GameplayRejection {
                code: RejectionCode::RouteChangedWhileEditing,
                context: RejectionContext {
                    route_id: Some(existing.id.to_string()),
                    expected_revision: Some(expected_revision),
                    actual_revision: Some(existing.revision),
                    ..RejectionContext::default()
                },
            });
            return response;
        }
    }

    if let Some(rejection) = validate_waypoints(snapshot, &request) {
        response.rejection = Some(rejection);
        return response;
    }

    response.legs = resolve_route_legs(
        snapshot,
        context,
        request.mode,
        &request.waypoint_ids,
        request.pattern,
    );
    if let Some(existing) = existing {
        response.legs = merge_resolved_legs(&snapshot.map, Some(existing.legs), response.legs);
    }

    let previous_waypoint_ids = existing_route_waypoint_ids(snapshot, &request);
    let retained_missing: HashSet<&str> = request
        .waypoint_ids
        .iter()
        .filter_map(|waypoint_id| {
            is_retained_missing_waypoint(
                snapshot,
                request.mode,
                waypoint_id,
                previous_waypoint_ids.as_deref(),
            )
            .then_some(waypoint_id.as_str())
        })
        .collect();
    for leg in &response.legs {
        if leg.status == RouteLegStatus::Connected {
            continue;
        }
        let existing_broken = existing.is_some_and(|route| {
            route
                .legs
                .iter()
                .find(|old| old.key() == leg.key())
                .is_some_and(|old| old.status != RouteLegStatus::Connected)
        });
        let retained_missing_break = leg.status == RouteLegStatus::MissingNode
            && (retained_missing.contains(leg.from_waypoint_id.as_str())
                || retained_missing.contains(leg.to_waypoint_id.as_str()));
        let context = RejectionContext {
            route_id: request.route_id.clone(),
            from_waypoint_id: Some(leg.from_waypoint_id.clone()),
            to_waypoint_id: Some(leg.to_waypoint_id.clone()),
            ..RejectionContext::default()
        };
        if existing_broken || retained_missing_break {
            response.warnings.push(GameplayWarning {
                code: WarningCode::ExistingBrokenLeg,
                context,
            });
        } else {
            response.rejection = Some(GameplayRejection {
                code: RejectionCode::DisconnectedLeg,
                context,
            });
            break;
        }
    }

    response.total_travel_seconds = response
        .legs
        .iter()
        .filter_map(|leg| leg.estimated_seconds)
        .sum();
    response.turn_summary = summarize_turns(&response.legs);
    response.initial_fleet = new_draft_initial_fleet(snapshot, &request, &response);

    response
}

fn new_draft_initial_fleet(
    snapshot: &GameSnapshot,
    request: &RoutePreviewRequest,
    response: &RoutePreviewResponse,
) -> Option<InitialFleetPreview> {
    if request.route_id.is_some() || response.rejection.is_some() {
        return None;
    }
    let flow = if request.mode == TransitMode::Bus {
        crate::traffic::derive_road_flow(snapshot)
    } else {
        crate::traffic::RoadFlow::new()
    };
    let round_trip_seconds = round_trip_seconds(&response.legs, request.mode, &flow)?;
    let (vehicles, cost) = initial_fleet(
        round_trip_seconds,
        request.mode,
        DEFAULT_TARGET_HEADWAY_SECONDS,
    )?;
    Some(InitialFleetPreview {
        vehicles,
        target_headway_seconds: DEFAULT_TARGET_HEADWAY_SECONDS,
        cost,
        estimated_daily_operating_cost: crate::operating_cost::fleet_daily_operating_cost(
            request.mode,
            vehicles,
        ),
    })
}

pub fn preview_road_mutation(
    snapshot: &GameSnapshot,
    request: RoadMutationPreviewRequest,
) -> RoadMutationPreviewResponse {
    let generation = request.generation;
    let candidate = match preview_network_candidate(snapshot, &request.mutation) {
        Ok(candidate) => candidate,
        Err(rejection) => {
            let rejection = match request.mutation {
                RoadMutation::RemoveAtTile { .. }
                | RoadMutation::RemoveAtTiles { .. }
                | RoadMutation::RemoveTrack { .. } => rejection,
                _ => rejection.naming_cause(snapshot),
            };
            return rejected_road_preview(snapshot, generation, &request.mutation, rejection);
        }
    };
    let topology = match RoadTopology::compile(&candidate.snapshot.map) {
        Ok(topology) => topology,
        Err(error) => {
            return rejected_road_preview(snapshot, generation, &request.mutation, error.into())
        }
    };
    let authored_tiles = match request.mutation {
        RoadMutation::LayTrackLine { .. } | RoadMutation::RemoveTrack { .. } => Vec::new(),
        _ => candidate
            .changed_tiles
            .iter()
            .filter_map(|point| {
                candidate
                    .snapshot
                    .map
                    .tile(*point)
                    .map(|tile| AuthoredRoadTilePreview {
                        point: *point,
                        one_way: tile.one_way,
                        road_connections: tile.road_connections.clone(),
                        road_structure_id: tile.road_structure_id.clone(),
                        avenue_side: tile.avenue_side,
                        bus_lane: tile.has_bus_lane(),
                    })
            })
            .collect(),
    };
    let generated_structures = candidate
        .snapshot
        .map
        .road_structures
        .iter()
        .filter(|structure| !snapshot.map.road_structures.contains(structure))
        .cloned()
        .collect();
    let route_impacts = route_impacts(snapshot, &candidate.snapshot, &topology);
    let mut warnings = Vec::new();
    let (water, blocked): (Vec<Point>, Vec<Point>) = candidate
        .blocked_tiles
        .iter()
        .partition(|point| snapshot.map.is_water(**point));
    for (footprint, blocked_reason) in [(blocked, None), (water, Some(BlockedTileReason::Water))] {
        if !footprint.is_empty() {
            warnings.push(GameplayWarning {
                code: WarningCode::TilesBlocked,
                context: RejectionContext {
                    footprint,
                    blocked_reason,
                    ..RejectionContext::default()
                },
            });
        }
    }
    if !candidate.unaffordable_tiles.is_empty() {
        warnings.push(GameplayWarning {
            code: WarningCode::TilesUnaffordable,
            context: RejectionContext {
                footprint: candidate.unaffordable_tiles.clone(),
                ..RejectionContext::default()
            },
        });
    }
    warnings.extend(route_impacts.iter().map(|impact| GameplayWarning {
        code: match impact.kind {
            RouteImpactKind::Rerouted => WarningCode::RouteWillReroute,
            RouteImpactKind::Broken => WarningCode::RouteWillBreak,
        },
        context: RejectionContext {
            route_id: Some(impact.route_id.clone()),
            affected_route_ids: vec![impact.route_id.clone()],
            ..RejectionContext::default()
        },
    }));

    RoadMutationPreviewResponse {
        generation,
        changed_tiles: candidate.changed_tiles,
        authored_tiles,
        generated_structures,
        cost: candidate.cost,
        skipped_tiles: candidate.skipped_tiles,
        route_impacts,
        warnings,
        rejection: None,
    }
}

fn existing_route<'a>(
    snapshot: &'a GameSnapshot,
    request: &RoutePreviewRequest,
) -> Result<Option<ExistingRoute<'a>>, GameplayRejection> {
    let Some(route_id) = request.route_id.as_deref() else {
        return Ok(None);
    };
    let existing = match request.mode {
        TransitMode::Bus => snapshot
            .transit
            .routes
            .iter()
            .find(|route| route.id == route_id)
            .map(|route| ExistingRoute {
                id: &route.id,
                revision: route.revision,
                legs: &route.legs,
            }),
        TransitMode::Metro => snapshot
            .transit
            .metro_lines
            .iter()
            .find(|line| line.id == route_id)
            .map(|line| ExistingRoute {
                id: &line.id,
                revision: line.revision,
                legs: &line.legs,
            }),
        TransitMode::Walk => None,
    };
    existing.map(Some).ok_or_else(|| GameplayRejection {
        code: RejectionCode::RouteNotFound,
        context: RejectionContext {
            route_id: Some(route_id.to_string()),
            expected_revision: request.expected_revision,
            ..RejectionContext::default()
        },
    })
}

fn validate_waypoints(
    snapshot: &GameSnapshot,
    request: &RoutePreviewRequest,
) -> Option<GameplayRejection> {
    if request.mode == TransitMode::Walk {
        return Some(GameplayRejection::new(RejectionCode::IncompatibleRouteNode));
    }
    if request.waypoint_ids.len() < 2 {
        return Some(route_validation_rejection(
            RejectionCode::TooFewRouteNodes,
            request,
            request.waypoint_ids.first(),
        ));
    }
    let mut seen = HashSet::new();
    if let Some(duplicate) = request
        .waypoint_ids
        .iter()
        .find(|waypoint_id| !seen.insert(waypoint_id.as_str()))
    {
        return Some(route_validation_rejection(
            RejectionCode::DuplicateRouteNodes,
            request,
            Some(duplicate),
        ));
    }
    let previous_waypoint_ids = existing_route_waypoint_ids(snapshot, request);
    for waypoint_id in &request.waypoint_ids {
        match validate_present_compatible_node(
            snapshot,
            request.mode,
            waypoint_id,
            request.route_id.as_deref(),
        ) {
            Ok(()) => {}
            Err(rejection)
                if rejection.code == RejectionCode::MissingRouteNode
                    && is_retained_missing_waypoint(
                        snapshot,
                        request.mode,
                        waypoint_id,
                        previous_waypoint_ids.as_deref(),
                    ) => {}
            Err(mut rejection) => {
                rejection.context.expected_revision = request.expected_revision;
                return Some(rejection);
            }
        }
    }
    None
}

fn existing_route_waypoint_ids(
    snapshot: &GameSnapshot,
    request: &RoutePreviewRequest,
) -> Option<Vec<String>> {
    let route_id = request.route_id.as_deref()?;
    match request.mode {
        TransitMode::Bus => snapshot
            .transit
            .routes
            .iter()
            .find(|route| route.id == route_id)
            .map(|route| route.stop_ids.clone()),
        TransitMode::Metro => snapshot
            .transit
            .metro_lines
            .iter()
            .find(|line| line.id == route_id)
            .map(|line| line.station_ids.clone()),
        TransitMode::Walk => None,
    }
}

fn is_retained_missing_waypoint(
    snapshot: &GameSnapshot,
    mode: TransitMode,
    waypoint_id: &str,
    previous_waypoint_ids: Option<&[String]>,
) -> bool {
    let Some(previous) = previous_waypoint_ids else {
        return false;
    };
    if !previous.iter().any(|id| id == waypoint_id) {
        return false;
    }
    match mode {
        TransitMode::Bus => snapshot
            .transit
            .stops
            .iter()
            .any(|stop| stop.id == waypoint_id && stop.status == TransitNodeStatus::Missing),
        TransitMode::Metro => snapshot.transit.stations.iter().any(|station| {
            station.id == waypoint_id && station.status == TransitNodeStatus::Missing
        }),
        TransitMode::Walk => false,
    }
}

fn route_validation_rejection(
    code: RejectionCode,
    request: &RoutePreviewRequest,
    node_id: Option<&String>,
) -> GameplayRejection {
    GameplayRejection {
        code,
        context: RejectionContext {
            route_id: request.route_id.clone(),
            node_id: node_id.cloned(),
            expected_revision: request.expected_revision,
            ..RejectionContext::default()
        },
    }
}

fn missing_waypoint_ids(snapshot: &GameSnapshot, request: &RoutePreviewRequest) -> Vec<String> {
    request
        .waypoint_ids
        .iter()
        .filter(|waypoint_id| {
            validate_present_compatible_node(
                snapshot,
                request.mode,
                waypoint_id,
                request.route_id.as_deref(),
            )
            .is_err_and(|rejection| rejection.code == RejectionCode::MissingRouteNode)
        })
        .cloned()
        .collect()
}

fn summarize_turns(legs: &[RouteLegPath]) -> TurnSummary {
    let mut summary = TurnSummary::default();
    for movement in legs
        .iter()
        .filter_map(|leg| leg.current_path.as_ref())
        .flat_map(|path| path.road_steps())
        .map(|step| step.movement)
    {
        match movement {
            MovementKind::Straight => summary.straight += 1,
            MovementKind::RightTurn => summary.right_turn += 1,
            MovementKind::LeftTurn => summary.left_turn += 1,
            MovementKind::UTurn => summary.u_turn += 1,
            MovementKind::RoundaboutEntry => summary.roundabout_entry += 1,
            MovementKind::RoundaboutCirculation | MovementKind::RoundaboutExit => {}
        }
    }
    summary
}

fn preview_network_candidate(
    snapshot: &GameSnapshot,
    mutation: &RoadMutation,
) -> Result<RoadMutationResult, GameplayRejection> {
    let result = match mutation {
        RoadMutation::RemoveAtTile { point } => {
            let candidate = transit::remove_at_tile(snapshot, point)?;
            let context = dispatch_context(snapshot, &candidate, &[*point], 0);
            Ok(RoadMutationResult {
                snapshot: candidate,
                changed_tiles: context.changed_tiles,
                skipped_tiles: context.skipped_tiles,
                blocked_tiles: Vec::new(),
                unaffordable_tiles: Vec::new(),
                cost: context.cost,
            })
        }
        RoadMutation::RemoveAtTiles { points } => {
            let candidate = transit::remove_at_tiles(snapshot, points)?;
            let context = dispatch_context(snapshot, &candidate, points, 0);
            Ok(RoadMutationResult {
                snapshot: candidate,
                changed_tiles: context.changed_tiles,
                skipped_tiles: context.skipped_tiles,
                blocked_tiles: Vec::new(),
                unaffordable_tiles: Vec::new(),
                cost: context.cost,
            })
        }
        RoadMutation::LayRoad { .. }
        | RoadMutation::LayRoadLine { .. }
        | RoadMutation::CycleRoadDirection { .. }
        | RoadMutation::PlaceRoundabout { .. }
        | RoadMutation::LayTrackLine { .. }
        | RoadMutation::RemoveTrack { .. } => road::apply_road_mutation(snapshot, mutation),
    }?;
    Ok(crate::engine::normalize_road_mutation_result(
        snapshot, result,
    ))
}

fn route_impacts(
    previous: &GameSnapshot,
    candidate: &GameSnapshot,
    candidate_topology: &RoadTopology,
) -> Vec<RouteImpact> {
    let context = RoutingContext {
        road_topology: candidate_topology,
    };
    let diagnostic_cache = OneWayDiagnosticCache::default();
    let mut impacts = Vec::new();
    for route in &previous.transit.routes {
        // Merge with stored history so broken legs keep `last_valid_path` and
        // classify the same way as commit's `recompute_all_routes`.
        let legs = merge_resolved_legs(
            &candidate.map,
            Some(&route.legs),
            resolve_route_legs_with_diagnostic_cache(
                candidate,
                context,
                TransitMode::Bus,
                &route.stop_ids,
                route.pattern,
                &diagnostic_cache,
            ),
        );
        if let Some(kind) = classify_route_impact(&route.legs, &legs) {
            impacts.push(RouteImpact {
                route_id: route.id.clone(),
                kind,
            });
        }
    }
    for line in &previous.transit.metro_lines {
        let legs = merge_resolved_legs(
            &candidate.map,
            Some(&line.legs),
            resolve_route_legs(
                candidate,
                context,
                TransitMode::Metro,
                &line.station_ids,
                line.pattern,
            ),
        );
        if let Some(kind) = classify_route_impact(&line.legs, &legs) {
            impacts.push(RouteImpact {
                route_id: line.id.clone(),
                kind,
            });
        }
    }
    impacts.sort_by(|left, right| left.route_id.cmp(&right.route_id));
    impacts
}

fn classify_route_impact(
    previous: &[RouteLegPath],
    candidate: &[RouteLegPath],
) -> Option<RouteImpactKind> {
    if route_legs_structurally_equal(previous, candidate) {
        return None;
    }
    let was_broken = previous
        .iter()
        .any(|leg| leg.status != RouteLegStatus::Connected);
    let is_broken = candidate
        .iter()
        .any(|leg| leg.status != RouteLegStatus::Connected);
    if is_broken && !was_broken {
        return Some(RouteImpactKind::Broken);
    }
    Some(RouteImpactKind::Rerouted)
}

fn attempted_mutation_tiles(map: &GameMap, mutation: &RoadMutation) -> Vec<Point> {
    match mutation {
        RoadMutation::LayRoad { point }
        | RoadMutation::CycleRoadDirection { point }
        | RoadMutation::RemoveAtTile { point } => vec![*point],
        RoadMutation::LayRoadLine { points, preset } => {
            road::road_line_footprint(map, points, *preset)
        }
        RoadMutation::RemoveAtTiles { points }
        | RoadMutation::LayTrackLine { points }
        | RoadMutation::RemoveTrack { points } => points.clone(),
        RoadMutation::PlaceRoundabout { origin, .. } => vec![*origin],
    }
}

fn rejected_road_preview(
    snapshot: &GameSnapshot,
    generation: u64,
    mutation: &RoadMutation,
    rejection: GameplayRejection,
) -> RoadMutationPreviewResponse {
    let (changed_tiles, generated_structures, cost) = match mutation {
        RoadMutation::PlaceRoundabout { origin, size } => {
            match attempted_roundabout_structure(&snapshot.map, *origin, *size) {
                Some(structure) => {
                    let footprint = structure.footprint().to_vec();
                    (footprint, vec![structure], roundabout_cost(*size))
                }
                // Overflowing origins never produce a template; surface cost only.
                None => (vec![*origin], Vec::new(), roundabout_cost(*size)),
            }
        }
        // Keep the attempted point/line so the host can render invalid feedback
        // and anchor the badge (empty tiles suppress the hover fallback).
        _ => (
            attempted_mutation_tiles(&snapshot.map, mutation),
            Vec::new(),
            if rejection.code == RejectionCode::InsufficientBudget {
                rejection.context.required_budget.unwrap_or(0)
            } else {
                0
            },
        ),
    };
    RoadMutationPreviewResponse {
        generation,
        changed_tiles,
        authored_tiles: Vec::new(),
        generated_structures,
        cost,
        skipped_tiles: Vec::new(),
        route_impacts: Vec::new(),
        warnings: Vec::new(),
        rejection: Some(rejection),
    }
}
