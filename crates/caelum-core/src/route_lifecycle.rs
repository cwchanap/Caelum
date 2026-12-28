use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use crate::engine::RoutingContext;
use crate::model::{
    GameMap, GameSnapshot, Heading, LegFailureReason, PathGeometry, Platform, RouteLegKind,
    RouteLegPath, RouteLegStatus, ServiceDirection, ServicePattern, TransitMode, TransitPath,
    TransitPathStepRef, TripPosition, Vehicle,
};
use crate::network::{
    resolve_route_legs, resolve_route_legs_with_diagnostic_cache, OneWayDiagnosticCache,
};
use crate::road_topology::is_road;
use crate::service_itinerary::{service_visits, ServiceVisit};
use crate::stop_access::resolve_stop_access;
use crate::transit::invalidate_trips_for_line;
use crate::transit_nodes::is_present_node;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PathProjection {
    pub path_step_index: usize,
    pub step_progress: f64,
    pub distance_squared: f64,
}

pub fn is_route_operational(active: bool, legs: &[RouteLegPath]) -> bool {
    active
        && legs
            .iter()
            .all(|leg| leg.status == RouteLegStatus::Connected)
}

/// Put a vehicle back at the start of its current leg. Route edits, road-cut
/// parking and parked-vehicle rebases all land here, and the leg's stand
/// starts over from zero.
fn reset_vehicle_to_leg_start(vehicle: &mut Vehicle) {
    vehicle.path_step_index = 0;
    vehicle.step_progress = 0.0;
    vehicle.stood_seconds = 0.0;
}

pub fn rebase_edited_route_vehicles_and_riders(
    previous: &GameSnapshot,
    candidate: &mut GameSnapshot,
    mode: TransitMode,
    route_id: &str,
    old_waypoint_ids: &[String],
    new_waypoint_ids: &[String],
) {
    let old_ids: HashSet<&str> = old_waypoint_ids.iter().map(String::as_str).collect();
    let retained_ids: HashSet<&str> = new_waypoint_ids
        .iter()
        .filter_map(|id| old_ids.contains(id.as_str()).then_some(id.as_str()))
        .collect();
    let new_legs = route_data(candidate, mode, route_id).map(|(_, _, legs)| legs.to_vec());
    let previous_legs = route_data(previous, mode, route_id).map(|(_, _, legs)| legs.to_vec());
    let vehicle_indexes: Vec<usize> = candidate
        .transit
        .vehicles
        .iter()
        .enumerate()
        .filter_map(|(index, vehicle)| (vehicle.line_id == route_id).then_some(index))
        .collect();
    let mut parked_position_by_trip_id = HashMap::new();

    for vehicle_index in vehicle_indexes {
        let candidate_vehicle = &candidate.transit.vehicles[vehicle_index];
        let preferred_direction = previous_legs
            .as_ref()
            .filter(|legs| !legs.is_empty())
            .and_then(|legs| legs.get(candidate_vehicle.itinerary_index % legs.len()))
            .map(|leg| leg.direction);
        let vehicle_world = previous
            .transit
            .vehicles
            .iter()
            .find(|vehicle| vehicle.id == candidate_vehicle.id)
            .and_then(|vehicle| vehicle_world_position(previous, mode, route_id, vehicle))
            .or_else(|| candidate_vehicle.parked_position.clone());
        let target = vehicle_world.as_ref().and_then(|world| {
            parking_target_for_retained(
                candidate,
                mode,
                new_legs.as_deref().unwrap_or(&[]),
                new_waypoint_ids,
                &retained_ids,
                world,
                preferred_direction,
            )
        });
        // When no old waypoint is retained (e.g. every waypoint was replaced),
        // `parking_target_for_retained` returns `None`. Falling back to the old
        // world coordinate would teleport the vehicle on the next `tick_vehicles`
        // call, which clears `parked_position` and advances the reset itinerary
        // from a position that no longer lies on the new route. Rebase to the
        // nearest present stop on the new operational route instead, mirroring
        // `break_service`/`restore_service`.
        let target = target.or_else(|| {
            vehicle_world.as_ref().and_then(|world| {
                parking_target(
                    candidate,
                    mode,
                    new_legs.as_deref().unwrap_or(&[]),
                    new_waypoint_ids,
                    world,
                    preferred_direction,
                )
            })
        });
        let parked_world = target
            .as_ref()
            .map(|(_, _, world)| world.clone())
            .or(vehicle_world);
        let vehicle = &mut candidate.transit.vehicles[vehicle_index];
        if let Some((itinerary_index, _, _)) = target {
            vehicle.itinerary_index = itinerary_index;
        } else {
            vehicle.itinerary_index = 0;
        }
        reset_vehicle_to_leg_start(vehicle);
        vehicle.parked_position = parked_world.clone();
        if let Some(parked_world) = parked_world {
            for passenger_id in &vehicle.passenger_ids {
                parked_position_by_trip_id.insert(passenger_id.clone(), parked_world.clone());
            }
        }
        vehicle.passenger_ids.clear();
    }

    invalidate_trips_for_line(
        &mut candidate.active_trips,
        &mut candidate.transit.vehicles,
        route_id,
        &parked_position_by_trip_id,
    );
}

fn parking_target_for_retained(
    snapshot: &GameSnapshot,
    mode: TransitMode,
    legs: &[RouteLegPath],
    waypoint_ids: &[String],
    retained_ids: &HashSet<&str>,
    vehicle_world: &TripPosition,
    preferred_direction: Option<ServiceDirection>,
) -> Option<(usize, String, TripPosition)> {
    let visits = service_visits(waypoint_ids, legs);
    nearest_service_visit(
        snapshot,
        mode,
        &visits,
        vehicle_world,
        preferred_direction,
        |visit| retained_ids.contains(visit.waypoint_id.as_str()),
    )
}

