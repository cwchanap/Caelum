//! CAELUM-75: bus lanes on avenues.
//!
//! An avenue drawn along row 9 fills rows 8 (westbound) and 9 (eastbound); one
//! drawn along column 14 fills columns 14 (southbound) and 15 (northbound).

use caelum_core::model::{GameSnapshot, Point, RouteLegStatus, ServicePattern, TransitMode};
use caelum_core::model::{Heading, TransitPath};
use caelum_core::road::{author_scenario_road_line, RoadMutation};
use caelum_core::road_topology::RoadTopology;
use caelum_core::traffic::{
    bus_road_path_seconds, derive_road_flow, effective_road_path_seconds, RoadFlow,
};
use caelum_core::{
    GameEngine, GameIntent, RejectionCode, RoadMutationPreviewRequest, RoadMutationPreviewResponse,
    RoadPreset,
};

const STREET: RoadPreset = RoadPreset::TwoWay;
const AVENUE: RoadPreset = RoadPreset::DualBidirectional;
const BUS_AVENUE: RoadPreset = RoadPreset::DualBus;

fn point(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn row(xs: std::ops::RangeInclusive<i32>, y: i32) -> Vec<Point> {
    xs.map(|x| point(x, y)).collect()
}

fn column(x: i32, ys: std::ops::RangeInclusive<i32>) -> Vec<Point> {
    ys.map(|y| point(x, y)).collect()
}

fn blank_engine() -> GameEngine {
    let mut request = caelum_core::canonical_default_request();
    let caelum_core::SandboxCreationRequest::Sandbox { template_id, .. } = &mut request else {
        unreachable!("canonical default request is a sandbox");
    };
    *template_id = "blankGrid".to_string();
    GameEngine::from_sandbox_request(request).expect("blank grid builds")
}

fn dispatch(engine: &mut GameEngine, intent: GameIntent) {
    let result = engine.dispatch(intent);
    assert!(result.applied, "intent should apply: {result:?}");
}

fn preview(
    engine: &GameEngine,
    points: Vec<Point>,
    preset: RoadPreset,
) -> RoadMutationPreviewResponse {
    engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayRoadLine { points, preset },
        generation: 1,
    })
}

/// Lay a road and return what it cost, which the preview must have said before.
fn lay(engine: &mut GameEngine, points: Vec<Point>, preset: RoadPreset) -> i32 {
    let quote = preview(engine, points.clone(), preset);
    assert_eq!(quote.rejection, None);
    let budget = engine.snapshot().budget;
    dispatch(engine, GameIntent::LayRoadLine { points, preset });
    let cost = budget - engine.snapshot().budget;
    assert_eq!(quote.cost, cost, "the preview shows the price");
    cost
}

fn bus_lane_tiles(snapshot: &GameSnapshot) -> Vec<Point> {
    snapshot
        .map
        .tiles
        .iter()
        .filter(|tile| tile.has_bus_lane())
        .map(|tile| point(tile.x, tile.y))
        .collect()
}

fn both_rows(xs: std::ops::RangeInclusive<i32>) -> Vec<Point> {
    [row(xs.clone(), 8), row(xs, 9)].concat()
}

#[test]
fn a_drag_along_either_side_adds_the_lanes_for_100_a_tile_and_undo_takes_them_out() {
    for dragged in [9, 8] {
        let mut engine = blank_engine();
        lay(&mut engine, row(4..=25, 9), AVENUE);
        let before = engine.snapshot();

        let quote = preview(&engine, row(8..=19, dragged), BUS_AVENUE);
        let mut previewed = quote.changed_tiles.clone();
        previewed.sort_by_key(|tile| (tile.y, tile.x));
        assert_eq!(previewed, both_rows(8..=19), "dragged along row {dragged}");
        assert!(quote.authored_tiles.iter().all(|tile| tile.bus_lane));

        let cost = lay(&mut engine, row(8..=19, dragged), BUS_AVENUE);
        assert_eq!(cost, 1_200);
        assert_eq!(bus_lane_tiles(&engine.snapshot()), both_rows(8..=19));

        dispatch(&mut engine, GameIntent::UndoLastBuild);
        assert_eq!(engine.snapshot().map, before.map);
        assert_eq!(engine.snapshot().budget, before.budget);
    }
}

#[test]
fn a_drag_along_the_east_side_of_a_north_south_avenue_follows_it() {
    let mut engine = blank_engine();
    lay(&mut engine, column(14, 2..=16), AVENUE);
    assert_eq!(lay(&mut engine, column(15, 5..=9), BUS_AVENUE), 500);
    let lanes = bus_lane_tiles(&engine.snapshot());
    assert_eq!(lanes.len(), 10);
    assert!(lanes.iter().all(|tile| [14, 15].contains(&tile.x)));
}

