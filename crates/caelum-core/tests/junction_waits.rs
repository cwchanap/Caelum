//! CAELUM-73: streets give way at avenues, avenues that cross get traffic
//! lights, and the wait is part of the time to cross.
//!
//! An avenue drawn along row 9 fills rows 8 and 9; one drawn along column 14
//! fills columns 14 and 15.

use caelum_core::model::{
    GameSnapshot, Heading, JunctionControl, JunctionWait, Point, RoadPathStep, RoadStructure,
    RoundaboutSize, ServicePattern, TransitMode, TransitPath,
};
use caelum_core::preview::preview_road_mutation;
use caelum_core::road::RoadMutation;
use caelum_core::road_topology::{RoadState, RoadTopology};
use caelum_core::traffic::{effective_road_path_seconds, effective_road_step_seconds, RoadFlow};
use caelum_core::{GameEngine, GameIntent, RoadMutationPreviewRequest, RoadPreset};

const STREET: RoadPreset = RoadPreset::TwoWay;
const AVENUE: RoadPreset = RoadPreset::DualBidirectional;

fn point(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn blank_grid_engine() -> GameEngine {
    blank_grid_engine_on("right")
}

fn blank_grid_engine_on(driving_side: &str) -> GameEngine {
    let mut request = caelum_core::canonical_default_request();
    let caelum_core::SandboxCreationRequest::Sandbox {
        template_id,
        driving_side: side,
        ..
    } = &mut request
    else {
        unreachable!("canonical default request is a sandbox");
    };
    *template_id = "blankGrid".to_string();
    *side = driving_side.to_string();
    GameEngine::from_sandbox_request(request).expect("blank grid builds")
}

fn dispatch(engine: &mut GameEngine, intent: GameIntent) {
    let result = engine.dispatch(intent);
    assert!(result.applied, "fixture intent should apply: {result:?}");
}

fn lay(engine: &mut GameEngine, points: Vec<Point>, preset: RoadPreset) {
    dispatch(engine, GameIntent::LayRoadLine { points, preset });
}

fn along_row(engine: &mut GameEngine, preset: RoadPreset) {
    lay(engine, (4..=25).map(|x| point(x, 9)).collect(), preset);
}

fn along_column(engine: &mut GameEngine, preset: RoadPreset) {
    lay(engine, (2..=16).map(|y| point(14, y)).collect(), preset);
}

/// A road along the row and one along the column that cross.
fn crossing(row: RoadPreset, column: RoadPreset) -> GameEngine {
    crossing_on(row, column, "right")
}

fn crossing_on(row: RoadPreset, column: RoadPreset, driving_side: &str) -> GameEngine {
    let mut engine = blank_grid_engine_on(driving_side);
    along_row(&mut engine, row);
    along_column(&mut engine, column);
    engine
}

fn controls(engine: &GameEngine) -> Vec<JunctionControl> {
    engine
        .snapshot()
        .map
        .road_structures
        .iter()
        .filter_map(|structure| match structure {
            RoadStructure::AutomaticJunction { control, .. } => Some(*control),
            RoadStructure::Roundabout { .. } => None,
        })
        .collect()
}

/// The lanes with a sign beside them: the first tile inside the only junction
/// and the side it comes in from.
fn signed_lanes(engine: &GameEngine) -> Vec<(Point, Heading)> {
    let map = engine.snapshot().map;
    let (ports, waiting) = map
        .road_structures
        .iter()
        .find_map(|structure| match structure {
            RoadStructure::AutomaticJunction {
                ports,
                waiting_port_ids,
                ..
            } => Some((ports, waiting_port_ids)),
            RoadStructure::Roundabout { .. } => None,
        })
        .expect("the map has a junction");
    let mut lanes: Vec<_> = ports
        .iter()
        .filter(|port| waiting.contains(&port.id))
        .map(|port| (port.point, port.edge))
        .collect();
    lanes.sort();
    lanes
}

/// A bus line between two new stops, there and back.
fn add_line(engine: &mut GameEngine, stops: [Point; 2]) {
    for point in stops {
        dispatch(engine, GameIntent::AddBusStop { point });
    }
    dispatch(
        engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Shuttle,
            waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
        },
    );
}