/// Re-resolve every bus route and metro line after a network mutation. Runs on
/// each `commit_network_mutation` and is O(routes × legs × routing) in the map
/// size — acceptable at the current 28×18 scenario; revisit if the map grows.
pub fn recompute_all_routes(
    previous: &GameSnapshot,
    mut candidate: GameSnapshot,
    context: RoutingContext<'_>,
) -> GameSnapshot {
    recompute_bus_routes(previous, &mut candidate, context);
    recompute_metro_lines(previous, &mut candidate, context);
    candidate
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct RouteDerivedState {
    pub route_id: String,
    pub mode: TransitMode,
    pub legs: Vec<RouteLegPath>,
    pub path_broken: bool,
}

pub(crate) fn derive_route_states(
    snapshot: &GameSnapshot,
    context: RoutingContext<'_>,
) -> Vec<RouteDerivedState> {
    let diagnostic_cache = OneWayDiagnosticCache::default();
    let mut derived =
        Vec::with_capacity(snapshot.transit.routes.len() + snapshot.transit.metro_lines.len());
    for route in &snapshot.transit.routes {
        derived.push(derive_single_route_state(
            snapshot,
            context,
            TransitMode::Bus,
            &route.id,
            &route.stop_ids,
            route.pattern,
            &route.legs,
            &diagnostic_cache,
        ));
    }
    for line in &snapshot.transit.metro_lines {
        derived.push(derive_single_route_state(
            snapshot,
            context,
            TransitMode::Metro,
            &line.id,
            &line.station_ids,
            line.pattern,
            &line.legs,
            &diagnostic_cache,
        ));
    }
    derived
}

#[allow(clippy::too_many_arguments)]
fn derive_single_route_state(
    snapshot: &GameSnapshot,
    context: RoutingContext<'_>,
    mode: TransitMode,
    route_id: &str,
    waypoint_ids: &[String],
    pattern: ServicePattern,
    legs: &[RouteLegPath],
    diagnostic_cache: &OneWayDiagnosticCache,
) -> RouteDerivedState {
    let resolved = resolve_route_legs_with_diagnostic_cache(
        snapshot,
        context,
        mode,
        waypoint_ids,
        pattern,
        diagnostic_cache,
    );
    let legs = merge_resolved_legs(&snapshot.map, Some(legs), resolved);
    let path_broken = legs
        .iter()
        .any(|leg| leg.status != RouteLegStatus::Connected);
    RouteDerivedState {
        route_id: route_id.to_string(),
        mode,
        legs,
        path_broken,
    }
}

fn recompute_bus_routes(
    previous: &GameSnapshot,
    candidate: &mut GameSnapshot,
    context: RoutingContext<'_>,
) {
    let diagnostic_cache = OneWayDiagnosticCache::default();
    for route_index in 0..candidate.transit.routes.len() {
        let route = candidate.transit.routes[route_index].clone();
        let previous_route = previous
            .transit
            .routes
            .iter()
            .find(|previous_route| previous_route.id == route.id);
        let resolved = resolve_route_legs_with_diagnostic_cache(
            candidate,
            context,
            TransitMode::Bus,
            &route.stop_ids,
            route.pattern,
            &diagnostic_cache,
        );
        let legs = merge_resolved_legs(
            &candidate.map,
            previous_route.map(|route| route.legs.as_slice()),
            resolved,
        );
        let path_broken = legs
            .iter()
            .any(|leg| leg.status != RouteLegStatus::Connected);

        if let Some(previous_route) = previous_route {
            if !path_broken {
                project_line_vehicles(candidate, &route.id, &previous_route.legs, &legs);
            }
            if route_structure_changed(
                previous_route.stop_ids.as_slice(),
                route.stop_ids.as_slice(),
                previous_route.pattern,
                route.pattern,
                &previous_route.legs,
                &legs,
                platform_assignments(&previous.transit.stops, &route.id),
                platform_assignments(&candidate.transit.stops, &route.id),
            ) {
                candidate.transit.routes[route_index].revision =
                    next_revision(previous_route.revision);
            }
        }

        candidate.transit.routes[route_index].legs = legs;
        candidate.transit.routes[route_index].path_broken = path_broken;
        transition_route_service(previous, candidate, TransitMode::Bus, &route.id);
    }
}

fn recompute_metro_lines(
    previous: &GameSnapshot,
    candidate: &mut GameSnapshot,
    context: RoutingContext<'_>,
) {
    for line_index in 0..candidate.transit.metro_lines.len() {
        let line = candidate.transit.metro_lines[line_index].clone();
        let previous_line = previous
            .transit
            .metro_lines
            .iter()
            .find(|previous_line| previous_line.id == line.id);
        let resolved = resolve_route_legs(
            candidate,
            context,
            TransitMode::Metro,
            &line.station_ids,
            line.pattern,
        );
        let legs = merge_resolved_legs(
            &candidate.map,
            previous_line.map(|line| line.legs.as_slice()),
            resolved,
        );
        let path_broken = legs
            .iter()
            .any(|leg| leg.status != RouteLegStatus::Connected);

        if let Some(previous_line) = previous_line {
            if !path_broken {
                project_line_vehicles(candidate, &line.id, &previous_line.legs, &legs);
            }
            if route_structure_changed(
                previous_line.station_ids.as_slice(),
                line.station_ids.as_slice(),
                previous_line.pattern,
                line.pattern,
                &previous_line.legs,
                &legs,
                platform_assignments(&previous.transit.stations, &line.id),
                platform_assignments(&candidate.transit.stations, &line.id),
            ) {
                candidate.transit.metro_lines[line_index].revision =
                    next_revision(previous_line.revision);
            }
        }

        candidate.transit.metro_lines[line_index].legs = legs;
        candidate.transit.metro_lines[line_index].path_broken = path_broken;
        transition_route_service(previous, candidate, TransitMode::Metro, &line.id);
    }
}

/// Bump a route revision after a network-driven structural change.
///
/// Saturates at `u32::MAX` instead of rejecting: a single exhausted route must
/// not brick unrelated road/stop/track mutations for the whole network.
/// Explicit route edits still use `checked_add` in `route_editor` /
/// `transit::increment_route_revision` and surface `RouteRevisionExhausted`.
fn next_revision(revision: u32) -> u32 {
    revision.saturating_add(1)
}

fn transition_route_service(
    previous: &GameSnapshot,
    candidate: &mut GameSnapshot,
    mode: TransitMode,
    route_id: &str,
) {
    let was_broken = route_is_broken(previous, mode, route_id);
    let is_broken = route_is_broken(candidate, mode, route_id);
    match (was_broken, is_broken) {
        (false, true) => break_service(previous, candidate, mode, route_id),
        (true, false) => restore_service(previous, candidate, mode, route_id),
        (true, true) => {
            rebase_broken_parking_to_new_live_waypoint(previous, candidate, mode, route_id);
        }
        _ => {}
    }
    if mode == TransitMode::Bus {
        rebase_parked_bus_access_to_live_stop(previous, candidate, route_id);
    }
}

fn route_is_broken(snapshot: &GameSnapshot, mode: TransitMode, route_id: &str) -> bool {
    route_data(snapshot, mode, route_id).is_some_and(|(_, _, legs)| {
        legs.iter()
            .any(|leg| leg.status != RouteLegStatus::Connected)
    })
}

fn route_data<'a>(
    snapshot: &'a GameSnapshot,
    mode: TransitMode,
    route_id: &str,
) -> Option<(bool, &'a [String], &'a [RouteLegPath])> {
    if mode == TransitMode::Bus {
        let route = snapshot
            .transit
            .routes
            .iter()
            .find(|route| route.id == route_id)?;
        return Some((route.active, &route.stop_ids, &route.legs));
    }
    let line = snapshot
        .transit
        .metro_lines
        .iter()
        .find(|line| line.id == route_id)?;
    Some((line.active, &line.station_ids, &line.legs))
}