#[test]
fn building_new_costs_300_a_tile_and_widening_a_street_200() {
    let mut engine = blank_engine();
    assert_eq!(lay(&mut engine, row(4..=15, 9), BUS_AVENUE), 12 * 300);
    // The ends turn around, so they have no bus lane.
    assert_eq!(bus_lane_tiles(&engine.snapshot()), both_rows(5..=14));

    let mut engine = blank_engine();
    lay(&mut engine, row(4..=25, 9), STREET);
    assert_eq!(lay(&mut engine, row(8..=19, 9), BUS_AVENUE), 12 * 200);
}

#[test]
fn a_plain_avenue_takes_the_lanes_out_for_free_along_either_side() {
    for dragged in [9, 8] {
        let mut engine = blank_engine();
        lay(&mut engine, row(4..=25, 9), AVENUE);
        let plain = engine.snapshot().map;
        lay(&mut engine, row(8..=19, 9), BUS_AVENUE);
        assert_eq!(lay(&mut engine, row(8..=19, dragged), AVENUE), 0);
        assert_eq!(engine.snapshot().map, plain);
    }
}

#[test]
fn lanes_that_are_there_already_cost_nothing_again() {
    let mut engine = blank_engine();
    lay(&mut engine, row(4..=25, 9), AVENUE);
    lay(&mut engine, row(8..=12, 9), BUS_AVENUE);
    let again = preview(&engine, row(8..=12, 9), BUS_AVENUE);
    assert_eq!(
        again.rejection.map(|rejection| rejection.code),
        Some(RejectionCode::InvalidRoadStroke),
        "there is nothing to build"
    );
    assert_eq!(lay(&mut engine, row(8..=19, 9), BUS_AVENUE), 7 * 100);
}

#[test]
fn a_city_without_the_money_gets_no_lanes() {
    let mut engine = blank_engine();
    lay(&mut engine, row(4..=25, 9), AVENUE);
    engine.set_budget_for_test(1_199);
    let before = engine.snapshot();
    let quote = preview(&engine, row(8..=19, 9), BUS_AVENUE);
    assert_eq!(quote.cost, 1_200);
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: row(8..=19, 9),
        preset: BUS_AVENUE,
    });
    assert_eq!(
        result.rejection.map(|rejection| rejection.code),
        Some(RejectionCode::InsufficientBudget)
    );
    assert_eq!(engine.snapshot().map, before.map);
}

/// The old end of the avenue had no bus lane, and the longer one has it there.
#[test]
fn a_longer_avenue_has_its_lanes_where_the_old_one_ended() {
    let mut engine = blank_engine();
    lay(&mut engine, row(4..=12, 9), BUS_AVENUE);
    assert_eq!(lay(&mut engine, row(13..=20, 9), BUS_AVENUE), 8 * 300);
    assert_eq!(bus_lane_tiles(&engine.snapshot()), both_rows(5..=19));
}

#[test]
fn a_tile_that_is_no_avenue_any_more_loses_its_lane() {
    let mut engine = blank_engine();
    lay(&mut engine, row(4..=25, 9), BUS_AVENUE);
    dispatch(
        &mut engine,
        GameIntent::RemoveAtTiles {
            points: row(4..=25, 8),
        },
    );
    let snapshot = engine.snapshot();
    assert!(snapshot.map.tiles.iter().all(|tile| !tile.bus_lane));
}

/// Junction tiles get no bus lane and nobody pays for one there.
#[test]
fn lanes_across_a_junction_leave_it_out_and_cost_nothing_there() {
    // Along an avenue with a crossing street, and as a new road over a street.
    for (avenue_first, cost) in [(true, 11 * 100), (false, 11 * 300)] {
        let mut engine = blank_engine();
        if avenue_first {
            lay(&mut engine, row(4..=25, 9), AVENUE);
        }
        lay(&mut engine, column(14, 3..=16), STREET);
        assert_eq!(lay(&mut engine, row(8..=19, 9), BUS_AVENUE), cost);
        let map = engine.snapshot().map;
        for junction in [point(14, 8), point(14, 9)] {
            let tile = map.tile(junction).unwrap();
            assert!(tile.road_structure_id.is_some() && !tile.bus_lane);
        }
        for lane in [point(13, 8), point(13, 9), point(15, 8), point(15, 9)] {
            assert!(map.tile(lane).unwrap().has_bus_lane(), "{lane:?}");
        }
    }
}

