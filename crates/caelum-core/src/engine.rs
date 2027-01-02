use crate::areas;
use crate::build_undo::{self, BuildClass, BuildUndo};
use crate::buildings;
use crate::clock;
use crate::cost_policy::CostedMutation;
use crate::intent::{DispatchContext, GameIntent, GameplayUpdateResult};
use crate::model::{GameMap, GameSnapshot, Point};
use crate::persistence::{normalize_snapshot_for_save, prepare_snapshot, SnapshotLoadError};
use crate::population::TripDemand;
use crate::presentation::{self, PresentationUpdate};
use crate::preview::{
    self, RoadMutationPreviewRequest, RoadMutationPreviewResponse, RoutePreviewRequest,
    RoutePreviewResponse,
};
use crate::rejection::{GameplayRejection, GameplayResult, RejectionCode, RejectionContext};
use crate::road::{self, RoadMutation, RoadMutationResult};
use crate::road_topology::RoadTopology;
use crate::route_editor;
use crate::route_lifecycle;
use crate::sandbox::{
    canonical_default_request, create_sandbox_candidate, sandbox_candidate_for_reset,
    SandboxCandidate, SandboxCreationError, SandboxCreationRequest, SandboxResetError,
};
use crate::stop_access;
use crate::traffic;
use crate::transit;
use crate::trips::{self, TickAdvance};
use bevy_ecs::prelude::{Schedule, World};

fn point_changed(before: &GameSnapshot, after: &GameSnapshot, point: &Point) -> bool {
    // Whole-map linear scans: tiles, buildings, stops, and stations are each
    // searched by coordinate in both snapshots for every queried point. This is
    // O(points * (tiles + buildings + stops + stations)) — acceptable today
    // because callers pass only the small set of tiles a single mutation
    // touched, but it would not scale to a full-map diff. If a future caller
    // grows the point set, introduce a coordinate index instead of scanning.
    let before_tile = before
        .map
        .tiles
        .iter()
        .find(|tile| tile.x == point.x && tile.y == point.y);
    let after_tile = after
        .map
        .tiles
        .iter()
        .find(|tile| tile.x == point.x && tile.y == point.y);
    if before_tile != after_tile {
        return true;
    }

    let before_building = before
        .buildings
        .iter()
        .find(|building| building.occupied_tiles.contains(point));
    let after_building = after
        .buildings
        .iter()
        .find(|building| building.occupied_tiles.contains(point));
    if before_building != after_building {
        return true;
    }

    let before_stop = before
        .transit
        .stops
        .iter()
        .find(|stop| stop.position == *point);
    let after_stop = after
        .transit
        .stops
        .iter()
        .find(|stop| stop.position == *point);
    if before_stop != after_stop {
        return true;
    }

    let before_station = before
        .transit
        .stations
        .iter()
        .find(|station| station.position == *point);
    let after_station = after
        .transit
        .stations
        .iter()
        .find(|station| station.position == *point);
    before_station != after_station
}

fn tile_layer_changed(before: &GameSnapshot, after: &GameSnapshot, point: &Point) -> bool {
    let before = before
        .map
        .tiles
        .iter()
        .find(|tile| tile.x == point.x && tile.y == point.y);
    let after = after
        .map
        .tiles
        .iter()
        .find(|tile| tile.x == point.x && tile.y == point.y);
    match (before, after) {
        (Some(before), Some(after)) => {
            before.kind != after.kind
                || before.area != after.area
                || before.has_track != after.has_track
                || before.one_way != after.one_way
                || before.road_connections != after.road_connections
                || before.road_structure_id != after.road_structure_id
                || before.avenue_side != after.avenue_side
                || before.bus_lane != after.bus_lane
        }
        _ => before != after,
    }
}

pub(crate) fn dispatch_context(
    before: &GameSnapshot,
    after: &GameSnapshot,
    requested_tiles: &[Point],
    cost: i32,
) -> DispatchContext {
    let mut changed_tiles = Vec::new();
    let mut skipped_tiles = Vec::new();

    for point in requested_tiles {
        if changed_tiles.contains(point) || skipped_tiles.contains(point) {
            continue;
        }
        if point_changed(before, after, point) {
            changed_tiles.push(*point);
        } else {
            skipped_tiles.push(*point);
        }
    }

    // Some intents expand beyond their explicit anchors (for example the
    // generated reverse carriageway of a dual-road stroke). Include every
    // additional map tile changed by the authoritative mutation.
    for tile in &after.map.tiles {
        let point = Point {
            x: tile.x,
            y: tile.y,
        };
        if !changed_tiles.contains(&point) && tile_layer_changed(before, after, &point) {
            changed_tiles.push(point);
        }
    }

    // Multi-tile PlaceBuilding footprints span tiles beyond the explicit
    // request anchor (only the origin is passed as a requested tile). Include
    // occupancy points from both snapshots so the full footprint is
    // represented. `point_changed` (not `tile_layer_changed`) is required
    // because placing a building does not modify the tile layer — the
    // building is a separate layer.
    for building in before.buildings.iter().chain(after.buildings.iter()) {
        for point in &building.occupied_tiles {
            if !changed_tiles.contains(point) && point_changed(before, after, point) {
                changed_tiles.push(*point);
            }
        }
    }

    DispatchContext {
        changed_tiles,
        skipped_tiles,
        cost,
    }
}