/// The wait of a vehicle that enters the junction at `position` and goes
/// straight on. `position` is the first tile inside.
fn wait_at(engine: &GameEngine, position: Point, heading: Heading) -> Option<JunctionWait> {
    RoadTopology::compile(&engine.snapshot().map)
        .expect("fixture map compiles")
        .transition_for(
            RoadState {
                position,
                incoming_heading: heading,
            },
            heading,
        )
        .unwrap_or_else(|| panic!("no way straight on at {position:?} {heading:?}"))
        .junction_wait
        .clone()
}

fn path(snapshot: &GameSnapshot, from: Point, to: Point) -> TransitPath {
    RoadTopology::compile(&snapshot.map)
        .expect("fixture map compiles")
        .find_path_between_access_tiles(&snapshot.map, from, to, None, None)
        .expect("the roads connect")
}

fn waiting_step(path: &TransitPath) -> &RoadPathStep {
    let mut waiting = path
        .road_steps()
        .iter()
        .filter(|step| step.junction_wait.is_some());
    let step = waiting.next().expect("one step waits");
    assert!(waiting.next().is_none(), "only one step waits");
    step
}

fn with_cars(tiles: &[Point], cars: u16) -> RoadFlow {
    tiles.iter().map(|tile| (*tile, cars)).collect()
}

#[test]
fn a_street_gives_way_to_an_avenue_and_the_avenue_never_waits() {
    let engine = crossing(AVENUE, STREET);

    assert_eq!(controls(&engine), [JunctionControl::GiveWay]);
    let wait = Some(JunctionWait {
        millis: 1_000,
        // The avenue's lanes that lead to the junction, one from each side.
        lanes: vec![point(13, 9), point(15, 8)],
    });
    assert_eq!(wait_at(&engine, point(14, 8), Heading::South), wait);
    assert_eq!(wait_at(&engine, point(14, 9), Heading::North), wait);
    assert_eq!(wait_at(&engine, point(14, 9), Heading::East), None);
    assert_eq!(wait_at(&engine, point(14, 8), Heading::West), None);
    let street = [
        (point(14, 8), Heading::North),
        (point(14, 9), Heading::South),
    ];
    assert_eq!(signed_lanes(&engine), street);
}

/// CAELUM-70 D2/D3: the side swaps the avenue's arrows, not who waits. The
/// street column still gives way, the avenue never waits, and the waited-for
/// lanes are where the swapped arrows now come in: on the left the avenue
/// along row 9 runs west on row 9 and east on row 8, so they enter from
/// (15, 9) and (13, 8) instead of (13, 9) and (15, 8).
#[test]
fn a_street_gives_way_to_an_avenue_on_the_left_side_too() {
    let engine = crossing_on(AVENUE, STREET, "left");

    assert_eq!(controls(&engine), [JunctionControl::GiveWay]);
    let wait = Some(JunctionWait {
        millis: 1_000,
        lanes: vec![point(13, 8), point(15, 9)],
    });
    assert_eq!(wait_at(&engine, point(14, 8), Heading::South), wait);
    assert_eq!(wait_at(&engine, point(14, 9), Heading::North), wait);
    // The avenue lanes enter from the other sides now, and never wait.
    assert_eq!(wait_at(&engine, point(14, 8), Heading::East), None);
    assert_eq!(wait_at(&engine, point(14, 9), Heading::West), None);
    let street = [
        (point(14, 8), Heading::North),
        (point(14, 9), Heading::South),
    ];
    assert_eq!(signed_lanes(&engine), street);
}

#[test]
fn every_side_waits_where_two_avenues_cross() {
    let engine = crossing(AVENUE, AVENUE);

    assert_eq!(controls(&engine), [JunctionControl::Lights]);
    // One for each side, not for the lanes that leave.
    assert_eq!(
        signed_lanes(&engine),
        [
            (point(14, 8), Heading::North),
            (point(14, 9), Heading::West),
            (point(15, 8), Heading::East),
            (point(15, 9), Heading::South),
        ]
    );
    for (position, heading) in [
        (point(14, 9), Heading::East),
        (point(15, 8), Heading::West),
        (point(14, 8), Heading::South),
        (point(15, 9), Heading::North),
    ] {
        let wait = wait_at(&engine, position, heading).expect("every side waits");
        assert_eq!(wait.millis, 3_000);
        assert_eq!(
            wait.lanes,
            [point(13, 9), point(14, 7), point(15, 10), point(16, 8)]
        );
    }
}