/// Junction tiles have no side, but a drag on them follows the avenue all the
/// same, and leaves the lanes of the other avenue alone.
#[test]
fn a_short_drag_on_a_junction_is_the_same_along_either_side() {
    // An avenue with bus lanes that ends at the plain one, and one that crosses it.
    for (end, cost) in [(8, Some(200)), (16, None)] {
        let maps = [9, 8].map(|dragged| {
            let mut engine = blank_engine();
            lay(&mut engine, row(4..=25, 9), AVENUE);
            lay(&mut engine, column(14, 2..=end), BUS_AVENUE);
            let before = bus_lane_tiles(&engine.snapshot());
            if let Some(cost) = cost {
                assert_eq!(lay(&mut engine, row(14..=15, dragged), BUS_AVENUE), cost);
            } else {
                let quote = preview(&engine, row(14..=15, dragged), BUS_AVENUE);
                assert_eq!(
                    quote.rejection.map(|rejection| rejection.code),
                    Some(RejectionCode::InvalidRoadStroke),
                    "there is nothing to build"
                );
            }
            let after = bus_lane_tiles(&engine.snapshot());
            assert!(before.iter().all(|lane| after.contains(lane)));
            engine.snapshot().map
        });
        assert_eq!(maps[0], maps[1]);
    }
}

#[test]
fn a_scenario_can_have_bus_lanes() {
    let mut map = blank_engine().snapshot().map;
    author_scenario_road_line(&mut map, &row(8..=12, 9), BUS_AVENUE);
    for tile in both_rows(8..=12) {
        assert!(map.tile(tile).unwrap().bus_lane, "{tile:?}");
    }
}

/// A junction has no bus lane. When its street goes, the avenue is whole again.
#[test]
fn the_lanes_come_back_when_a_junction_goes() {
    // A street that ends at the avenue, and one that crosses it.
    for end in [8, 16] {
        let mut engine = blank_engine();
        lay(&mut engine, row(4..=25, 9), BUS_AVENUE);
        let before = engine.snapshot().map;
        lay(&mut engine, column(14, 3..=end), STREET);
        let junction = engine.snapshot();
        assert!(!junction.map.tile(point(14, 8)).unwrap().bus_lane);
        assert_eq!(
            junction.map.tile(point(14, 9)).unwrap().bus_lane,
            end == 8,
            "the far lane only runs through a crossing when the street ends before it"
        );

        let mut street = column(14, 3..=7);
        street.extend(column(14, 10..=end));
        dispatch(&mut engine, GameIntent::RemoveAtTiles { points: street });
        assert_eq!(engine.snapshot().map, before);
    }
}

/// Both halves of the avenue come back at once here, and only one of them has
/// bus lanes on every side of it.
#[test]
fn an_avenue_never_has_its_lane_on_one_side_only() {
    let mut engine = blank_engine();
    lay(&mut engine, column(6, 3..=9), AVENUE);
    for removed in [point(6, 3), point(6, 6)] {
        dispatch(
            &mut engine,
            GameIntent::RemoveAtTiles {
                points: vec![removed],
            },
        );
    }
    lay(&mut engine, row(4..=8, 8), BUS_AVENUE);
    for points in [
        vec![point(7, 6)],
        vec![point(7, 9), point(8, 7)],
        vec![point(6, 9), point(7, 3)],
    ] {
        dispatch(&mut engine, GameIntent::RemoveAtTiles { points });
    }
    let snapshot = engine.snapshot();
    for x in [6, 7] {
        let lanes = [7, 8].map(|y| snapshot.map.tile(point(x, y)).unwrap().bus_lane);
        assert_eq!(lanes, [true, true], "x {x}");
    }
}

/// The road from one side of an avenue on row 9 to the other, eastbound.
fn drive(engine: &GameEngine, from: i32, to: i32) -> TransitPath {
    let map = engine.snapshot().map;
    RoadTopology::compile(&map)
        .expect("the map compiles")
        .find_path_between_access_tiles(
            &map,
            point(from, 9),
            point(to, 9),
            Some(Heading::East),
            Some(Heading::East),
        )
        .expect("the avenue connects")
}

/// The roads of the city with `cars` on every eastbound tile.
fn rush_hour(engine: &GameEngine, cars: u16) -> RoadFlow {
    let mut flow = derive_road_flow(&engine.snapshot());
    for tile in row(4..=25, 9) {
        flow.insert(tile, cars);
    }
    flow
}

