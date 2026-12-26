use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap};

use crate::heading::{
    canonical_headings, heading_key, heading_rank, offset, offset_components, opposite,
};
use crate::model::{
    GameMap, Heading, LegFailureReason, MovementKind, PathGeometry, Point, RoadPathStep,
    RoadStructure, Tile, TransitPath, TripPosition,
};
use crate::rejection::{GameplayRejection, RejectionCode, RejectionContext};
use crate::roundabouts::compile_roundabout_transitions;

pub const BUS_TILE_MILLIS: u32 = 1_250;
pub const AVENUE_TILE_MILLIS: u32 = 800;
pub const RIGHT_TURN_MILLIS: u32 = 500;
pub const LEFT_TURN_MILLIS: u32 = 1_000;
pub const U_TURN_MILLIS: u32 = 2_000;
pub const ROUNDABOUT_ENTRY_MILLIS: u32 = 750;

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
    pub travel_millis: u32,
    pub stable_key: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RoadTopology {
    transitions: BTreeMap<RoadState, Vec<RoadTransition>>,
    end_piece_tiles: BTreeSet<Point>,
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
        })
    }

    #[doc(hidden)]
    #[deprecated(note = "use find_path_between_access_tiles for route finding; \
                         find_path is only retained for topology test fixtures")]
    pub fn find_path(&self, map: &GameMap, from: &Point, to: &Point) -> Option<TransitPath> {
        deterministic_dijkstra(self, map, from, to)
    }

    /// Route between two specific road access tiles without expanding either
    /// endpoint to adjacent roads. Bus lines and their estimates use this.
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
    /// the one with the lowest total `step_cost`, given the tile a step leaves.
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
        step_cost: impl Fn(Point, &RoadTransition) -> u64,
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
                    in_place_uturn_geometry(terminal, previous_exit_heading)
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
                let next_rank = rank.with_transition(state.position, transition, Ranking::Line);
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

impl RoadTransition {
    pub fn base_travel_millis(&self) -> u32 {
        self.travel_millis
            .saturating_sub(movement_extra_millis(self.movement))
    }
}

