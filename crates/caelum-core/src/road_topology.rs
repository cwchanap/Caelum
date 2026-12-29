use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap};

use crate::heading::{
    canonical_headings, heading_key, heading_rank, offset, offset_components, oncoming_side,
    opposite,
};
use crate::model::{
    DrivingSide, GameMap, Heading, JunctionWait, LegFailureReason, MovementKind, PathGeometry,
    Point, RoadPathStep, RoadStructure, Tile, TransitPath, TripPosition,
};
use crate::rejection::{GameplayRejection, RejectionCode, RejectionContext};
use crate::roundabouts::compile_roundabout_transitions;

pub const BUS_TILE_MILLIS: u32 = 1_250;
pub const AVENUE_TILE_MILLIS: u32 = 800;
/// The turn that keeps to the near side of the road and the one that crosses
/// the oncoming side; which movement kind is which follows the driving side
/// (CAELUM-70 D2).
pub const NEAR_TURN_MILLIS: u32 = 500;
pub const CROSS_TURN_MILLIS: u32 = 1_000;
pub const U_TURN_MILLIS: u32 = 2_000;
pub const ROUNDABOUT_ENTRY_MILLIS: u32 = 750;
/// Waits at a junction on a quiet road (CAELUM-73). Traffic makes them up to
/// three times longer, by the same rule as a road tile.
pub const GIVE_WAY_MILLIS: u32 = 1_000;
pub const LIGHTS_MILLIS: u32 = 3_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct RoadState {
    pub position: Point,
    pub incoming_heading: Heading,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RoadTransition {
    pub to: RoadState,
    pub movement: MovementKind,
    pub geometry: PathGeometry,
    /// Time on empty roads, `junction_wait` included.
    pub travel_millis: u32,
    pub junction_wait: Option<JunctionWait>,
    pub stable_key: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RoadTopology {
    transitions: BTreeMap<RoadState, Vec<RoadTransition>>,
    end_piece_tiles: BTreeSet<Point>,
    /// The side of the map this topology was compiled from: the U-turn at a
    /// line's terminal end swings by it (`find_terminal_reversal` has no
    /// map of its own).
    driving_side: DrivingSide,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RoadTopologyCompileError {
    UnsafeRoundaboutPortMapping {
        structure_id: String,
        footprint: Vec<Point>,
    },
}

impl From<RoadTopologyCompileError> for GameplayRejection {
    fn from(error: RoadTopologyCompileError) -> Self {
        match error {
            RoadTopologyCompileError::UnsafeRoundaboutPortMapping {
                structure_id,
                footprint,
            } => Self {
                code: RejectionCode::UnsafeRoundaboutPortMapping,
                context: RejectionContext {
                    structure_id: Some(structure_id),
                    footprint,
                    ..RejectionContext::default()
                },
            },
        }
    }
}

impl RoadTopology {
    /// An empty topology with no transitions. Used as a panic-free fallback
    /// when `compile` fails on a snapshot that is expected to be trivially
    /// compilable (e.g. the initial/reset snapshot, which carries no roads or
    /// road structures). A `debug_assert!` at the call site catches the
    /// unexpected failure during development; in release builds the engine
    /// degrades gracefully instead of poisoning a host `Mutex` via a panic.
    pub fn empty() -> Self {
        Self {
            transitions: BTreeMap::new(),
            end_piece_tiles: BTreeSet::new(),
            driving_side: DrivingSide::Right,
        }
    }

    pub fn compile(map: &GameMap) -> Result<Self, RoadTopologyCompileError> {
        let ordinary = compile_reciprocal_lane_transitions(map);
        let structures = compile_structure_transitions(map)?;
        Ok(Self {
            transitions: merge_and_canonicalize(ordinary, structures),
            end_piece_tiles: crate::avenues::stored_end_pieces(map)
                .into_iter()
                .flat_map(|piece| [piece.a, piece.b])
                .collect(),
            driving_side: map.driving_side,
        })
    }

    #[doc(hidden)]
    #[deprecated(note = "use find_path_between_access_tiles for route finding; \
                         find_path is only retained for topology test fixtures")]
    pub fn find_path(&self, map: &GameMap, from: &Point, to: &Point) -> Option<TransitPath> {
        deterministic_dijkstra(self, map, from, to)
    }

    /// Route between two specific road access tiles without expanding either
    /// endpoint to adjacent roads. Bus lines use this.
    pub fn find_path_between_access_tiles(
        &self,
        map: &GameMap,
        from_tile: Point,
        to_tile: Point,
        from_preferred: Option<Heading>,
        to_preferred: Option<Heading>,
    ) -> Result<TransitPath, LegFailureReason> {
        deterministic_access_tile_dijkstra(
            self,
            map,
            from_tile,
            to_tile,
            from_preferred,
            to_preferred,
            Ranking::Line,
        )
    }

    /// [`Self::find_path_between_access_tiles`] for a car. The fastest path is
    /// the one with the lowest total `step_cost`, given where a step starts.
    /// The returned path still stores empty-road times. It skips the lists that
    /// settle ties between equal paths for bus lines, which are most of the
    /// cost of a search on a large map.
    pub(crate) fn find_car_path(
        &self,
        map: &GameMap,
        from_tile: Point,
        to_tile: Point,
        from_preferred: Option<Heading>,
        to_preferred: Option<Heading>,
        step_cost: impl Fn(RoadState, &RoadTransition) -> u64,
    ) -> Option<TransitPath> {
        deterministic_access_tile_dijkstra(
            self,
            map,
            from_tile,
            to_tile,
            from_preferred,
            to_preferred,
            Ranking::Car(&step_cost),
        )
        .ok()
    }

    pub fn find_terminal_reversal(
        &self,
        terminal: Point,
        previous_exit_heading: Heading,
        next_required_entry_heading: Heading,
    ) -> Result<TransitPath, LegFailureReason> {
        let start = RoadState {
            position: terminal,
            incoming_heading: previous_exit_heading,
        };
        let goal = RoadState {
            position: terminal,
            incoming_heading: next_required_entry_heading,
        };

        // Same heading in and out: no reversal needed (e.g., one-way roads
        // where the return path naturally continues in the same direction).
        if start == goal {
            return Ok(TransitPath::Road {
                steps: Vec::new(),
                total_travel_seconds: 0.0,
            });
        }

        if self.transitions.get(&start).is_none_or(Vec::is_empty) {
            return Err(LegFailureReason::NoLegalExitHeading);
        }

        // Direct terminal turns reuse the transition's cost/headings but keep
        // `RoadPathStep.position` as the service anchor (the terminal), not
        // the transition's to.position — avoids a backward jump when the next
        // service leg resumes. U-turns are valid at ordinary terminals. At an
        // avenue end piece, the joined tile is also where one lane turns into
        // the other, so accept a direct quarter turn there as well.
        if let Some(transition) = self.transition_for(start, next_required_entry_heading) {
            let direct_terminal_turn = transition.movement == MovementKind::UTurn
                || (self.end_piece_tiles.contains(&terminal)
                    && matches!(
                        transition.movement,
                        MovementKind::RightTurn | MovementKind::LeftTurn
                    ));
            if direct_terminal_turn {
                let travel_seconds = f64::from(transition.travel_millis) / 1_000.0;
                let geometry = if transition.movement == MovementKind::UTurn {
                    in_place_uturn_geometry(terminal, previous_exit_heading, self.driving_side)
                } else {
                    in_place_quarter_turn_geometry(
                        terminal,
                        previous_exit_heading,
                        next_required_entry_heading,
                    )
                };
                return Ok(TransitPath::Road {
                    steps: vec![RoadPathStep {
                        position: terminal,
                        entering_heading: previous_exit_heading,
                        leaving_heading: next_required_entry_heading,
                        movement: transition.movement,
                        geometry,
                        travel_seconds,
                        junction_wait: transition.junction_wait.clone(),
                    }],
                    total_travel_seconds: travel_seconds,
                });
            }
        }

        if !self
            .transitions
            .values()
            .flatten()
            .any(|transition| transition.to == goal)
        {
            return Err(LegFailureReason::NoLegalEntryHeading);
        }

        // Multi-step reversal: Dijkstra over the finite (tile × heading)
        // state space (e.g. entry → circulation → exit through a roundabout
        // when no direct U-turn exists).
        self.find_reversal_path(start, goal)
            .ok_or(LegFailureReason::NoLegalTurnaround)
    }

    #[doc(hidden)]
    pub fn transition_for(&self, from: RoadState, outgoing: Heading) -> Option<&RoadTransition> {
        self.transitions
            .get(&from)?
            .iter()
            .find(|transition| transition.to.incoming_heading == outgoing)
    }

    #[doc(hidden)]
    pub fn contains_ordinary_state(&self, point: Point) -> bool {
        self.transitions.keys().any(|state| state.position == point)
    }

    /// Dijkstra from `start` to `goal` within the road topology, accepting
    /// any non-empty path (at least one transition). Used for multi-step
    /// terminal reversals (e.g., through a roundabout). The state space is
    /// finite (`RoadState` = tile × heading), so the search self-terminates
    /// without an artificial step cap that would false-negative long loops.
    fn find_reversal_path(&self, start: RoadState, goal: RoadState) -> Option<TransitPath> {
        let mut best: BTreeMap<RoadState, PathRank> = BTreeMap::new();
        let mut parents: BTreeMap<RoadState, (RoadState, &RoadTransition)> = BTreeMap::new();
        let mut heap = BinaryHeap::new();

        let start_rank = PathRank::zero();
        best.insert(start, start_rank.clone());
        heap.push(Reverse((start_rank, start)));

        while let Some(Reverse((rank, state))) = heap.pop() {
            if best.get(&state) != Some(&rank) {
                continue;
            }

            // Goal: reached the goal state with at least one transition.
            if state == goal && rank.movement_count > 0 {
                return Some(build_road_path(state, &parents));
            }

            for transition in self.transitions.get(&state).into_iter().flatten() {
                let next_rank = rank.with_transition(state, transition, Ranking::Line);
                let should_update = best
                    .get(&transition.to)
                    .is_none_or(|existing| next_rank < *existing);
                if !should_update {
                    continue;
                }
                best.insert(transition.to, next_rank.clone());
                parents.insert(transition.to, (state, transition));
                heap.push(Reverse((next_rank, transition.to)));
            }
        }
        None
    }
}

fn movement_extra_millis(movement: MovementKind, driving_side: DrivingSide) -> u32 {
    // The turn towards the oncoming side crosses traffic; the other keeps to
    // the near side. On the right the left turn crosses, on the left the
    // right turn does (CAELUM-70 D2).
    let turn = |crosses_traffic: bool| {
        if crosses_traffic {
            CROSS_TURN_MILLIS
        } else {
            NEAR_TURN_MILLIS
        }
    };
    match movement {
        MovementKind::Straight
        | MovementKind::RoundaboutCirculation
        | MovementKind::RoundaboutExit => 0,
        MovementKind::RightTurn => turn(driving_side == DrivingSide::Left),
        MovementKind::LeftTurn => turn(driving_side == DrivingSide::Right),
        MovementKind::UTurn => U_TURN_MILLIS,
        MovementKind::RoundaboutEntry => ROUNDABOUT_ENTRY_MILLIS,
    }
}

type CompiledTransition = (RoadState, RoadTransition);

/// Milliseconds one tile of travel costs when leaving `tile`: avenue tiles —
/// end pieces included — are faster than streets and one-way streets
/// (CAELUM-72 D2). Junction crossings take the rate of the road the vehicle
/// comes from; roundabout transitions keep [`BUS_TILE_MILLIS`] in
/// `roundabouts.rs`.
fn tile_step_millis(tile: &Tile) -> u32 {
    if tile.avenue_side.is_some() {
        AVENUE_TILE_MILLIS
    } else {
        BUS_TILE_MILLIS
    }
}

fn compile_reciprocal_lane_transitions(map: &GameMap) -> Vec<CompiledTransition> {
    let mut compiled = Vec::new();
    for tile in &map.tiles {
        if tile.kind != "road" || tile.road_structure_id.is_some() {
            continue;
        }
        let position = Point {
            x: tile.x,
            y: tile.y,
        };
        for incoming in canonical_headings() {
            if !lane_accepts(tile.one_way, incoming) {
                continue;
            }
            for outgoing in canonical_headings() {
                if !tile.road_connections.contains(&outgoing)
                    || !lane_accepts(tile.one_way, outgoing)
                {
                    continue;
                }
                let destination = offset(position, outgoing);
                let Some(destination_tile) = map.tile(destination) else {
                    continue;
                };
                if destination_tile.kind != "road"
                    || !destination_tile
                        .road_connections
                        .contains(&opposite(outgoing))
                    || !lane_accepts(destination_tile.one_way, outgoing)
                {
                    continue;
                }
                let movement = classify_movement(incoming, outgoing);
                let from = RoadState {
                    position,
                    incoming_heading: incoming,
                };
                compiled.push((
                    from,
                    RoadTransition {
                        to: RoadState {
                            position: destination,
                            incoming_heading: outgoing,
                        },
                        movement,
                        geometry: transition_geometry(
                            position,
                            incoming,
                            destination,
                            outgoing,
                            map.driving_side,
                        ),
                        travel_millis: tile_step_millis(tile)
                            + movement_extra_millis(movement, map.driving_side),
                        junction_wait: None,
                        stable_key: format!(
                            "ordinary:{},{}:{}>{}:{}",
                            position.x,
                            position.y,
                            heading_key(incoming),
                            heading_key(outgoing),
                            destination_tile.id
                        ),
                    },
                ));
            }
        }
    }
    compiled
}

fn compile_structure_transitions(
    map: &GameMap,
) -> Result<Vec<CompiledTransition>, RoadTopologyCompileError> {
    let mut structures: Vec<_> = map.road_structures.iter().collect();
    structures.sort_by(|left, right| left.id().cmp(right.id()));
    let mut compiled = Vec::new();

    for structure in structures {
        match structure {
            RoadStructure::AutomaticJunction { .. } => {
                compiled.extend(compile_automatic_junction_transitions(map, structure));
            }
            RoadStructure::Roundabout {
                id,
                origin,
                size,
                footprint,
                ports,
            } => {
                let width = match size {
                    crate::model::RoundaboutSize::Compact2x2 => 2,
                    crate::model::RoundaboutSize::Standard3x3 => 3,
                };
                if origin.x < 0
                    || origin.y < 0
                    || origin.x.checked_add(width).is_none()
                    || origin.y.checked_add(width).is_none()
                {
                    return Err(RoadTopologyCompileError::UnsafeRoundaboutPortMapping {
                        structure_id: id.clone(),
                        footprint: footprint.clone(),
                    });
                }
                // Captured ports snapshot the neighboring boundary road's
                // reciprocal connection and one-way direction at placement
                // time. If that neighbor is later demolished or its one-way
                // direction is cycled, the stored port suffix is stale and
                // must not emit entry/exit transitions through a disconnected
                // or re-oriented edge. Filter to ports that still match the
                // live map before compiling, mirroring the per-port
                // revalidation `compile_automatic_junction_transitions`
                // performs internally.
                let current_ports: Vec<_> = ports
                    .iter()
                    .filter(|port| crate::roundabouts::port_matches_current_map(map, port))
                    .cloned()
                    .collect();
                let filtered = RoadStructure::Roundabout {
                    id: id.clone(),
                    origin: *origin,
                    size: *size,
                    footprint: footprint.clone(),
                    ports: current_ports,
                };
                compiled.extend(compile_roundabout_transitions(&filtered, map.driving_side)?);
            }
        }
    }
    Ok(compiled)
}

fn compile_automatic_junction_transitions(
    map: &GameMap,
    structure: &RoadStructure,
) -> Vec<CompiledTransition> {
    let mut compiled = Vec::new();
    let mut ports: Vec<_> = structure.ports().iter().collect();
    ports.sort_by(|left, right| {
        (left.point, left.edge, left.id.as_str()).cmp(&(right.point, right.edge, right.id.as_str()))
    });
    let waits = crate::junctions::JunctionWaits::new(map, structure);
    for entry in &ports {
        let incoming = opposite(entry.edge);
        let Some(entry_tile) = crate::junctions::incoming_lane(map, entry) else {
            continue;
        };
        let junction_wait = waits.for_lane(entry_tile);
        let wait_millis = junction_wait.as_ref().map_or(0, |wait| wait.millis);

        for exit in &ports {
            let outgoing = exit.edge;
            let Some(exit_port_tile) = map.tile(exit.point) else {
                continue;
            };
            if exit_port_tile.kind != "road" || !exit_port_tile.road_connections.contains(&outgoing)
            {
                continue;
            }
            let exit_outside = offset(exit.point, outgoing);
            let Some(exit_tile) = map.tile(exit_outside) else {
                continue;
            };
            if exit_tile.kind != "road"
                || !exit_tile.road_connections.contains(&opposite(outgoing))
                || !lane_accepts(exit_tile.one_way, outgoing)
            {
                continue;
            }

            let movement = classify_movement(incoming, outgoing);
            let structure_tiles =
                entry.point.x.abs_diff(exit.point.x) + entry.point.y.abs_diff(exit.point.y) + 1;
            // Crossing a junction takes the time of the road the vehicle
            // comes from: `entry_tile` is the approach tile outside the
            // structure on this arm.
            let base_millis = tile_step_millis(entry_tile).saturating_mul(structure_tiles);
            compiled.push((
                RoadState {
                    position: entry.point,
                    incoming_heading: incoming,
                },
                RoadTransition {
                    to: RoadState {
                        position: exit_outside,
                        incoming_heading: outgoing,
                    },
                    movement,
                    geometry: junction_transition_geometry(
                        structure,
                        entry.point,
                        incoming,
                        exit.point,
                        outgoing,
                        exit_outside,
                        map.driving_side,
                    ),
                    travel_millis: base_millis
                        + movement_extra_millis(movement, map.driving_side)
                        + wait_millis,
                    junction_wait: junction_wait.clone(),
                    stable_key: format!(
                        "structure:{}:{}>{}:{}:{}",
                        structure.id(),
                        entry.id,
                        exit.id,
                        heading_key(outgoing),
                        exit_tile.id
                    ),
                },
            ));
        }
    }
    compiled
}

fn merge_and_canonicalize(
    ordinary: Vec<CompiledTransition>,
    structures: Vec<CompiledTransition>,
) -> BTreeMap<RoadState, Vec<RoadTransition>> {
    let mut transitions: BTreeMap<RoadState, Vec<RoadTransition>> = BTreeMap::new();
    for (from, transition) in ordinary.into_iter().chain(structures) {
        transitions.entry(from).or_default().push(transition);
    }
    for outgoing in transitions.values_mut() {
        outgoing.sort_by(|left, right| {
            (
                heading_rank(left.to.incoming_heading),
                left.stable_key.as_str(),
                left.to,
            )
                .cmp(&(
                    heading_rank(right.to.incoming_heading),
                    right.stable_key.as_str(),
                    right.to,
                ))
        });
        outgoing.dedup_by(|left, right| left.stable_key == right.stable_key);
    }
    transitions
}

/// What a search adds up, and how it settles paths that are equal in that, in
/// their number of steps and in the preferred headings.
#[derive(Clone, Copy)]
enum Ranking<'a> {
    /// Bus lines: empty-road time, then the headings, then the step names. Two
    /// equal paths can reach a stop from different sides, and from one of them
    /// the bus may not be able to turn around, so this order must not change.
    Line,
    /// Cars: the caller's cost of each step, given where it starts, and then
    /// the first path found. The search works in a fixed order, so the path
    /// does not depend on the order of the tiles in memory.
    Car(&'a dyn Fn(RoadState, &RoadTransition) -> u64),
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct PathRank {
    /// Milliseconds for a line; what the caller counts for a car.
    total_cost: u64,
    movement_count: u32,
    start_preference: u8,
    goal_preference: u8,
    direction_key: Vec<u8>,
    stable_keys: Vec<String>,
}

impl PathRank {
    fn zero() -> Self {
        Self {
            total_cost: 0,
            movement_count: 0,
            start_preference: 0,
            goal_preference: 0,
            direction_key: Vec::new(),
            stable_keys: Vec::new(),
        }
    }

    fn with_start_preference(mut self, state: RoadState, preferred: Option<Heading>) -> Self {
        self.start_preference =
            preferred.is_some_and(|heading| state.incoming_heading != heading) as u8;
        self
    }

    fn with_transition(
        &self,
        from: RoadState,
        transition: &RoadTransition,
        ranking: Ranking,
    ) -> Self {
        let mut next = self.clone();
        next.movement_count += 1;
        match ranking {
            Ranking::Line => {
                next.total_cost += u64::from(transition.travel_millis);
                next.direction_key
                    .push(heading_rank(transition.to.incoming_heading));
                next.stable_keys.push(transition.stable_key.clone());
            }
            // A car's lists stay empty, so copying and comparing them costs
            // nothing.
            Ranking::Car(step_cost) => next.total_cost += step_cost(from, transition),
        }
        next
    }

    fn with_transition_to(
        &self,
        from: RoadState,
        transition: &RoadTransition,
        to_tile: Point,
        to_preferred: Option<Heading>,
        ranking: Ranking,
    ) -> Self {
        let mut next = self.with_transition(from, transition, ranking);
        next.goal_preference = to_preferred.is_some_and(|heading| {
            transition.to.position == to_tile && transition.to.incoming_heading != heading
        }) as u8;
        next
    }
}

fn deterministic_dijkstra(
    topology: &RoadTopology,
    map: &GameMap,
    from: &Point,
    to: &Point,
) -> Option<TransitPath> {
    map.tile(*from)?;
    map.tile(*to)?;
    if from == to {
        return Some(TransitPath::Road {
            steps: Vec::new(),
            total_travel_seconds: 0.0,
        });
    }

    let starts = start_states(topology, map, *from);
    if starts.is_empty() {
        return None;
    }
    let target_is_road = is_road(map, *to);
    let mut best = BTreeMap::new();
    let mut parents: BTreeMap<RoadState, (RoadState, &RoadTransition)> = BTreeMap::new();
    let mut heap = BinaryHeap::new();

    for state in starts {
        let rank = PathRank::zero();
        let should_insert = best
            .get(&state)
            .is_none_or(|existing: &PathRank| rank < *existing);
        if should_insert {
            best.insert(state, rank.clone());
            heap.push(Reverse((rank, state)));
        }
    }

    while let Some(Reverse((rank, state))) = heap.pop() {
        if best.get(&state) != Some(&rank) {
            continue;
        }
        // Require at least one road transition before accepting the goal. The
        // start states for an off-road endpoint are seeded at adjacent road
        // access tiles with `PathRank::zero()`; without this guard, a target
        // that is manhattan-1 from a seeded access tile (or that IS the
        // seeded tile, for an on-road target) would be accepted on the first
        // pop with empty parents, producing a connected, zero-duration,
        // zero-step service leg. The bus must physically enter the road
        // network before the endpoint is reached. Mirrors the
        // `movement_count > 0` guard in `find_reversal_path`.
        if rank.movement_count > 0 {
            if target_is_road && state.position == *to {
                return Some(build_road_path(state, &parents));
            }
            if !target_is_road && manhattan(state.position, *to) == 1 {
                return Some(build_road_path(state, &parents));
            }
        }

        for transition in topology.transitions.get(&state).into_iter().flatten() {
            let next_rank = rank.with_transition(state, transition, Ranking::Line);
            let should_update = best
                .get(&transition.to)
                .is_none_or(|existing| next_rank < *existing);
            if !should_update {
                continue;
            }
            best.insert(transition.to, next_rank.clone());
            parents.insert(transition.to, (state, transition));
            heap.push(Reverse((next_rank, transition.to)));
        }
    }
    None
}

fn deterministic_access_tile_dijkstra(
    topology: &RoadTopology,
    map: &GameMap,
    from_tile: Point,
    to_tile: Point,
    from_preferred: Option<Heading>,
    to_preferred: Option<Heading>,
    ranking: Ranking,
) -> Result<TransitPath, LegFailureReason> {
    if map.tile(from_tile).is_none() {
        return Err(LegFailureReason::NoLegalEntryHeading);
    }
    if map.tile(to_tile).is_none() {
        return Err(LegFailureReason::NetworkDisconnected);
    }
    if from_tile == to_tile {
        return Ok(TransitPath::Road {
            steps: Vec::new(),
            total_travel_seconds: 0.0,
        });
    }

    let starts = road_start_states(topology, from_tile);
    if starts.is_empty() {
        return Err(LegFailureReason::NoLegalEntryHeading);
    }
    let mut best = BTreeMap::new();
    let mut parents: BTreeMap<RoadState, (RoadState, &RoadTransition)> = BTreeMap::new();
    let mut heap = BinaryHeap::new();

    for state in starts {
        let rank = PathRank::zero().with_start_preference(state, from_preferred);
        let should_insert = best
            .get(&state)
            .is_none_or(|existing: &PathRank| rank < *existing);
        if should_insert {
            best.insert(state, rank.clone());
            heap.push(Reverse((rank, state)));
        }
    }

    while let Some(Reverse((rank, state))) = heap.pop() {
        if best.get(&state) != Some(&rank) {
            continue;
        }
        if rank.movement_count > 0 && state.position == to_tile {
            return Ok(build_road_path(state, &parents));
        }

        for transition in topology.transitions.get(&state).into_iter().flatten() {
            let next_rank =
                rank.with_transition_to(state, transition, to_tile, to_preferred, ranking);
            let should_update = best
                .get(&transition.to)
                .is_none_or(|existing| next_rank < *existing);
            if !should_update {
                continue;
            }
            best.insert(transition.to, next_rank.clone());
            parents.insert(transition.to, (state, transition));
            heap.push(Reverse((next_rank, transition.to)));
        }
    }

    Err(LegFailureReason::NetworkDisconnected)
}

fn start_states(topology: &RoadTopology, map: &GameMap, from: Point) -> Vec<RoadState> {
    if is_road(map, from) {
        return road_start_states(topology, from);
    }

    let mut starts = Vec::new();
    for heading in canonical_headings() {
        let adjacent = offset(from, heading);
        if !is_road(map, adjacent) {
            continue;
        }
        starts.extend(road_start_states(topology, adjacent));
    }
    starts.sort();
    starts.dedup();
    starts
}

fn road_start_states(topology: &RoadTopology, position: Point) -> Vec<RoadState> {
    let mut states: Vec<_> = topology
        .transitions
        .iter()
        .filter_map(|(state, transitions)| {
            (state.position == position
                && transitions.iter().any(|transition| {
                    transition.to.incoming_heading == state.incoming_heading
                        && transition.movement == MovementKind::Straight
                }))
            .then_some(*state)
        })
        .collect();
    if states.is_empty() {
        states.extend(
            topology
                .transitions
                .keys()
                .filter(|state| state.position == position)
                .copied(),
        );
    }
    states.sort_by_key(|state| heading_rank(state.incoming_heading));
    states.dedup();
    states
}

/// The path to `goal`. It stores empty-road times, whatever the search ranked
/// the steps by.
fn build_road_path(
    goal: RoadState,
    parents: &BTreeMap<RoadState, (RoadState, &RoadTransition)>,
) -> TransitPath {
    let mut cursor = goal;
    let mut reversed = Vec::new();
    while let Some((parent, transition)) = parents.get(&cursor) {
        reversed.push((*parent, *transition));
        cursor = *parent;
    }
    reversed.reverse();
    let total_millis: u64 = reversed
        .iter()
        .map(|(_, transition)| u64::from(transition.travel_millis))
        .sum();

    let steps = reversed
        .into_iter()
        .map(|(from, transition)| RoadPathStep {
            position: from.position,
            entering_heading: from.incoming_heading,
            leaving_heading: transition.to.incoming_heading,
            movement: transition.movement,
            geometry: transition.geometry.clone(),
            travel_seconds: f64::from(transition.travel_millis) / 1_000.0,
            junction_wait: transition.junction_wait.clone(),
        })
        .collect();
    TransitPath::Road {
        steps,
        total_travel_seconds: total_millis as f64 / 1_000.0,
    }
}

/// D3: a quarter turn through a multi-tile junction is one quadratic curve
/// from the entry port tile to the exit lane tile, with the tile where the
/// entry lane and exit lane meet as the control point — their lines'
/// intersection. The guard is positional: the meeting tile must lie
/// strictly ahead of the entry along `incoming`, strictly before the exit
/// lane tile the curve ends at along `outgoing`, and on the junction
/// footprint. On uneven junctions
/// the lanes meet off the asphalt and the turn keeps its straight line;
/// right turns on a 2-Lane cross meet at their own entry port tile, so
/// they stay straight; one-tile junctions hold the meeting tile under the
/// ports; and a junction U-turn is not a quarter turn, so it keeps its
/// usual bow.
fn junction_transition_geometry(
    structure: &RoadStructure,
    entry_point: Point,
    incoming: Heading,
    exit_point: Point,
    outgoing: Heading,
    exit_outside: Point,
    driving_side: DrivingSide,
) -> PathGeometry {
    let movement = classify_movement(incoming, outgoing);
    let RoadStructure::AutomaticJunction { footprint, .. } = structure else {
        return transition_geometry(entry_point, incoming, exit_outside, outgoing, driving_side);
    };
    let horizontal_incoming = matches!(incoming, Heading::East | Heading::West);
    let meeting = if horizontal_incoming {
        Point {
            x: exit_point.x,
            y: entry_point.y,
        }
    } else {
        Point {
            x: entry_point.x,
            y: exit_point.y,
        }
    };
    let (in_dx, in_dy) = offset_components(incoming);
    let (out_dx, out_dy) = offset_components(outgoing);
    let ahead_of_entry =
        (meeting.x - entry_point.x) * in_dx + (meeting.y - entry_point.y) * in_dy > 0;
    let before_exit =
        (meeting.x - exit_outside.x) * out_dx + (meeting.y - exit_outside.y) * out_dy < 0;
    let curves = matches!(movement, MovementKind::LeftTurn | MovementKind::RightTurn)
        && ahead_of_entry
        && before_exit
        && footprint.contains(&meeting);
    if curves {
        PathGeometry::QuadraticBezier {
            from: TripPosition::from(entry_point),
            control: TripPosition::from(meeting),
            to: TripPosition::from(exit_outside),
        }
    } else {
        transition_geometry(entry_point, incoming, exit_outside, outgoing, driving_side)
    }
}

fn transition_geometry(
    from: Point,
    incoming: Heading,
    to: Point,
    outgoing: Heading,
    driving_side: DrivingSide,
) -> PathGeometry {
    let movement = classify_movement(incoming, outgoing);
    let from_position = TripPosition::from(from);
    let to_position = TripPosition::from(to);
    match movement {
        // Centre-to-centre lines avoid overshooting the road at ordinary turns.
        MovementKind::Straight
        | MovementKind::RightTurn
        | MovementKind::LeftTurn
        | MovementKind::RoundaboutEntry
        | MovementKind::RoundaboutCirculation
        | MovementKind::RoundaboutExit => PathGeometry::Line {
            from: from_position,
            to: to_position,
        },
        MovementKind::UTurn => {
            // The curve bows toward the oncoming side: the driver's left on a
            // right-side map, the driver's right on a left-side one (CAELUM-70
            // D2). The `+ 0.5 * (dx, dy)` term nudges it half a tile forward so
            // the bezier apex sits ahead of `from` rather than directly beside
            // it, keeping every U-turn curve on the same side regardless of
            // heading.
            let (dx, dy) = offset_components(incoming);
            let (bow_x, bow_y) = offset_components(oncoming_side(incoming, driving_side));
            PathGeometry::QuadraticBezier {
                from: from_position,
                control: TripPosition {
                    x: f64::from(from.x + bow_x) + f64::from(dx) * 0.5,
                    y: f64::from(from.y + bow_y) + f64::from(dy) * 0.5,
                },
                to: to_position,
            }
        }
    }
}

/// Terminal-reversal U-turn that stays on the terminal tile. Same oncoming-side
/// bow as ordinary U-turns, but both endpoints are the terminal so vehicle
/// progress ends where the next service leg begins.
fn in_place_uturn_geometry(
    terminal: Point,
    incoming: Heading,
    driving_side: DrivingSide,
) -> PathGeometry {
    let (dx, dy) = offset_components(incoming);
    let (bow_x, bow_y) = offset_components(oncoming_side(incoming, driving_side));
    let at = TripPosition::from(terminal);
    PathGeometry::QuadraticBezier {
        from: at.clone(),
        control: TripPosition {
            x: f64::from(terminal.x + bow_x) + f64::from(dx) * 0.5,
            y: f64::from(terminal.y + bow_y) + f64::from(dy) * 0.5,
        },
        to: at,
    }
}

/// Terminal-reversal quarter turn that stays on the terminal tile. The control
/// point bows into the corner between the incoming and outgoing headings while
/// both endpoints remain the service anchor.
fn in_place_quarter_turn_geometry(
    terminal: Point,
    incoming: Heading,
    outgoing: Heading,
) -> PathGeometry {
    let center = TripPosition::from(terminal);
    let (ix, iy) = offset_components(incoming);
    let (ox, oy) = offset_components(outgoing);
    PathGeometry::QuadraticBezier {
        from: center.clone(),
        control: TripPosition {
            x: center.x + f64::from(ix + ox) * 0.25,
            y: center.y + f64::from(iy + oy) * 0.25,
        },
        to: center,
    }
}

fn classify_movement(incoming: Heading, outgoing: Heading) -> MovementKind {
    // The expression is `% 4`, so it is always in `0..=3`. The wildcard arm
    // covers `3` (LeftTurn) and any hypothetical out-of-range value from a
    // future regression, classifying it as a left turn instead of panicking
    // under the Tauri Mutex.
    match (heading_rank(outgoing) + 4 - heading_rank(incoming)) % 4 {
        0 => MovementKind::Straight,
        1 => MovementKind::RightTurn,
        2 => MovementKind::UTurn,
        _ => MovementKind::LeftTurn,
    }
}

pub(crate) fn lane_accepts(one_way: Option<Heading>, heading: Heading) -> bool {
    one_way.is_none_or(|allowed| allowed == heading)
}

pub(crate) fn is_road(map: &GameMap, point: Point) -> bool {
    map.tile(point).is_some_and(|tile| tile.kind == "road")
}

fn manhattan(first: Point, second: Point) -> u32 {
    first.x.abs_diff(second.x) + first.y.abs_diff(second.y)
}

/// CAELUM-70 D2: a city built on the right and the same intents mirrored on
/// the left must be the same city, seen in a mirror. This child module reads
/// the private `transitions` map so the FULL set of driving steps can be
/// compared — `transition_for` returns only the first of two exits on one
/// side, so it would hide half the answer.
#[cfg(test)]
mod driving_side_mirror_tests {
    use std::collections::BTreeSet;

    use super::{RoadState, RoadTopology};
    use crate::heading::{canonical_headings, heading_rank};
    use crate::model::{
        Heading, MovementKind, PathGeometry, Point, RoadStructure, RoundaboutSize, TripPosition,
    };
    use crate::{GameEngine, GameIntent, RoadPreset, SandboxCreationRequest};

    /// The Blank Grid Small mirror rig: 28 tiles across.
    const WIDTH: i32 = 28;
    const FIXED_CITY_TRIPS: usize = 48;
    const RANDOM_CITY_TRIPS: usize = 12;
    const RANDOM_CITIES: u64 = 10;

    fn mirror_point(point: Point) -> Point {
        Point {
            x: WIDTH - 1 - point.x,
            y: point.y,
        }
    }

    fn mirror_heading(heading: Heading) -> Heading {
        match heading {
            Heading::East => Heading::West,
            Heading::West => Heading::East,
            other => other,
        }
    }

    /// A compass right turn mirrors into a compass left turn; straight,
    /// U-turns and the roundabout kinds keep their names.
    fn mirror_movement(movement: MovementKind) -> MovementKind {
        match movement {
            MovementKind::RightTurn => MovementKind::LeftTurn,
            MovementKind::LeftTurn => MovementKind::RightTurn,
            other => other,
        }
    }

    fn mirror_trip(position: &TripPosition) -> TripPosition {
        TripPosition {
            x: f64::from(WIDTH - 1) - position.x,
            y: position.y,
        }
    }

    fn mirror_geometry(geometry: &PathGeometry) -> PathGeometry {
        match geometry {
            PathGeometry::Line { from, to } => PathGeometry::Line {
                from: mirror_trip(from),
                to: mirror_trip(to),
            },
            PathGeometry::QuadraticBezier { from, control, to } => PathGeometry::QuadraticBezier {
                from: mirror_trip(from),
                control: mirror_trip(control),
                to: mirror_trip(to),
            },
        }
    }

    fn roundabout_width(size: RoundaboutSize) -> i32 {
        match size {
            RoundaboutSize::Compact2x2 => 2,
            RoundaboutSize::Standard3x3 => 3,
        }
    }

    /// The mirrored stroke list. A dual north-south drag always lays its
    /// second row one column east (D3), so its mirrored drag starts one
    /// column over; every other straight stroke just reflects its points
    /// (a one-way's arrow mirrors because the point order reverses with it).
    fn mirror_stroke(points: &[Point], preset: RoadPreset) -> Vec<Point> {
        let dual = matches!(preset, RoadPreset::DualBidirectional | RoadPreset::DualBus);
        let north_south = points.first().map(|point| point.x) == points.last().map(|point| point.x);
        if dual && north_south {
            let column = WIDTH - 2 - points[0].x;
            points
                .iter()
                .map(|point| Point {
                    x: column,
                    y: point.y,
                })
                .collect()
        } else {
            points.iter().map(|point| mirror_point(*point)).collect()
        }
    }

    fn mirror_intent(intent: &GameIntent) -> GameIntent {
        match intent {
            GameIntent::LayRoadLine { points, preset } => GameIntent::LayRoadLine {
                points: mirror_stroke(points, *preset),
                preset: *preset,
            },
            GameIntent::RemoveAtTiles { points } => GameIntent::RemoveAtTiles {
                points: points.iter().map(|point| mirror_point(*point)).collect(),
            },
            GameIntent::PlaceRoundabout { origin, size } => GameIntent::PlaceRoundabout {
                origin: Point {
                    x: WIDTH - roundabout_width(*size) - origin.x,
                    y: origin.y,
                },
                size: *size,
            },
            GameIntent::PaintAreaRectangle { area, start, end } => GameIntent::PaintAreaRectangle {
                area: area.clone(),
                start: Point {
                    x: WIDTH - 1 - end.x,
                    y: start.y,
                },
                end: Point {
                    x: WIDTH - 1 - start.x,
                    y: end.y,
                },
            },
            other => panic!("mirror rig got an unexpected intent: {other:?}"),
        }
    }

    fn point(x: i32, y: i32) -> Point {
        Point { x, y }
    }

    fn line(points: Vec<Point>, preset: RoadPreset) -> GameIntent {
        GameIntent::LayRoadLine { points, preset }
    }

    fn mirror_engine(side: &str) -> GameEngine {
        let mut request = SandboxCreationRequest {
            template_id: "blankGrid".to_string(),
            map_size: "small".to_string(),
            economy_preset: "standard".to_string(),
            starting_capital: Some(120_000.0),
            demand_multiplier: Some(1.0),
            driving_side: side.to_string(),
        };
        request.economy_preset = "creative".to_string();
        request.starting_capital = Some(0.0);
        let mut engine =
            GameEngine::from_sandbox_request(request).expect("mirror rig request should build");
        engine.set_budget_for_test(500_000);
        engine
    }

    /// One fixed city with every kind of road: streets and their junction, an
    /// avenue pair crossing (traffic lights) and avenue-street crossings
    /// (give-way), a bus-lane avenue, a one-way street (three rows under the
    /// avenue, the one-way spacing rule), turnarounds at the open avenue
    /// ends, a compact and a standard roundabout, a demolition that severs a
    /// street, and a zone on open land.
    fn fixed_city_intents() -> Vec<GameIntent> {
        vec![
            line((2..=24).map(|x| point(x, 3)).collect(), RoadPreset::TwoWay),
            line((3..=15).map(|y| point(4, y)).collect(), RoadPreset::TwoWay),
            line(
                (2..=15).map(|y| point(9, y)).collect(),
                RoadPreset::DualBidirectional,
            ),
            line((2..=24).map(|x| point(x, 8)).collect(), RoadPreset::TwoWay),
            line(
                (2..=25).map(|x| point(x, 13)).collect(),
                RoadPreset::DualBidirectional,
            ),
            line(
                (13..=26).map(|x| point(x, 6)).collect(),
                RoadPreset::DualBus,
            ),
            line(
                (16..=26).map(|x| point(x, 16)).collect(),
                RoadPreset::OneWay,
            ),
            GameIntent::PlaceRoundabout {
                origin: point(4, 5),
                size: RoundaboutSize::Compact2x2,
            },
            GameIntent::PlaceRoundabout {
                origin: point(14, 8),
                size: RoundaboutSize::Standard3x3,
            },
            GameIntent::RemoveAtTiles {
                points: vec![point(20, 3), point(21, 3)],
            },
            GameIntent::PaintAreaRectangle {
                area: "residential".to_string(),
                start: point(11, 16),
                end: point(13, 17),
            },
        ]
    }

    /// Hand-written xorshift*: a fixed seed replays the same city every run
    /// (no RNG dependency).
    struct Rng(u64);

    impl Rng {
        fn next(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x >> 12;
            x ^= x << 25;
            x ^= x >> 27;
            self.0 = x;
            x.wrapping_mul(0x2545_F491_4F6C_DD1D)
        }

        fn below(&mut self, bound: u64) -> u64 {
            self.next() % bound
        }
    }

    /// A random city from the same intent vocabulary, kept off the far sides
    /// of other avenues so no drag slides (D3), and kept one tile inside the
    /// map edges so both mirrors fit.
    fn random_city_intents(seed: u64) -> Vec<GameIntent> {
        let mut rng = Rng(seed);
        let mut intents = Vec::new();
        let mut avenue_rows: Vec<i32> = Vec::new();
        let mut avenue_columns: Vec<i32> = Vec::new();
        for step in 0..30u64 {
            match rng.below(8) {
                0..=3 => {
                    let presets = [
                        RoadPreset::TwoWay,
                        RoadPreset::OneWay,
                        RoadPreset::DualBidirectional,
                        RoadPreset::DualBus,
                    ];
                    let preset = presets[rng.below(4) as usize];
                    let avenue =
                        matches!(preset, RoadPreset::DualBidirectional | RoadPreset::DualBus);
                    let length = 3 + rng.below(6) as i32;
                    if rng.below(2) == 0 {
                        let mut y = 1 + rng.below(16) as i32;
                        for _ in 0..20 {
                            let free =
                                !avenue || avenue_rows.iter().all(|row| i32::abs(row - y) >= 3);
                            if free {
                                break;
                            }
                            y = 1 + rng.below(16) as i32;
                        }
                        if avenue {
                            avenue_rows.push(y);
                        }
                        let start = 1 + rng.below((26 - length) as u64) as i32;
                        intents.push(line(
                            (start..=(start + length)).map(|x| point(x, y)).collect(),
                            preset,
                        ));
                    } else {
                        let mut x = 1 + rng.below(25) as i32;
                        for _ in 0..20 {
                            let free = !avenue
                                || avenue_columns.iter().all(|column| {
                                    i32::abs(column - x) >= 3 && i32::abs(column - (x + 1)) >= 3
                                });
                            if free {
                                break;
                            }
                            x = 1 + rng.below(25) as i32;
                        }
                        if avenue {
                            avenue_columns.push(x);
                        }
                        let start = 1 + rng.below((16 - length) as u64) as i32;
                        intents.push(line(
                            (start..=(start + length)).map(|y| point(x, y)).collect(),
                            preset,
                        ));
                    }
                }
                4..=5 => {
                    let size = if step % 2 == 0 {
                        RoundaboutSize::Compact2x2
                    } else {
                        RoundaboutSize::Standard3x3
                    };
                    let width = roundabout_width(size);
                    intents.push(GameIntent::PlaceRoundabout {
                        origin: point(
                            1 + rng.below((26 - width) as u64) as i32,
                            1 + rng.below((16 - width) as u64) as i32,
                        ),
                        size,
                    });
                }
                6 => {
                    let y = 2 + rng.below(15) as i32;
                    let start = 2 + rng.below(20) as i32;
                    intents.push(GameIntent::RemoveAtTiles {
                        points: vec![point(start, y), point(start + 1, y)],
                    });
                }
                _ => {
                    let start = point(1 + rng.below(22) as i32, 1 + rng.below(14) as i32);
                    intents.push(GameIntent::PaintAreaRectangle {
                        area: format!("zone-{step}"),
                        start,
                        end: Point {
                            x: start.x + 1 + rng.below(3) as i32,
                            y: start.y + 1 + rng.below(2) as i32,
                        },
                    });
                }
            }
        }
        intents
    }

    struct MirrorCounts {
        applied: usize,
        junction_controls: Vec<crate::model::JunctionControl>,
        roundabouts: usize,
        states: usize,
        transitions: usize,
        trips: usize,
        trips_with_way: usize,
    }

    /// Build the same intent list once on the right and mirrored on the left,
    /// and require the answers, prices, tiles, structures, full driving-step
    /// set and sampled road-to-road trips to match.
    fn assert_city_mirrors(label: &str, intents: &[GameIntent], trip_count: usize) -> MirrorCounts {
        let mut right = mirror_engine("right");
        let mut left = mirror_engine("left");
        let mut applied = 0usize;
        for intent in intents {
            let right_answer = right.dispatch(intent.clone());
            let left_answer = left.dispatch(mirror_intent(intent));
            assert_eq!(
                right_answer.applied,
                left_answer.applied,
                "{label}: intent {intent:?} must get the mirrored answer, got right {:?} left {:?}",
                (right_answer.applied, right_answer.rejection),
                (left_answer.applied, left_answer.rejection)
            );
            if right_answer.applied {
                applied += 1;
            }
        }
        assert_eq!(
            right.snapshot().budget,
            left.snapshot().budget,
            "{label}: the mirrored city must cost the same"
        );

        let right_snapshot = right.snapshot();
        let left_snapshot = left.snapshot();
        assert_eq!(i32::from(right_snapshot.map.width), WIDTH);
        assert_eq!(
            right_snapshot.map.driving_side,
            crate::model::DrivingSide::Right
        );
        assert_eq!(
            left_snapshot.map.driving_side,
            crate::model::DrivingSide::Left
        );

        // Every tile: kind, arrows, connections, structure presence, avenue
        // side, bus-lane mark, zoning and track mirror. Structure ids are
        // coordinate hashes, so only their presence is compared per tile.
        for tile in &right_snapshot.map.tiles {
            let mirrored_position = mirror_point(point(tile.x, tile.y));
            let mirrored = left_snapshot
                .map
                .tile(mirrored_position)
                .unwrap_or_else(|| panic!("{label}: missing mirrored tile {mirrored_position:?}"));
            let context =
                |what: &str| format!("{label}: tile {:?} vs {:?}: {what}", tile, mirrored);
            assert_eq!(tile.kind, mirrored.kind, "{}", context("kind"));
            assert_eq!(
                tile.one_way.map(mirror_heading),
                mirrored.one_way,
                "{}",
                context("one_way")
            );
            let right_connections: BTreeSet<u8> = tile
                .road_connections
                .iter()
                .map(|heading| heading_rank(mirror_heading(*heading)))
                .collect();
            let left_connections: BTreeSet<u8> = mirrored
                .road_connections
                .iter()
                .map(|heading| heading_rank(*heading))
                .collect();
            assert_eq!(
                right_connections,
                left_connections,
                "{}",
                context("connections")
            );
            assert_eq!(
                tile.road_structure_id.is_some(),
                mirrored.road_structure_id.is_some(),
                "{}",
                context("structure presence")
            );
            assert_eq!(
                tile.avenue_side.map(mirror_heading),
                mirrored.avenue_side,
                "{}",
                context("avenue_side")
            );
            assert_eq!(tile.bus_lane, mirrored.bus_lane, "{}", context("bus_lane"));
            assert_eq!(tile.area, mirrored.area, "{}", context("zoning"));
            assert_eq!(tile.has_track, mirrored.has_track, "{}", context("track"));
        }

        // Structures: mirrored footprints, mirrored ports, the same control.
        assert_eq!(
            right_snapshot.map.road_structures.len(),
            left_snapshot.map.road_structures.len(),
            "{label}: structure count"
        );
        let mut junction_controls: Vec<crate::model::JunctionControl> = Vec::new();
        let mut roundabouts = 0usize;
        for structure in &right_snapshot.map.road_structures {
            if let RoadStructure::AutomaticJunction { control, .. } = structure {
                if !junction_controls.contains(control) {
                    junction_controls.push(*control);
                }
            }
            if matches!(structure, RoadStructure::Roundabout { .. }) {
                roundabouts += 1;
            }
            let mut mirrored_footprint: Vec<Point> = structure
                .footprint()
                .iter()
                .map(|point| mirror_point(*point))
                .collect();
            mirrored_footprint.sort();
            let mirrored_structure = left_snapshot
                .map
                .road_structures
                .iter()
                .find(|other| {
                    let mut footprint: Vec<Point> = other.footprint().to_vec();
                    footprint.sort();
                    footprint == mirrored_footprint
                })
                .unwrap_or_else(|| {
                    panic!("{label}: no mirrored structure at {mirrored_footprint:?}")
                });
            let context = |what: &str| {
                format!(
                    "{label}: structure {:?} vs {:?}: {what}",
                    structure.id(),
                    mirrored_structure.id()
                )
            };
            match (structure, mirrored_structure) {
                (
                    RoadStructure::AutomaticJunction {
                        control,
                        waiting_port_ids,
                        ports,
                        ..
                    },
                    RoadStructure::AutomaticJunction {
                        control: mirrored_control,
                        waiting_port_ids: mirrored_waiting,
                        ports: mirrored_ports,
                        ..
                    },
                ) => {
                    assert_eq!(control, mirrored_control, "{}", context("junction control"));
                    let mut mirrored_port_keys: Vec<_> = ports
                        .iter()
                        .map(|port| {
                            (
                                mirror_point(port.point),
                                mirror_heading(port.edge),
                                port.direction,
                            )
                        })
                        .collect();
                    mirrored_port_keys
                        .sort_by_key(|(point, edge, _)| (*point, heading_rank(*edge)));
                    let mut port_keys: Vec<_> = mirrored_ports
                        .iter()
                        .map(|port| (port.point, port.edge, port.direction))
                        .collect();
                    port_keys.sort_by_key(|(point, edge, _)| (*point, heading_rank(*edge)));
                    assert_eq!(
                        mirrored_port_keys,
                        port_keys,
                        "{}",
                        context("junction ports")
                    );
                    let waiting_of = |ids: &[String], port_list: &[crate::model::RoadPort]| {
                        ids.iter()
                            .map(|id| {
                                let port = port_list
                                    .iter()
                                    .find(|port| &port.id == id)
                                    .unwrap_or_else(|| panic!("{}", context("waiting port id")));
                                (port.point, port.edge)
                            })
                            .collect::<BTreeSet<_>>()
                    };
                    let right_waiting: BTreeSet<(Point, Heading)> =
                        waiting_of(waiting_port_ids, ports)
                            .into_iter()
                            .map(|(waiting_point, waiting_edge)| {
                                (mirror_point(waiting_point), mirror_heading(waiting_edge))
                            })
                            .collect();
                    let left_waiting = waiting_of(mirrored_waiting, mirrored_ports);
                    assert_eq!(right_waiting, left_waiting, "{}", context("waiting ports"));
                }
                (
                    RoadStructure::Roundabout { size, ports, .. },
                    RoadStructure::Roundabout {
                        size: mirrored_size,
                        ports: mirrored_ports,
                        ..
                    },
                ) => {
                    assert_eq!(size, mirrored_size, "{}", context("roundabout size"));
                    let mut mirrored_port_keys: Vec<_> = ports
                        .iter()
                        .map(|port| {
                            (
                                mirror_point(port.point),
                                mirror_heading(port.edge),
                                port.direction,
                            )
                        })
                        .collect();
                    mirrored_port_keys
                        .sort_by_key(|(point, edge, _)| (*point, heading_rank(*edge)));
                    let mut port_keys: Vec<_> = mirrored_ports
                        .iter()
                        .map(|port| (port.point, port.edge, port.direction))
                        .collect();
                    port_keys.sort_by_key(|(point, edge, _)| (*point, heading_rank(*edge)));
                    assert_eq!(
                        mirrored_port_keys,
                        port_keys,
                        "{}",
                        context("roundabout ports")
                    );
                }
                _ => panic!("{}", context("structure kinds must match")),
            }
        }

        // The full set of driving steps, both ways: every mirrored state must
        // exist with mirrored steps — same times, waits, curves — and no key
        // may be left unmatched on either side.
        let right_topology =
            RoadTopology::compile(&right_snapshot.map).expect("right mirror city must compile");
        let left_topology =
            RoadTopology::compile(&left_snapshot.map).expect("left mirror city must compile");
        assert_eq!(
            right_topology.driving_side,
            crate::model::DrivingSide::Right
        );
        assert_eq!(left_topology.driving_side, crate::model::DrivingSide::Left);
        let mut states_compared = 0usize;
        let mut transitions_compared = 0usize;
        for (state, transitions) in &right_topology.transitions {
            let mirrored_state = RoadState {
                position: mirror_point(state.position),
                incoming_heading: mirror_heading(state.incoming_heading),
            };
            let mirrored_transitions = left_topology
                .transitions
                .get(&mirrored_state)
                .unwrap_or_else(|| {
                    panic!("{label}: left topology has no state {mirrored_state:?} for {state:?}")
                });
            assert_eq!(
                transitions.len(),
                mirrored_transitions.len(),
                "{label}: state {mirrored_state:?} step count"
            );
            // Sorted by the mirrored destination, so the mirrored list lines
            // up with the left list's own order (the mirror flips x).
            let mut right_sorted: Vec<_> = transitions.iter().collect();
            right_sorted.sort_by_key(|transition| {
                (
                    transition.to.position.y,
                    WIDTH - 1 - transition.to.position.x,
                    heading_rank(mirror_heading(transition.to.incoming_heading)),
                )
            });
            let mut left_sorted: Vec<_> = mirrored_transitions.iter().collect();
            left_sorted.sort_by_key(|transition| {
                (
                    transition.to.position.y,
                    transition.to.position.x,
                    heading_rank(transition.to.incoming_heading),
                )
            });
            for (right_step, left_step) in right_sorted.iter().zip(left_sorted.iter()) {
                assert_eq!(
                    mirror_point(right_step.to.position),
                    left_step.to.position,
                    "{label}: state {mirrored_state:?} step destination"
                );
                assert_eq!(
                    mirror_heading(right_step.to.incoming_heading),
                    left_step.to.incoming_heading,
                    "{label}: state {mirrored_state:?} step arrival heading"
                );
                assert_eq!(
                    mirror_movement(right_step.movement),
                    left_step.movement,
                    "{label}: state {mirrored_state:?} step movement"
                );
                assert_eq!(
                    right_step.travel_millis, left_step.travel_millis,
                    "{label}: state {mirrored_state:?} step time"
                );
                match (&right_step.junction_wait, &left_step.junction_wait) {
                    (None, None) => {}
                    (Some(right_wait), Some(left_wait)) => {
                        assert_eq!(
                            right_wait.millis, left_wait.millis,
                            "{label}: state {mirrored_state:?} wait millis"
                        );
                        let mut right_lanes: Vec<Point> = right_wait
                            .lanes
                            .iter()
                            .map(|point| mirror_point(*point))
                            .collect();
                        right_lanes.sort();
                        let mut left_lanes: Vec<Point> = left_wait.lanes.clone();
                        left_lanes.sort();
                        assert_eq!(
                            right_lanes, left_lanes,
                            "{label}: state {mirrored_state:?} wait lanes"
                        );
                    }
                    _ => panic!("{label}: state {mirrored_state:?} wait presence"),
                }
                assert_eq!(
                    mirror_geometry(&right_step.geometry),
                    left_step.geometry,
                    "{label}: state {mirrored_state:?} step geometry"
                );
                transitions_compared += 1;
            }
            states_compared += 1;
        }
        for state in left_topology.transitions.keys() {
            let mirrored_state = RoadState {
                position: mirror_point(state.position),
                incoming_heading: mirror_heading(state.incoming_heading),
            };
            assert!(
                right_topology.transitions.contains_key(&mirrored_state),
                "{label}: right topology has no state {mirrored_state:?} for left {state:?}"
            );
        }

        // Sampled trips between road tiles, with the points and preferred
        // headings mirrored: the same ways through and the same times.
        let mut road_positions: Vec<Point> = right_topology
            .transitions
            .keys()
            .map(|state| state.position)
            .collect();
        road_positions.sort();
        road_positions.dedup();
        assert!(road_positions.len() > 1, "{label}: no road net to sample");
        let headings = canonical_headings();
        let mut trips = 0usize;
        let mut trips_with_way = 0usize;
        let mut rng = Rng(0xCAE7_05EED);
        for index in 0..trip_count {
            let from_index = rng.below(road_positions.len() as u64) as usize;
            let mut to_index = rng.below(road_positions.len() as u64) as usize;
            if to_index == from_index {
                to_index = (to_index + 1) % road_positions.len();
            }
            let from = road_positions[from_index];
            let to = road_positions[to_index];
            let from_preferred = (index % 2 == 0).then(|| headings[rng.below(4) as usize]);
            let to_preferred = (index % 4 == 1).then(|| headings[rng.below(4) as usize]);
            let right_path = right_topology.find_path_between_access_tiles(
                &right_snapshot.map,
                from,
                to,
                from_preferred,
                to_preferred,
            );
            let left_path = left_topology.find_path_between_access_tiles(
                &left_snapshot.map,
                mirror_point(from),
                mirror_point(to),
                from_preferred.map(mirror_heading),
                to_preferred.map(mirror_heading),
            );
            assert_eq!(
                right_path.is_ok(),
                left_path.is_ok(),
                "{label}: trip {from:?}->{to:?} must find the same way (mirrored \
                 {:?}->{:?}), right {:?} left {:?}",
                mirror_point(from),
                mirror_point(to),
                right_path.err(),
                left_path.err()
            );
            if let (Ok(right_path), Ok(left_path)) = (&right_path, &left_path) {
                assert!(
                    (right_path.total_travel_seconds() - left_path.total_travel_seconds()).abs()
                        < 1e-9,
                    "{}: trip {:?}->{:?} must take the mirrored time: \
                     {} vs {}",
                    label,
                    from,
                    to,
                    right_path.total_travel_seconds(),
                    left_path.total_travel_seconds()
                );
                trips_with_way += 1;
            }
            trips += 1;
        }

        eprintln!(
            "{label}: {applied} intents applied, junction controls {junction_controls:?}, \
             {roundabouts} roundabouts, {states_compared} states, \
             {transitions_compared} driving steps, {trips} trips \
             ({trips_with_way} with a way) mirrored"
        );
        MirrorCounts {
            applied,
            junction_controls,
            roundabouts,
            states: states_compared,
            transitions: transitions_compared,
            trips,
            trips_with_way,
        }
    }

    #[test]
    fn the_fixed_city_drives_the_same_way_mirrored() {
        let intents = fixed_city_intents();
        let counts = assert_city_mirrors("fixed city", &intents, FIXED_CITY_TRIPS);
        assert_eq!(
            counts.applied,
            intents.len(),
            "every fixed-city intent must apply"
        );
        assert!(
            counts
                .junction_controls
                .contains(&crate::model::JunctionControl::Lights),
            "fixed city must hold a traffic-light junction"
        );
        assert!(
            counts
                .junction_controls
                .contains(&crate::model::JunctionControl::GiveWay),
            "fixed city must hold a give-way junction"
        );
        assert_eq!(counts.roundabouts, 2, "compact and standard roundabouts");
        assert!(counts.states > 20, "fixed city rig compared too few states");
        assert!(
            counts.transitions > 200,
            "fixed city rig compared too few steps"
        );
        assert_eq!(counts.trips, FIXED_CITY_TRIPS);
        assert!(counts.trips_with_way > 0, "fixed city rig found no trips");
    }

    #[test]
    fn ten_random_cities_drive_the_same_way_mirrored() {
        let mut states = 0usize;
        let mut transitions = 0usize;
        let mut trips = 0usize;
        let mut trips_with_way = 0usize;
        for seed in 1..=RANDOM_CITIES {
            let counts = assert_city_mirrors(
                &format!("random city {seed}"),
                &random_city_intents(seed),
                RANDOM_CITY_TRIPS,
            );
            states += counts.states;
            transitions += counts.transitions;
            trips += counts.trips;
            trips_with_way += counts.trips_with_way;
        }
        assert!(transitions > 1_000, "random rig compared too few steps");
        eprintln!(
            "random cities total: {states} states, {transitions} driving steps, \
             {trips} trips ({trips_with_way} with a way)"
        );
    }
}