fn break_service(
    previous: &GameSnapshot,
    candidate: &mut GameSnapshot,
    mode: TransitMode,
    route_id: &str,
) {
    let Some((_, waypoint_ids, legs)) = route_data(candidate, mode, route_id) else {
        return;
    };
    let waypoint_ids = waypoint_ids.to_vec();
    let legs = legs.to_vec();
    let previous_legs = route_data(previous, mode, route_id).map(|(_, _, legs)| legs.to_vec());
    let vehicle_indexes: Vec<usize> = candidate
        .transit
        .vehicles
        .iter()
        .enumerate()
        .filter_map(|(index, vehicle)| (vehicle.line_id == route_id).then_some(index))
        .collect();
    let mut parked_position_by_trip_id = HashMap::new();

    for vehicle_index in vehicle_indexes {
        let candidate_vehicle = &candidate.transit.vehicles[vehicle_index];
        let preferred_direction = previous_legs
            .as_ref()
            .filter(|legs| !legs.is_empty())
            .and_then(|legs| legs.get(candidate_vehicle.itinerary_index % legs.len()))
            .map(|leg| leg.direction);
        let Some(vehicle_world) = previous
            .transit
            .vehicles
            .iter()
            .find(|vehicle| vehicle.id == candidate_vehicle.id)
            .and_then(|vehicle| vehicle_world_position(previous, mode, route_id, vehicle))
            .or_else(|| candidate_vehicle.parked_position.clone())
        else {
            // The operational-route invariant should guarantee a world
            // position, but a panic here crashes both WASM and Tauri hosts
            // irrecoverably. Skip parking this vehicle — its passengers are
            // still invalidated by `invalidate_trips_for_line` below.
            // Reset the cursor defensively so a corrupted step index cannot
            // survive a skip→restore cycle and trigger a deferred panic.
            if cfg!(debug_assertions) {
                eprintln!(
                    "warning: vehicle {} on route {} has no world position; skipping park",
                    candidate_vehicle.id, route_id
                );
            }
            let vehicle = &mut candidate.transit.vehicles[vehicle_index];
            reset_vehicle_to_leg_start(vehicle);
            continue;
        };
        let target = parking_target(
            candidate,
            mode,
            &legs,
            &waypoint_ids,
            &vehicle_world,
            preferred_direction,
        );
        let (itinerary_index, parked_world) = target
            .map_or((None, vehicle_world), |(index, _, world)| {
                (Some(index), world)
            });
        let vehicle = &mut candidate.transit.vehicles[vehicle_index];
        for passenger_id in &vehicle.passenger_ids {
            parked_position_by_trip_id.insert(passenger_id.clone(), parked_world.clone());
        }
        if let Some(index) = itinerary_index {
            vehicle.itinerary_index = index;
        }
        reset_vehicle_to_leg_start(vehicle);
        vehicle.parked_position = Some(parked_world);
        vehicle.passenger_ids.clear();
    }

    invalidate_trips_for_line(
        &mut candidate.active_trips,
        &mut candidate.transit.vehicles,
        route_id,
        &parked_position_by_trip_id,
    );
}

fn restore_service(
    previous: &GameSnapshot,
    candidate: &mut GameSnapshot,
    mode: TransitMode,
    route_id: &str,
) {
    let Some((active, waypoint_ids, _)) = route_data(candidate, mode, route_id) else {
        return;
    };
    let waypoint_ids = waypoint_ids.to_vec();
    rebase_parked_vehicles(previous, candidate, mode, route_id, active, &waypoint_ids);
}

fn rebase_broken_parking_to_new_live_waypoint(
    previous: &GameSnapshot,
    candidate: &mut GameSnapshot,
    mode: TransitMode,
    route_id: &str,
) {
    let Some((_, waypoint_ids, _)) = route_data(candidate, mode, route_id) else {
        return;
    };
    let waypoint_ids = waypoint_ids.to_vec();
    let gained_live_waypoint = waypoint_ids.iter().any(|id| {
        present_node_world(previous, mode, id).is_none()
            && present_node_world(candidate, mode, id).is_some()
    });
    if !gained_live_waypoint {
        return;
    }
    rebase_parked_vehicles(previous, candidate, mode, route_id, false, &waypoint_ids);
}

