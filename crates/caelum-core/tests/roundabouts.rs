use std::collections::{BTreeSet, VecDeque};

use caelum_core::model::{
    DrivingSide, EconomyPreset, GameSnapshot, Heading, MovementKind, PathGeometry, Point,
    PortDirection, RoadPort, RoadStructure, RoundaboutSize, RouteLegStatus, ServicePattern,
    TransitMode, TransitPath, TripPosition,
};
use caelum_core::preview::{RoadMutationPreviewRequest, RoutePreviewRequest};
use caelum_core::road::RoadMutation;
use caelum_core::road_topology::{RoadState, RoadTransition, BUS_TILE_MILLIS};
use caelum_core::roundabouts::{
    compile_roundabout_transitions, roundabout_structure_id, roundabout_template,
    RoundaboutTemplate, COMPACT_ROUNDABOUT_COST, STANDARD_ROUNDABOUT_COST,
};
use caelum_core::{GameEngine, GameIntent, RejectionCode, RoadPreset, SnapshotLoadError};

fn point(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn points(values: &[(i32, i32)]) -> Vec<Point> {
    values.iter().map(|(x, y)| point(*x, *y)).collect()
}

fn opposite(heading: Heading) -> Heading {
    match heading {
        Heading::North => Heading::South,
        Heading::East => Heading::West,
        Heading::South => Heading::North,
        Heading::West => Heading::East,
    }
}

fn offset(position: Point, heading: Heading) -> Point {
    match heading {
        Heading::North => point(position.x, position.y - 1),
        Heading::East => point(position.x + 1, position.y),
        Heading::South => point(position.x, position.y + 1),
        Heading::West => point(position.x - 1, position.y),
    }
}

fn heading_between(from: Point, to: Point) -> Heading {
    match (to.x - from.x, to.y - from.y) {
        (0, -1) => Heading::North,
        (1, 0) => Heading::East,
        (0, 1) => Heading::South,
        (-1, 0) => Heading::West,
        delta => panic!("fixture points are not adjacent: {delta:?}"),
    }
}

fn structure_from_template(template: &RoundaboutTemplate, ports: Vec<RoadPort>) -> RoadStructure {
    RoadStructure::Roundabout {
        id: roundabout_structure_id(template.size, template.origin),
        origin: template.origin,
        size: template.size,
        footprint: template.footprint.clone(),
        ports,
    }
}

struct CompiledTemplateTopology {
    transitions: Vec<(RoadState, RoadTransition)>,
}

impl CompiledTemplateTopology {
    fn has_circulation(&self, from: Point, to: Point) -> bool {
        self.transitions.iter().any(|(state, transition)| {
            state.position == from
                && transition.to.position == to
                && transition.movement == MovementKind::RoundaboutCirculation
        })
    }
}

fn compile_template_topology(
    template: &RoundaboutTemplate,
    driving_side: DrivingSide,
) -> CompiledTemplateTopology {
    let structure = structure_from_template(template, template.port_slots.clone());
    CompiledTemplateTopology {
        transitions: compile_roundabout_transitions(&structure, driving_side).unwrap(),
    }
}

#[derive(Clone)]
struct ApproachPort {
    arm: Heading,
    port: RoadPort,
}

struct CompiledPath {
    steps: Vec<RoadTransition>,
}

impl CompiledPath {
    fn road_steps(&self) -> &[RoadTransition] {
        &self.steps
    }

    fn movements(&self) -> impl Iterator<Item = &MovementKind> {
        self.steps.iter().map(|step| &step.movement)
    }
}

struct ApproachFixture {
    transitions: Vec<(RoadState, RoadTransition)>,
    inbound_ports: Vec<ApproachPort>,
    outbound_ports: Vec<ApproachPort>,
    minimum_uturn_circulation_steps: usize,
}

impl ApproachFixture {
    fn path(&self, entry: &ApproachPort, exit: &ApproachPort) -> Option<CompiledPath> {
        let entry_state = RoadState {
            position: entry.port.point,
            incoming_heading: opposite(entry.port.edge),
        };
        let exit_destination = offset(exit.port.point, exit.port.edge);
        let mut queue = VecDeque::new();
        for (state, transition) in &self.transitions {
            if *state == entry_state && transition.movement == MovementKind::RoundaboutEntry {
                queue.push_back((transition.to, vec![transition.clone()]));
            }
        }

        let mut visited = BTreeSet::new();
        while let Some((state, path)) = queue.pop_front() {
            if !visited.insert(state) {
                continue;
            }
            for (from, transition) in &self.transitions {
                if *from != state {
                    continue;
                }
                let mut next_path = path.clone();
                next_path.push(transition.clone());
                if transition.movement == MovementKind::RoundaboutExit
                    && transition.to.position == exit_destination
                {
                    return Some(CompiledPath { steps: next_path });
                }
                if transition.movement == MovementKind::RoundaboutCirculation {
                    queue.push_back((transition.to, next_path));
                }
            }
        }
        None
    }
}

fn ring_neighbors(template: &RoundaboutTemplate, position: Point) -> (Point, Point) {
    let index = template
        .ring
        .iter()
        .position(|candidate| *candidate == position)
        .unwrap();
    let previous = template.ring[(index + template.ring.len() - 1) % template.ring.len()];
    let next = template.ring[(index + 1) % template.ring.len()];
    (previous, next)
}

fn expected_inbound(template: &RoundaboutTemplate, port: &RoadPort) -> bool {
    let (_, next) = ring_neighbors(template, port.point);
    opposite(port.edge) == heading_between(port.point, next)
}

fn expected_outbound(template: &RoundaboutTemplate, port: &RoadPort) -> bool {
    let (previous, _) = ring_neighbors(template, port.point);
    port.edge == heading_between(previous, port.point)
}

fn approach_fixture(size: RoundaboutSize) -> ApproachFixture {
    let template = roundabout_template(size, point(4, 4), DrivingSide::Right);
    let inbound_ports: Vec<_> = template
        .port_slots
        .iter()
        .filter(|port| expected_inbound(&template, port))
        .cloned()
        .map(|port| ApproachPort {
            arm: port.edge,
            port,
        })
        .collect();
    let outbound_ports: Vec<_> = template
        .port_slots
        .iter()
        .filter(|port| expected_outbound(&template, port))
        .cloned()
        .map(|port| ApproachPort {
            arm: port.edge,
            port,
        })
        .collect();
    let captured_ports = inbound_ports
        .iter()
        .chain(&outbound_ports)
        .map(|approach| approach.port.clone())
        .collect();
    let structure = structure_from_template(&template, captured_ports);
    ApproachFixture {
        transitions: compile_roundabout_transitions(&structure, DrivingSide::Right).unwrap(),
        inbound_ports,
        outbound_ports,
        minimum_uturn_circulation_steps: match size {
            RoundaboutSize::Compact2x2 => 2,
            RoundaboutSize::Standard3x3 => 5,
        },
    }
}

fn all_four_approach_fixtures() -> Vec<ApproachFixture> {
    vec![
        approach_fixture(RoundaboutSize::Compact2x2),
        approach_fixture(RoundaboutSize::Standard3x3),
    ]
}

struct DualLaneFixture {
    inbound_port: RoadPort,
    outbound_port: RoadPort,
    compiled: Vec<(RoadState, RoadTransition)>,
}

impl DualLaneFixture {
    fn transitions(&self) -> impl Iterator<Item = &RoadTransition> {
        self.compiled.iter().map(|(_, transition)| transition)
    }
}

fn dual_lane_roundabout_fixture() -> DualLaneFixture {
    let template = roundabout_template(RoundaboutSize::Compact2x2, point(3, 3), DrivingSide::Right);
    let inbound_port = template
        .port_slots
        .iter()
        .find(|port| port.edge == Heading::North && expected_inbound(&template, port))
        .unwrap()
        .clone();
    let outbound_port = template
        .port_slots
        .iter()
        .find(|port| port.edge == Heading::North && expected_outbound(&template, port))
        .unwrap()
        .clone();
    let structure =
        structure_from_template(&template, vec![inbound_port.clone(), outbound_port.clone()]);
    DualLaneFixture {
        inbound_port,
        outbound_port,
        compiled: compile_roundabout_transitions(&structure, DrivingSide::Right).unwrap(),
    }
}

#[test]
fn compact_and_standard_templates_have_exact_owned_footprints() {
    let compact = roundabout_template(RoundaboutSize::Compact2x2, point(5, 6), DrivingSide::Right);
    assert_eq!(compact.footprint, points(&[(5, 6), (6, 6), (5, 7), (6, 7)]));
    assert!(compact.protected_island.is_empty());

    let standard =
        roundabout_template(RoundaboutSize::Standard3x3, point(5, 6), DrivingSide::Right);
    assert_eq!(standard.footprint.len(), 9);
    assert_eq!(standard.protected_island, vec![point(6, 7)]);
    assert_eq!(standard.circulation_tiles.len(), 8);
}

#[test]
fn every_ring_edge_is_counterclockwise_and_no_reverse_edge_exists() {
    for size in [RoundaboutSize::Compact2x2, RoundaboutSize::Standard3x3] {
        let template = roundabout_template(size, point(4, 4), DrivingSide::Right);
        let topology = compile_template_topology(&template, DrivingSide::Right);
        for pair in template.ring.windows(2) {
            assert!(topology.has_circulation(pair[0], pair[1]));
            assert!(!topology.has_circulation(pair[1], pair[0]));
        }
        let last = *template.ring.last().unwrap();
        let first = template.ring[0];
        assert!(topology.has_circulation(last, first));
        assert!(!topology.has_circulation(first, last));
    }
}

/// CAELUM-70 D2: on the left the ring is driven in the opposite order. The
/// compiled transitions follow the template's ring either way, and the left
/// compact ring runs clockwise — its first two steps go north, then east
/// (the right-side ring starts north, then west).
#[test]
fn left_side_roundabout_circulates_clockwise() {
    for size in [RoundaboutSize::Compact2x2, RoundaboutSize::Standard3x3] {
        let template = roundabout_template(size, point(4, 4), DrivingSide::Left);
        let topology = compile_template_topology(&template, DrivingSide::Left);
        for pair in template.ring.windows(2) {
            assert!(topology.has_circulation(pair[0], pair[1]));
            assert!(!topology.has_circulation(pair[1], pair[0]));
        }
        let last = *template.ring.last().unwrap();
        let first = template.ring[0];
        assert!(topology.has_circulation(last, first));
        assert!(!topology.has_circulation(first, last));
    }
    let compact = roundabout_template(RoundaboutSize::Compact2x2, point(4, 4), DrivingSide::Left);
    assert_eq!(
        heading_between(compact.ring[0], compact.ring[1]),
        Heading::North
    );
    assert_eq!(
        heading_between(compact.ring[1], compact.ring[2]),
        Heading::East
    );
}

#[test]
fn each_compatible_entry_can_reach_every_exit_including_its_own_arm() {
    for fixture in all_four_approach_fixtures() {
        for entry in &fixture.inbound_ports {
            for exit in &fixture.outbound_ports {
                let path = fixture.path(entry, exit).expect("compatible exit");
                assert_eq!(
                    path.road_steps().first().unwrap().movement,
                    MovementKind::RoundaboutEntry
                );
                assert_eq!(
                    path.road_steps().last().unwrap().movement,
                    MovementKind::RoundaboutExit
                );
                if entry.arm == exit.arm {
                    assert!(
                        path.movements()
                            .filter(|kind| **kind == MovementKind::RoundaboutCirculation)
                            .count()
                            >= fixture.minimum_uturn_circulation_steps
                    );
                }
            }
        }
    }
}

#[test]
fn paired_lanes_use_separate_ports_and_only_entry_adds_delay() {
    let fixture = dual_lane_roundabout_fixture();
    assert_ne!(fixture.inbound_port.id, fixture.outbound_port.id);
    let transitions = fixture.transitions();
    for transition in transitions {
        // Every roundabout transition carries one tile of street time; what
        // is left is the movement's extra.
        let extra = transition.travel_millis - BUS_TILE_MILLIS;
        match transition.movement {
            MovementKind::RoundaboutEntry => assert_eq!(extra, 750),
            MovementKind::RoundaboutCirculation | MovementKind::RoundaboutExit => {
                assert_eq!(extra, 0)
            }
            other => panic!("unexpected roundabout movement: {other:?}"),
        }
    }
}

#[test]
fn ids_ports_and_prices_are_canonical() {
    let template = roundabout_template(RoundaboutSize::Compact2x2, point(5, 6), DrivingSide::Right);
    assert_eq!(
        roundabout_structure_id(template.size, template.origin),
        "roundabout:compact2x2:5,6"
    );
    assert_eq!(template.port_slots.len(), 8);
    assert_eq!(
        template.port_slots[0].id,
        "roundabout:compact2x2:5,6:port:5,6:north"
    );
    assert!(template
        .port_slots
        .windows(2)
        .all(|ports| { (ports[0].point, ports[0].edge) < (ports[1].point, ports[1].edge) }));
    assert_eq!(COMPACT_ROUNDABOUT_COST, 1_000);
    assert_eq!(STANDARD_ROUNDABOUT_COST, 2_000);
}

fn dispatch(engine: &mut GameEngine, intent: GameIntent) {
    let result = engine.dispatch(intent);
    assert!(result.applied, "fixture dispatch should apply: {result:?}");
}

fn blank_grid() -> GameEngine {
    let mut request = caelum_core::canonical_default_request();
    let caelum_core::SandboxCreationRequest::Sandbox { template_id, .. } = &mut request else {
        unreachable!("canonical default request is a sandbox");
    };
    *template_id = "blankGrid".to_string();
    let mut engine = GameEngine::from_sandbox_request(request)
        .expect("blank grid fixture request should remain valid");
    engine.set_budget_for_test(500_000);
    engine
}

fn dual_line(engine: &mut GameEngine, points: Vec<Point>) {
    dispatch(
        engine,
        GameIntent::LayRoadLine {
            points,
            preset: RoadPreset::DualBidirectional,
        },
    );
}

fn place(engine: &mut GameEngine, origin: Point, size: RoundaboutSize) {
    dispatch(engine, GameIntent::PlaceRoundabout { origin, size });
}

fn add_stop(engine: &mut GameEngine, at: Point) -> String {
    dispatch(engine, GameIntent::AddBusStop { point: at });
    engine
        .snapshot()
        .transit
        .stops
        .iter()
        .find(|stop| stop.position == at)
        .map(|stop| stop.id.clone())
        .expect("stop must exist after placement")
}

fn stored_ports(snapshot: &GameSnapshot) -> Vec<(Point, Heading, PortDirection)> {
    let mut ports = Vec::new();
    for structure in &snapshot.map.road_structures {
        if let RoadStructure::Roundabout {
            ports: recorded, ..
        } = structure
        {
            ports.extend(recorded.iter().map(|port| {
                (
                    port.point,
                    port.edge,
                    port.direction.expect("stored port carries a direction"),
                )
            }));
        }
    }
    ports.sort_by_key(|(point, edge, _)| (*point, *edge));
    ports
}

fn assert_turnaround(snapshot: &GameSnapshot, a: Point, b: Point) {
    let across = heading_between(a, b);
    let a_tile = snapshot.map.tile(a).expect("turnaround tile exists");
    let b_tile = snapshot.map.tile(b).expect("turnaround tile exists");
    assert_eq!(a_tile.one_way, None, "turnaround tile {a:?} is two-way");
    assert_eq!(b_tile.one_way, None, "turnaround tile {b:?} is two-way");
    assert!(
        a_tile.road_connections.contains(&across),
        "turnaround tile {a:?} must gain the edge across to {b:?}"
    );
    assert!(
        b_tile.road_connections.contains(&opposite(across)),
        "turnaround tile {b:?} must gain the edge across to {a:?}"
    );
}

fn assert_connected_loop(engine: &GameEngine, first: &str, second: &str, generation: u64) {
    let response = engine.preview_route(RoutePreviewRequest {
        mode: TransitMode::Bus,
        pattern: ServicePattern::Loop,
        waypoint_ids: vec![first.to_string(), second.to_string()],
        route_id: None,
        expected_revision: None,
        generation,
    });
    assert!(
        response.rejection.is_none(),
        "the loop route must be accepted: {:?}",
        response.rejection
    );
    assert_eq!(
        response.legs.len(),
        2,
        "a loop between two stops has exactly two legs: {:?}",
        response.legs
    );
    assert!(
        response
            .legs
            .iter()
            .all(|leg| leg.status == RouteLegStatus::Connected),
        "every loop leg must be connected: {:?}",
        response.legs
    );
}

fn road_line(engine: &mut GameEngine, points: Vec<Point>) {
    dispatch(
        engine,
        GameIntent::LayRoadLine {
            points,
            preset: RoadPreset::TwoWay,
        },
    );
}

fn crossing_engine() -> GameEngine {
    let mut engine = GameEngine::new();
    road_line(&mut engine, (2..=10).map(|x| point(x, 5)).collect());
    road_line(&mut engine, (1..=9).map(|y| point(6, y)).collect());
    engine
}

fn engine_for(snapshot: &GameSnapshot, preset: EconomyPreset, budget: i32) -> GameEngine {
    let mut candidate = snapshot.clone();
    candidate.rules.economy_preset = preset;
    candidate.budget = budget;
    candidate.paused = true;
    GameEngine::from_snapshot(candidate).expect("fixture snapshot should be valid")
}

fn place_standard_roundabout() -> GameIntent {
    GameIntent::PlaceRoundabout {
        origin: point(5, 4),
        size: RoundaboutSize::Standard3x3,
    }
}

fn only_roundabout(snapshot: &caelum_core::GameSnapshot) -> &RoadStructure {
    let roundabouts: Vec<_> = snapshot
        .map
        .road_structures
        .iter()
        .filter(|structure| matches!(structure, RoadStructure::Roundabout { .. }))
        .collect();
    assert_eq!(roundabouts.len(), 1);
    roundabouts[0]
}

fn roundabout_with_id<'a>(snapshot: &'a caelum_core::GameSnapshot, id: &str) -> &'a RoadStructure {
    snapshot
        .map
        .road_structures
        .iter()
        .find(|structure| {
            matches!(structure, RoadStructure::Roundabout { .. }) && structure.id() == id
        })
        .expect("roundabout with id should exist")
}