#[test]
fn nobody_waits_where_only_streets_meet() {
    let engine = crossing(STREET, STREET);

    assert_eq!(controls(&engine), [JunctionControl::None]);
    assert_eq!(wait_at(&engine, point(14, 9), Heading::East), None);
    assert_eq!(wait_at(&engine, point(14, 9), Heading::South), None);
}

#[test]
fn a_side_street_gives_way_at_a_t_junction() {
    let mut engine = blank_grid_engine();
    along_row(&mut engine, AVENUE);
    lay(&mut engine, (2..=8).map(|y| point(14, y)).collect(), STREET);

    assert_eq!(controls(&engine), [JunctionControl::GiveWay]);
    assert_eq!(wait_at(&engine, point(14, 8), Heading::West), None);
    let snapshot = engine.snapshot();
    let turn = path(&snapshot, point(14, 3), point(6, 8));
    assert_eq!(waiting_step(&turn).position, point(14, 8));
}

/// The corner of an avenue is a junction inside, because four lanes meet
/// there, and so is a corner where the avenue turns into a street.
#[test]
fn a_bend_has_no_wait() {
    for column in [AVENUE, STREET] {
        let mut engine = blank_grid_engine();
        lay(&mut engine, (4..=14).map(|x| point(x, 9)).collect(), AVENUE);
        lay(
            &mut engine,
            (9..=16).map(|y| point(14, y)).collect(),
            column,
        );

        assert!(!controls(&engine).is_empty(), "the corner is a junction");
        assert!(controls(&engine)
            .iter()
            .all(|control| *control == JunctionControl::None));
        let around = path(&engine.snapshot(), point(6, 9), point(14, 15));
        assert!(around
            .road_steps()
            .iter()
            .all(|step| step.junction_wait.is_none()));
    }
}

#[test]
fn the_wait_grows_with_the_traffic_it_waits_for() {
    let street = crossing(AVENUE, STREET).snapshot();
    let across = path(&street, point(14, 3), point(14, 15));
    let step = waiting_step(&across);
    let quiet = step.travel_seconds;
    // Two street tiles, then the wait.
    assert_eq!(quiet, 2.0 * 1.25 + 1.0);
    let seconds = |flow: &RoadFlow| effective_road_step_seconds(flow, step);
    assert_eq!(seconds(&RoadFlow::new()), quiet);
    // One full lane is enough, and past twelve cars it gets no longer.
    assert_eq!(seconds(&with_cars(&[point(13, 9)], 8)), quiet + 1.0);
    assert_eq!(seconds(&with_cars(&[point(13, 9)], 40)), quiet + 2.0);
    // Traffic on the street's own approach does not make it wait longer.
    assert_eq!(seconds(&with_cars(&[point(14, 7)], 40)), quiet);

    let avenue = crossing(AVENUE, AVENUE).snapshot();
    let across = path(&avenue, point(6, 9), point(23, 9));
    let step = waiting_step(&across);
    assert_eq!(step.travel_seconds, 2.0 * 0.8 + 3.0);
    let busy = effective_road_step_seconds(&with_cars(&[point(14, 7)], 12), step);
    assert!((busy - (2.0 * 0.8 + 9.0)).abs() < 1e-9);
}