fn rebase_parked_bus_access_to_live_stop(
    previous: &GameSnapshot,
    candidate: &mut GameSnapshot,
    route_id: &str,
) {
    let Some((_, waypoint_ids, legs)) = route_data(candidate, TransitMode::Bus, route_id) else {
        return;
    };
    // Rebase parked buses regardless of the route's active flag: a paused
    // route's vehicles are still parked at a stop whose road access can change
    // via a later road mutation. The active flag controls whether they resume
    // service, not whether their parked position tracks the current access.
    let waypoint_ids = waypoint_ids.to_vec();
    let legs = legs.to_vec();
    let changed_accesses: Vec<TripPosition> = waypoint_ids
        .iter()
        .filter_map(|waypoint_id| {
            let previous_access = present_node_world(previous, TransitMode::Bus, waypoint_id)?;
            let candidate_access = present_node_world(candidate, TransitMode::Bus, waypoint_id);
            (Some(previous_access.clone()) != candidate_access).then_some(previous_access)
        })
        .collect();
    if changed_accesses.is_empty() {
        return;
    }

    let vehicle_indexes: Vec<usize> = candidate
        .transit
        .vehicles
        .iter()
        .enumerate()
        .filter_map(|(index, vehicle)| {
            (vehicle.mode == TransitMode::Bus && vehicle.line_id == route_id).then_some(index)
        })
        .collect();

    for vehicle_index in vehicle_indexes {
        let vehicle = &candidate.transit.vehicles[vehicle_index];
        let parked_position = match vehicle.parked_position.clone() {
            Some(pos) => pos,
            None => continue,
        };
        if !changed_accesses
            .iter()
            .any(|access| access == &parked_position)
        {
            continue;
        }
        let preferred_direction = (!legs.is_empty())
            .then(|| legs.get(vehicle.itinerary_index % legs.len()))
            .flatten()
            .map(|leg| leg.direction);
        let Some((itinerary_index, _, parked_world)) = parking_target(
            candidate,
            TransitMode::Bus,
            &legs,
            &waypoint_ids,
            &parked_position,
            preferred_direction,
        ) else {
            continue;
        };

        let vehicle = &mut candidate.transit.vehicles[vehicle_index];
        vehicle.itinerary_index = itinerary_index;
        reset_vehicle_to_leg_start(vehicle);
        vehicle.parked_position = Some(parked_world);
    }
}

fn rebase_parked_vehicles(
    previous: &GameSnapshot,
    candidate: &mut GameSnapshot,
    mode: TransitMode,
    route_id: &str,
    resume: bool,
    waypoint_ids: &[String],
) {
    let Some((_, _, legs)) = route_data(candidate, mode, route_id) else {
        return;
    };
    let legs = legs.to_vec();
    let vehicle_indexes: Vec<usize> = candidate
        .transit
        .vehicles
        .iter()
        .enumerate()
        .filter_map(|(index, vehicle)| (vehicle.line_id == route_id).then_some(index))
        .collect();
    for vehicle_index in vehicle_indexes {
        let candidate_vehicle = &candidate.transit.vehicles[vehicle_index];
        let preferred_direction = (!legs.is_empty())
            .then(|| legs.get(candidate_vehicle.itinerary_index % legs.len()))
            .flatten()
            .map(|leg| leg.direction);
        let vehicle_world = candidate_vehicle
            .parked_position
            .clone()
            .or_else(|| vehicle_world_position(previous, mode, route_id, candidate_vehicle));
        let Some(vehicle_world) = vehicle_world else {
            continue;
        };
        let Some((itinerary_index, _, parked_world)) = parking_target(
            candidate,
            mode,
            &legs,
            waypoint_ids,
            &vehicle_world,
            preferred_direction,
        ) else {
            continue;
        };
        let vehicle = &mut candidate.transit.vehicles[vehicle_index];
        vehicle.itinerary_index = itinerary_index;
        reset_vehicle_to_leg_start(vehicle);
        vehicle.parked_position = if resume { None } else { Some(parked_world) };
    }
}

fn vehicle_world_position(
    snapshot: &GameSnapshot,
    mode: TransitMode,
    route_id: &str,
    vehicle: &Vehicle,
) -> Option<TripPosition> {
    if let Some(parked_position) = &vehicle.parked_position {
        return Some(parked_position.clone());
    }
    let (_, _, legs) = route_data(snapshot, mode, route_id)?;
    if legs.is_empty() {
        return None;
    }
    let leg = legs.get(vehicle.itinerary_index % legs.len())?;
    let path = leg.current_path.as_ref().or(leg.last_valid_path.as_ref())?;
    if let Some((world, _)) = vehicle_world_sample(path, vehicle) {
        return Some(world);
    }
    // Zero-step terminal reversals (same-heading bus / metro) have an empty
    // path; fall back to the terminal waypoint so break_service can still park.
    if path.step_count() == 0 {
        return present_node_world(snapshot, mode, &leg.from_waypoint_id);
    }
    None
}

fn parking_target(
    snapshot: &GameSnapshot,
    mode: TransitMode,
    legs: &[RouteLegPath],
    waypoint_ids: &[String],
    vehicle_world: &TripPosition,
    preferred_direction: Option<ServiceDirection>,
) -> Option<(usize, String, TripPosition)> {
    let visits = service_visits(waypoint_ids, legs);
    nearest_service_visit(
        snapshot,
        mode,
        &visits,
        vehicle_world,
        preferred_direction,
        |_| true,
    )
}