pub(crate) fn normalize_road_mutation_result(
    before: &GameSnapshot,
    mut result: RoadMutationResult,
) -> RoadMutationResult {
    let mut requested_tiles = result.changed_tiles.clone();
    requested_tiles.extend(result.skipped_tiles.iter().copied());
    let context = dispatch_context(before, &result.snapshot, &requested_tiles, result.cost);
    result.changed_tiles = context.changed_tiles;
    result.skipped_tiles = context.skipped_tiles;
    result
}

#[derive(Clone, Copy)]
pub struct RoutingContext<'a> {
    pub road_topology: &'a RoadTopology,
}

pub struct NetworkCandidate {
    pub snapshot: GameSnapshot,
}

impl NetworkCandidate {
    pub fn plain(snapshot: GameSnapshot) -> Self {
        Self { snapshot }
    }

    pub fn from_road(result: RoadMutationResult) -> Self {
        Self {
            snapshot: result.snapshot,
        }
    }
}

/// Facade for the simulation core. Both the WASM and Tauri hosts drive this
/// same engine: `tick` advances game time, `dispatch` applies a player intent.
///
/// The ECS population world is the live Worker population authority: the shell
/// snapshot never carries a population mirror (`snapshot.sims` stays empty),
/// and explicit durable snapshots reconstruct sims only on demand via
/// [`GameEngine::snapshot`].
pub struct GameEngine {
    snapshot: GameSnapshot,
    road_topology: RoadTopology,
    world: World,
    population_schedule: Schedule,
    last_build: Option<BuildUndo>,
}

impl Default for GameEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl GameEngine {
    pub fn new() -> Self {
        let SandboxCandidate {
            snapshot,
            road_topology,
        } = create_sandbox_candidate(canonical_default_request())
            .expect("canonical default sandbox request and template must remain valid");
        Self::from_parts(snapshot, road_topology)
    }

    pub fn from_sandbox_request(
        request: SandboxCreationRequest,
    ) -> Result<Self, SandboxCreationError> {
        let SandboxCandidate {
            snapshot,
            road_topology,
        } = create_sandbox_candidate(request)?;
        Ok(Self::from_parts(snapshot, road_topology))
    }

    /// Construct an engine from a schema-v15 snapshot, normalizing
    /// persistence-derived fields and rebuilding topology before validation.
    /// `prepare_snapshot` canonicalizes shell fields (forces `paused`, rebuilds
    /// clock derivations, sorts road connections), rebuilds trip/entity derived
    /// fields, compiles the road topology, and only then validates references
    /// and ownership — so the supplied snapshot is not retained exactly. The
    /// durable sims become the ECS population world's authority and are then
    /// cleared from the live shell.
    pub fn from_snapshot(snapshot: GameSnapshot) -> Result<Self, SnapshotLoadError> {
        let prepared = prepare_snapshot(snapshot).map_err(SnapshotLoadError::from)?;
        Ok(Self::from_parts(prepared.snapshot, prepared.road_topology))
    }

    /// Candidate-first construction: build/validate the full shell candidate,
    /// construct the world/schedule/index/allocator from its durable sims,
    /// clear the shell population mirror, then install.
    fn from_parts(snapshot: GameSnapshot, road_topology: RoadTopology) -> Self {
        let world = crate::population::build_world(&snapshot);
        let population_schedule = crate::population::build_schedule();
        let mut snapshot = snapshot;
        snapshot.sims.clear();
        Self {
            snapshot,
            road_topology,
            world,
            population_schedule,
            last_build: None,
        }
    }

    /// Reconstruct the durable snapshot: sims come back from the ECS world,
    /// then derived service metrics are populated on the output only.
    pub fn snapshot(&self) -> GameSnapshot {
        let mut snapshot = self.snapshot.clone();
        snapshot.sims = crate::population::snapshot_sims(&self.world, snapshot.day);
        snapshot.next_citizen_ordinal = crate::population::next_citizen_ordinal(&self.world);
        crate::service_control::populate_snapshot_metrics(&mut snapshot);
        snapshot
    }