#[test]
fn a_quiet_roundabout_beats_quiet_lights_until_its_ring_fills_up() {
    let mut engine = crossing(AVENUE, AVENUE);
    let (from, to) = (point(6, 9), point(23, 9));
    let lights = path(&engine.snapshot(), from, to);

    dispatch(
        &mut engine,
        GameIntent::PlaceRoundabout {
            origin: point(14, 8),
            size: RoundaboutSize::Compact2x2,
        },
    );
    assert_eq!(controls(&engine), [], "the lights are gone");
    let snapshot = engine.snapshot();
    let roundabout = path(&snapshot, from, to);
    let quiet = RoadFlow::new();
    assert!(
        effective_road_path_seconds(&quiet, &roundabout)
            < effective_road_path_seconds(&quiet, &lights)
    );

    let ring = with_cars(snapshot.map.road_structures[0].footprint(), 8);
    // The same cars inside the lights would only slow the crossing itself, so
    // the lights are compared while they are still quiet.
    assert!(
        effective_road_path_seconds(&ring, &roundabout)
            > effective_road_path_seconds(&quiet, &lights)
    );
}

/// A bus line on the street, away from the road that gets widened.
#[test]
fn widening_the_road_it_crosses_makes_a_line_take_longer() {
    let mut engine = crossing(STREET, STREET);
    add_line(&mut engine, [point(13, 3), point(13, 15)]);
    let round_trip = |engine: &GameEngine| -> f64 {
        engine.snapshot().transit.routes[0]
            .legs
            .iter()
            .map(|leg| leg.estimated_seconds.expect("the line is connected"))
            .sum()
    };
    let before = round_trip(&engine);

    along_row(&mut engine, AVENUE);

    assert_eq!(controls(&engine), [JunctionControl::GiveWay]);
    // Each way: one more street tile to cross, and one give-way.
    let extra = round_trip(&engine) - before;
    assert!((extra - 2.0).abs() < 1e-9, "one second each way: {extra}");
}

#[test]
fn a_saved_city_gets_its_junctions_worked_out_again() {
    let engine = crossing(AVENUE, STREET);
    let mut saved = engine.snapshot();
    let RoadStructure::AutomaticJunction { control, .. } = &mut saved.map.road_structures[0] else {
        panic!("the crossing is a junction");
    };
    *control = JunctionControl::None;

    let restored = GameEngine::from_snapshot(saved).expect("the city loads");

    assert_eq!(controls(&restored), [JunctionControl::GiveWay]);
}

/// The line's buses wait for one more lane but drive the same way.
#[test]
fn a_street_that_joins_the_lights_does_not_reroute_a_line() {
    let mut engine = blank_grid_engine();
    along_row(&mut engine, AVENUE);
    lay(&mut engine, (2..=9).map(|y| point(14, y)).collect(), AVENUE);
    assert_eq!(controls(&engine), [JunctionControl::Lights]);
    add_line(&mut engine, [point(7, 10), point(22, 10)]);
    let before = engine.snapshot().transit.routes[0].clone();

    let mutation = RoadMutation::LayRoadLine {
        points: (9..=16).map(|y| point(14, y)).collect(),
        preset: STREET,
    };
    let preview = preview_road_mutation(
        &engine.snapshot(),
        RoadMutationPreviewRequest {
            mutation,
            generation: 1,
        },
    );
    lay(
        &mut engine,
        (9..=16).map(|y| point(14, y)).collect(),
        STREET,
    );

    let after = engine.snapshot().transit.routes[0].clone();
    assert_ne!(after.legs, before.legs, "the wait has one more lane");
    assert_eq!(preview.route_impacts, []);
    assert_eq!(after.revision, before.revision);
}

#[test]
fn an_avenue_does_not_give_way_where_it_leaves_a_roundabout() {
    let mut engine = crossing(AVENUE, STREET);
    dispatch(
        &mut engine,
        GameIntent::PlaceRoundabout {
            origin: point(15, 8),
            size: RoundaboutSize::Compact2x2,
        },
    );

    assert_eq!(controls(&engine), [JunctionControl::GiveWay]);
    assert_eq!(wait_at(&engine, point(14, 8), Heading::West), None);
    assert_eq!(
        signed_lanes(&engine),
        [
            (point(14, 8), Heading::North),
            (point(14, 9), Heading::South),
        ]
    );
    // The roundabout can let vehicles out on both of its tiles beside the
    // junction, and the street waits for them as it does for the avenue.
    assert_eq!(
        wait_at(&engine, point(14, 8), Heading::South),
        Some(JunctionWait {
            millis: 1_000,
            lanes: vec![point(13, 9), point(15, 8), point(15, 9)],
        })
    );
}