pub fn movement_extra_millis(movement: MovementKind) -> u32 {
    match movement {
        MovementKind::Straight
        | MovementKind::RoundaboutCirculation
        | MovementKind::RoundaboutExit => 0,
        MovementKind::RightTurn => RIGHT_TURN_MILLIS,
        MovementKind::LeftTurn => LEFT_TURN_MILLIS,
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
                        geometry: transition_geometry(position, incoming, destination, outgoing),
                        travel_millis: tile_step_millis(tile) + movement_extra_millis(movement),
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
                compiled.extend(compile_roundabout_transitions(&filtered)?);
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
    for entry in &ports {
        let incoming = opposite(entry.edge);
        let Some(entry_port_tile) = map.tile(entry.point) else {
            continue;
        };
        if entry_port_tile.kind != "road" || !entry_port_tile.road_connections.contains(&entry.edge)
        {
            continue;
        }
        let entry_outside = offset(entry.point, entry.edge);
        let Some(entry_tile) = map.tile(entry_outside) else {
            continue;
        };
        if entry_tile.kind != "road"
            || !entry_tile.road_connections.contains(&opposite(entry.edge))
            || !lane_accepts(entry_tile.one_way, incoming)
        {
            continue;
        }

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
                    ),
                    travel_millis: base_millis + movement_extra_millis(movement),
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
    /// Cars: the caller's cost of each step, given the tile it leaves, and then
    /// the first path found. The search works in a fixed order, so the path
    /// does not depend on the order of the tiles in memory.
    Car(&'a dyn Fn(Point, &RoadTransition) -> u64),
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

    fn with_transition(&self, from: Point, transition: &RoadTransition, ranking: Ranking) -> Self {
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
        from: Point,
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
            let next_rank = rank.with_transition(state.position, transition, Ranking::Line);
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
                rank.with_transition_to(state.position, transition, to_tile, to_preferred, ranking);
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
) -> PathGeometry {
    let movement = classify_movement(incoming, outgoing);
    let RoadStructure::AutomaticJunction { footprint, .. } = structure else {
        return transition_geometry(entry_point, incoming, exit_outside, outgoing);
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
        transition_geometry(entry_point, incoming, exit_outside, outgoing)
    }
}

fn transition_geometry(
    from: Point,
    incoming: Heading,
    to: Point,
    outgoing: Heading,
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
            // The control point bows the curve to the LEFT of the incoming
            // heading. `(dy, -dx)` is the left perpendicular of the incoming
            // direction `(dx, dy)` in screen coordinates (+x east, +y south),
            // and the `+ 0.5 * (dx, dy)` term nudges it half a tile forward so
            // the bezier apex sits ahead of `from` rather than directly beside
            // it. This keeps every U-turn curve on the same side regardless of
            // heading.
            let (dx, dy) = offset_components(incoming);
            PathGeometry::QuadraticBezier {
                from: from_position,
                control: TripPosition {
                    x: f64::from(from.x + dy) + f64::from(dx) * 0.5,
                    y: f64::from(from.y - dx) + f64::from(dy) * 0.5,
                },
                to: to_position,
            }
        }
    }
}

/// Terminal-reversal U-turn that stays on the terminal tile. Same left-bow
/// control as ordinary U-turns, but both endpoints are the terminal so vehicle
/// progress ends where the next service leg begins.
fn in_place_uturn_geometry(terminal: Point, incoming: Heading) -> PathGeometry {
    let (dx, dy) = offset_components(incoming);
    let at = TripPosition::from(terminal);
    PathGeometry::QuadraticBezier {
        from: at.clone(),
        control: TripPosition {
            x: f64::from(terminal.x + dy) + f64::from(dx) * 0.5,
            y: f64::from(terminal.y - dx) + f64::from(dy) * 0.5,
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::intent::RoadPreset;
    use crate::road::{apply_road_mutation, RoadMutation};
    use crate::state::create_initial_snapshot;

    /// Two roads from (1,4) to (6,4) that take equally long, so the search
    /// meets a tie. Each is nine tiles, and the two right turns and one left
    /// turn of the northern one cost as much as the two left turns of the
    /// southern one.
    fn two_equal_roads() -> GameMap {
        let mut state = create_initial_snapshot();
        for corners in [
            &[(1, 4), (1, 2), (4, 2), (4, 4), (6, 4)][..],
            &[(1, 4), (1, 6), (6, 6), (6, 4)],
        ] {
            for ends in corners.windows(2) {
                let (from, to) = (Point::from(ends[0]), Point::from(ends[1]));
                let length = from.x.abs_diff(to.x) + from.y.abs_diff(to.y);
                let points = (0..=length as i32)
                    .map(|step| Point {
                        x: from.x + step * (to.x - from.x).signum(),
                        y: from.y + step * (to.y - from.y).signum(),
                    })
                    .collect();
                state = apply_road_mutation(
                    &state,
                    &RoadMutation::LayRoadLine {
                        points,
                        preset: RoadPreset::TwoWay,
                    },
                )
                .expect("fixture road should apply")
                .snapshot;
            }
        }
        state.map
    }

    #[test]
    fn car_search_gives_the_same_path_with_tiles_in_another_order() {
        let map = two_equal_roads();
        let mut reordered = map.clone();
        reordered.tiles.reverse();
        let find = |map: &GameMap| {
            RoadTopology::compile(map)
                .expect("fixture topology compiles")
                .find_car_path(map, (1, 4).into(), (6, 4).into(), None, None, |_, step| {
                    u64::from(step.travel_millis)
                })
                .expect("the roads connect")
        };

        assert_eq!(find(&map).road_steps().len(), 9);
        assert_eq!(find(&map).total_travel_seconds(), 13.25);
        assert_eq!(find(&map), find(&reordered));
    }
}