    pub fn snapshot_for_save(&mut self) -> GameSnapshot {
        self.last_build = None;
        let mut snapshot = self.snapshot();
        normalize_snapshot_for_save(&mut snapshot, &self.road_topology);
        snapshot
    }

    fn population_aggregates(&self) -> presentation::PopulationAggregates {
        crate::population::presentation_aggregates(&self.world)
    }

    fn frame_update(&self) -> PresentationUpdate {
        presentation::project_update(&self.snapshot, &self.population_aggregates(), false)
    }

    pub fn presentation(&self) -> PresentationUpdate {
        presentation::project_update(&self.snapshot, &self.population_aggregates(), true)
    }

    /// Release scale-harness seam (`examples/presentation_scale.rs`): advance
    /// the shell clock by the scaled delta, run the due population scheduler,
    /// and drain its trip demands without routing them. The ordinary tick routes drained demands inline;
    /// the harness times scheduler emission and route spawning separately.
    /// Evidence tooling — not part of the gameplay contract.
    pub fn run_due_and_drain_for_scale_harness(&mut self, delta_seconds: f64) -> Vec<TripDemand> {
        self.snapshot.time += clock::scaled_delta(delta_seconds, self.snapshot.speed);
        trips::sync_clock(&mut self.snapshot);
        trips::apply_due_world_events(
            &self.snapshot,
            &mut self.world,
            &mut self.population_schedule,
        );
        crate::population::drain_trip_demands(&mut self.world)
    }

    /// Release scale-harness seam: route previously drained demands through
    /// the shared trip builder with one derived road flow, exactly as the
    /// tick's demand-drain phase does. Returns the batch's final structural
    /// stats. Evidence tooling.
    pub fn spawn_drained_demands_for_scale_harness(
        &mut self,
        demands: Vec<TripDemand>,
    ) -> crate::RouteChoiceBatchStats {
        let mut road_flow = traffic::derive_road_flow(&self.snapshot);
        trips::spawn_pending_trip_demands(
            &mut self.snapshot,
            &self.road_topology,
            &mut road_flow,
            demands,
        )
    }

    pub fn restore_snapshot(
        &mut self,
        snapshot: GameSnapshot,
    ) -> Result<PresentationUpdate, SnapshotLoadError> {
        let candidate = Self::from_snapshot(snapshot)?;
        let restored = candidate.presentation();
        *self = candidate;
        Ok(restored)
    }

    pub fn reset(&mut self) -> Result<PresentationUpdate, SandboxResetError> {
        // The rules don't carry the side; the current map does (CAELUM-70 D1).
        // A chapter rebuilds from its own data and starts with its goals open.
        let candidate = sandbox_candidate_for_reset(
            &self.snapshot.rules,
            self.snapshot.map.driving_side,
            self.snapshot.chapter.as_ref().map(|progress| progress.id),
        )?;
        *self = Self::from_parts(candidate.snapshot, candidate.road_topology);
        Ok(self.presentation())
    }