fn only_roundabout_a(snapshot: &caelum_core::GameSnapshot) -> &RoadStructure {
    // A is the roundabout whose footprint contains (5,5).
    snapshot
        .map
        .road_structures
        .iter()
        .find(|structure| {
            matches!(structure, RoadStructure::Roundabout { .. })
                && structure.footprint().contains(&point(5, 5))
        })
        .expect("roundabout A should exist")
}

#[test]
fn compact_and_standard_charge_rust_authoritative_flat_costs() {
    for (origin, size, expected) in [
        (point(5, 5), RoundaboutSize::Compact2x2, 1_000),
        (point(9, 8), RoundaboutSize::Standard3x3, 2_000),
    ] {
        let mut engine = GameEngine::new();
        let before = engine.snapshot();
        let result = engine.dispatch(GameIntent::PlaceRoundabout { origin, size });
        assert!(result.applied, "{result:?}");
        assert_eq!(engine.snapshot().budget, before.budget - expected);
    }
}

#[test]
fn replacing_bare_roads_captures_every_crossing_boundary_connection() {
    let mut engine = crossing_engine();
    let result = engine.dispatch(place_standard_roundabout());
    assert!(result.applied, "{result:?}");
    let snapshot = engine.snapshot();
    let structure = only_roundabout(&snapshot);

    assert_eq!(
        structure.port_keys(),
        vec![
            (point(5, 5), Heading::West),
            (point(6, 4), Heading::North),
            (point(6, 6), Heading::South),
            (point(7, 5), Heading::East),
        ]
    );
    assert!(structure.footprint().iter().all(|point| {
        engine
            .snapshot()
            .map
            .tile(*point)
            .unwrap()
            .road_structure_id
            .as_deref()
            == Some(structure.id())
    }));
}