fn nearest_service_visit(
    snapshot: &GameSnapshot,
    mode: TransitMode,
    visits: &[ServiceVisit],
    vehicle_world: &TripPosition,
    preferred_direction: Option<ServiceDirection>,
    filter: impl Fn(&ServiceVisit) -> bool,
) -> Option<(usize, String, TripPosition)> {
    visits
        .iter()
        .filter(|visit| filter(visit))
        .filter_map(|visit| {
            present_node_world(snapshot, mode, &visit.waypoint_id).map(|world| (visit, world))
        })
        .min_by(|(left, left_world), (right, right_world)| {
            squared_distance(left_world, vehicle_world)
                .total_cmp(&squared_distance(right_world, vehicle_world))
                .then_with(|| {
                    let left_matches = preferred_direction == Some(left.direction);
                    let right_matches = preferred_direction == Some(right.direction);
                    (!left_matches).cmp(&!right_matches)
                })
                .then_with(|| {
                    left.departing_itinerary_index
                        .cmp(&right.departing_itinerary_index)
                })
                .then_with(|| left.waypoint_id.cmp(&right.waypoint_id))
        })
        .map(|(visit, world)| {
            (
                visit.departing_itinerary_index,
                visit.waypoint_id.clone(),
                world,
            )
        })
}

fn present_node_world(
    snapshot: &GameSnapshot,
    mode: TransitMode,
    node_id: &str,
) -> Option<TripPosition> {
    if mode == TransitMode::Bus {
        return snapshot
            .transit
            .stops
            .iter()
            .find(|stop| stop.id == node_id && is_present_node(stop.status))
            .and_then(|stop| {
                resolve_stop_access(snapshot, &stop.id).map(|access| access.road_point.into())
            });
    }
    snapshot
        .transit
        .stations
        .iter()
        .find(|station| station.id == node_id && is_present_node(station.status))
        .map(|station| station.position.into())
}

fn squared_distance(left: &TripPosition, right: &TripPosition) -> f64 {
    let dx = left.x - right.x;
    let dy = left.y - right.y;
    dx * dx + dy * dy
}

trait PlatformNode {
    fn id(&self) -> &str;
    fn platforms(&self) -> &[Platform];
}

impl PlatformNode for crate::model::Stop {
    fn id(&self) -> &str {
        &self.id
    }

    fn platforms(&self) -> &[Platform] {
        &self.platforms
    }
}

impl PlatformNode for crate::model::Station {
    fn id(&self) -> &str {
        &self.id
    }

    fn platforms(&self) -> &[Platform] {
        &self.platforms
    }
}

fn platform_assignments<T: PlatformNode>(nodes: &[T], line_id: &str) -> Vec<(String, String)> {
    nodes
        .iter()
        .flat_map(|node| {
            node.platforms()
                .iter()
                .filter(|platform| platform.route_ids.iter().any(|id| id == line_id))
                .map(|platform| (node.id().to_string(), platform.id.clone()))
        })
        .collect()
}

/// Platform assignments for `route_id` across bus stops and metro stations.
pub(crate) fn platform_assignments_for_route(
    snapshot: &GameSnapshot,
    route_id: &str,
) -> Vec<(String, String)> {
    let mut assignments = platform_assignments(&snapshot.transit.stops, route_id);
    assignments.extend(platform_assignments(&snapshot.transit.stations, route_id));
    assignments
}

/// Whether the vehicles still serve and drive the same way, however long it
/// takes them.
pub(crate) fn route_legs_structurally_equal(
    previous: &[RouteLegPath],
    candidate: &[RouteLegPath],
) -> bool {
    let same_way = |previous: &Option<TransitPath>, candidate: &Option<TransitPath>| match (
        previous, candidate,
    ) {
        (Some(previous), Some(candidate)) => previous.takes_same_way(candidate),
        (None, None) => true,
        _ => false,
    };
    previous.len() == candidate.len()
        && previous.iter().zip(candidate).all(|(previous, candidate)| {
            previous.from_waypoint_id == candidate.from_waypoint_id
                && previous.to_waypoint_id == candidate.to_waypoint_id
                && previous.direction == candidate.direction
                && previous.kind == candidate.kind
                && previous.status == candidate.status
                && same_way(&previous.current_path, &candidate.current_path)
                && same_way(&previous.last_valid_path, &candidate.last_valid_path)
        })
}

#[allow(clippy::too_many_arguments)]
fn route_structure_changed<T: PartialEq>(
    previous_waypoint_ids: &[String],
    candidate_waypoint_ids: &[String],
    previous_pattern: T,
    candidate_pattern: T,
    previous_legs: &[RouteLegPath],
    candidate_legs: &[RouteLegPath],
    previous_platforms: Vec<(String, String)>,
    candidate_platforms: Vec<(String, String)>,
) -> bool {
    previous_waypoint_ids != candidate_waypoint_ids
        || previous_pattern != candidate_pattern
        || !route_legs_structurally_equal(previous_legs, candidate_legs)
        || previous_platforms != candidate_platforms
}

/// Merge freshly resolved legs with any stored history from the previous route.
/// Connected legs refresh `last_valid_path` from the live path; broken legs keep
/// the prior `last_valid_path` so route edits and previews classify impacts the
/// same way network-driven recomputation does. A service leg whose historical
/// path crosses a tile that is no longer road is diagnosed as `RoadCut`.
pub(crate) fn merge_resolved_legs(
    map: &GameMap,
    previous: Option<&[RouteLegPath]>,
    resolved: Vec<RouteLegPath>,
) -> Vec<RouteLegPath> {
    resolved
        .into_iter()
        .map(|leg| {
            let old = previous
                .and_then(|old_legs| old_legs.iter().find(|old_leg| old_leg.key() == leg.key()));
            merge_resolved_leg(map, old, leg)
        })
        .collect()
}