    pub(crate) fn routing_context(&self) -> RoutingContext<'_> {
        RoutingContext {
            road_topology: &self.road_topology,
        }
    }

    #[doc(hidden)]
    pub fn road_topology_for_test(&self) -> &RoadTopology {
        &self.road_topology
    }

    #[doc(hidden)]
    pub fn set_budget_for_test(&mut self, budget: i32) {
        self.snapshot.budget = budget;
    }

    #[doc(hidden)]
    pub fn set_route_revision_for_test(&mut self, route_id: &str, revision: u32) {
        if let Some(route) = self
            .snapshot
            .transit
            .routes
            .iter_mut()
            .find(|route| route.id == route_id)
        {
            route.revision = revision;
            return;
        }
        if let Some(line) = self
            .snapshot
            .transit
            .metro_lines
            .iter_mut()
            .find(|line| line.id == route_id)
        {
            line.revision = revision;
        }
    }

    pub fn preview_route(&self, request: RoutePreviewRequest) -> RoutePreviewResponse {
        preview::preview_route(&self.snapshot, self.routing_context(), request)
    }

    pub fn preview_road_mutation(
        &self,
        request: RoadMutationPreviewRequest,
    ) -> RoadMutationPreviewResponse {
        preview::preview_road_mutation(&self.snapshot, request)
    }

    /// Advance the simulation by `delta_seconds` of game time (scaled by the current
    /// speed). Tick results are frame-only unless city growth changed the
    /// buildings, which carries the scene. `applied`
    /// is `shell_changed || population_changed` — ECS population work applies even
    /// when the shell compared equal, and is always retained.
    pub fn tick(&mut self, delta_seconds: f64) -> GameplayUpdateResult {
        // Topology invariant: `tick` never recompiles `self.road_topology`
        // because the tick pipeline (trips + city growth) never modifies road
        // fields. Growth only places buildings on empty zoned land
        // (`growth::grow_city`), which touches no `road_connections`,
        // `one_way`, `road_structure_id`, or `road_structures`. If a future tick-time mutation touches any road
        // field, the topology must be recompiled here — the debug_assert below
        // catches that regression by flagging a stale topology.
        let TickAdvance {
            snapshot: next,
            population_changed,
        } = trips::tick_trips(
            &self.snapshot,
            &self.road_topology,
            &mut self.world,
            &mut self.population_schedule,
            delta_seconds,
        );
        // O(N) check (tiles are never reordered, so same index = same position):
        // if a future tick-time mutation touches any road field, this fires.
        debug_assert!(
            next.map.road_structures == self.snapshot.map.road_structures
                && next.map.tiles.len() == self.snapshot.map.tiles.len()
                && next
                    .map
                    .tiles
                    .iter()
                    .zip(self.snapshot.map.tiles.iter())
                    .all(|(new, prev)| new.road_connections == prev.road_connections
                        && new.one_way == prev.one_way
                        && new.road_structure_id == prev.road_structure_id
                        && new.avenue_side == prev.avenue_side
                        && new.bus_lane == prev.bus_lane),
            "tick modified road fields without recompiling topology"
        );
        let shell_changed = next != self.snapshot;
        // City growth adds buildings mid-tick; carry the scene so they appear.
        let scene_changed = next.buildings != self.snapshot.buildings;
        self.snapshot = next;
        let applied = shell_changed || population_changed;
        let update = presentation::project_update(
            &self.snapshot,
            &self.population_aggregates(),
            scene_changed,
        );
        GameplayUpdateResult::frame_only(update, applied)
    }

    /// Apply a single player [`GameIntent`] (build, paint, transit edit, speed/pause,
    /// etc.) to the current snapshot. Returns a `GameplayUpdateResult` holding the
    /// presentation update, an `applied` flag, and a rejection reason when the intent
    /// was invalid.
    pub fn dispatch(&mut self, intent: GameIntent) -> GameplayUpdateResult {
        let build_class = build_undo::classify(&intent);
        let before_map = match build_class {
            BuildClass::Map => Some(self.snapshot.map.clone()),
            _ => None,
        };
        let budget_before = self.snapshot.budget;
        let mut result = self.dispatch_intent(intent);
        if matches!(build_class, BuildClass::Map | BuildClass::Placement(_)) {
            result.rejection = result
                .rejection
                .map(|rejection| rejection.naming_cause(&self.snapshot));
        }
        self.note_build_record(build_class, before_map, budget_before, &result);
        result
    }

    fn note_build_record(
        &mut self,
        build_class: BuildClass,
        before_map: Option<GameMap>,
        budget_before: i32,
        result: &GameplayUpdateResult,
    ) {
        if !result.applied {
            return;
        }
        let inverse = match build_class {
            BuildClass::Map => build_undo::BuildInverse::RestoreMap(
                before_map.expect("map builds clone their inverse before dispatch"),
            ),
            BuildClass::Placement(point) => build_undo::BuildInverse::Demolish(point),
            BuildClass::Demolition => {
                self.last_build = None;
                return;
            }
            BuildClass::Undo | BuildClass::Other => return,
        };
        self.last_build = Some(BuildUndo {
            built_at: self.snapshot.time,
            refund: budget_before - self.snapshot.budget,
            inverse,
        });
    }

    fn dispatch_intent(&mut self, intent: GameIntent) -> GameplayUpdateResult {
        match intent {
            GameIntent::SetPaused { paused } => {
                let mut next = self.snapshot.clone();
                next.paused = paused;
                self.commit_result(Ok(CostedMutation::free(next)))
            }
            GameIntent::SetSpeed { speed } => {
                if !matches!(speed, 0 | 1 | 2 | 4) {
                    return GameplayUpdateResult::rejected(
                        self.frame_update(),
                        GameplayRejection::new(RejectionCode::InvalidSpeed),
                    );
                }
                let mut next = self.snapshot.clone();
                next.speed = speed;
                self.commit_result(Ok(CostedMutation::free(next)))
            }
            GameIntent::AssignVehicle { mode, line_id } => self.commit_result(
                transit::assign_vehicle_costed(&self.snapshot, &mode, &line_id),
            ),
            GameIntent::SetServiceTargetHeadway {
                line_id,
                target_headway_seconds,
            } => self.commit_result(
                crate::service_control::set_service_target_headway(
                    &self.snapshot,
                    &line_id,
                    target_headway_seconds,
                )
                .map(CostedMutation::free),
            ),
            GameIntent::DeployInitialFleet { line_id } => self.commit_result(
                crate::service_control::deploy_initial_fleet(&self.snapshot, &line_id),
            ),
            GameIntent::AddServiceVehicle { line_id } => self.commit_result(
                crate::service_control::add_service_vehicle(&self.snapshot, &line_id),
            ),
            GameIntent::RetireServiceVehicle { line_id } => self.commit_result(
                crate::service_control::retire_service_vehicle(&self.snapshot, &line_id)
                    .map(CostedMutation::free),
            ),
            GameIntent::LayRoad { point } => self.commit_network_mutation(
                road::apply_road_mutation(&self.snapshot, &RoadMutation::LayRoad { point })
                    .map(NetworkCandidate::from_road),
            ),
            GameIntent::LayRoadLine { points, preset } => self.commit_network_mutation(
                road::apply_road_mutation(
                    &self.snapshot,
                    &RoadMutation::LayRoadLine { points, preset },
                )
                .map(NetworkCandidate::from_road),
            ),
            GameIntent::CycleRoadDirection { point } => self.commit_network_mutation(
                road::apply_road_mutation(
                    &self.snapshot,
                    &RoadMutation::CycleRoadDirection { point },
                )
                .map(NetworkCandidate::from_road),
            ),
            GameIntent::PlaceRoundabout { origin, size } => self.commit_network_mutation(
                road::apply_road_mutation(
                    &self.snapshot,
                    &RoadMutation::PlaceRoundabout { origin, size },
                )
                .map(NetworkCandidate::from_road),
            ),
            GameIntent::LayTrackLine { points } => {
                let candidate =
                    self.network_candidate(transit::lay_track_line_costed(&self.snapshot, &points));
                self.commit_network_mutation(candidate)
            }
            GameIntent::RemoveTrack { points } => {
                let candidate = self.network_candidate(
                    transit::remove_track(&self.snapshot, &points).map(CostedMutation::free),
                );
                self.commit_network_mutation(candidate)
            }
            GameIntent::RemoveAtTile { point } => {
                let candidate = self.network_candidate(
                    transit::remove_at_tile(&self.snapshot, &point).map(CostedMutation::free),
                );
                self.commit_network_mutation(candidate)
            }
            GameIntent::RemoveAtTiles { points } => {
                let candidate = self.network_candidate(
                    transit::remove_at_tiles(&self.snapshot, &points).map(CostedMutation::free),
                );
                self.commit_network_mutation(candidate)
            }
            GameIntent::AddBusStop { point } => {
                let candidate =
                    self.network_candidate(transit::add_bus_stop_costed(&self.snapshot, &point));
                self.commit_network_mutation(candidate)
            }
            GameIntent::AddMetroStation { point } => {
                let candidate = self
                    .network_candidate(transit::add_metro_station_costed(&self.snapshot, &point));
                self.commit_network_mutation(candidate)
            }
            GameIntent::CreateRoute {
                mode,
                pattern,
                waypoint_ids,
            } => {
                let result = route_editor::create_route_costed(
                    &self.snapshot,
                    self.routing_context(),
                    mode,
                    pattern,
                    waypoint_ids,
                );
                self.commit_result(result)
            }
            GameIntent::UpdateRoute {
                route_id,
                expected_revision,
                pattern,
                waypoint_ids,
            } => {
                let result = route_editor::update_route(
                    &self.snapshot,
                    self.routing_context(),
                    &route_id,
                    expected_revision,
                    pattern,
                    waypoint_ids,
                );
                self.commit_result(result.map(CostedMutation::free))
            }
            GameIntent::SetRouteActive { route_id, active } => self.commit_result(
                transit::set_route_active(&self.snapshot, &route_id, active)
                    .map(CostedMutation::free),
            ),
            GameIntent::RenameRoute { route_id, name } => self.commit_result(
                transit::rename_route(&self.snapshot, &route_id, &name).map(CostedMutation::free),
            ),
            GameIntent::RecolorRoute { route_id, color } => self.commit_result(
                transit::recolor_route(&self.snapshot, &route_id, &color).map(CostedMutation::free),
            ),
            GameIntent::DeleteRoute { route_id } => self.commit_result(
                transit::delete_route(&self.snapshot, &route_id).map(CostedMutation::free),
            ),
            GameIntent::AssignRouteToPlatform {
                node_id,
                route_id,
                platform_id,
            } => self.commit_result(
                transit::assign_route_to_platform(
                    &self.snapshot,
                    &node_id,
                    &route_id,
                    &platform_id,
                )
                .map(CostedMutation::free),
            ),
            GameIntent::PaintAreaRectangle { area, start, end } => self.commit_result(
                areas::paint_area_rectangle(&self.snapshot, &area, &start, &end)
                    .map(CostedMutation::free),
            ),
            GameIntent::PlaceBuilding {
                building_type,
                origin,
                rotation,
            } => {
                let candidate = self.network_candidate(buildings::place_building_costed(
                    &self.snapshot,
                    &building_type,
                    &origin,
                    rotation,
                ));
                self.commit_network_mutation(candidate)
            }
            GameIntent::UndoLastBuild => self.undo_last_build(),
            // Debug/test-only: production release builds ignore this intent so a
            // host cannot bypass construction costs via `{ "type": "setBudget" }`.
            // Unit tests use `set_budget_for_test`; e2e uses debug WASM builds.
            GameIntent::SetBudget { budget } => {
                if !cfg!(debug_assertions) {
                    return GameplayUpdateResult::frame_only(self.frame_update(), false);
                }
                let mut next = self.snapshot.clone();
                next.budget = budget;
                self.commit_result(Ok(CostedMutation::free(next)))
            }
        }
    }

    fn commit_result(&mut self, result: GameplayResult<CostedMutation>) -> GameplayUpdateResult {
        match result {
            Ok(mutation) => {
                let next = mutation.into_snapshot();
                if next == self.snapshot {
                    return GameplayUpdateResult::frame_only(self.frame_update(), false);
                }
                self.snapshot = next;
                GameplayUpdateResult::present(self.presentation())
            }
            Err(rejection) => GameplayUpdateResult::rejected(self.frame_update(), rejection),
        }
    }

    fn network_candidate(
        &self,
        result: GameplayResult<CostedMutation>,
    ) -> GameplayResult<NetworkCandidate> {
        result.map(|mutation| NetworkCandidate::plain(mutation.into_snapshot()))
    }

    fn undo_last_build(&mut self) -> GameplayUpdateResult {
        let Some(record) = self.last_build.take() else {
            return GameplayUpdateResult::rejected(
                self.frame_update(),
                GameplayRejection::new(RejectionCode::NothingToUndo),
            );
        };
        // Expiry consumes the record; every later rejection path puts it back so
        // a conflict stays retryable until the window closes.
        if self.snapshot.time - record.built_at > build_undo::UNDO_WINDOW_SECONDS {
            return GameplayUpdateResult::rejected(
                self.frame_update(),
                GameplayRejection::new(RejectionCode::UndoExpired),
            );
        }
        let BuildUndo {
            built_at,
            refund,
            inverse,
        } = record;
        // `Some` marks a Demolish(point) inverse for `restore_record`; a map
        // inverse is recovered from the discarded candidate's map instead.
        let mut placement = None;
        let mut candidate = match inverse {
            build_undo::BuildInverse::RestoreMap(before_map) => {
                match build_undo::grown_building_conflict(&self.snapshot, &before_map) {
                    Some(point) => {
                        self.last_build = Some(BuildUndo {
                            built_at,
                            refund,
                            inverse: build_undo::BuildInverse::RestoreMap(before_map),
                        });
                        return GameplayUpdateResult::rejected(
                            self.frame_update(),
                            GameplayRejection::at(RejectionCode::UndoConflict, point),
                        );
                    }
                    None => GameSnapshot {
                        map: before_map,
                        ..self.snapshot.clone()
                    },
                }
            }
            build_undo::BuildInverse::Demolish(point) => {
                match transit::remove_at_tile(&self.snapshot, &point) {
                    Ok(next) => {
                        placement = Some(point);
                        next
                    }
                    Err(_) => {
                        self.last_build = Some(BuildUndo {
                            built_at,
                            refund,
                            inverse: build_undo::BuildInverse::Demolish(point),
                        });
                        return GameplayUpdateResult::rejected(
                            self.frame_update(),
                            GameplayRejection::at(RejectionCode::UndoConflict, point),
                        );
                    }
                }
            }
        };
        let restore_record = |candidate: GameSnapshot| BuildUndo {
            built_at,
            refund,
            inverse: match placement {
                Some(point) => build_undo::BuildInverse::Demolish(point),
                None => build_undo::BuildInverse::RestoreMap(candidate.map),
            },
        };
        candidate.budget = match candidate.budget.checked_add(refund) {
            Some(budget) => budget,
            None => {
                self.last_build = Some(restore_record(candidate));
                return GameplayUpdateResult::rejected(
                    self.frame_update(),
                    GameplayRejection::new(RejectionCode::UndoConflict),
                );
            }
        };

        let (candidate, topology) = match self.prepare_network_candidate(candidate) {
            Ok(prepared) => prepared,
            Err((rejection, candidate)) => {
                self.last_build = Some(restore_record(candidate));
                return GameplayUpdateResult::rejected(self.frame_update(), rejection);
            }
        };
        if let Some(route_id) = build_undo::newly_broken_route(&self.snapshot, &candidate) {
            self.last_build = Some(restore_record(candidate));
            return GameplayUpdateResult::rejected(
                self.frame_update(),
                GameplayRejection {
                    code: RejectionCode::UndoConflict,
                    context: RejectionContext {
                        route_id: Some(route_id),
                        ..RejectionContext::default()
                    },
                },
            );
        }
        self.commit_snapshot_and_topology(candidate, topology)
    }

    fn commit_network_mutation(
        &mut self,
        candidate: GameplayResult<NetworkCandidate>,
    ) -> GameplayUpdateResult {
        let network_candidate = match candidate {
            Ok(candidate) => candidate,
            Err(rejection) => {
                return GameplayUpdateResult::rejected(self.frame_update(), rejection)
            }
        };
        let (candidate, topology) = match self.prepare_network_candidate(network_candidate.snapshot)
        {
            Ok(prepared) => prepared,
            Err((rejection, _candidate)) => {
                return GameplayUpdateResult::rejected(self.frame_update(), rejection)
            }
        };
        self.commit_snapshot_and_topology(candidate, topology)
    }

    fn prepare_network_candidate(
        &self,
        snapshot: GameSnapshot,
    ) -> Result<(GameSnapshot, RoadTopology), (GameplayRejection, GameSnapshot)> {
        let mut candidate = snapshot;
        let map_changed = self.snapshot.map != candidate.map;
        if map_changed {
            // Short-circuit: skip the O(stops × footprint) normalization +
            // rebase pass when no present stop's road-access neighbourhood
            // changed between the old and new maps (e.g. a road edit far
            // from any stop). Mirrors the `changed_accesses.is_empty()` gate
            // in route_lifecycle::rebase_parked_bus_access_to_live_stop.
            if stop_access::stops_access_affected(&self.snapshot.map, &candidate) {
                candidate = stop_access::normalize_snapshot_stops(candidate);
            }
        }
        // If the map's road topology inputs are unchanged (e.g. AddBusStop,
        // AddMetroStation, PlaceBuilding — none of which modify map tiles),
        // skip the O(N²) topology compile and reuse the cached topology.
        // Route recompute still runs because transit node changes (stop/station
        // removal, status changes) can break route legs without altering the map.
        let topology = if !map_changed {
            self.road_topology.clone()
        } else {
            // The candidate rides along on failure so an undo caller can restore
            // the consumed record's inverse from it.
            match RoadTopology::compile(&candidate.map) {
                Ok(topology) => topology,
                Err(error) => return Err((GameplayRejection::from(error), candidate)),
            }
        };
        let candidate = route_lifecycle::recompute_all_routes(
            &self.snapshot,
            candidate,
            RoutingContext {
                road_topology: &topology,
            },
        );
        Ok((candidate, topology))
    }

    fn commit_snapshot_and_topology(
        &mut self,
        mut snapshot: GameSnapshot,
        road_topology: RoadTopology,
    ) -> GameplayUpdateResult {
        // Building-changing candidates reconcile the ECS population world with
        // the candidate before installation. Rejected and no-op dispatches
        // never reach this point, so they cannot mutate the world.
        if snapshot.buildings != self.snapshot.buildings {
            crate::population::reconcile_buildings(&mut self.world, &self.snapshot, &mut snapshot);
        }
        if snapshot == self.snapshot {
            return GameplayUpdateResult::frame_only(self.frame_update(), false);
        }
        self.snapshot = snapshot;
        self.road_topology = road_topology;
        GameplayUpdateResult::present(self.presentation())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{CitizenRoutine, ScheduledActivity, ScheduledActivityKind, Sim};
    use crate::population;
    use crate::state::create_initial_snapshot;

    fn loaded_sim(id: &str, home: Point, workplace: Option<Point>) -> Sim {
        Sim {
            id: id.to_string(),
            home,
            position: home,
            routine: CitizenRoutine::Worker {
                shift_template: "standard".to_string(),
                workplace,
            },
            next_activity: Some(ScheduledActivity {
                kind: ScheduledActivityKind::DailyRoutine,
                due_time: scheduled_time_seconds(
                    0,
                    departure_minute_for_sim(id, "standard", "outbound"),
                ),
            }),
        }
    }

    fn populated_snapshot() -> GameSnapshot {
        let mut snapshot = create_initial_snapshot();
        snapshot.sims = vec![
            loaded_sim("sim-001", Point::from((2, 3)), None),
            loaded_sim("sim-002", Point::from((2, 4)), None),
        ];
        snapshot
    }

    #[test]
    fn live_shell_has_no_population_mirror() {
        let engine = GameEngine::from_snapshot(populated_snapshot()).unwrap();
        assert!(engine.snapshot.sims.is_empty());
        assert_eq!(population::population_count(&engine.world), 2);
        assert_eq!(engine.snapshot().sims.len(), 2);
    }

    #[test]
    fn paused_tick_mutates_neither_shell_nor_population() {
        let mut engine = GameEngine::from_snapshot(populated_snapshot()).unwrap();
        let before = engine.snapshot();
        let result = engine.tick(100.0);
        assert!(!result.applied);
        assert_eq!(engine.snapshot(), before);
    }

    #[test]
    fn speed_0_tick_mutates_neither_shell_nor_population() {
        let mut engine = GameEngine::from_snapshot(populated_snapshot()).unwrap();
        assert!(engine.dispatch(GameIntent::SetSpeed { speed: 0 }).applied);
        assert!(
            engine
                .dispatch(GameIntent::SetPaused { paused: false })
                .applied
        );
        let before = engine.snapshot();
        let result = engine.tick(100.0);
        assert!(!result.applied);
        assert_eq!(engine.snapshot(), before);
    }

    #[test]
    fn running_zero_delta_tick_without_due_work_is_a_no_op() {
        let mut engine = GameEngine::from_snapshot(populated_snapshot()).unwrap();
        assert!(
            engine
                .dispatch(GameIntent::SetPaused { paused: false })
                .applied
        );
        let before = engine.snapshot();
        let result = engine.tick(0.0);
        assert!(!result.applied);
        assert_eq!(engine.snapshot(), before);
    }

    #[test]
    fn running_zero_delta_tick_retains_due_worker_activity() {
        // sim-001 has no workplace, so its due routine is ECS-only: the wake
        // reschedules to tomorrow without touching the shell. The mutation
        // must still be retained (applied == true), and a second zero-delta
        // tick must find no further due work.
        let departure = scheduled_time_seconds(
            0,
            departure_minute_for_sim("sim-001", "standard", "outbound"),
        );
        let mut snapshot = populated_snapshot();
        snapshot.time = departure;
        snapshot.day = crate::clock::day_index(departure);
        let mut engine = GameEngine::from_snapshot(snapshot).unwrap();
        assert!(
            engine
                .dispatch(GameIntent::SetPaused { paused: false })
                .applied
        );
        let expected_shell = engine.snapshot();

        let first = engine.tick(0.0);
        assert!(
            first.applied,
            "due ECS work must apply even with an equal shell"
        );
        // The dormant reschedule moves only the citizen's durable wake; every
        // shell field is untouched.
        let mut after = engine.snapshot();
        assert_eq!(
            after.sims[0].next_activity.as_ref().unwrap().due_time,
            departure + crate::clock::GAME_DAY_SECONDS,
            "the dormant wake reschedules to tomorrow"
        );
        after.sims = expected_shell.sims.clone();
        assert_eq!(after, expected_shell);

        let second = engine.tick(0.0);
        assert!(
            !second.applied,
            "the due work was consumed by the first tick"
        );
    }

    #[test]
    fn presentation_aggregates_match_durable_snapshot_projection() {
        let mut engine = GameEngine::new();
        assert!(
            engine
                .dispatch(GameIntent::PaintAreaRectangle {
                    area: "residential".to_string(),
                    start: (2, 3).into(),
                    end: (3, 3).into(),
                })
                .applied
        );
        assert!(
            engine
                .dispatch(GameIntent::PaintAreaRectangle {
                    area: "commercial".to_string(),
                    start: (8, 3).into(),
                    end: (9, 4).into(),
                })
                .applied
        );
        assert!(
            engine
                .dispatch(GameIntent::PlaceBuilding {
                    building_type: "smallHouse".to_string(),
                    origin: (2, 3).into(),
                    rotation: 0,
                })
                .applied
        );
        assert!(
            engine
                .dispatch(GameIntent::PlaceBuilding {
                    building_type: "supermarket".to_string(),
                    origin: (8, 3).into(),
                    rotation: 0,
                })
                .applied
        );
        assert!(
            engine
                .dispatch(GameIntent::SetPaused { paused: false })
                .applied
        );
        engine.tick(600.0);

        let durable = engine.snapshot();
        let durable_population = presentation::population_aggregates_from_snapshot(&durable);
        let runtime_population = population::presentation_aggregates(&engine.world);
        assert_eq!(runtime_population, durable_population);
        assert_eq!(durable_population.population_count, 4);
    }

    fn scheduled_time_seconds(day: u32, minute: u16) -> f64 {
        f64::from(day) * crate::clock::GAME_DAY_SECONDS
            + (f64::from(minute) / f64::from(crate::clock::MINUTES_PER_DAY))
                * crate::clock::GAME_DAY_SECONDS
    }

    use crate::commute::departure_minute_for_sim;
}