#[test]
fn complete_automatic_junction_may_be_replaced_but_partial_overlap_rejects() {
    let mut full = crossing_engine();
    assert!(full.dispatch(place_standard_roundabout()).applied);

    let mut request = caelum_core::canonical_default_request();
    let caelum_core::SandboxCreationRequest::Sandbox { template_id, .. } = &mut request else {
        unreachable!("canonical default request is a sandbox");
    };
    *template_id = "blankGrid".to_string();
    let mut partial = GameEngine::from_sandbox_request(request)
        .expect("blank grid fixture request should remain valid");
    for y in [8, 9] {
        road_line(&mut partial, (6..=13).map(|x| point(x, y)).collect());
    }
    for x in [9, 10] {
        road_line(&mut partial, (6..=11).map(|y| point(x, y)).collect());
    }
    let before = partial.snapshot();
    let result = partial.dispatch(GameIntent::PlaceRoundabout {
        origin: point(10, 8),
        size: RoundaboutSize::Compact2x2,
    });
    assert_eq!(
        result.rejection.unwrap().code,
        RejectionCode::BlockedFootprint
    );
    assert_eq!(partial.snapshot(), before);
}

#[test]
fn invalid_footprint_rejections_are_all_or_nothing() {
    let mut out_of_bounds = GameEngine::new();
    let before = out_of_bounds.snapshot();
    let result = out_of_bounds.dispatch(GameIntent::PlaceRoundabout {
        origin: point(-1, 0),
        size: RoundaboutSize::Compact2x2,
    });
    assert!(!result.applied);
    assert!(result.rejection.is_some());
    assert_eq!(out_of_bounds.snapshot(), before);

    // Origins near i32 extremes must reject before template arithmetic overflows.
    let mut overflowing = GameEngine::new();
    let before = overflowing.snapshot();
    let result = overflowing.dispatch(GameIntent::PlaceRoundabout {
        origin: point(i32::MAX, i32::MAX),
        size: RoundaboutSize::Standard3x3,
    });
    assert!(!result.applied);
    assert!(result.rejection.is_some());
    assert_eq!(overflowing.snapshot(), before);

    let mut insufficient = GameEngine::new();
    insufficient.set_budget_for_test(999);
    let before = insufficient.snapshot();
    let result = insufficient.dispatch(GameIntent::PlaceRoundabout {
        origin: point(5, 5),
        size: RoundaboutSize::Compact2x2,
    });
    assert!(!result.applied);
    assert!(result.rejection.is_some());
    assert_eq!(insufficient.snapshot(), before);

    let mut existing = GameEngine::new();
    dispatch(
        &mut existing,
        GameIntent::PlaceRoundabout {
            origin: point(5, 5),
            size: RoundaboutSize::Compact2x2,
        },
    );
    let before = existing.snapshot();
    let result = existing.dispatch(GameIntent::PlaceRoundabout {
        origin: point(5, 5),
        size: RoundaboutSize::Compact2x2,
    });
    assert!(!result.applied);
    assert!(result.rejection.is_some());
    assert_eq!(existing.snapshot(), before);
}

#[test]
fn roundabout_geometry_rejection_precedes_budget_in_both_presets() {
    let prepared = GameEngine::new().snapshot();
    let mut standard = engine_for(&prepared, EconomyPreset::Standard, 0);
    let mut creative = engine_for(&prepared, EconomyPreset::Creative, 0);
    let standard_before = standard.snapshot();
    let creative_before = creative.snapshot();
    let standard_topology = standard.road_topology_for_test().clone();
    let creative_topology = creative.road_topology_for_test().clone();
    let intent = GameIntent::PlaceRoundabout {
        origin: point(-1, 0),
        size: RoundaboutSize::Compact2x2,
    };

    let standard_result = standard.dispatch(intent.clone());
    let creative_result = creative.dispatch(intent);

    assert!(!standard_result.applied);
    assert!(!creative_result.applied);
    assert_eq!(standard_result.rejection, creative_result.rejection);
    assert_eq!(
        standard_result
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::OutOfBounds)
    );
    assert_eq!(standard.snapshot(), standard_before);
    assert_eq!(creative.snapshot(), creative_before);
    assert_eq!(standard.road_topology_for_test(), &standard_topology);
    assert_eq!(creative.road_topology_for_test(), &creative_topology);
}

#[test]
fn unsafe_port_mapping_and_structure_ownership_reject_identically_in_both_presets() {
    let mut unsafe_mapping = GameEngine::new();
    road_line(&mut unsafe_mapping, (2..=10).map(|x| point(x, 5)).collect());
    let mut unsafe_snapshot = unsafe_mapping.snapshot();
    unsafe_snapshot.map.tile_mut(point(4, 5)).unwrap().one_way = Some(Heading::North);

    let mut structure_owned = GameEngine::new();
    dispatch(
        &mut structure_owned,
        GameIntent::PlaceRoundabout {
            origin: point(5, 5),
            size: RoundaboutSize::Compact2x2,
        },
    );
    let structure_snapshot = structure_owned.snapshot();

    let mut unsafe_standard = unsafe_snapshot.clone();
    unsafe_standard.rules.economy_preset = EconomyPreset::Standard;
    unsafe_standard.budget = 10_000;
    let mut unsafe_creative = unsafe_snapshot;
    unsafe_creative.rules.economy_preset = EconomyPreset::Creative;
    unsafe_creative.budget = 10_000;
    let unsafe_standard_rejection = match caelum_core::roundabouts::place_roundabout(
        &unsafe_standard,
        point(5, 4),
        RoundaboutSize::Standard3x3,
    ) {
        Ok(_) => panic!("unsafe port mapping should reject"),
        Err(rejection) => rejection,
    };
    let unsafe_creative_rejection = match caelum_core::roundabouts::place_roundabout(
        &unsafe_creative,
        point(5, 4),
        RoundaboutSize::Standard3x3,
    ) {
        Ok(_) => panic!("unsafe port mapping should reject"),
        Err(rejection) => rejection,
    };
    assert_eq!(unsafe_standard_rejection, unsafe_creative_rejection);
    assert_eq!(
        unsafe_standard_rejection.code,
        RejectionCode::UnsafeRoundaboutPortMapping
    );

    let intent = GameIntent::PlaceRoundabout {
        origin: point(5, 5),
        size: RoundaboutSize::Compact2x2,
    };
    let mut standard = engine_for(&structure_snapshot, EconomyPreset::Standard, 10_000);
    let mut creative = engine_for(&structure_snapshot, EconomyPreset::Creative, 10_000);
    let standard_before = standard.snapshot();
    let creative_before = creative.snapshot();
    let standard_result = standard.dispatch(intent.clone());
    let creative_result = creative.dispatch(intent);

    assert!(!standard_result.applied, "{standard_result:?}");
    assert!(!creative_result.applied, "{creative_result:?}");
    assert_eq!(standard_result.rejection, creative_result.rejection);
    assert_eq!(
        standard_result.rejection.as_ref().unwrap().code,
        RejectionCode::BlockedFootprint
    );
    assert_eq!(standard.snapshot(), standard_before);
    assert_eq!(creative.snapshot(), creative_before);
}