#[test]
fn a_bus_lane_keeps_the_bus_on_time_and_leaves_half_the_room_for_cars() {
    let mut avenue = blank_engine();
    lay(&mut avenue, row(4..=25, 9), AVENUE);
    let mut bus_lanes = blank_engine();
    lay(&mut bus_lanes, row(4..=25, 9), BUS_AVENUE);
    let path = drive(&avenue, 6, 20);
    assert_eq!(drive(&bus_lanes, 6, 20), path, "the same road for everyone");

    let quiet = effective_road_path_seconds(&RoadFlow::new(), &path);
    let car = |engine, cars| effective_road_path_seconds(&rush_hour(engine, cars), &path) / quiet;
    let bus = |engine, cars| bus_road_path_seconds(&rush_hour(engine, cars), &path) / quiet;
    let close = |left: f64, right: f64| assert!((left - right).abs() < 1e-9, "{left} {right}");

    // Four cars have room on an avenue, and two beside a bus lane.
    close(car(&avenue, 4), 1.0);
    close(car(&bus_lanes, 2), 1.0);
    close(car(&bus_lanes, 3), 1.5);
    close(car(&bus_lanes, 6), 3.0);
    close(car(&bus_lanes, 30), 3.0);
    // The bus is as slow as the cars, unless it has its own lane.
    close(bus(&avenue, 12), 3.0);
    close(bus(&bus_lanes, 12), 1.0);
}

#[test]
fn a_bus_still_waits_at_the_lights() {
    let mut engine = blank_engine();
    lay(&mut engine, row(4..=25, 9), BUS_AVENUE);
    lay(&mut engine, column(14, 2..=16), AVENUE);
    let path = drive(&engine, 6, 20);
    assert!(path
        .road_steps()
        .iter()
        .any(|step| step.junction_wait.is_some()));
    let quiet = bus_road_path_seconds(&rush_hour(&engine, 0), &path);
    let busy = bus_road_path_seconds(&rush_hour(&engine, 12), &path);
    assert!(busy > quiet, "{busy} {quiet}");

    // Junctions work as on a plain avenue: with four cars on a tile nobody waits
    // longer there, although the cars drive slower beside the bus lane.
    let some_cars = rush_hour(&engine, 4);
    assert_eq!(bus_road_path_seconds(&some_cars, &path), quiet);
    assert!(effective_road_path_seconds(&some_cars, &path) > quiet);
}

/// A line that runs along an avenue whose middle gets bus lanes keeps running,
/// and only there it passes the traffic.
#[test]
fn lanes_in_the_middle_of_a_line_keep_it_running() {
    let mut engine = blank_engine();
    lay(&mut engine, row(4..=25, 9), AVENUE);
    for stop in [point(6, 10), point(22, 10)] {
        dispatch(&mut engine, GameIntent::AddBusStop { point: stop });
    }
    dispatch(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Shuttle,
            waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
        },
    );
    dispatch(
        &mut engine,
        GameIntent::AssignVehicle {
            mode: "bus".to_string(),
            line_id: "route-001".to_string(),
        },
    );
    let legs = engine.snapshot().transit.routes[0].legs.clone();

    let quote = preview(&engine, row(8..=19, 9), BUS_AVENUE);
    assert!(quote.route_impacts.is_empty(), "{:?}", quote.route_impacts);
    assert_eq!(lay(&mut engine, row(8..=19, 9), BUS_AVENUE), 1_200);
    let route = engine.snapshot().transit.routes[0].clone();
    assert_eq!(route.legs, legs);

    let path = drive(&engine, 6, 22);
    let busy = rush_hour(&engine, 12);
    let bus = bus_road_path_seconds(&busy, &path);
    let quiet = bus_road_path_seconds(&RoadFlow::new(), &path);
    let car = effective_road_path_seconds(&busy, &path);
    assert!(quiet < bus && bus < car, "{quiet} {bus} {car}");

    dispatch(&mut engine, GameIntent::SetPaused { paused: false });
    let start = engine.snapshot().transit.vehicles[0].clone();
    for _ in 0..20 {
        engine.tick(5.0);
    }
    let after = engine.snapshot();
    assert_ne!(after.transit.vehicles[0], start, "the bus drives");
    assert!(after.transit.routes[0]
        .legs
        .iter()
        .all(|leg| leg.status == RouteLegStatus::Connected));
}

/// The Traffic overlay shows a tile as full for its own room.
#[test]
fn a_tile_with_a_bus_lane_and_two_cars_looks_as_full_as_four_on_an_avenue() {
    use caelum_core::traffic::{MAX_ROAD_LOAD, ROAD_FLOW_CAPACITY};
    let full = f64::from(ROAD_FLOW_CAPACITY) / f64::from(MAX_ROAD_LOAD);
    for (preset, cars) in [(AVENUE, 4), (BUS_AVENUE, 2)] {
        let mut engine = blank_engine();
        lay(&mut engine, row(4..=25, 9), preset);
        let flow = rush_hour(&engine, cars);
        let shown = flow
            .fullness()
            .find(|(tile, _)| *tile == point(12, 9))
            .expect("there are cars");
        assert_eq!(shown.1, full);
    }
}