fn merge_resolved_leg(
    map: &GameMap,
    old: Option<&RouteLegPath>,
    mut resolved: RouteLegPath,
) -> RouteLegPath {
    match resolved.status {
        RouteLegStatus::Connected => {
            resolved.last_valid_path = resolved.current_path.clone();
        }
        RouteLegStatus::NetworkDisconnected | RouteLegStatus::MissingNode => {
            resolved.current_path = None;
            resolved.last_valid_path = old.and_then(|leg| leg.last_valid_path.clone());
            let pre_cut_failure_reason = old.and_then(|leg| {
                (leg.status == RouteLegStatus::NetworkDisconnected)
                    .then_some(leg.failure_reason)
                    .flatten()
                    .filter(|reason| {
                        matches!(
                            reason,
                            LegFailureReason::OneWayNoReturn
                                | LegFailureReason::NoLegalEntryHeading
                                | LegFailureReason::NoLegalExitHeading
                                | LegFailureReason::NoLegalTurnaround
                        )
                    })
            });
            if resolved.kind == RouteLegKind::Service
                && resolved.status == RouteLegStatus::NetworkDisconnected
                && matches!(
                    resolved.failure_reason,
                    Some(LegFailureReason::NetworkDisconnected | LegFailureReason::OneWayNoReturn)
                )
                && resolved
                    .last_valid_path
                    .as_ref()
                    .is_some_and(|path| path_crosses_missing_road(map, path))
            {
                // A cut can also make the relaxed one-way probe fail. Keep the
                // earlier diagnosis stable, except that `OneWayNoReturn` is
                // retired once one-way traffic no longer restricts the historical headings.
                let one_way_restriction = resolved
                    .last_valid_path
                    .as_ref()
                    .is_some_and(|path| path_has_one_way_restriction(map, path));
                resolved.failure_reason = Some(
                    pre_cut_failure_reason
                        .filter(|reason| {
                            *reason != LegFailureReason::OneWayNoReturn || one_way_restriction
                        })
                        .unwrap_or(LegFailureReason::RoadCut),
                );
            }
        }
    }
    resolved
}

fn path_crosses_missing_road(map: &GameMap, path: &TransitPath) -> bool {
    path.road_steps()
        .iter()
        .any(|step| !is_road(map, step.position))
}

fn path_has_one_way_restriction(map: &GameMap, path: &TransitPath) -> bool {
    path.road_steps().iter().any(|step| {
        map.tile(step.position).is_some_and(|tile| {
            tile.kind == "road"
                && tile.one_way.is_some_and(|direction| {
                    direction != step.entering_heading || direction != step.leaving_heading
                })
        })
    })
}

fn project_line_vehicles(
    candidate: &mut GameSnapshot,
    line_id: &str,
    previous_legs: &[RouteLegPath],
    candidate_legs: &[RouteLegPath],
) {
    if previous_legs.is_empty() || candidate_legs.is_empty() {
        return;
    }

    for vehicle in &mut candidate.transit.vehicles {
        if vehicle.line_id != line_id {
            continue;
        }
        let previous_index = vehicle.itinerary_index % previous_legs.len();
        let candidate_index = vehicle.itinerary_index % candidate_legs.len();
        let previous_leg = &previous_legs[previous_index];
        let candidate_leg = &candidate_legs[candidate_index];
        if previous_leg.key() != candidate_leg.key() {
            continue;
        }
        let (Some(previous_path), Some(candidate_path)) = (
            previous_leg.current_path.as_ref(),
            candidate_leg.current_path.as_ref(),
        ) else {
            continue;
        };
        if previous_path == candidate_path {
            continue;
        }
        // A vehicle at the very start of its leg stays there when the path
        // changes: the nearest point on the new path can sit at the leg's end
        // (a loop that passes its first stop again), and the stand the vehicle
        // is part-way through belongs to the stop it is standing at.
        if vehicle.path_step_index == 0 && vehicle.step_progress == 0.0 {
            continue;
        }
        if candidate_path.step_count() == 0 {
            // An emptied leg has no projection to sample; restart at the leg start.
            reset_vehicle_to_leg_start(vehicle);
            continue;
        }
        let Some((world, heading)) = vehicle_world_sample(previous_path, vehicle) else {
            continue;
        };
        let projection = project_position_onto_path(candidate_path, world, heading);
        if projection.path_step_index == 0 && projection.step_progress == 0.0 {
            // The edit put a moving vehicle back at the start of its leg: the
            // leg's stand starts over (D1), like every other rebase to a leg
            // start. A vehicle already standing at the start was kept above.
            reset_vehicle_to_leg_start(vehicle);
            continue;
        }
        vehicle.path_step_index = projection.path_step_index;
        vehicle.step_progress = projection.step_progress;
    }
}

fn vehicle_world_sample(path: &TransitPath, vehicle: &Vehicle) -> Option<(TripPosition, Heading)> {
    let step = path.step(vehicle.path_step_index)?;
    let progress = vehicle.step_progress.clamp(0.0, 1.0);
    let (world, tangent) = point_and_tangent_at(step_geometry(&step), progress);
    let heading = heading_from_tangent(&tangent).unwrap_or_else(|| step_heading(&step, progress));
    Some((world, heading))
}

fn step_geometry<'a>(step: &'a TransitPathStepRef<'a>) -> &'a PathGeometry {
    match step {
        TransitPathStepRef::Road(step) => &step.geometry,
        TransitPathStepRef::Track(step) => &step.geometry,
    }
}

fn step_heading(step: &TransitPathStepRef<'_>, progress: f64) -> Heading {
    match step {
        TransitPathStepRef::Road(step) if progress < 0.5 => step.entering_heading,
        TransitPathStepRef::Road(step) => step.leaving_heading,
        TransitPathStepRef::Track(step) => step.heading,
    }
}

fn heading_from_tangent(tangent: &TripPosition) -> Option<Heading> {
    if tangent.x.abs() <= f64::EPSILON && tangent.y.abs() <= f64::EPSILON {
        return None;
    }
    if tangent.x.abs() >= tangent.y.abs() {
        Some(if tangent.x >= 0.0 {
            Heading::East
        } else {
            Heading::West
        })
    } else {
        Some(if tangent.y >= 0.0 {
            Heading::South
        } else {
            Heading::North
        })
    }
}