#[test]
fn tracks_transit_nodes_and_buildings_reject_the_whole_placement() {
    let mut track = GameEngine::new();
    dispatch(&mut track, GameIntent::LayTrack { point: point(5, 5) });

    let mut node = GameEngine::new();
    dispatch(
        &mut node,
        GameIntent::LayRoadLine {
            points: points(&[(5, 6), (6, 6)]),
            preset: RoadPreset::TwoWay,
        },
    );
    dispatch(&mut node, GameIntent::AddBusStop { point: point(5, 5) });

    let mut building = GameEngine::new();
    dispatch(
        &mut building,
        GameIntent::PaintAreaRectangle {
            area: "residential".into(),
            start: point(5, 5),
            end: point(6, 5),
        },
    );
    dispatch(
        &mut building,
        GameIntent::PlaceBuilding {
            building_type: "smallHouse".into(),
            origin: point(5, 5),
            rotation: 0,
        },
    );

    for mut engine in [track, node, building] {
        let before = engine.snapshot();
        let result = engine.dispatch(GameIntent::PlaceRoundabout {
            origin: point(5, 5),
            size: RoundaboutSize::Compact2x2,
        });
        assert!(!result.applied);
        assert_eq!(
            result.rejection.unwrap().code,
            RejectionCode::BlockedFootprint
        );
        assert_eq!(engine.snapshot(), before);
    }
}

#[test]
fn placement_that_would_structure_own_a_tracked_ring_rejects_atomically() {
    let mut engine = GameEngine::new();
    let west = point(3, 4);
    let a = point(4, 4);
    let b = point(5, 4);
    let c = point(4, 5);
    let d = point(5, 5);
    let south = point(4, 6);
    road_line(&mut engine, vec![a, b, d, c, a]);
    road_line(&mut engine, vec![west, a, c, south]);
    dispatch(&mut engine, GameIntent::LayTrack { point: a });
    assert_eq!(
        engine.snapshot().map.tile(a).unwrap().road_structure_id,
        None
    );

    let before = engine.snapshot();
    let result = engine.dispatch(GameIntent::PlaceRoundabout {
        origin: b,
        size: RoundaboutSize::Compact2x2,
    });

    assert!(!result.applied, "{result:?}");
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile)
    );
    assert_eq!(
        result
            .rejection
            .as_ref()
            .and_then(|rejection| rejection.context.point),
        Some(a)
    );
    assert_eq!(engine.snapshot(), before);
}

#[test]
fn removing_any_member_removes_the_structure_once_and_never_restores_old_roads() {
    // Paint a residential area over the roundabout footprint BEFORE laying
    // roads, so the latent area is non-`None`. Without this, the latent-area
    // assertion below is a tautology (`None == None`) because `crossing_engine`
    // never paints areas. Painting first means road tiles carry the area as
    // latent state; the roundabout preserves it; removal must restore it.
    let mut engine = GameEngine::new();
    dispatch(
        &mut engine,
        GameIntent::PaintAreaRectangle {
            area: "residential".to_string(),
            start: point(5, 4),
            end: point(7, 6),
        },
    );
    road_line(&mut engine, (2..=10).map(|x| point(x, 5)).collect());
    road_line(&mut engine, (1..=9).map(|y| point(6, y)).collect());
    dispatch(&mut engine, place_standard_roundabout());
    let structure = only_roundabout(&engine.snapshot()).clone();
    let budget_after_placement = engine.snapshot().budget;
    let latent_areas: Vec<_> = structure
        .footprint()
        .iter()
        .map(|point| engine.snapshot().map.tile(*point).unwrap().area.clone())
        .collect();
    // Verify the latent areas are actually non-None (the test would be
    // vacuous otherwise).
    assert!(
        latent_areas
            .iter()
            .all(|area| area.as_deref() == Some("residential")),
        "footprint tiles should carry residential latent area, got {latent_areas:?}"
    );
    let result = engine.dispatch(GameIntent::RemoveAtTiles {
        points: vec![structure.footprint()[0], structure.footprint()[4]],
    });

    assert!(result.applied, "{result:?}");
    assert_eq!(engine.snapshot().budget, budget_after_placement);
    assert!(engine
        .snapshot()
        .map
        .road_structures
        .iter()
        .all(|candidate| candidate.id() != structure.id()));
    for (point, latent_area) in structure.footprint().iter().zip(latent_areas) {
        let snapshot = engine.snapshot();
        let tile = snapshot.map.tile(*point).unwrap();
        assert!(tile.road_structure_id.is_none());
        assert_ne!(tile.kind, "road");
        assert_eq!(tile.area, latent_area);
    }
}

#[test]
fn preview_matches_roundabout_cost_footprint_ports_and_structure() {
    let engine = crossing_engine();
    let response = engine.preview_road_mutation(RoadMutationPreviewRequest {
        generation: 41,
        mutation: RoadMutation::PlaceRoundabout {
            origin: point(5, 4),
            size: RoundaboutSize::Standard3x3,
        },
    });
    assert!(response.rejection.is_none(), "{response:?}");
    assert_eq!(response.generation, 41);
    assert_eq!(response.cost, 2_000);
    assert_eq!(
        response.changed_tiles,
        roundabout_template(RoundaboutSize::Standard3x3, point(5, 4), DrivingSide::Right).footprint
    );
    assert_eq!(response.generated_structures.len(), 1);
    assert_eq!(
        response.generated_structures[0].port_keys(),
        vec![
            (point(5, 5), Heading::West),
            (point(6, 4), Heading::North),
            (point(6, 6), Heading::South),
            (point(7, 5), Heading::East),
        ]
    );
}

#[test]
fn low_budget_roundabout_preview_rejects_standard_and_preserves_creative_without_mutation() {
    let prepared = GameEngine::new().snapshot();
    for (origin, size) in [
        (point(5, 5), RoundaboutSize::Compact2x2),
        (point(9, 8), RoundaboutSize::Standard3x3),
    ] {
        let cost = match size {
            RoundaboutSize::Compact2x2 => COMPACT_ROUNDABOUT_COST,
            RoundaboutSize::Standard3x3 => STANDARD_ROUNDABOUT_COST,
        };
        let standard = engine_for(&prepared, EconomyPreset::Standard, cost - 1);
        let creative = engine_for(&prepared, EconomyPreset::Creative, cost - 1);
        let standard_before = standard.snapshot();
        let creative_before = creative.snapshot();
        let standard_topology = standard.road_topology_for_test().clone();
        let creative_topology = creative.road_topology_for_test().clone();
        let request = |generation| RoadMutationPreviewRequest {
            generation,
            mutation: RoadMutation::PlaceRoundabout { origin, size },
        };

        let standard_response = standard.preview_road_mutation(request(61));
        let creative_response = creative.preview_road_mutation(request(62));

        let standard_rejection = standard_response.rejection.expect("budget rejection");
        assert_eq!(standard_rejection.code, RejectionCode::InsufficientBudget);
        assert_eq!(standard_rejection.context.required_budget, Some(cost));
        assert_eq!(standard_rejection.context.available_budget, Some(cost - 1));
        assert_eq!(standard_response.cost, cost);
        assert!(
            creative_response.rejection.is_none(),
            "{creative_response:?}"
        );
        assert_eq!(creative_response.cost, cost);
        assert_eq!(standard.snapshot(), standard_before);
        assert_eq!(creative.snapshot(), creative_before);
        assert_eq!(standard.road_topology_for_test(), &standard_topology);
        assert_eq!(creative.road_topology_for_test(), &creative_topology);
    }
}

#[test]
fn blocked_roundabout_preview_keeps_attempted_geometry_and_cost_without_mutation() {
    let mut engine = GameEngine::new();
    dispatch(&mut engine, GameIntent::LayTrack { point: point(5, 5) });
    let before = engine.snapshot();
    let topology = engine.road_topology_for_test().clone();
    let template =
        roundabout_template(RoundaboutSize::Standard3x3, point(5, 5), DrivingSide::Right);

    let response = engine.preview_road_mutation(RoadMutationPreviewRequest {
        generation: 42,
        mutation: RoadMutation::PlaceRoundabout {
            origin: point(5, 5),
            size: RoundaboutSize::Standard3x3,
        },
    });

    assert_eq!(
        response
            .rejection
            .as_ref()
            .map(|rejection| rejection.code.clone()),
        Some(RejectionCode::BlockedFootprint)
    );
    assert_eq!(response.changed_tiles, template.footprint);
    assert_eq!(response.cost, STANDARD_ROUNDABOUT_COST);
    assert!(matches!(
        response.generated_structures.as_slice(),
        [RoadStructure::Roundabout {
            origin,
            size: RoundaboutSize::Standard3x3,
            footprint,
            ..
        }] if *origin == point(5, 5) && *footprint == template.footprint
    ));
    assert_eq!(engine.snapshot(), before);
    assert_eq!(engine.road_topology_for_test(), &topology);
}

#[test]
fn out_of_bounds_roundabout_preview_keeps_full_off_map_footprint_and_anchor() {
    let engine = GameEngine::new();
    let before = engine.snapshot();
    let template =
        roundabout_template(RoundaboutSize::Compact2x2, point(-1, 0), DrivingSide::Right);

    let response = engine.preview_road_mutation(RoadMutationPreviewRequest {
        generation: 43,
        mutation: RoadMutation::PlaceRoundabout {
            origin: point(-1, 0),
            size: RoundaboutSize::Compact2x2,
        },
    });

    assert_eq!(
        response
            .rejection
            .as_ref()
            .map(|rejection| rejection.code.clone()),
        Some(RejectionCode::OutOfBounds)
    );
    assert_eq!(response.changed_tiles, template.footprint);
    assert_eq!(response.changed_tiles.first(), Some(&point(-1, 0)));
    assert_eq!(response.cost, COMPACT_ROUNDABOUT_COST);
    assert_eq!(response.generated_structures.len(), 1);
    assert_eq!(engine.snapshot(), before);
}

#[test]
fn unsafe_port_preview_keeps_relevant_boundary_port_and_attempted_structure() {
    let mut engine = GameEngine::new();
    road_line(&mut engine, (2..=10).map(|x| point(x, 5)).collect());
    let mut snapshot = engine.snapshot();
    snapshot.map.tile_mut(point(4, 5)).unwrap().one_way = Some(Heading::North);
    let before = snapshot.clone();
    let template =
        roundabout_template(RoundaboutSize::Standard3x3, point(5, 4), DrivingSide::Right);

    let response = caelum_core::preview::preview_road_mutation(
        &snapshot,
        RoadMutationPreviewRequest {
            generation: 44,
            mutation: RoadMutation::PlaceRoundabout {
                origin: point(5, 4),
                size: RoundaboutSize::Standard3x3,
            },
        },
    );

    assert_eq!(
        response
            .rejection
            .as_ref()
            .map(|rejection| rejection.code.clone()),
        Some(RejectionCode::UnsafeRoundaboutPortMapping)
    );
    assert_eq!(response.changed_tiles, template.footprint);
    assert_eq!(response.cost, STANDARD_ROUNDABOUT_COST);
    assert!(response.generated_structures[0]
        .port_keys()
        .contains(&(point(5, 5), Heading::West)));
    assert_eq!(snapshot, before);
}

#[test]
fn every_roundabout_owned_tile_blocks_other_infrastructure_and_zoning() {
    let mut engine = GameEngine::new();
    dispatch(
        &mut engine,
        GameIntent::PlaceRoundabout {
            origin: point(5, 4),
            size: RoundaboutSize::Standard3x3,
        },
    );
    let before = engine.snapshot();
    for intent in [
        GameIntent::LayRoad { point: point(6, 5) },
        GameIntent::LayTrack { point: point(5, 4) },
        GameIntent::AddBusStop { point: point(5, 4) },
        GameIntent::PaintAreaRectangle {
            area: "residential".into(),
            start: point(6, 5),
            end: point(6, 5),
        },
        GameIntent::PlaceBuilding {
            building_type: "smallHouse".into(),
            origin: point(6, 5),
            rotation: 0,
        },
    ] {
        let result = engine.dispatch(intent);
        assert!(!result.applied, "{result:?}");
        assert!(result.rejection.is_some());
        assert_eq!(engine.snapshot(), before);
    }
}

#[test]
fn removing_roundabout_recomputes_an_adjacent_automatic_junction_in_preview_and_commit() {
    let mut engine = GameEngine::new();
    road_line(&mut engine, (2..=10).map(|x| point(x, 5)).collect());
    road_line(&mut engine, (2..=8).map(|y| point(4, y)).collect());
    dispatch(
        &mut engine,
        GameIntent::PlaceRoundabout {
            origin: point(5, 4),
            size: RoundaboutSize::Standard3x3,
        },
    );
    let old_junction = engine
        .snapshot()
        .map
        .road_structures
        .iter()
        .find(|structure| {
            structure.is_automatic_junction() && structure.footprint().contains(&point(4, 5))
        })
        .expect("adjacent automatic junction")
        .clone();
    assert!(old_junction
        .port_keys()
        .contains(&(point(4, 5), Heading::East)));

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        generation: 52,
        mutation: RoadMutation::RemoveAtTile { point: point(6, 5) },
    });
    assert!(preview.rejection.is_none(), "{preview:?}");
    let regenerated = preview
        .generated_structures
        .iter()
        .find(|structure| {
            structure.is_automatic_junction() && structure.footprint().contains(&point(4, 5))
        })
        .expect("preview regenerates adjacent junction");
    assert_ne!(regenerated.id(), old_junction.id());
    assert!(!regenerated
        .port_keys()
        .contains(&(point(4, 5), Heading::East)));

    let committed = engine.dispatch(GameIntent::RemoveAtTile { point: point(6, 5) });
    assert!(committed.applied, "{committed:?}");
    assert!(engine
        .snapshot()
        .map
        .road_structures
        .iter()
        .all(|structure| structure.id() != old_junction.id()));
    assert_eq!(
        engine
            .snapshot()
            .map
            .tile(point(4, 5))
            .unwrap()
            .road_structure_id
            .as_deref(),
        Some(regenerated.id())
    );
}

#[test]
fn laying_an_approach_after_empty_placement_attaches_a_boundary_port() {
    let mut engine = GameEngine::new();
    dispatch(
        &mut engine,
        GameIntent::PlaceRoundabout {
            origin: point(5, 5),
            size: RoundaboutSize::Compact2x2,
        },
    );
    assert!(only_roundabout(&engine.snapshot()).ports().is_empty());

    // North of the NW footprint tile (5,5): approach (5,4) attaches south→north port.
    dispatch(&mut engine, GameIntent::LayRoad { point: point(5, 4) });

    let snapshot = engine.snapshot();
    let structure = only_roundabout(&snapshot);
    assert_eq!(structure.port_keys(), vec![(point(5, 5), Heading::North)]);
    assert!(snapshot
        .map
        .tile(point(5, 4))
        .unwrap()
        .road_connections
        .contains(&Heading::South));
    assert!(snapshot
        .map
        .tile(point(5, 5))
        .unwrap()
        .road_connections
        .contains(&Heading::North));
    assert_eq!(
        snapshot
            .map
            .tile(point(5, 5))
            .unwrap()
            .road_structure_id
            .as_deref(),
        Some(structure.id())
    );
}

#[test]
fn demolishing_an_approach_drops_the_detached_port_from_the_structure() {
    let mut engine = GameEngine::new();
    dispatch(
        &mut engine,
        GameIntent::PlaceRoundabout {
            origin: point(5, 5),
            size: RoundaboutSize::Compact2x2,
        },
    );
    dispatch(&mut engine, GameIntent::LayRoad { point: point(5, 4) });
    assert_eq!(only_roundabout(&engine.snapshot()).ports().len(), 1);

    dispatch(&mut engine, GameIntent::RemoveAtTile { point: point(5, 4) });

    let snapshot = engine.snapshot();
    assert!(only_roundabout(&snapshot).ports().is_empty());
    assert!(!snapshot
        .map
        .tile(point(5, 5))
        .unwrap()
        .road_connections
        .contains(&Heading::North));
}

#[test]
fn removing_a_roundabout_built_on_a_neighbors_approach_drops_the_stale_port() {
    let mut engine = GameEngine::new();
    dispatch(
        &mut engine,
        GameIntent::PlaceRoundabout {
            origin: point(5, 5),
            size: RoundaboutSize::Compact2x2,
        },
    );
    // Approach road on (5,4) attaches a north port to A at (5,5).
    dispatch(&mut engine, GameIntent::LayRoad { point: point(5, 4) });
    assert_eq!(
        only_roundabout(&engine.snapshot()).port_keys(),
        vec![(point(5, 5), Heading::North)]
    );

    // Build roundabout B whose footprint replaces A's approach road tile (5,4).
    // B's footprint (5,3),(6,3),(5,4),(6,4) captures a reciprocal south port at
    // (5,4) facing A's (5,5); A's existing north port now points at B's tile.
    dispatch(
        &mut engine,
        GameIntent::PlaceRoundabout {
            origin: point(5, 3),
            size: RoundaboutSize::Compact2x2,
        },
    );
    let a_id = only_roundabout_a(&engine.snapshot()).id().to_string();
    assert_eq!(
        roundabout_with_id(&engine.snapshot(), &a_id).port_keys(),
        vec![(point(5, 5), Heading::North)],
        "A's port should still target B's footprint tile while B exists"
    );

    // Remove B. Without `sync_roundabout_ports`, A's north port would remain
    // pointing at the now-empty (5,4) tile, leaving a stale port in the
    // serialized snapshot and a dangling renderer stub.
    dispatch(&mut engine, GameIntent::RemoveAtTile { point: point(5, 3) });

    let snapshot = engine.snapshot();
    assert!(
        roundabout_with_id(&snapshot, &a_id).ports().is_empty(),
        "surviving roundabout ports must be resynced after neighbor removal"
    );
    assert!(!snapshot
        .map
        .tile(point(5, 5))
        .unwrap()
        .road_connections
        .contains(&Heading::North));
    assert_eq!(snapshot.map.tile(point(5, 4)).unwrap().kind, "empty");
}