pub fn project_position_onto_path(
    path: &TransitPath,
    world: TripPosition,
    preferred_heading: Heading,
) -> PathProjection {
    let compatible: Vec<_> = path
        .step_refs()
        .into_iter()
        .enumerate()
        .filter(|(_, step)| step.accepts_heading(preferred_heading))
        .collect();
    let candidates = if compatible.is_empty() {
        path.step_refs().into_iter().enumerate().collect()
    } else {
        compatible
    };
    candidates
        .into_iter()
        .map(|(index, step)| project_onto_step(index, &step, &world))
        .min_by(compare_projection)
        .unwrap_or(PathProjection {
            path_step_index: 0,
            step_progress: 0.0,
            distance_squared: f64::MAX,
        })
}

fn project_onto_step(
    path_step_index: usize,
    step: &TransitPathStepRef<'_>,
    world: &TripPosition,
) -> PathProjection {
    match step_geometry(step) {
        PathGeometry::Line { from, to } => {
            let delta_x = to.x - from.x;
            let delta_y = to.y - from.y;
            let length_squared = delta_x * delta_x + delta_y * delta_y;
            let step_progress = if length_squared <= f64::EPSILON {
                0.0
            } else {
                (((world.x - from.x) * delta_x + (world.y - from.y) * delta_y) / length_squared)
                    .clamp(0.0, 1.0)
            };
            projection_at(path_step_index, step_geometry(step), step_progress, world)
        }
        PathGeometry::QuadraticBezier { .. } => {
            project_onto_quadratic(path_step_index, step_geometry(step), world)
        }
    }
}

fn project_onto_quadratic(
    path_step_index: usize,
    geometry: &PathGeometry,
    world: &TripPosition,
) -> PathProjection {
    const SAMPLE_COUNT: usize = 64;
    const REFINEMENT_ITERATIONS: usize = 8;
    let denominator = (SAMPLE_COUNT - 1) as f64;
    let best_sample = (0..SAMPLE_COUNT)
        .map(|sample_index| {
            projection_at(
                path_step_index,
                geometry,
                sample_index as f64 / denominator,
                world,
            )
        })
        .min_by(compare_projection)
        // `(0..SAMPLE_COUNT)` is never empty (SAMPLE_COUNT = 64), so this
        // always resolves to a sample. Fall back to the t=0 projection so a
        // future regression (e.g. SAMPLE_COUNT = 0) degrades instead of
        // panicking under the Tauri Mutex.
        .unwrap_or_else(|| projection_at(path_step_index, geometry, 0.0, world));
    let sample_index = (best_sample.step_progress * denominator).round() as usize;
    let mut lower = sample_index.saturating_sub(1) as f64 / denominator;
    let mut upper = (sample_index + 1).min(SAMPLE_COUNT - 1) as f64 / denominator;

    for _ in 0..REFINEMENT_ITERATIONS {
        let first = lower + (upper - lower) / 3.0;
        let second = upper - (upper - lower) / 3.0;
        let first_projection = projection_at(path_step_index, geometry, first, world);
        let second_projection = projection_at(path_step_index, geometry, second, world);
        if compare_projection(&first_projection, &second_projection) != Ordering::Greater {
            upper = second;
        } else {
            lower = first;
        }
    }

    let refined = projection_at(path_step_index, geometry, (lower + upper) / 2.0, world);
    [best_sample, refined]
        .into_iter()
        .min_by(compare_projection)
        // The slice always has two elements. Fall back to `best_sample` so a
        // future regression never panics under the Tauri Mutex.
        .unwrap_or(best_sample)
}

fn projection_at(
    path_step_index: usize,
    geometry: &PathGeometry,
    step_progress: f64,
    world: &TripPosition,
) -> PathProjection {
    let (point, _) = point_and_tangent_at(geometry, step_progress);
    let delta_x = point.x - world.x;
    let delta_y = point.y - world.y;
    PathProjection {
        path_step_index,
        step_progress,
        distance_squared: delta_x * delta_x + delta_y * delta_y,
    }
}

fn point_and_tangent_at(
    geometry: &PathGeometry,
    step_progress: f64,
) -> (TripPosition, TripPosition) {
    match geometry {
        PathGeometry::Line { from, to } => (
            TripPosition {
                x: from.x + (to.x - from.x) * step_progress,
                y: from.y + (to.y - from.y) * step_progress,
            },
            TripPosition {
                x: to.x - from.x,
                y: to.y - from.y,
            },
        ),
        PathGeometry::QuadraticBezier { from, control, to } => {
            let inverse = 1.0 - step_progress;
            (
                TripPosition {
                    x: inverse * inverse * from.x
                        + 2.0 * inverse * step_progress * control.x
                        + step_progress * step_progress * to.x,
                    y: inverse * inverse * from.y
                        + 2.0 * inverse * step_progress * control.y
                        + step_progress * step_progress * to.y,
                },
                TripPosition {
                    x: 2.0 * (inverse * (control.x - from.x) + step_progress * (to.x - control.x)),
                    y: 2.0 * (inverse * (control.y - from.y) + step_progress * (to.y - control.y)),
                },
            )
        }
    }
}