#[test]
fn approach_line_ending_at_roundabout_attaches_and_is_routable() {
    let mut engine = GameEngine::new();
    dispatch(
        &mut engine,
        GameIntent::PlaceRoundabout {
            origin: point(5, 5),
            size: RoundaboutSize::Compact2x2,
        },
    );
    // Line from further north down to the approach cell.
    road_line(&mut engine, (2..=4).map(|y| point(5, y)).collect());

    let snapshot = engine.snapshot();
    assert_eq!(
        only_roundabout(&snapshot).port_keys(),
        vec![(point(5, 5), Heading::North)]
    );
    let topology = caelum_core::road_topology::RoadTopology::compile(&snapshot.map)
        .expect("topology must compile after approach attach");
    let path = topology
        .find_path_between_access_tiles(&snapshot.map, point(5, 2), point(5, 5), None, None)
        .expect("approach must reach the attached port tile");
    assert!(path.total_travel_seconds() > 0.0);
}

/// D4: the lane direction does not matter at a single-lane road end — a
/// two-way end, a one-way arrow pointing towards the roundabout and a
/// one-way arrow pointing away all attach: the end tile and the port tile
/// gain the reciprocal edge, and the structure records the port with the
/// matching direction. The road is laid first, so the placement's
/// single-road-end branch (`is_road_end_running_at`) is what attaches.
#[test]
fn a_single_lane_road_end_attaches_two_way_towards_and_away() {
    for (name, points, preset, expected_direction) in [
        (
            "two-way",
            vec![point(5, 2), point(5, 3), point(5, 4)],
            RoadPreset::TwoWay,
            PortDirection::TwoWay,
        ),
        (
            "one-way towards",
            vec![point(5, 2), point(5, 3), point(5, 4)],
            RoadPreset::OneWay,
            PortDirection::Inbound,
        ),
        (
            "one-way away",
            vec![point(5, 4), point(5, 3), point(5, 2)],
            RoadPreset::OneWay,
            PortDirection::Outbound,
        ),
    ] {
        let mut engine = blank_grid();
        dispatch(&mut engine, GameIntent::LayRoadLine { points, preset });
        // Before the placement the dead end has no edge towards the
        // footprint — the placement is what attaches the road end.
        assert!(
            !engine
                .snapshot()
                .map
                .tile(point(5, 4))
                .unwrap()
                .road_connections
                .contains(&Heading::South),
            "{name}: before the placement the road end must not reach the roundabout"
        );
        dispatch(
            &mut engine,
            GameIntent::PlaceRoundabout {
                origin: point(5, 5),
                size: RoundaboutSize::Compact2x2,
            },
        );

        let snapshot = engine.snapshot();
        let map = &snapshot.map;
        assert!(
            map.tile(point(5, 4))
                .unwrap()
                .road_connections
                .contains(&Heading::South),
            "{name}: the road end must gain the edge towards the roundabout"
        );
        assert!(
            map.tile(point(5, 5))
                .unwrap()
                .road_connections
                .contains(&Heading::North),
            "{name}: the port tile must gain the reciprocal edge"
        );
        assert_eq!(
            stored_ports(&snapshot),
            vec![(point(5, 5), Heading::North, expected_direction)],
            "{name}: the structure must record the port with the matching direction"
        );
    }
}

#[test]
fn perpendicular_one_way_boundary_lane_rejects_with_the_complete_footprint() {
    let mut engine = GameEngine::new();
    road_line(&mut engine, (2..=10).map(|x| point(x, 5)).collect());
    let mut snapshot = engine.snapshot();
    snapshot.map.tile_mut(point(4, 5)).unwrap().one_way = Some(Heading::North);
    let before = snapshot.clone();
    let template =
        roundabout_template(RoundaboutSize::Standard3x3, point(5, 4), DrivingSide::Right);

    let rejection = match caelum_core::roundabouts::place_roundabout(
        &snapshot,
        point(5, 4),
        RoundaboutSize::Standard3x3,
    ) {
        Ok(_) => panic!("perpendicular lane is unsafe"),
        Err(rejection) => rejection,
    };
    assert_eq!(rejection.code, RejectionCode::UnsafeRoundaboutPortMapping);
    assert_eq!(rejection.context.footprint, template.footprint);
    assert_eq!(snapshot, before);
}

/// D4: a 2-Lane road end aligned with the roundabout's port positions
/// connects with both lanes, so the port edges exist in both directions and
/// a loop route across the two dead-end roads runs through the roundabout.
#[test]
fn an_aligned_dual_end_connects_with_both_lanes_and_loops_through_the_roundabout() {
    for (size, vertical_line, attached_end_tiles, joined_edges, expected_ports, stop_b) in [
        (
            RoundaboutSize::Compact2x2,
            (10..=12).map(|y| point(10, y)).collect::<Vec<_>>(),
            vec![
                (point(9, 8), Heading::West),
                (point(9, 9), Heading::East),
                (point(10, 10), Heading::South),
                (point(11, 10), Heading::North),
            ],
            vec![
                (point(9, 8), Heading::East),
                (point(9, 9), Heading::East),
                (point(10, 8), Heading::West),
                (point(10, 9), Heading::West),
                (point(10, 9), Heading::South),
                (point(11, 9), Heading::South),
            ],
            vec![
                (point(10, 8), Heading::West, PortDirection::Outbound),
                (point(10, 9), Heading::South, PortDirection::Outbound),
                (point(10, 9), Heading::West, PortDirection::Inbound),
                (point(11, 9), Heading::South, PortDirection::Inbound),
            ],
            point(9, 11),
        ),
        (
            RoundaboutSize::Standard3x3,
            (11..=13).map(|y| point(11, y)).collect::<Vec<_>>(),
            vec![
                (point(9, 8), Heading::West),
                (point(9, 9), Heading::East),
                (point(11, 11), Heading::South),
                (point(12, 11), Heading::North),
            ],
            vec![
                (point(9, 8), Heading::East),
                (point(9, 9), Heading::East),
                (point(10, 8), Heading::West),
                (point(10, 9), Heading::West),
                (point(11, 10), Heading::South),
                (point(12, 10), Heading::South),
            ],
            vec![
                (point(10, 8), Heading::West, PortDirection::Outbound),
                (point(10, 9), Heading::West, PortDirection::Inbound),
                (point(11, 10), Heading::South, PortDirection::Outbound),
                (point(12, 10), Heading::South, PortDirection::Inbound),
            ],
            point(10, 12),
        ),
    ] {
        let mut engine = blank_grid();
        dual_line(&mut engine, (4..=9).map(|x| point(x, 9)).collect());
        dual_line(&mut engine, vertical_line);
        place(&mut engine, point(10, 8), size);

        let snapshot = engine.snapshot();
        for (tile_point, heading) in &joined_edges {
            assert!(
                snapshot
                    .map
                    .tile(*tile_point)
                    .unwrap()
                    .road_connections
                    .contains(heading),
                "the aligned end must join the port: {tile_point:?} missing {heading:?}"
            );
        }
        for (end_tile, lane_arrow) in &attached_end_tiles {
            // An attached end keeps its lane arrow — the port edges join the
            // lanes to the circulation, so no turnaround is re-derived there.
            assert_eq!(
                snapshot.map.tile(*end_tile).unwrap().one_way,
                Some(*lane_arrow),
                "the attached end tile {end_tile:?} keeps its lane arrow"
            );
        }
        assert_eq!(stored_ports(&snapshot), expected_ports);

        let stop_a = add_stop(&mut engine, point(6, 10));
        let stop_b = add_stop(&mut engine, stop_b);
        assert_connected_loop(&engine, &stop_a, &stop_b, 1);
        // Commit the loop for real: a saved route carries the continuous
        // roundabout geometry (entry, circulation and exit meet at half-tile
        // midpoints), so only a committed route exercises the loader's
        // route-path validation.
        dispatch(
            &mut engine,
            GameIntent::CreateRoute {
                mode: TransitMode::Bus,
                pattern: ServicePattern::Loop,
                waypoint_ids: vec![stop_a, stop_b],
            },
        );
        let committed = engine.snapshot();
        let route = committed
            .transit
            .routes
            .last()
            .expect("committed loop route");
        assert!(
            route
                .legs
                .iter()
                .all(|leg| leg.status == RouteLegStatus::Connected),
            "every committed loop leg must be connected: {:?}",
            route.legs
        );
        let restored = GameEngine::from_snapshot(engine.snapshot_for_save())
            .expect("the city with the committed loop must load from its own snapshot");
        let restored_snapshot = restored.snapshot();
        let restored_route = restored_snapshot
            .transit
            .routes
            .last()
            .expect("restored loop route");
        assert!(
            restored_route
                .legs
                .iter()
                .all(|leg| leg.status == RouteLegStatus::Connected),
            "the restored loop must stay connected: {:?}",
            restored_route.legs
        );
    }
}

/// The compact aligned-dual-end city with its loop route committed and a
/// lane tile beside the southern stop cut, so both legs resolve
/// disconnected and retain their stored last-valid loop paths — the only
/// stored paths a restore validates, since connected legs are re-derived.
/// The fixture the route-path regression tests below hand-edit.
fn committed_loop_with_retained_last_valid_paths() -> caelum_core::GameSnapshot {
    let mut engine = blank_grid();
    dual_line(&mut engine, (4..=9).map(|x| point(x, 9)).collect());
    dual_line(&mut engine, (10..=12).map(|y| point(10, y)).collect());
    place(&mut engine, point(10, 8), RoundaboutSize::Compact2x2);
    let stop_a = add_stop(&mut engine, point(6, 10));
    let stop_b = add_stop(&mut engine, point(9, 11));
    assert_connected_loop(&engine, &stop_a, &stop_b, 1);
    dispatch(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Loop,
            waypoint_ids: vec![stop_a, stop_b],
        },
    );
    dispatch(
        &mut engine,
        GameIntent::RemoveAtTile {
            point: point(10, 11),
        },
    );
    engine.snapshot_for_save()
}

fn expect_invalid_route_legs(snapshot: caelum_core::GameSnapshot) {
    let SnapshotLoadError::InvalidSnapshot(diagnostic) = (match GameEngine::from_snapshot(snapshot)
    {
        Ok(_) => panic!("the hand-edited stored loop path must be rejected"),
        Err(error) => error,
    }) else {
        panic!("expected an invalid snapshot error");
    };
    let value: serde_json::Value = serde_json::from_str(&diagnostic).expect("diagnostic is JSON");
    assert_eq!(value["code"], serde_json::json!("invalidEntity"));
    assert_eq!(value["context"]["field"], serde_json::json!("routeLegs"));
    assert_eq!(
        value["context"]["reason"]["kind"],
        serde_json::json!("invalidStaticShape")
    );
}

/// Positive control for the hand-edited route-path regressions below: the
/// unedited fixture still loads, and its legs are the disconnected-with-
/// retained-path shape those regressions hand-edit (the cut beside the
/// southern stop keeps the loop from re-deriving as connected).
#[test]
fn the_unedited_committed_loop_fixture_loads_with_retained_paths() {
    let engine = GameEngine::from_snapshot(committed_loop_with_retained_last_valid_paths())
        .expect("the unedited fixture must load");
    let snapshot = engine.snapshot();
    let route = snapshot
        .transit
        .routes
        .last()
        .expect("committed loop route");
    assert_eq!(
        route.legs.len(),
        2,
        "the unedited fixture must carry its two committed loop legs"
    );
    assert!(
        route
            .legs
            .iter()
            .all(|leg| leg.status == RouteLegStatus::NetworkDisconnected
                && leg.last_valid_path.is_some()),
        "every unedited leg must be disconnected with a retained last-valid path"
    );
}

/// A committed loop whose stored last-valid path was hand-edited so the
/// entry step still ends at the shared midpoint but the circulation step
/// starts at its own tile centre — a half-tile gap — must be rejected on
/// restore: the per-step midpoint acceptance cannot let consecutive steps
/// drift apart, because each step must start exactly where the previous
/// step ended.
#[test]
fn a_half_tile_gap_between_entry_and_circulation_is_rejected() {
    let mut saved = committed_loop_with_retained_last_valid_paths();
    let route = saved
        .transit
        .routes
        .last_mut()
        .expect("committed loop route");
    assert_eq!(
        route.legs.len(),
        2,
        "the committed fixture must carry its two loop legs"
    );
    let mut edited_legs = 0;
    for leg in &mut route.legs {
        let Some(TransitPath::Road { steps, .. }) = leg.last_valid_path.as_mut() else {
            continue;
        };
        let Some(entry_index) = steps
            .iter()
            .position(|step| step.movement == MovementKind::RoundaboutEntry)
        else {
            continue;
        };
        let centre = TripPosition::from(steps[entry_index + 1].position);
        match &mut steps[entry_index + 1].geometry {
            PathGeometry::Line { from, .. } | PathGeometry::QuadraticBezier { from, .. } => {
                *from = centre;
            }
        }
        edited_legs += 1;
    }
    // The fixture guarantee: every committed leg's retained path carries a
    // roundabout entry, so the edit really landed instead of the regression
    // passing vacuously over untouched legs.
    assert_eq!(
        edited_legs,
        route.legs.len(),
        "the hand edit must land in every committed leg's retained path"
    );
    expect_invalid_route_legs(saved);
}

/// An out-of-range position on the step after a roundabout entry in a
/// retained last-valid path must be rejected as an invalid shape — the
/// midpoint arithmetic must not overflow on the not-yet-bounds-checked next
/// position.
#[test]
fn an_out_of_range_next_roundabout_position_is_rejected_not_overflowed() {
    let mut saved = committed_loop_with_retained_last_valid_paths();
    let route = saved
        .transit
        .routes
        .last_mut()
        .expect("committed loop route");
    let leg = route.legs.first_mut().expect("committed loop leg");
    let TransitPath::Road { steps, .. } = leg.last_valid_path.as_mut().expect("retained path")
    else {
        panic!("a disconnected loop leg retains a road path");
    };
    let entry_index = steps
        .iter()
        .position(|step| step.movement == MovementKind::RoundaboutEntry)
        .expect("the loop crosses the roundabout");
    steps[entry_index + 1].position = Point {
        x: i32::MAX,
        y: i32::MAX,
    };
    expect_invalid_route_legs(saved);
}

/// D4: a 2-Lane end with only one lane beside a port position is attached
/// neither way — attaching one lane broke the loop on that road — so the end
/// keeps its derived turnaround and no port is recorded.
#[test]
fn a_dual_end_with_only_one_lane_on_a_port_keeps_its_turnaround() {
    for size in [RoundaboutSize::Compact2x2, RoundaboutSize::Standard3x3] {
        let mut engine = blank_grid();
        dual_line(&mut engine, (4..=9).map(|x| point(x, 8)).collect());
        place(&mut engine, point(10, 8), size);

        let snapshot = engine.snapshot();
        let map = &snapshot.map;
        assert!(
            !map.tile(point(9, 8))
                .unwrap()
                .road_connections
                .contains(&Heading::East),
            "the one aligned lane must not attach alone"
        );
        assert!(
            !map.tile(point(10, 8))
                .unwrap()
                .road_connections
                .contains(&Heading::West),
            "the port tile must not gain a one-sided edge"
        );
        assert!(
            stored_ports(&snapshot).is_empty(),
            "a port needs a reciprocal edge"
        );
        assert_turnaround(&snapshot, point(9, 7), point(9, 8));
        GameEngine::from_snapshot(engine.snapshot_for_save())
            .expect("the city must load from its own snapshot");
    }
}

/// D4's both-lanes-or-neither rule is the same when the roundabout already
/// exists and the road is extended up to it: only one lane of this end meets a
/// port, so neither lane attaches and the end keeps the turnaround that makes
/// the loop preview connected. The placement-order control must behave the
/// same way.
#[test]
fn a_dual_end_extended_to_one_port_after_placement_attaches_neither() {
    for place_before_extension in [true, false] {
        let mut engine = blank_grid();
        dual_line(&mut engine, (4..=8).map(|x| point(x, 8)).collect());
        let stop_a = add_stop(&mut engine, point(6, 9));
        let stop_b = add_stop(&mut engine, point(6, 6));
        if place_before_extension {
            place(&mut engine, point(10, 8), RoundaboutSize::Compact2x2);
            dual_line(&mut engine, (8..=9).map(|x| point(x, 8)).collect());
        } else {
            dual_line(&mut engine, (8..=9).map(|x| point(x, 8)).collect());
            place(&mut engine, point(10, 8), RoundaboutSize::Compact2x2);
        }

        assert_connected_loop(&engine, &stop_a, &stop_b, 1);
        let snapshot = engine.snapshot();
        let map = &snapshot.map;
        assert!(
            !map.tile(point(9, 8))
                .unwrap()
                .road_connections
                .contains(&Heading::East),
            "the one aligned lane must not attach alone when placed in either order"
        );
        assert!(
            !map.tile(point(10, 8))
                .unwrap()
                .road_connections
                .contains(&Heading::West),
            "the port tile must not gain a one-sided edge"
        );
        assert!(
            stored_ports(&snapshot).is_empty(),
            "a port needs a reciprocal edge"
        );
        assert_turnaround(&snapshot, point(9, 7), point(9, 8));
        GameEngine::from_snapshot(engine.snapshot_for_save())
            .expect("the city must load from its own snapshot");
    }
}

/// D4: a 1-Lane end that also joins a side street still runs directly at the
/// roundabout port, so the stroke attaches it instead of disconnecting the
/// through route.
#[test]
fn a_single_lane_end_with_a_side_street_attaches_when_extended_to_a_port() {
    let mut engine = blank_grid();
    place(&mut engine, point(10, 8), RoundaboutSize::Compact2x2);
    road_line(&mut engine, (4..=7).map(|y| point(9, y)).collect());
    road_line(&mut engine, (4..=9).map(|x| point(x, 8)).collect());
    road_line(&mut engine, (12..=16).map(|x| point(x, 8)).collect());
    let stop_a = add_stop(&mut engine, point(6, 9));
    let stop_b = add_stop(&mut engine, point(14, 9));

    assert_connected_loop(&engine, &stop_a, &stop_b, 1);
    let snapshot = engine.snapshot();
    let map = &snapshot.map;
    assert!(
        map.tile(point(9, 8))
            .unwrap()
            .road_connections
            .contains(&Heading::East),
        "the side-street junction must not suppress the direct port attachment"
    );
    assert!(
        map.tile(point(10, 8))
            .unwrap()
            .road_connections
            .contains(&Heading::West),
        "the port tile must join the attached end"
    );
    assert!(stored_ports(&snapshot).contains(&(
        point(10, 8),
        Heading::West,
        PortDirection::TwoWay,
    )));
    GameEngine::from_snapshot(engine.snapshot_for_save())
        .expect("the city must load from its own snapshot");
}