fn compare_projection(left: &PathProjection, right: &PathProjection) -> Ordering {
    left.distance_squared
        .total_cmp(&right.distance_squared)
        .then_with(|| left.path_step_index.cmp(&right.path_step_index))
        .then_with(|| left.step_progress.total_cmp(&right.step_progress))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::GameEngine;
    use crate::intent::{GameIntent, RoadPreset};
    use crate::model::{
        BusStopKind, MovementKind, PathGeometry, Point, RoadPathStep, Route, RouteLegKind,
        RouteLegPath, RouteLegStatus, ServiceDirection, ServicePattern, Stop, StopRoadAccess,
        TransitMode, TransitNodeStatus, TripPosition, Vehicle,
    };
    use crate::state::create_initial_snapshot;

    fn snapshot_with_bus_route() -> GameSnapshot {
        let mut engine = GameEngine::new();
        let laid = engine.dispatch(GameIntent::LayRoadLine {
            points: (2..=12).map(|x| Point { x, y: 5 }).collect(),
            preset: RoadPreset::TwoWay,
        });
        assert!(laid.applied, "fixture road should apply: {laid:?}");
        for point in [Point { x: 2, y: 4 }, Point { x: 10, y: 4 }] {
            let added = engine.dispatch(GameIntent::AddBusStop { point });
            assert!(added.applied, "fixture stop should apply: {added:?}");
        }
        let created = engine.dispatch(GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Loop,
            waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
        });
        assert!(created.applied, "fixture route should apply: {created:?}");
        engine.snapshot()
    }

    #[test]
    fn route_state_oracle_is_read_only_and_idempotent() {
        let snapshot = snapshot_with_bus_route();
        let topology = crate::road_topology::RoadTopology::compile(&snapshot.map).unwrap();
        let before = snapshot.clone();

        let first = derive_route_states(
            &snapshot,
            RoutingContext {
                road_topology: &topology,
            },
        );
        let second = derive_route_states(
            &snapshot,
            RoutingContext {
                road_topology: &topology,
            },
        );

        // The fixture has exactly one bus route with derived legs.
        assert_eq!(first.len(), 1);
        assert!(!first[0].legs.is_empty());
        assert_eq!(first, second);
        assert_eq!(snapshot, before);
    }

    /// Control: Line geometry step_progress uses only add/mul/div (no
    /// transcendentals), so it must be bit-identical across all hosts.
    #[test]
    fn line_step_progress_is_rational() {
        let path = TransitPath::Road {
            steps: vec![RoadPathStep {
                position: Point { x: 0, y: 0 },
                entering_heading: Heading::East,
                leaving_heading: Heading::East,
                movement: MovementKind::Straight,
                geometry: PathGeometry::Line {
                    from: TripPosition { x: 0.0, y: 0.0 },
                    to: TripPosition { x: 4.0, y: 0.0 },
                },
                travel_seconds: 1.0,
                junction_wait: None,
            }],
            total_travel_seconds: 1.0,
        };

        let world = TripPosition { x: 1.0, y: 0.0 };
        let projection = project_position_onto_path(&path, world, Heading::East);

        // 1.0 / 4.0 = 0.25 — exact in f64.
        assert_eq!(projection.step_progress, 0.25);
        assert_eq!(projection.step_progress.to_bits(), 0x3FD0_0000_0000_0000);
    }

    #[test]
    fn rebase_parked_bus_access_returns_early_for_unknown_route() {
        let snapshot = create_initial_snapshot();
        let mut candidate = snapshot.clone();
        rebase_parked_bus_access_to_live_stop(&snapshot, &mut candidate, "nonexistent-route");
    }

    #[test]
    fn rebase_parked_bus_access_skips_vehicle_without_parked_position() {
        let base = create_initial_snapshot();
        let laid = crate::road::apply_road_mutation(
            &base,
            &crate::road::RoadMutation::LayRoadLine {
                points: (2..=10).map(|x| Point { x, y: 5 }).collect(),
                preset: crate::intent::RoadPreset::TwoWay,
            },
        )
        .expect("fixture road should apply")
        .snapshot;
        let mut previous = laid;
        let stop_a = Stop {
            id: "stop-001".to_string(),
            kind: BusStopKind::BusStop,
            status: TransitNodeStatus::Present,
            position: Point { x: 4, y: 4 },
            platforms: Vec::new(),
            road_access: Some(StopRoadAccess {
                road_point: Point { x: 4, y: 5 },
                preferred_heading: None,
            }),
        };
        let stop_b = Stop {
            id: "stop-002".to_string(),
            kind: BusStopKind::BusStop,
            status: TransitNodeStatus::Present,
            position: Point { x: 8, y: 4 },
            platforms: Vec::new(),
            road_access: Some(StopRoadAccess {
                road_point: Point { x: 8, y: 5 },
                preferred_heading: None,
            }),
        };
        previous.transit.stops = vec![stop_a, stop_b];

        let leg = RouteLegPath {
            from_waypoint_id: "stop-001".to_string(),
            to_waypoint_id: "stop-002".to_string(),
            direction: ServiceDirection::Loop,
            kind: RouteLegKind::Service,
            status: RouteLegStatus::Connected,
            current_path: Some(TransitPath::Road {
                steps: vec![RoadPathStep {
                    position: Point { x: 4, y: 5 },
                    entering_heading: Heading::East,
                    leaving_heading: Heading::East,
                    movement: MovementKind::Straight,
                    geometry: PathGeometry::Line {
                        from: TripPosition { x: 4.0, y: 5.0 },
                        to: TripPosition { x: 8.0, y: 5.0 },
                    },
                    travel_seconds: 4.0,
                    junction_wait: None,
                }],
                total_travel_seconds: 4.0,
            }),
            last_valid_path: None,
            estimated_seconds: Some(4.0),
            failure_reason: None,
        };
        let route = Route {
            id: "route-001".to_string(),
            name: "R1".to_string(),
            color: "#f00".to_string(),
            stop_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
            vehicle_ids: vec!["vehicle-001".to_string()],
            active: true,
            pattern: ServicePattern::Loop,
            revision: 0,
            legs: vec![leg],
            path_broken: false,
            target_headway_seconds: None,
            service_metrics: None,
        };
        previous.transit.routes = vec![route];
        previous.transit.vehicles = vec![Vehicle {
            id: "vehicle-001".to_string(),
            mode: TransitMode::Bus,
            line_id: "route-001".to_string(),
            capacity: 18,
            passenger_ids: Vec::new(),
            itinerary_index: 0,
            path_step_index: 0,
            step_progress: 0.0,
            stood_seconds: 0.0,
            parked_position: None,
        }];

        let mut candidate = previous.clone();
        let tile = candidate
            .map
            .tile_mut(Point { x: 4, y: 5 })
            .expect("road tile exists");
        tile.kind = "ground".to_string();
        tile.road_connections.clear();
        tile.one_way = None;

        rebase_parked_bus_access_to_live_stop(&previous, &mut candidate, "route-001");

        assert_eq!(candidate.transit.vehicles[0].parked_position, None);
    }
}