/// D4's both-lanes-or-neither also holds for a short road whose bare end has
/// no turnaround (D1 denies one to a two-tile road): the lane pair still
/// counts as a pair, so the one lane that faces a port must not attach alone.
#[test]
fn a_short_dual_end_with_one_lane_on_a_port_attaches_neither() {
    for size in [RoundaboutSize::Compact2x2, RoundaboutSize::Standard3x3] {
        let mut engine = blank_grid();
        dual_line(&mut engine, vec![point(8, 8), point(9, 8)]);
        place(&mut engine, point(10, 8), size);

        let snapshot = engine.snapshot();
        let map = &snapshot.map;
        assert!(
            !map.tile(point(9, 8))
                .unwrap()
                .road_connections
                .contains(&Heading::East),
            "the port-facing lane must not attach alone"
        );
        assert!(
            !map.tile(point(10, 8))
                .unwrap()
                .road_connections
                .contains(&Heading::West),
            "the port tile must not gain a one-sided edge"
        );
        assert!(
            stored_ports(&snapshot).is_empty(),
            "a port needs a reciprocal edge"
        );
        assert_eq!(
            map.tile(point(9, 8)).unwrap().one_way,
            Some(Heading::East),
            "the short road keeps its lane arrows"
        );
        assert_eq!(
            map.tile(point(9, 7)).unwrap().one_way,
            Some(Heading::West),
            "the short road keeps its lane arrows"
        );
        GameEngine::from_snapshot(engine.snapshot_for_save())
            .expect("the city must load from its own snapshot");
    }
}

/// Pair recognition keeps the same-side rule: an unrelated opposite-direction
/// lane beside an end on the driver's left whose body extends the other way is
/// not that end's partner, so the real one-way end still attaches through the
/// single-road rule instead of the pair suppressing it as
/// both-lanes-or-neither.
#[test]
fn an_unrelated_opposite_lane_extending_the_other_way_is_not_a_lane_pair() {
    let mut engine = blank_grid();
    dispatch(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (7..=9).map(|x| point(x, 8)).collect(),
            preset: RoadPreset::OneWay,
        },
    );
    // Hand-add the unrelated westbound lane ending at (9,7) with its body to
    // the east — on the driver's left of the eastbound end at (9,8). The
    // engine refuses adjacent opposing lanes when drawn, so the arrangement
    // is built by snapshot restoration like the opposing-ends test in
    // tests/turnarounds.rs.
    let mut saved = engine.snapshot();
    for (x, connections) in [
        (9, vec![Heading::East]),
        (10, vec![Heading::East, Heading::West]),
        (11, vec![Heading::East, Heading::West]),
        (12, vec![Heading::West]),
    ] {
        let tile = saved
            .map
            .tile_mut(point(x, 7))
            .expect("blank-grid tile exists");
        tile.kind = "road".to_string();
        tile.one_way = Some(Heading::West);
        tile.road_connections = connections;
    }
    let mut engine = GameEngine::from_snapshot(saved).expect("the arrangement loads");

    place(&mut engine, point(10, 8), RoundaboutSize::Compact2x2);

    let snapshot = engine.snapshot();
    let map = &snapshot.map;
    assert!(
        map.tile(point(9, 8))
            .unwrap()
            .road_connections
            .contains(&Heading::East),
        "the real one-way end must attach through the single-road rule"
    );
    assert!(
        map.tile(point(10, 8))
            .unwrap()
            .road_connections
            .contains(&Heading::West),
        "the port tile must join the attached end"
    );
    assert_eq!(
        stored_ports(&snapshot),
        vec![(point(10, 8), Heading::West, PortDirection::Inbound)]
    );
    // The unrelated lane took no part: it keeps its own body and arrow.
    assert_eq!(
        map.tile(point(9, 7)).unwrap().road_connections,
        vec![Heading::East]
    );
    assert_eq!(map.tile(point(9, 7)).unwrap().one_way, Some(Heading::West));
    assert_eq!(
        map.tile(point(10, 7)).unwrap().road_connections,
        vec![Heading::East, Heading::West]
    );
    GameEngine::from_snapshot(engine.snapshot_for_save())
        .expect("the city must load from its own snapshot");
}

/// D4: a short two-tile dual road whose two lanes both face port positions
/// attaches both lanes — the pair recognition does not care that the road is
/// too short for a turnaround.
#[test]
fn a_short_dual_end_with_both_lanes_on_ports_attaches_both() {
    for size in [RoundaboutSize::Compact2x2, RoundaboutSize::Standard3x3] {
        let mut engine = blank_grid();
        dual_line(&mut engine, vec![point(8, 9), point(9, 9)]);
        place(&mut engine, point(10, 8), size);

        let snapshot = engine.snapshot();
        let map = &snapshot.map;
        for lane in [point(9, 8), point(9, 9)] {
            assert!(
                map.tile(lane)
                    .unwrap()
                    .road_connections
                    .contains(&Heading::East),
                "both lanes attach: {lane:?} missing East"
            );
        }
        for port in [point(10, 8), point(10, 9)] {
            assert!(
                map.tile(port)
                    .unwrap()
                    .road_connections
                    .contains(&Heading::West),
                "both ports join: {port:?} missing West"
            );
        }
        assert_eq!(
            stored_ports(&snapshot),
            vec![
                (point(10, 8), Heading::West, PortDirection::Outbound),
                (point(10, 9), Heading::West, PortDirection::Inbound),
            ]
        );
        // Attached ends keep their lane arrows — the port edges join the
        // lanes to the circulation, so no turnaround is re-derived there.
        assert_eq!(map.tile(point(9, 8)).unwrap().one_way, Some(Heading::West));
        assert_eq!(map.tile(point(9, 9)).unwrap().one_way, Some(Heading::East));
        GameEngine::from_snapshot(engine.snapshot_for_save())
            .expect("the city must load from its own snapshot");
    }
}

/// D4: roads that only pass alongside the footprint are through roads —
/// their tiles beside the ports are not road ends, so nothing attaches and
/// no port is recorded.
#[test]
fn a_road_passing_alongside_the_ports_is_not_attached() {
    for (size, stroke_y, beside_tiles) in [
        (
            RoundaboutSize::Compact2x2,
            11,
            vec![point(10, 10), point(11, 10)],
        ),
        (
            RoundaboutSize::Standard3x3,
            12,
            vec![point(10, 11), point(11, 11), point(12, 11)],
        ),
    ] {
        let mut engine = blank_grid();
        dual_line(&mut engine, (2..=18).map(|x| point(x, stroke_y)).collect());
        place(&mut engine, point(10, 8), size);

        let snapshot = engine.snapshot();
        let map = &snapshot.map;
        assert!(
            stored_ports(&snapshot).is_empty(),
            "a through road records no ports"
        );
        for tile_point in beside_tiles {
            let tile = map.tile(tile_point).unwrap();
            assert!(
                tile.road_connections.contains(&Heading::East)
                    && tile.road_connections.contains(&Heading::West)
                    && tile.road_connections.len() == 2,
                "the alongside tile {tile_point:?} stays a through tile: {tile:?}"
            );
        }
    }
}

/// D4: removing a roundabout that was placed against an aligned road end is
/// a road change — the end loses its port edges and gets its turnaround back.
#[test]
fn removing_the_roundabout_restores_the_turnaround_on_the_aligned_end() {
    for size in [RoundaboutSize::Compact2x2, RoundaboutSize::Standard3x3] {
        let mut engine = blank_grid();
        dual_line(&mut engine, (4..=9).map(|x| point(x, 9)).collect());
        place(&mut engine, point(10, 8), size);
        dispatch(
            &mut engine,
            GameIntent::RemoveAtTile {
                point: point(10, 8),
            },
        );

        let snapshot = engine.snapshot();
        assert!(
            !snapshot
                .map
                .road_structures
                .iter()
                .any(|structure| matches!(structure, RoadStructure::Roundabout { .. })),
            "the roundabout is gone"
        );
        assert!(
            !snapshot
                .map
                .tile(point(9, 8))
                .unwrap()
                .road_connections
                .contains(&Heading::East),
            "the port edge is gone with the roundabout"
        );
        assert_turnaround(&snapshot, point(9, 8), point(9, 9));
        assert_turnaround(&snapshot, point(4, 8), point(4, 9));
        GameEngine::from_snapshot(engine.snapshot_for_save())
            .expect("the city must load from its own snapshot");
    }
}
