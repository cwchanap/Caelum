//! Vehicles stand at the first stop of every service leg (bus 2 s, train 3 s),
//! riders board once at the moment the stand ends, and every line number
//! counts the stands (CAELUM-74 D1/D2).

mod common;

use caelum_core::model::{
    ActiveTrip, CitizenRoutine, Point, RouteLeg, RouteLegKind, RouteLegStatus, RoutePlan,
    ServiceDirection, ServicePattern, Sim, TransitMode, TripPosition, TripPurpose, TripStatus,
};
use caelum_core::traffic::RoadFlow;
use caelum_core::transit::{
    tick_vehicles, BUS_STOP_STAND_SECONDS, BUS_TILES_PER_SECOND, METRO_STOP_STAND_SECONDS,
};
use caelum_core::trips::WAIT_PATIENCE_SECONDS;
use caelum_core::{
    clock, GameEngine, GameIntent, RoadPreset, SandboxCreationRequest, SnapshotLoadError,
};

/// A roomy blank grid: the default capital cannot cover several metro lines.
fn sandbox_engine() -> GameEngine {
    GameEngine::from_sandbox_request(SandboxCreationRequest::Sandbox {
        template_id: "blankGrid".to_string(),
        map_size: "small".to_string(),
        economy_preset: "standard".to_string(),
        starting_capital: Some(2_000_000.0),
        demand_multiplier: Some(1.0),
        driving_side: "right".to_string(),
    })
    .expect("blank-grid fixture should construct")
}

/// A two-way road along y=5 with bus stops in a row above it and a route
/// through them in order; optionally with one bus assigned.
fn bus_route_engine(stop_xs: &[i32], pattern: ServicePattern, assign: bool) -> GameEngine {
    let mut engine = sandbox_engine();
    let last = *stop_xs.last().expect("at least one stop");
    let laid = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=last).map(|x| Point { x, y: 5 }).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(laid.applied, "fixture road should apply: {laid:?}");
    let mut waypoints = Vec::new();
    for (index, x) in stop_xs.iter().enumerate() {
        let added = engine.dispatch(GameIntent::AddBusStop {
            point: Point { x: *x, y: 4 },
        });
        assert!(
            added.applied,
            "fixture stop {index} should apply: {added:?}"
        );
        waypoints.push(format!("stop-{:03}", index + 1));
    }
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern,
        waypoint_ids: waypoints,
    });
    assert!(created.applied, "fixture route should apply: {created:?}");
    if assign {
        let assigned = engine.dispatch(GameIntent::AssignVehicle {
            mode: "bus".to_string(),
            line_id: "route-001".to_string(),
        });
        assert!(
            assigned.applied,
            "fixture vehicle should apply: {assigned:?}"
        );
    }
    engine
}

fn bus_loop_engine(stop_xs: &[i32], pattern: ServicePattern) -> GameEngine {
    bus_route_engine(stop_xs, pattern, true)
}

/// A straight track with metro stations in a row, a shuttle line through them,
/// and one train assigned. Terminal reversals on a straight track are
/// zero-step, so a three-station shuttle serves four station visits per round.
fn metro_shuttle_engine(station_xs: &[i32]) -> GameEngine {
    let mut engine = sandbox_engine();
    let last = *station_xs.last().expect("at least one station");
    let laid = engine.dispatch(GameIntent::LayTrackLine {
        points: (2..=last).map(|x| Point { x, y: 4 }).collect(),
    });
    assert!(laid.applied, "fixture track should apply: {laid:?}");
    let mut waypoints = Vec::new();
    for (index, x) in station_xs.iter().enumerate() {
        let added = engine.dispatch(GameIntent::AddMetroStation {
            point: Point { x: *x, y: 4 },
        });
        assert!(
            added.applied,
            "fixture station {index} should apply: {added:?}"
        );
        waypoints.push(format!("station-{:03}", index + 1));
    }
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Metro,
        pattern: ServicePattern::Shuttle,
        waypoint_ids: waypoints,
    });
    assert!(created.applied, "fixture line should apply: {created:?}");
    let assigned = engine.dispatch(GameIntent::AssignVehicle {
        mode: "metro".to_string(),
        line_id: "metro-001".to_string(),
    });
    assert!(
        assigned.applied,
        "fixture vehicle should apply: {assigned:?}"
    );
    engine
}

fn unpaused(mut engine: GameEngine) -> GameEngine {
    let result = engine.dispatch(GameIntent::SetPaused { paused: false });
    assert!(result.applied, "unpause should apply: {result:?}");
    engine
}

fn transit_leg(
    mode: TransitMode,
    line_id: &str,
    from: Point,
    to: Point,
    board: usize,
    alight: usize,
    direction: ServiceDirection,
) -> RouteLeg {
    RouteLeg {
        mode,
        from,
        to,
        line_id: Some(line_id.to_string()),
        service_direction: Some(direction),
        board_itinerary_index: Some(board),
        alight_itinerary_index: Some(alight),
    }
}

fn walk_leg(from: Point, to: Point) -> RouteLeg {
    RouteLeg {
        mode: TransitMode::Walk,
        from,
        to,
        line_id: None,
        service_direction: None,
        board_itinerary_index: None,
        alight_itinerary_index: None,
    }
}

fn plan(legs: Vec<RouteLeg>) -> RoutePlan {
    RoutePlan {
        legs,
        estimated_seconds: 60.0,
    }
}

/// The citizen behind a hand-seeded trip; the trip owns the citizen, so no
/// next activity is scheduled. `sim_id` is canonical (`sim-001` style).
fn rider_sim(sim_id: &str, position: Point) -> Sim {
    Sim {
        id: sim_id.to_string(),
        home: position,
        position,
        routine: CitizenRoutine::Student,
        next_activity: None,
    }
}

/// A rider already standing at `stop`, waiting for `line_id` to depart from
/// it on visit `board`, riding to `alight_stop` on visit `alight`. `sim_id`
/// is canonical (`sim-001` style) and also serves as the trip id.
#[allow(clippy::too_many_arguments)]
fn waiting_rider(
    trip_label: &str,
    sim_id: &str,
    mode: TransitMode,
    line_id: &str,
    stop: Point,
    board: usize,
    alight: usize,
    alight_stop: Point,
    patience: f64,
    direction: ServiceDirection,
) -> ActiveTrip {
    ActiveTrip {
        used_transit: false,
        id: trip_label.to_string(),
        sim_id: sim_id.to_string(),
        purpose: TripPurpose::CommuteOutbound,
        origin: stop,
        destination: alight_stop,
        position: stop.into(),
        status: TripStatus::Waiting,
        deadline: f64::MAX,
        route_plan: Some(plan(vec![transit_leg(
            mode,
            line_id,
            stop,
            alight_stop,
            board,
            alight,
            direction,
        )])),
        current_leg_index: 0,
        patience_remaining: patience,
        current_leg_wait_seconds: 0.0,
        private_car_trip: None,
    }
}

#[allow(clippy::too_many_arguments)]
fn waiting_bus_rider(
    trip_label: &str,
    sim_id: &str,
    line_id: &str,
    stop: Point,
    board: usize,
    alight: usize,
    alight_stop: Point,
    patience: f64,
) -> ActiveTrip {
    waiting_rider(
        trip_label,
        sim_id,
        TransitMode::Bus,
        line_id,
        stop,
        board,
        alight,
        alight_stop,
        patience,
        ServiceDirection::Loop,
    )
}

/// A rider west of `stop` (20 s per tile on foot), walking there before
/// boarding `line_id` at its first stop.
fn walking_bus_rider(
    trip_label: &str,
    sim_id: &str,
    line_id: &str,
    stop: Point,
    alight_stop: Point,
    start_x: f64,
) -> ActiveTrip {
    let start = TripPosition {
        x: start_x,
        y: f64::from(stop.y),
    };
    ActiveTrip {
        used_transit: false,
        id: trip_label.to_string(),
        sim_id: sim_id.to_string(),
        purpose: TripPurpose::CommuteOutbound,
        origin: Point {
            x: start_x as i32,
            y: stop.y,
        },
        destination: alight_stop,
        position: start,
        status: TripStatus::Walking,
        deadline: f64::MAX,
        route_plan: Some(plan(vec![
            walk_leg(
                Point {
                    x: start_x as i32,
                    y: stop.y,
                },
                stop,
            ),
            transit_leg(
                TransitMode::Bus,
                line_id,
                stop,
                alight_stop,
                0,
                0,
                ServiceDirection::Loop,
            ),
        ])),
        current_leg_index: 0,
        patience_remaining: WAIT_PATIENCE_SECONDS,
        current_leg_wait_seconds: 0.0,
        private_car_trip: None,
    }
}

fn published_round_trip(engine: &GameEngine, route_index: usize) -> f64 {
    engine.snapshot().transit.routes[route_index]
        .service_metrics
        .as_ref()
        .expect("a line with resolvable legs publishes service metrics")
        .round_trip_seconds
}

fn leg_travel_seconds(engine: &GameEngine, route_index: usize) -> f64 {
    engine.snapshot().transit.routes[route_index]
        .legs
        .iter()
        .filter_map(|leg| leg.current_path.as_ref())
        .map(|path| path.total_travel_seconds())
        .sum()
}

#[test]
fn a_bus_stands_2s_and_a_train_3s_then_leaves() {
    // Bus: two service legs of 10 tiles (12.5 s) each.
    let state = bus_loop_engine(&[2, 12], ServicePattern::Loop).snapshot();
    let flow = RoadFlow::new();

    let after_one = tick_vehicles(&state, &flow, 1.0);
    assert_eq!(after_one.transit.vehicles[0].stood_seconds, 1.0);
    assert_eq!(after_one.transit.vehicles[0].step_progress, 0.0);

    let after_two = tick_vehicles(&after_one, &flow, 1.0);
    assert_eq!(
        after_two.transit.vehicles[0].stood_seconds,
        BUS_STOP_STAND_SECONDS
    );
    assert_eq!(after_two.transit.vehicles[0].step_progress, 0.0);
    assert_eq!(after_two.transit.vehicles[0].itinerary_index, 0);

    let moving = tick_vehicles(&after_two, &flow, 0.5);
    assert_eq!(
        moving.transit.vehicles[0].stood_seconds,
        BUS_STOP_STAND_SECONDS
    );
    assert!(
        (moving.transit.vehicles[0].step_progress - 0.5 * BUS_TILES_PER_SECOND).abs() < 1e-9,
        "the bus leaves once its 2 s stand is done"
    );

    // Train: the stand is 3 s.
    let state = metro_shuttle_engine(&[2, 6]).snapshot();
    let after_two = tick_vehicles(&state, &flow, 2.0);
    assert_eq!(after_two.transit.vehicles[0].stood_seconds, 2.0);
    assert_eq!(after_two.transit.vehicles[0].step_progress, 0.0);
    let after_three = tick_vehicles(&after_two, &flow, 1.0);
    assert_eq!(
        after_three.transit.vehicles[0].stood_seconds,
        METRO_STOP_STAND_SECONDS
    );
    assert_eq!(after_three.transit.vehicles[0].step_progress, 0.0);
    let moving = tick_vehicles(&after_three, &flow, 0.5);
    assert_eq!(
        moving.transit.vehicles[0].stood_seconds,
        METRO_STOP_STAND_SECONDS
    );
    assert!(
        moving.transit.vehicles[0].step_progress > 0.0,
        "the train leaves once its 3 s stand is done"
    );
}

#[test]
fn a_loop_with_4_stops_and_a_shuttle_with_3_stops_stand_4_times_per_round() {
    // Four stops in a row: four service legs, each starting with a 2 s stand.
    let engine = bus_loop_engine(&[2, 5, 8, 11], ServicePattern::Loop);
    let travel = leg_travel_seconds(&engine, 0);
    let round_trip = published_round_trip(&engine, 0);
    assert!(
        (round_trip - (travel + 4.0 * BUS_STOP_STAND_SECONDS)).abs() < 1e-9,
        "four loop legs stand four times per round: {round_trip} vs travel {travel} + 4 stands"
    );

    // Three stations on a shuttle: four service legs (two reversals are
    // zero-step turns), each service leg starting with a 3 s stand.
    let engine = metro_shuttle_engine(&[2, 6, 10]);
    let line = &engine.snapshot().transit.metro_lines[0];
    assert_eq!(
        line.legs
            .iter()
            .filter(|leg| leg.kind == RouteLegKind::Service)
            .count(),
        4,
        "a three-station shuttle serves four stops per round"
    );
    let travel = line
        .legs
        .iter()
        .filter_map(|leg| leg.current_path.as_ref())
        .map(|path| path.total_travel_seconds())
        .sum::<f64>();
    let round_trip = engine.snapshot().transit.metro_lines[0]
        .service_metrics
        .as_ref()
        .expect("the shuttle publishes service metrics")
        .round_trip_seconds;
    assert!(
        (round_trip - (travel + 4.0 * METRO_STOP_STAND_SECONDS)).abs() < 1e-9,
        "four shuttle legs stand four times per round: {round_trip} vs travel {travel} + 4 stands"
    );
}

#[test]
fn a_rider_who_arrives_while_the_bus_stands_boards_and_one_who_comes_later_waits() {
    let engine = unpaused(bus_loop_engine(&[2, 12], ServicePattern::Loop));
    let mut state = engine.snapshot();
    let stop = Point { x: 2, y: 4 };
    let far = Point { x: 12, y: 4 };
    state.sims = vec![rider_sim("sim-001", stop), rider_sim("sim-002", stop)];
    state.active_trips = vec![
        // Arrives at the stop after 1.5 s, while the bus stands (0..2 s).
        walking_bus_rider("trip-early", "sim-001", "route-001", stop, far, 1.925),
        // Arrives after 4.5 s, when the bus left at 2 s.
        walking_bus_rider("trip-late", "sim-002", "route-001", stop, far, 1.775),
    ];
    let mut engine = unpaused(GameEngine::from_snapshot(state).expect("riders load"));

    for _ in 0..5 {
        engine.tick(0.5);
    }
    let snapshot = engine.snapshot();
    let trip = |id: &str| {
        snapshot
            .active_trips
            .iter()
            .find(|trip| trip.id == id)
            .expect("trip is still active")
            .clone()
    };
    assert_eq!(
        trip("trip-early").status,
        TripStatus::Riding,
        "boards at the stand end"
    );
    assert_ne!(
        trip("trip-late").status,
        TripStatus::Riding,
        "the bus had already left"
    );

    // The late rider waits for the next round: the bus comes back to stop-001
    // at 29 s and its stand there ends at 31 s, when the rider boards.
    for _ in 0..57 {
        engine.tick(0.5);
    }
    let snapshot = engine.snapshot();
    let late = snapshot
        .active_trips
        .iter()
        .find(|trip| trip.id == "trip-late")
        .expect("late rider is still active");
    assert_eq!(late.status, TripStatus::Riding, "boards the next bus");
    assert!(snapshot
        .transit
        .vehicles
        .iter()
        .any(|vehicle| vehicle.passenger_ids.iter().any(|id| id == "trip-late")));
}

#[test]
fn patience_ending_exactly_at_departure_still_boards() {
    let run = |pieces: usize| -> caelum_core::GameSnapshot {
        let engine = unpaused(bus_loop_engine(&[2, 12], ServicePattern::Loop));
        let mut state = engine.snapshot();
        let stop = Point { x: 2, y: 4 };
        state.sims = vec![rider_sim("sim-001", stop)];
        state.active_trips = vec![waiting_bus_rider(
            "trip-edge",
            "sim-001",
            "route-001",
            stop,
            0,
            0,
            Point { x: 12, y: 4 },
            BUS_STOP_STAND_SECONDS,
        )];
        let mut engine = unpaused(GameEngine::from_snapshot(state).expect("rider loads"));
        for _ in 0..pieces {
            engine.tick(BUS_STOP_STAND_SECONDS / pieces as f64);
        }
        engine.snapshot()
    };

    let coarse = run(1);
    let rider = &coarse
        .active_trips
        .iter()
        .find(|trip| trip.id == "trip-edge")
        .expect("rider is still active");
    assert_eq!(
        rider.status,
        TripStatus::Riding,
        "patience 0 at departure still boards"
    );
    assert_eq!(rider.patience_remaining, 0.0);
    assert_eq!(rider.current_leg_wait_seconds, BUS_STOP_STAND_SECONDS);
    assert_eq!(coarse.metrics.unserved_trips, 0);

    let fine = run(4);
    assert_eq!(fine.active_trips[0].status, TripStatus::Riding);
    assert_eq!(fine.active_trips[0].patience_remaining, 0.0);
    assert_eq!(fine.metrics.unserved_trips, 0);
}

#[test]
fn a_shared_stop_bus_takes_riders_once_per_departure_even_when_split() {
    // One stop served by two lines, with more waiting riders than its
    // platform (50) holds. Line A's bus takes exactly the riders it found on
    // the platform at its departure — once — whether the departure tick is
    // one piece of 2 s or two of 1 s.
    let mut engine = sandbox_engine();
    let laid = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=10).map(|x| Point { x, y: 5 }).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(laid.applied, "{laid:?}");
    for (index, x) in [2, 6, 10].into_iter().enumerate() {
        let added = engine.dispatch(GameIntent::AddBusStop {
            point: Point { x, y: 4 },
        });
        assert!(
            added.applied,
            "fixture stop {index} should apply: {added:?}"
        );
    }
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern: ServicePattern::Loop,
        waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
    });
    assert!(created.applied, "{created:?}");
    let assigned = engine.dispatch(GameIntent::AssignVehicle {
        mode: "bus".to_string(),
        line_id: "route-001".to_string(),
    });
    assert!(assigned.applied, "{assigned:?}");
    // The second line shares stop-001 with the first.
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern: ServicePattern::Loop,
        waypoint_ids: vec!["stop-001".to_string(), "stop-003".to_string()],
    });
    assert!(created.applied, "{created:?}");
    let assigned = engine.dispatch(GameIntent::AssignVehicle {
        mode: "bus".to_string(),
        line_id: "route-002".to_string(),
    });
    assert!(assigned.applied, "{assigned:?}");

    let mut state = engine.snapshot();
    let stop = Point { x: 2, y: 4 };
    let mut riders = Vec::new();
    // Line A: 12 riders with the least patience (admitted), 18 more behind
    // them (off the full platform).
    for index in 0..12 {
        riders.push(waiting_bus_rider(
            &format!("trip-a-on-{index:02}"),
            &format!("sim-a-on-{index:02}"),
            "route-001",
            stop,
            0,
            0,
            Point { x: 6, y: 4 },
            f64::from(index + 1),
        ));
    }
    for index in 0..18 {
        riders.push(waiting_bus_rider(
            &format!("trip-a-behind-{index:02}"),
            &format!("sim-a-behind-{index:02}"),
            "route-001",
            stop,
            0,
            0,
            Point { x: 6, y: 4 },
            f64::from(51 + index),
        ));
    }
    // Line B: 40 riders, 38 of them filling the rest of the platform.
    for index in 0..38 {
        riders.push(waiting_bus_rider(
            &format!("trip-b-on-{index:02}"),
            &format!("sim-b-on-{index:02}"),
            "route-002",
            stop,
            0,
            0,
            Point { x: 10, y: 4 },
            f64::from(13 + index),
        ));
    }
    for index in 0..2 {
        riders.push(waiting_bus_rider(
            &format!("trip-b-behind-{index:02}"),
            &format!("sim-b-behind-{index:02}"),
            "route-002",
            stop,
            0,
            0,
            Point { x: 10, y: 4 },
            f64::from(69 + index),
        ));
    }
    riders.sort_by(|left, right| left.id.cmp(&right.id));
    state.active_trips = riders;
    let flow = RoadFlow::new();

    let coarse = tick_vehicles(&state, &flow, BUS_STOP_STAND_SECONDS);
    let fine = tick_vehicles(&tick_vehicles(&state, &flow, 1.0), &flow, 1.0);

    for snapshot in [&coarse, &fine] {
        let bus_a = &snapshot.transit.vehicles[0];
        let bus_b = &snapshot.transit.vehicles[1];
        assert_eq!(
            bus_a.passenger_ids.len(),
            12,
            "line A takes its 12 admitted riders, once"
        );
        assert!(
            bus_a.passenger_ids.iter().all(|id| id.contains("a-on-")),
            "no rider behind the platform and no line B rider boards: {:?}",
            bus_a.passenger_ids
        );
        assert_eq!(
            bus_b.passenger_ids.len(),
            18,
            "line B fills its bus once from its own queue"
        );
        assert!(bus_b.passenger_ids.iter().all(|id| id.contains("b-on-")));
    }

    // Departed buses take nobody else at the same stop: the stand is already
    // complete.
    let later = tick_vehicles(&coarse, &flow, 0.5);
    assert_eq!(
        later.transit.vehicles[0].passenger_ids,
        coarse.transit.vehicles[0].passenger_ids
    );
}

#[test]
fn twenty_trains_ending_stands_and_arriving_stay_inside_the_substep_budget() {
    let engine = metro_shuttle_engine(&[2, 3]);
    let mut state = engine.snapshot();
    // Twenty trains, each standing 0.05..0.15 s short of departure, so every
    // one of them ends its stand and also arrives at the next station within
    // this 0.8 s tick — forty distinct substep boundaries.
    let template = state.transit.vehicles[0].clone();
    let mut vehicles = Vec::new();
    let mut vehicle_ids = Vec::new();
    for index in 0..20 {
        let mut vehicle = template.clone();
        vehicle.id = format!("vehicle-{:03}", index + 1);
        vehicle.stood_seconds = 2.85 + 0.005 * index as f64;
        vehicle_ids.push(vehicle.id.clone());
        vehicles.push(vehicle);
    }
    state.transit.vehicles = vehicles;
    state.transit.metro_lines[0].vehicle_ids = vehicle_ids;
    let mut engine = GameEngine::from_snapshot(state).expect("twenty trains load");
    engine = unpaused(engine);

    let before = engine.snapshot().time;
    engine.tick(0.8);
    let after = engine.snapshot();
    assert!(
        (after.time - before - 0.8).abs() < 1e-6,
        "the tick must advance fully inside the substep budget"
    );
    for vehicle in &after.transit.vehicles {
        assert!(
            vehicle.step_progress > 0.0 || vehicle.itinerary_index != 0,
            "every train ended its stand and moved"
        );
    }
}

#[test]
fn two_stops_on_one_road_tile_each_get_their_stand() {
    let mut engine = sandbox_engine();
    let laid = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=8).map(|x| Point { x, y: 5 }).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(laid.applied, "{laid:?}");
    // Both stops sit beside the same road tile (5,5).
    for point in [Point { x: 5, y: 4 }, Point { x: 5, y: 6 }] {
        let added = engine.dispatch(GameIntent::AddBusStop { point });
        assert!(added.applied, "{added:?}");
    }
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern: ServicePattern::Loop,
        waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
    });
    assert!(created.applied, "{created:?}");
    let assigned = engine.dispatch(GameIntent::AssignVehicle {
        mode: "bus".to_string(),
        line_id: "route-001".to_string(),
    });
    assert!(assigned.applied, "{assigned:?}");

    let state = engine.snapshot();
    let legs = &state.transit.routes[0].legs;
    assert_eq!(
        legs.iter().map(|leg| leg.kind).collect::<Vec<_>>(),
        vec![RouteLegKind::Service; 2],
        "both legs are service legs with no road of their own"
    );
    for leg in legs {
        assert_eq!(
            leg.current_path.as_ref().map(|path| path.step_count()),
            Some(0),
            "the two stops share one road tile"
        );
    }
    let metrics = state.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("the stand-only round trip is still a round trip");
    assert!(
        (metrics.round_trip_seconds - 2.0 * BUS_STOP_STAND_SECONDS).abs() < 1e-9,
        "each of the two legs costs its stand: {}",
        metrics.round_trip_seconds
    );

    let flow = RoadFlow::new();
    let after_first = tick_vehicles(&state, &flow, BUS_STOP_STAND_SECONDS);
    assert_eq!(after_first.transit.vehicles[0].itinerary_index, 1);
    assert_eq!(after_first.transit.vehicles[0].stood_seconds, 0.0);
    let after_second = tick_vehicles(&after_first, &flow, BUS_STOP_STAND_SECONDS);
    assert_eq!(after_second.transit.vehicles[0].itinerary_index, 0);
    assert_eq!(after_second.transit.vehicles[0].stood_seconds, 0.0);

    // A rider at each stop boards when that stop's stand ends, and steps off
    // at the other one.
    let mut state = engine.snapshot();
    state.active_trips = vec![
        waiting_bus_rider(
            "trip-first",
            "sim-001",
            "route-001",
            Point { x: 5, y: 4 },
            0,
            0,
            Point { x: 5, y: 6 },
            WAIT_PATIENCE_SECONDS,
        ),
        waiting_bus_rider(
            "trip-second",
            "sim-002",
            "route-001",
            Point { x: 5, y: 6 },
            1,
            1,
            Point { x: 5, y: 4 },
            WAIT_PATIENCE_SECONDS,
        ),
    ];
    let after_first = tick_vehicles(&state, &flow, BUS_STOP_STAND_SECONDS);
    assert!(
        !after_first.transit.vehicles[0]
            .passenger_ids
            .contains(&"trip-first".to_string()),
        "the rider boarded and stepped off at the shared tile in the same breath"
    );
    let first = after_first
        .active_trips
        .iter()
        .find(|trip| trip.id == "trip-first")
        .expect("rider still active");
    assert_eq!(first.status, TripStatus::Walking);
    assert_eq!(first.position, TripPosition { x: 5.0, y: 6.0 });
    assert!(
        !after_first.transit.vehicles[0]
            .passenger_ids
            .contains(&"trip-second".to_string()),
        "the second stop's stand has not run yet"
    );
    let after_second = tick_vehicles(&after_first, &flow, BUS_STOP_STAND_SECONDS);
    let second = after_second
        .active_trips
        .iter()
        .find(|trip| trip.id == "trip-second")
        .expect("rider still active");
    assert_eq!(second.status, TripStatus::Walking);
    assert_eq!(second.position, TripPosition { x: 5.0, y: 4.0 });
}

/// A rider who boards at the first of two same-tile stops and steps off at
/// the second in the same substep (StandEnded then LegCompleted): the
/// boarding wait is counted in total wait and patience, and is not carried
/// onto the next leg — the following walk leg inherits nothing, and the
/// departed ride leg keeps no per-leg wait either. One 2 s tick and two 1 s
/// ticks agree on every field of the trip.
#[test]
fn boarding_and_alighting_in_one_substep_leaves_no_wait_on_the_next_leg() {
    let mut engine = sandbox_engine();
    let laid = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=8).map(|x| Point { x, y: 5 }).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(laid.applied, "{laid:?}");
    // Both stops sit beside the same road tile (5,5), so the leg between
    // them is zero-step: boarding and alighting land in one substep.
    for point in [Point { x: 5, y: 4 }, Point { x: 5, y: 6 }] {
        let added = engine.dispatch(GameIntent::AddBusStop { point });
        assert!(added.applied, "{added:?}");
    }
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern: ServicePattern::Loop,
        waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
    });
    assert!(created.applied, "{created:?}");
    let assigned = engine.dispatch(GameIntent::AssignVehicle {
        mode: "bus".to_string(),
        line_id: "route-001".to_string(),
    });
    assert!(assigned.applied, "{assigned:?}");

    let run = |pieces: usize| -> caelum_core::model::GameSnapshot {
        let mut state = engine.snapshot();
        state.sims = vec![rider_sim("sim-001", Point { x: 5, y: 4 })];
        state.active_trips = vec![ActiveTrip {
            used_transit: false,
            id: "trip-001".to_string(),
            sim_id: "sim-001".to_string(),
            purpose: TripPurpose::CommuteOutbound,
            origin: Point { x: 5, y: 4 },
            destination: Point { x: 5, y: 8 },
            position: Point { x: 5, y: 4 }.into(),
            status: TripStatus::Waiting,
            deadline: f64::MAX,
            route_plan: Some(plan(vec![
                transit_leg(
                    TransitMode::Bus,
                    "route-001",
                    Point { x: 5, y: 4 },
                    Point { x: 5, y: 6 },
                    0,
                    0,
                    ServiceDirection::Loop,
                ),
                walk_leg(Point { x: 5, y: 6 }, Point { x: 5, y: 8 }),
            ])),
            current_leg_index: 0,
            patience_remaining: WAIT_PATIENCE_SECONDS,
            current_leg_wait_seconds: 0.0,
            private_car_trip: None,
        }];
        let mut engine = unpaused(GameEngine::from_snapshot(state).expect("rider loads"));
        for _ in 0..pieces {
            engine.tick(BUS_STOP_STAND_SECONDS / pieces as f64);
        }
        engine.snapshot()
    };

    let coarse = run(1);
    let fine = run(2);
    for (label, snapshot) in [("one 2 s tick", &coarse), ("two 1 s ticks", &fine)] {
        let rider = snapshot
            .active_trips
            .iter()
            .find(|trip| trip.id == "trip-001")
            .expect("the walking rider is still active");
        assert_eq!(rider.status, TripStatus::Walking, "{label}");
        assert_eq!(rider.position, TripPosition { x: 5.0, y: 6.0 }, "{label}");
        assert_eq!(rider.current_leg_index, 1, "{label}: on the walk leg");
        assert_eq!(
            rider.current_leg_wait_seconds, 0.0,
            "{label}: the walk leg inherits no wait from the departed ride leg"
        );
        assert_eq!(
            rider.patience_remaining,
            WAIT_PATIENCE_SECONDS - BUS_STOP_STAND_SECONDS,
            "{label}: the boarding wait is charged once"
        );
        assert_eq!(
            snapshot.transit.vehicles[0].itinerary_index, 1,
            "{label}: the vehicle moved on to the second stop's stand"
        );
        assert_eq!(
            snapshot.metrics.total_wait_seconds, BUS_STOP_STAND_SECONDS,
            "{label}: the total wait counts the boarding wait once"
        );
    }
    assert_eq!(
        coarse.active_trips[0], fine.active_trips[0],
        "long and short ticks agree on every field of the trip"
    );
}

#[test]
fn a_road_edit_leaves_a_standing_bus_at_its_stop_with_its_stood_time() {
    let mut engine = bus_loop_engine(&[2, 12, 22], ServicePattern::Loop);
    // A south detour (toward increasing y, which is SOUTH per heading.rs)
    // gives the first leg an alternative once the direct road
    // is cut; the loop's last leg ends at stop-001 again.
    for points in [
        (2..=22).map(|x| Point { x, y: 7 }).collect::<Vec<_>>(),
        vec![
            Point { x: 2, y: 6 },
            Point { x: 12, y: 6 },
            Point { x: 22, y: 6 },
        ],
    ] {
        let laid = engine.dispatch(GameIntent::LayRoadLine {
            points,
            preset: RoadPreset::TwoWay,
        });
        assert!(laid.applied, "{laid:?}");
    }

    // The bus stands at stop-001, part-way through its stand, paused.
    let state = engine.snapshot();
    let mut standing = state.clone();
    standing.transit.vehicles[0].stood_seconds = 1.5;
    let mut engine = GameEngine::from_snapshot(standing).expect("standing bus loads");
    let old_path = engine.snapshot().transit.routes[0].legs[0]
        .current_path
        .clone()
        .expect("leg 0 has a path");

    let removed = engine.dispatch(GameIntent::RemoveAtTile {
        point: Point { x: 7, y: 5 },
    });
    assert!(removed.applied, "{removed:?}");

    let after = engine.snapshot();
    let leg = &after.transit.routes[0].legs[0];
    assert_eq!(
        leg.status,
        RouteLegStatus::Connected,
        "the detour keeps the leg connected"
    );
    assert_ne!(
        leg.current_path
            .as_ref()
            .map(|path| path.total_travel_seconds()),
        Some(old_path.total_travel_seconds()),
        "the edit must give leg 0 a new path for this test to say anything"
    );
    let bus = &after.transit.vehicles[0];
    assert_eq!(bus.itinerary_index, 0);
    assert_eq!(bus.path_step_index, 0);
    assert_eq!(bus.step_progress, 0.0);
    assert_eq!(
        bus.stood_seconds, 1.5,
        "the standing bus keeps both its stop and the time it has stood"
    );
}

/// Cutting the road between two stops can leave both on one road tile, so the
/// leg a bus is driving loses all its steps. The bus goes back to the leg's
/// start; a cursor into the old path would make the city unloadable.
#[test]
fn a_road_edit_that_empties_a_leg_under_a_moving_bus_still_saves_and_loads() {
    let mut engine = sandbox_engine();
    for intent in [
        GameIntent::LayRoadLine {
            points: (5..=12).map(|y| Point { x: 2, y }).collect(),
            preset: RoadPreset::TwoWay,
        },
        // Placed before the y=5 road exists, so it reaches the road at (2,6).
        GameIntent::AddBusStop {
            point: Point { x: 3, y: 6 },
        },
        GameIntent::LayRoadLine {
            points: (2..=12).map(|x| Point { x, y: 5 }).collect(),
            preset: RoadPreset::TwoWay,
        },
        GameIntent::AddBusStop {
            point: Point { x: 3, y: 4 },
        },
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Loop,
            waypoint_ids: vec!["stop-002".to_string(), "stop-001".to_string()],
        },
        GameIntent::AssignVehicle {
            mode: "bus".to_string(),
            line_id: "route-001".to_string(),
        },
    ] {
        let result = engine.dispatch(intent);
        assert!(result.applied, "{result:?}");
    }
    let mut engine = unpaused(engine);
    engine.tick(4.0);
    assert_eq!(
        engine.snapshot().transit.vehicles[0].path_step_index,
        1,
        "the bus must be past the first step for this test to say anything"
    );

    let removed = engine.dispatch(GameIntent::RemoveAtTile {
        point: Point { x: 2, y: 6 },
    });
    assert!(removed.applied, "{removed:?}");

    let after = engine.snapshot();
    assert_eq!(
        after.transit.routes[0].legs[0]
            .current_path
            .as_ref()
            .map(|path| path.step_count()),
        Some(0),
        "the edit must leave leg 0 without steps for this test to say anything"
    );
    if let Err(error) = GameEngine::from_snapshot(engine.snapshot_for_save()) {
        panic!("the edited city must load: {error:?}");
    }
    let bus = &after.transit.vehicles[0];
    assert_eq!(bus.itinerary_index, 0);
    assert_eq!(bus.path_step_index, 0);
    assert_eq!(bus.step_progress, 0.0);
    assert_eq!(bus.stood_seconds, 0.0, "the leg's stand starts over");
}

/// A metro shuttle whose service legs detour along y=6 between the stations
/// (2,4) and (12,4), with one train assigned. Laying the direct track along
/// y=4 later replaces the detour path with an all-eastbound one.
fn metro_detour_engine() -> GameEngine {
    let mut engine = sandbox_engine();
    for points in [
        (2..=12).map(|x| Point { x, y: 6 }).collect::<Vec<_>>(),
        (4..=6).map(|y| Point { x: 2, y }).collect::<Vec<_>>(),
        (4..=6)
            .rev()
            .map(|y| Point { x: 12, y })
            .collect::<Vec<_>>(),
    ] {
        let laid = engine.dispatch(GameIntent::LayTrackLine { points });
        assert!(laid.applied, "fixture track should apply: {laid:?}");
    }
    let mut waypoints = Vec::new();
    for (index, x) in [2, 12].into_iter().enumerate() {
        let added = engine.dispatch(GameIntent::AddMetroStation {
            point: Point { x, y: 4 },
        });
        assert!(
            added.applied,
            "fixture station {index} should apply: {added:?}"
        );
        waypoints.push(format!("station-{:03}", index + 1));
    }
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Metro,
        pattern: ServicePattern::Shuttle,
        waypoint_ids: waypoints,
    });
    assert!(created.applied, "fixture line should apply: {created:?}");
    let assigned = engine.dispatch(GameIntent::AssignVehicle {
        mode: "metro".to_string(),
        line_id: "metro-001".to_string(),
    });
    assert!(
        assigned.applied,
        "fixture vehicle should apply: {assigned:?}"
    );
    engine
}

/// The direct eastbound track between the two detour stations.
fn direct_track_points() -> Vec<Point> {
    (2..=12).map(|x| Point { x, y: 4 }).collect()
}

#[test]
fn a_track_edit_gives_a_reprojected_train_a_fresh_stand_at_the_leg_start() {
    let engine = metro_detour_engine();
    // Advance the train past its initial stand into the detour's first
    // (southbound) step: a moving train with its stand complete.
    let flow = RoadFlow::new();
    let moved = tick_vehicles(&engine.snapshot(), &flow, METRO_STOP_STAND_SECONDS + 0.5);
    assert_eq!(moved.transit.vehicles[0].path_step_index, 0);
    assert!(moved.transit.vehicles[0].step_progress > 0.0);
    let mut engine = GameEngine::from_snapshot(moved).expect("a moving train loads");

    // The direct track makes the new path all-eastbound, so the southbound
    // train's old position projects onto the new path's first point.
    let laid = engine.dispatch(GameIntent::LayTrackLine {
        points: direct_track_points(),
    });
    assert!(laid.applied, "{laid:?}");

    let train = &engine.snapshot().transit.vehicles[0];
    assert_eq!(
        train.path_step_index, 0,
        "the projection lands on the new path's first step"
    );
    assert_eq!(train.step_progress, 0.0);
    assert_eq!(
        train.stood_seconds, 0.0,
        "an edit that puts a moving train back at its leg's start starts the stand over (D1)"
    );

    let after = engine.snapshot();
    // The fresh stand is held ...
    let held = tick_vehicles(&after, &flow, 1.0);
    assert_eq!(held.transit.vehicles[0].stood_seconds, 1.0);
    assert_eq!(held.transit.vehicles[0].step_progress, 0.0);
    // ... and riders board exactly at its end.
    let stop = Point { x: 2, y: 4 };
    let far = Point { x: 12, y: 4 };
    let mut state = after.clone();
    state.sims = vec![rider_sim("sim-001", stop)];
    state.active_trips = vec![waiting_rider(
        "trip-001",
        "sim-001",
        TransitMode::Metro,
        "metro-001",
        stop,
        0,
        0,
        far,
        WAIT_PATIENCE_SECONDS,
        ServiceDirection::Outbound,
    )];
    let engine = GameEngine::from_snapshot(state).expect("the waiting rider loads");
    let boarded = tick_vehicles(&engine.snapshot(), &flow, METRO_STOP_STAND_SECONDS);
    assert_eq!(
        boarded.transit.vehicles[0].passenger_ids,
        vec!["trip-001".to_string()],
        "the rider boards at the fresh stand's end"
    );
    assert_eq!(boarded.active_trips[0].status, TripStatus::Riding);
}

#[test]
fn a_train_projected_onto_its_arrival_endpoint_charges_the_wait_exactly_to_departure() {
    let engine = metro_detour_engine();
    // Advance the train halfway through the detour's final (northbound) step:
    // 13.5 travel steps past the initial stand, at 0.625 s per track tile.
    let flow = RoadFlow::new();
    let moved = tick_vehicles(
        &engine.snapshot(),
        &flow,
        METRO_STOP_STAND_SECONDS + 13.5 * 0.625,
    );
    assert_eq!(moved.transit.vehicles[0].path_step_index, 13);
    let mut engine = GameEngine::from_snapshot(moved).expect("a moving train loads");

    // The direct track replaces the detour; the northbound train's old
    // position projects onto the new path's last point: an arrival due now.
    let laid = engine.dispatch(GameIntent::LayTrackLine {
        points: direct_track_points(),
    });
    assert!(laid.applied, "{laid:?}");
    let after = engine.snapshot();
    let train = &after.transit.vehicles[0];
    assert_eq!(
        train.path_step_index, 9,
        "the projection lands on the new path's last step"
    );
    assert_eq!(train.step_progress, 1.0);

    // A rider waits at the second station for the following return-leg stand
    // end. One 4 s tick and four 1 s ticks must agree on every field: the
    // arrival is due at the current instant and the stand end is the next
    // substep boundary, so the boarding wait is charged exactly to departure.
    let near = Point { x: 2, y: 4 };
    let far = Point { x: 12, y: 4 };
    let run = |pieces: usize| -> caelum_core::GameSnapshot {
        let mut state = after.clone();
        state.sims = vec![rider_sim("sim-001", far)];
        // Boards the return leg's departure (visit 2) and alights when that
        // same visit completes at station-001 — the alight leg matches the
        // boarded one.
        state.active_trips = vec![waiting_rider(
            "trip-001",
            "sim-001",
            TransitMode::Metro,
            "metro-001",
            far,
            2,
            2,
            near,
            WAIT_PATIENCE_SECONDS,
            ServiceDirection::Return,
        )];
        let mut engine = unpaused(GameEngine::from_snapshot(state).expect("the rider loads"));
        for _ in 0..pieces {
            engine.tick(4.0 / pieces as f64);
        }
        engine.snapshot()
    };
    let coarse = run(1);
    let fine = run(4);
    let trip_fields = |snapshot: &caelum_core::GameSnapshot| -> (TripStatus, f64, f64) {
        let trip = &snapshot.active_trips[0];
        (
            trip.status,
            trip.patience_remaining,
            trip.current_leg_wait_seconds,
        )
    };
    assert_eq!(
        coarse.transit.vehicles[0].passenger_ids, fine.transit.vehicles[0].passenger_ids,
        "the rider boards under both granularities"
    );
    assert_eq!(
        trip_fields(&coarse),
        trip_fields(&fine),
        "long and short ticks agree on status, patience and leg wait"
    );
    assert_eq!(
        coarse.metrics.total_wait_seconds, fine.metrics.total_wait_seconds,
        "long and short ticks agree on the total wait"
    );
    let (_, patience, leg_wait) = trip_fields(&fine);
    assert_eq!(
        leg_wait, METRO_STOP_STAND_SECONDS,
        "the wait is charged exactly to the departure"
    );
    assert_eq!(patience, WAIT_PATIENCE_SECONDS - METRO_STOP_STAND_SECONDS);
    assert_eq!(
        fine.transit.vehicles[0].passenger_ids,
        vec!["trip-001".to_string()],
        "the expected rider is aboard"
    );
    assert_eq!(trip_fields(&fine).0, TripStatus::Riding);
    assert_eq!(
        fine.metrics.total_wait_seconds, METRO_STOP_STAND_SECONDS,
        "the total wait is exactly the stand to the departure"
    );
}

/// The arrival was already due when the track edit projected the train onto
/// the endpoint, so an alighting passenger owns the whole following substep
/// for their walk. Treating that due-now arrival like an arrival at the end
/// of the substep instead charges zero walk time for it; one 3 s tick and
/// three 1 s ticks must both move the passenger 0.15 tiles (20 s per tile).
#[test]
fn a_passenger_alighting_from_an_arrival_due_now_walks_for_the_whole_tick() {
    let engine = metro_detour_engine();
    let flow = RoadFlow::new();
    let moved = tick_vehicles(
        &engine.snapshot(),
        &flow,
        METRO_STOP_STAND_SECONDS + 13.5 * 0.625,
    );
    assert_eq!(moved.transit.vehicles[0].path_step_index, 13);
    let mut engine = GameEngine::from_snapshot(moved).expect("a moving train loads");
    let laid = engine.dispatch(GameIntent::LayTrackLine {
        points: direct_track_points(),
    });
    assert!(laid.applied, "{laid:?}");
    let after = engine.snapshot();
    assert_eq!(after.transit.vehicles[0].path_step_index, 9);
    assert_eq!(after.transit.vehicles[0].step_progress, 1.0);

    let boarding_stop = Point { x: 2, y: 4 };
    let alighting_stop = Point { x: 12, y: 4 };
    let destination = Point { x: 13, y: 4 };
    let run = |pieces: usize| -> caelum_core::GameSnapshot {
        let mut state = after.clone();
        state.sims = vec![rider_sim("sim-001", alighting_stop)];
        let mut rider = waiting_rider(
            "trip-001",
            "sim-001",
            TransitMode::Metro,
            "metro-001",
            boarding_stop,
            0,
            0,
            alighting_stop,
            WAIT_PATIENCE_SECONDS,
            ServiceDirection::Outbound,
        );
        rider.destination = destination;
        rider.status = TripStatus::Riding;
        rider.route_plan = Some(plan(vec![
            transit_leg(
                TransitMode::Metro,
                "metro-001",
                boarding_stop,
                alighting_stop,
                0,
                0,
                ServiceDirection::Outbound,
            ),
            walk_leg(alighting_stop, destination),
        ]));
        state.active_trips = vec![rider];
        state.transit.vehicles[0].passenger_ids = vec!["trip-001".to_string()];
        let mut engine = unpaused(GameEngine::from_snapshot(state).expect("the rider loads"));
        for _ in 0..pieces {
            engine.tick(METRO_STOP_STAND_SECONDS / pieces as f64);
        }
        engine.snapshot()
    };

    let coarse = run(1);
    let fine = run(3);
    let rider_position = |snapshot: &caelum_core::GameSnapshot| {
        snapshot
            .active_trips
            .iter()
            .find(|trip| trip.id == "trip-001")
            .expect("the alighted rider is still active")
            .position
            .clone()
    };
    let coarse_position = rider_position(&coarse);
    let fine_position = rider_position(&fine);
    assert!(
        (coarse_position.x - fine_position.x).abs() < 1e-9
            && (coarse_position.y - fine_position.y).abs() < 1e-9,
        "long and short ticks agree on the walk: {coarse_position:?} vs {fine_position:?}"
    );
    assert!(
        (rider_position(&fine).x - 12.15).abs() < 1e-9,
        "the rider walks for the whole 3 s after the due-now arrival: {:?}",
        rider_position(&fine)
    );
    assert_eq!(rider_position(&fine).y, 4.0);
    assert!(
        fine.transit.vehicles[0].passenger_ids.is_empty(),
        "the rider left the train"
    );
}

/// A due-now arrival can turn a rider into a transfer waiter at the same
/// station. Settling that arrival only after the next substep boundary has
/// been chosen leaves the rider's patience boundary invisible: one 3 s tick
/// then boards the 3 s connecting departure, while three 1 s ticks abandon
/// the rider after their 1 s of patience. Both divisions must abandon the
/// transfer after exactly 1 s.
#[test]
fn a_due_now_arrival_exposes_a_shared_station_transfer_patience_boundary() {
    let engine = metro_detour_engine();
    let flow = RoadFlow::new();
    let moved = tick_vehicles(
        &engine.snapshot(),
        &flow,
        METRO_STOP_STAND_SECONDS + 13.5 * 0.625,
    );
    assert_eq!(moved.transit.vehicles[0].path_step_index, 13);
    let mut engine = GameEngine::from_snapshot(moved).expect("a moving train loads");

    // Project the first train onto its arrival endpoint at the shared
    // station, then extend that station into a second shuttle. The new train
    // is fresh, so its first 3 s stand is the connecting departure.
    let laid = engine.dispatch(GameIntent::LayTrackLine {
        points: direct_track_points(),
    });
    assert!(laid.applied, "{laid:?}");
    let laid = engine.dispatch(GameIntent::LayTrackLine {
        points: (12..=21).map(|x| Point { x, y: 4 }).collect(),
    });
    assert!(laid.applied, "{laid:?}");
    let added = engine.dispatch(GameIntent::AddMetroStation {
        point: Point { x: 21, y: 4 },
    });
    assert!(added.applied, "{added:?}");
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Metro,
        pattern: ServicePattern::Shuttle,
        waypoint_ids: vec!["station-002".to_string(), "station-003".to_string()],
    });
    assert!(created.applied, "{created:?}");
    let assigned = engine.dispatch(GameIntent::AssignVehicle {
        mode: "metro".to_string(),
        line_id: "metro-002".to_string(),
    });
    assert!(assigned.applied, "{assigned:?}");

    let after = engine.snapshot();
    assert_eq!(after.transit.vehicles[0].path_step_index, 9);
    assert_eq!(after.transit.vehicles[0].step_progress, 1.0);
    let connecting_train = after
        .transit
        .vehicles
        .iter()
        .find(|vehicle| vehicle.line_id == "metro-002")
        .expect("the connecting train exists");
    assert_eq!(connecting_train.stood_seconds, 0.0);

    let boarding_stop = Point { x: 2, y: 4 };
    let shared_station = Point { x: 12, y: 4 };
    let outer_station = Point { x: 21, y: 4 };
    let run = |pieces: usize| -> caelum_core::GameSnapshot {
        let mut state = after.clone();
        state.sims = vec![rider_sim("sim-001", shared_station)];
        let mut rider = waiting_rider(
            "trip-001",
            "sim-001",
            TransitMode::Metro,
            "metro-001",
            boarding_stop,
            0,
            0,
            shared_station,
            WAIT_PATIENCE_SECONDS,
            ServiceDirection::Outbound,
        );
        rider.destination = outer_station;
        rider.position = boarding_stop.into();
        rider.status = TripStatus::Riding;
        rider.patience_remaining = 1.0;
        rider.route_plan = Some(plan(vec![
            transit_leg(
                TransitMode::Metro,
                "metro-001",
                boarding_stop,
                shared_station,
                0,
                0,
                ServiceDirection::Outbound,
            ),
            walk_leg(shared_station, shared_station),
            transit_leg(
                TransitMode::Metro,
                "metro-002",
                shared_station,
                outer_station,
                0,
                0,
                ServiceDirection::Outbound,
            ),
        ]));
        state.active_trips = vec![rider];
        state.transit.vehicles[0].passenger_ids = vec!["trip-001".to_string()];
        let mut engine = unpaused(GameEngine::from_snapshot(state).expect("the rider loads"));
        for _ in 0..pieces {
            engine.tick(METRO_STOP_STAND_SECONDS / pieces as f64);
        }
        engine.snapshot()
    };

    let coarse = run(1);
    let fine = run(3);
    let connecting_passengers = |snapshot: &caelum_core::GameSnapshot| {
        snapshot
            .transit
            .vehicles
            .iter()
            .find(|vehicle| vehicle.line_id == "metro-002")
            .expect("the connecting train exists")
            .passenger_ids
            .clone()
    };
    assert_eq!(
        connecting_passengers(&coarse),
        connecting_passengers(&fine),
        "the transfer boards under neither granularity"
    );
    assert!(
        connecting_passengers(&fine).is_empty(),
        "the expired transfer is not aboard the connecting train"
    );
    assert!(
        coarse.active_trips.is_empty() && fine.active_trips.is_empty(),
        "both runs abandon the transfer when patience expires"
    );
    assert_eq!(coarse.metrics.unserved_trips, fine.metrics.unserved_trips);
    assert_eq!(fine.metrics.unserved_trips, 1);
    assert_eq!(
        coarse.metrics.total_wait_seconds, fine.metrics.total_wait_seconds,
        "long and short ticks agree on the wait charged before abandonment"
    );
    assert_eq!(fine.metrics.total_wait_seconds, 1.0);
}

#[test]
fn a_route_edit_keeps_a_waiting_rider_boarding_at_the_departure_regardless_of_tick_size() {
    // The rider waits at stop-001 for the leg to stop-002, which the edit
    // keeps; only the third waypoint changes.
    let engine = bus_loop_engine(&[2, 12, 22], ServicePattern::Loop);
    let near = Point { x: 2, y: 4 };
    let far = Point { x: 12, y: 4 };
    let mut scene = engine.snapshot();
    scene.transit.vehicles[0].stood_seconds = 1.5;
    scene.sims = vec![rider_sim("sim-001", near)];
    scene.active_trips = vec![waiting_bus_rider(
        "trip-001",
        "sim-001",
        "route-001",
        near,
        0,
        1,
        far,
        WAIT_PATIENCE_SECONDS,
    )];
    let mut engine = GameEngine::from_snapshot(scene).expect("the waiting rider loads");

    // The route edit keeps stop-001 and stop-002 and swaps stop-003 for a
    // new stop: the bus restarts its stand at stop-001 and the waiting
    // rider's plan is invalidated, exactly as in the game.
    let added = engine.dispatch(GameIntent::AddBusStop {
        point: Point { x: 17, y: 4 },
    });
    assert!(added.applied, "{added:?}");
    let revision = engine.snapshot().transit.routes[0].revision;
    let edited = engine.dispatch(GameIntent::UpdateRoute {
        route_id: "route-001".to_string(),
        expected_revision: revision,
        pattern: ServicePattern::Loop,
        waypoint_ids: vec![
            "stop-001".to_string(),
            "stop-002".to_string(),
            "stop-004".to_string(),
        ],
    });
    assert!(edited.applied, "{edited:?}");

    let after = engine.snapshot();
    let bus = &after.transit.vehicles[0];
    assert_eq!(bus.itinerary_index, 0);
    assert_eq!(
        bus.stood_seconds, 0.0,
        "the edit gives the bus a fresh stand at stop-001"
    );
    assert_eq!(
        after.active_trips[0].status,
        TripStatus::Idle,
        "the edit invalidated the rider's plan at the retained stop"
    );
    assert!(
        after.transit.routes[0]
            .legs
            .iter()
            .all(|leg| leg.status == RouteLegStatus::Connected),
        "the edit must keep every leg connected for this test to say anything"
    );

    let run = |pieces: usize| -> caelum_core::GameSnapshot {
        let mut engine = unpaused(GameEngine::from_snapshot(after.clone()).expect("reloads"));
        for _ in 0..pieces {
            engine.tick(BUS_STOP_STAND_SECONDS / pieces as f64);
        }
        engine.snapshot()
    };
    let coarse = run(1);
    let fine = run(2);
    let trip_fields = |snapshot: &caelum_core::GameSnapshot| -> (TripStatus, f64, f64) {
        let trip = &snapshot.active_trips[0];
        (
            trip.status,
            trip.patience_remaining,
            trip.current_leg_wait_seconds,
        )
    };
    assert_eq!(
        coarse.transit.vehicles[0].passenger_ids, fine.transit.vehicles[0].passenger_ids,
        "the rider catches the departure under both granularities"
    );
    assert_eq!(
        trip_fields(&coarse),
        trip_fields(&fine),
        "long and short ticks agree on status, patience and leg wait"
    );
    assert_eq!(
        coarse.metrics.total_wait_seconds, fine.metrics.total_wait_seconds,
        "long and short ticks agree on the total wait"
    );
    assert_eq!(
        coarse.active_trips[0], fine.active_trips[0],
        "long and short ticks agree on every field of the trip"
    );
    assert_eq!(
        fine.transit.vehicles[0].passenger_ids,
        vec!["trip-001".to_string()],
        "the rider is aboard at the departure"
    );
    let (_, patience, leg_wait) = trip_fields(&fine);
    assert_eq!(
        leg_wait, BUS_STOP_STAND_SECONDS,
        "the wait is charged exactly to the departure"
    );
    assert_eq!(patience, WAIT_PATIENCE_SECONDS - BUS_STOP_STAND_SECONDS);
}

fn assert_expired_rider_not_boarded(rider: ActiveTrip) {
    let run = |pieces: usize| -> caelum_core::GameSnapshot {
        let engine = bus_loop_engine(&[2, 12], ServicePattern::Loop);
        let mut scene = engine.snapshot();
        scene.sims = vec![rider_sim("sim-001", rider.origin)];
        scene.active_trips = vec![rider.clone()];
        let mut engine = unpaused(GameEngine::from_snapshot(scene).expect("the rider loads"));
        for _ in 0..pieces {
            engine.tick(BUS_STOP_STAND_SECONDS / pieces as f64);
        }
        engine.snapshot()
    };

    let coarse = run(1);
    let fine = run(2);
    assert_eq!(
        coarse.transit.vehicles[0].passenger_ids, fine.transit.vehicles[0].passenger_ids,
        "the expired rider boards under neither granularity"
    );
    assert!(
        fine.transit.vehicles[0].passenger_ids.is_empty(),
        "the expired rider is not aboard"
    );
    assert!(
        coarse.active_trips.is_empty() && fine.active_trips.is_empty(),
        "both runs abandon the rider when patience expires"
    );
    assert_eq!(coarse.metrics.unserved_trips, fine.metrics.unserved_trips);
    assert_eq!(fine.metrics.unserved_trips, 1);
    assert_eq!(
        coarse.metrics.total_wait_seconds, fine.metrics.total_wait_seconds,
        "long and short ticks agree on the wait charged before abandonment"
    );
    assert_eq!(
        fine.metrics.total_wait_seconds,
        BUS_STOP_STAND_SECONDS - 1.0
    );
}

/// A planless rider whose patience runs out strictly before the stand ends
/// must not board: one tick across the whole stand and two shorter ticks must
/// both abandon the rider at the patience boundary instead of the coarse run
/// carrying them onto the bus.
#[test]
fn a_rider_whose_patience_expires_before_departure_does_not_board_regardless_of_tick_size() {
    let stop = Point { x: 2, y: 4 };
    let far = Point { x: 12, y: 4 };
    assert_expired_rider_not_boarded(ActiveTrip {
        used_transit: false,
        id: "trip-001".to_string(),
        sim_id: "sim-001".to_string(),
        purpose: TripPurpose::CommuteOutbound,
        origin: stop,
        destination: far,
        position: stop.into(),
        status: TripStatus::Idle,
        deadline: f64::MAX,
        route_plan: None,
        current_leg_index: 0,
        patience_remaining: BUS_STOP_STAND_SECONDS - 1.0,
        current_leg_wait_seconds: 0.0,
        private_car_trip: None,
    });
}

/// The same expiry rule holds when the rider reaches the boarding transit leg
/// through a zero-length walk: boundary tracking collapses that no-op walk
/// before choosing the substep end, so patience still splits the tick before
/// the departure instead of letting a coarse tick board the rider.
#[test]
fn a_zero_length_walk_rider_who_expires_before_departure_does_not_board() {
    let stop = Point { x: 2, y: 4 };
    let far = Point { x: 12, y: 4 };
    let mut rider = walking_bus_rider("trip-001", "sim-001", "route-001", stop, far, 2.0);
    rider.patience_remaining = BUS_STOP_STAND_SECONDS - 1.0;
    assert_expired_rider_not_boarded(rider);
}

/// An invalidated rider whose deadline + grace lands exactly on the fresh
/// stand's end is judged eligible at the instant they became eligible — the
/// substep START — not at the substep's end: judging at the end would
/// withhold them from one whole 2 s tick while two 1 s ticks board them.
/// The D2 tie keeps them boarding at the departure under every division,
/// with patience and the wait charged exactly to it.
#[test]
fn a_rider_whose_grace_expires_at_the_departure_boards_regardless_of_tick_size() {
    let run = |pieces: usize| -> caelum_core::GameSnapshot {
        let near = Point { x: 2, y: 4 };
        let far = Point { x: 12, y: 4 };
        let engine = bus_loop_engine(&[2, 12, 22], ServicePattern::Loop);
        let mut scene = engine.snapshot();
        // The fresh stand the edit grants ends at 1600 == deadline 1300 +
        // grace 300: the expiry falls inside one whole 2 s tick.
        scene.time = 1598.0;
        scene.day = clock::day_index(scene.time);
        scene.clock_minutes = clock::clock_minutes(scene.time);
        scene.sims = vec![rider_sim("sim-001", near)];
        let mut rider = waiting_bus_rider(
            "trip-001",
            "sim-001",
            "route-001",
            near,
            0,
            1,
            far,
            BUS_STOP_STAND_SECONDS,
        );
        rider.deadline = 1300.0;
        scene.active_trips = vec![rider];
        let mut engine = GameEngine::from_snapshot(scene).expect("the rider loads");

        // The route edit keeps stop-001 and stop-002: the bus restarts its
        // stand at stop-001 and the waiting rider's plan is invalidated,
        // exactly as in the game.
        let added = engine.dispatch(GameIntent::AddBusStop {
            point: Point { x: 17, y: 4 },
        });
        assert!(added.applied, "{added:?}");
        let revision = engine.snapshot().transit.routes[0].revision;
        let edited = engine.dispatch(GameIntent::UpdateRoute {
            route_id: "route-001".to_string(),
            expected_revision: revision,
            pattern: ServicePattern::Loop,
            waypoint_ids: vec![
                "stop-001".to_string(),
                "stop-002".to_string(),
                "stop-004".to_string(),
            ],
        });
        assert!(edited.applied, "{edited:?}");

        let after = engine.snapshot();
        assert_eq!(after.time, 1598.0);
        let bus = &after.transit.vehicles[0];
        assert_eq!(bus.itinerary_index, 0);
        assert_eq!(
            bus.stood_seconds, 0.0,
            "the edit gives the bus a fresh stand at stop-001"
        );
        assert_eq!(
            after.active_trips[0].status,
            TripStatus::Idle,
            "the edit invalidated the rider's plan at the retained stop"
        );
        assert!(
            after.transit.routes[0]
                .legs
                .iter()
                .all(|leg| leg.status == RouteLegStatus::Connected),
            "the edit must keep every leg connected for this test to say anything"
        );

        let mut engine = unpaused(GameEngine::from_snapshot(after).expect("reloads"));
        for _ in 0..pieces {
            engine.tick(BUS_STOP_STAND_SECONDS / pieces as f64);
        }
        engine.snapshot()
    };

    let coarse = run(1);
    let fine = run(2);
    assert_eq!(
        coarse.transit.vehicles[0].passenger_ids, fine.transit.vehicles[0].passenger_ids,
        "the rider catches the departure under both granularities"
    );
    assert_eq!(
        fine.transit.vehicles[0].passenger_ids,
        vec!["trip-001".to_string()],
        "the rider is aboard at the departure"
    );
    let trip_fields = |snapshot: &caelum_core::GameSnapshot| -> (TripStatus, f64, f64) {
        let trip = &snapshot.active_trips[0];
        (
            trip.status,
            trip.patience_remaining,
            trip.current_leg_wait_seconds,
        )
    };
    assert_eq!(
        trip_fields(&coarse),
        trip_fields(&fine),
        "long and short ticks agree on status, patience and leg wait"
    );
    let (status, patience, leg_wait) = trip_fields(&fine);
    assert_eq!(status, TripStatus::Riding);
    assert_eq!(patience, 0.0, "patience runs out exactly at the departure");
    assert_eq!(
        leg_wait, BUS_STOP_STAND_SECONDS,
        "the wait is charged exactly to the departure"
    );
    assert_eq!(
        coarse.active_trips[0], fine.active_trips[0],
        "long and short ticks agree on every field of the trip"
    );
    assert_eq!(
        coarse.metrics.total_wait_seconds, fine.metrics.total_wait_seconds,
        "long and short ticks agree on the total wait"
    );
    assert_eq!(
        coarse.metrics.unserved_trips, fine.metrics.unserved_trips,
        "the rider is served under both granularities"
    );
    assert_eq!(fine.metrics.unserved_trips, 0);
}

/// An invalidated rider whose patience is already exhausted must not be made
/// `Waiting` (and board) by the pre-boarding pass. The D2 tie boards the
/// rider exactly as their patience runs out; the route edit at that
/// departure (pattern flip, every station retained) invalidates the trip
/// while keeping `patience_remaining == 0` and gives the train a fresh 3 s
/// stand. One 3 s tick and three 1 s ticks must agree: nobody boards, and
/// `tick_trip` abandons the rider with the same (empty) wait charge under
/// both granularities.
#[test]
fn an_exhausted_rider_is_not_boarded_by_an_edit_reset_departure() {
    let run = |pieces: usize| -> (caelum_core::GameSnapshot, f64) {
        let stop = Point { x: 2, y: 4 };
        let mid = Point { x: 6, y: 4 };
        let mut state = metro_shuttle_engine(&[2, 6, 12]).snapshot();
        state.sims = vec![rider_sim("sim-001", stop)];
        state.active_trips = vec![waiting_rider(
            "trip-001",
            "sim-001",
            TransitMode::Metro,
            "metro-001",
            stop,
            0,
            0,
            mid,
            METRO_STOP_STAND_SECONDS,
            ServiceDirection::Outbound,
        )];
        let mut engine = unpaused(GameEngine::from_snapshot(state).expect("the rider loads"));

        // The rider boards exactly as their patience runs out (D2 keeps the
        // tie), then the edit lands: the train is rebased onto visit 0 with a
        // fresh stand, and the invalidated trip keeps its drained patience.
        let result = engine.tick(METRO_STOP_STAND_SECONDS);
        assert!(result.rejection.is_none());
        assert!(engine.snapshot().transit.vehicles[0]
            .passenger_ids
            .contains(&"trip-001".to_string()));
        let revision = engine.snapshot().transit.metro_lines[0].revision;
        let edited = engine.dispatch(GameIntent::UpdateRoute {
            route_id: "metro-001".to_string(),
            expected_revision: revision,
            pattern: ServicePattern::Loop,
            waypoint_ids: vec![
                "station-001".to_string(),
                "station-002".to_string(),
                "station-003".to_string(),
            ],
        });
        assert!(edited.applied, "{edited:?}");

        let after = engine.snapshot();
        let invalidated = &after.active_trips[0];
        assert_eq!(invalidated.status, TripStatus::Idle);
        assert!(invalidated.route_plan.is_none());
        assert_eq!(
            invalidated.patience_remaining, 0.0,
            "invalidation keeps the already-drained patience"
        );
        assert_eq!(
            after.transit.vehicles[0].stood_seconds, 0.0,
            "the edit gives the train a fresh 3 s stand"
        );

        let wait_before_runs = after.metrics.total_wait_seconds;

        let mut engine = unpaused(GameEngine::from_snapshot(after).expect("reloads"));
        for _ in 0..pieces {
            engine.tick(METRO_STOP_STAND_SECONDS / pieces as f64);
        }
        (engine.snapshot(), wait_before_runs)
    };

    let (coarse, wait_before_runs) = run(1);
    let (fine, _) = run(3);
    assert_eq!(
        coarse.transit.vehicles[0].passenger_ids, fine.transit.vehicles[0].passenger_ids,
        "the exhausted rider boards under neither granularity"
    );
    assert!(
        coarse.transit.vehicles[0].passenger_ids.is_empty(),
        "the exhausted rider is not boarded"
    );
    assert!(
        coarse.active_trips.is_empty() && fine.active_trips.is_empty(),
        "tick_trip marks the exhausted rider unserved under both granularities"
    );
    assert_eq!(coarse.metrics.unserved_trips, fine.metrics.unserved_trips);
    assert_eq!(coarse.metrics.unserved_trips, 1);
    assert_eq!(
        coarse.metrics.total_wait_seconds, fine.metrics.total_wait_seconds,
        "long and short ticks agree on the (empty) wait charge"
    );
    assert_eq!(
        fine.metrics.total_wait_seconds, wait_before_runs,
        "the runs add no wait: the rider was never boarded again"
    );
}

/// A rider who reaches a transfer stop with no patience left is already
/// exhausted at the start of that wait. They must not board when the next
/// vehicle leaves after a positive additional wait: one 2 s tick cannot carry
/// them while two 1 s ticks abandon them. The exact-departure tie remains
/// covered by `patience_ending_exactly_at_departure_still_boards`.
#[test]
fn an_exhausted_transfer_waiter_does_not_board_regardless_of_tick_size() {
    let run = |pieces: usize| -> caelum_core::GameSnapshot {
        let engine = bus_loop_engine(&[2, 12], ServicePattern::Loop);
        let mut state = engine.snapshot();
        let stop = Point { x: 2, y: 4 };
        state.sims = vec![rider_sim("sim-001", stop)];
        let mut rider = walking_bus_rider(
            "trip-001",
            "sim-001",
            "route-001",
            stop,
            Point { x: 12, y: 4 },
            1.95,
        );
        rider.patience_remaining = 0.0;
        state.active_trips = vec![rider];
        let mut engine = unpaused(GameEngine::from_snapshot(state).expect("the rider loads"));
        for _ in 0..pieces {
            engine.tick(BUS_STOP_STAND_SECONDS / pieces as f64);
        }
        engine.snapshot()
    };

    let coarse = run(1);
    let fine = run(4);
    assert_eq!(
        coarse.transit.vehicles[0].passenger_ids, fine.transit.vehicles[0].passenger_ids,
        "the exhausted rider boards under neither granularity"
    );
    assert!(
        fine.transit.vehicles[0].passenger_ids.is_empty(),
        "the exhausted rider is not aboard"
    );
    assert!(
        coarse.active_trips.is_empty() && fine.active_trips.is_empty(),
        "both runs abandon the already-exhausted rider"
    );
    assert_eq!(coarse.metrics.unserved_trips, fine.metrics.unserved_trips);
    assert_eq!(fine.metrics.unserved_trips, 1);
    assert_eq!(coarse.metrics.total_wait_seconds, 0.0);
    assert_eq!(fine.metrics.total_wait_seconds, 0.0);
}

/// A rider spawned exactly at the stop tile plans a zero-length boarding
/// walk: the trip is `Walking` with a plan whose CURRENT leg is that no-op
/// walk, already at its end. The pre-boarding pass must collapse it so the
/// rider is `Waiting` before a vehicle pass whose fresh stand ends inside
/// the same substep — one 2 s tick and two 1 s ticks must board alike,
/// charging the wait exactly to the departure.
#[test]
fn a_rider_spawned_at_the_stop_boards_the_departure_regardless_of_tick_size() {
    let run = |pieces: usize| -> caelum_core::GameSnapshot {
        let engine = unpaused(bus_loop_engine(&[2, 12], ServicePattern::Loop));
        let mut state = engine.snapshot();
        let stop = Point { x: 2, y: 4 };
        let far = Point { x: 12, y: 4 };
        state.sims = vec![rider_sim("sim-001", stop)];
        state.active_trips = vec![walking_bus_rider(
            "trip-001",
            "sim-001",
            "route-001",
            stop,
            far,
            2.0,
        )];
        let mut engine = unpaused(GameEngine::from_snapshot(state).expect("the rider loads"));
        for _ in 0..pieces {
            engine.tick(BUS_STOP_STAND_SECONDS / pieces as f64);
        }
        engine.snapshot()
    };

    let coarse = run(1);
    let fine = run(2);
    assert_eq!(
        coarse.transit.vehicles[0].passenger_ids,
        vec!["trip-001".to_string()],
        "the rider boards under one 2 s tick"
    );
    assert_eq!(
        fine.transit.vehicles[0].passenger_ids,
        vec!["trip-001".to_string()],
        "the rider boards under two 1 s ticks"
    );
    assert_eq!(
        coarse.active_trips[0], fine.active_trips[0],
        "long and short ticks agree on every field of the trip"
    );
    assert_eq!(
        coarse.metrics.total_wait_seconds, fine.metrics.total_wait_seconds,
        "long and short ticks agree on the total wait"
    );
    let trip = &fine.active_trips[0];
    assert_eq!(trip.status, TripStatus::Riding);
    assert_eq!(trip.current_leg_wait_seconds, BUS_STOP_STAND_SECONDS);
    assert_eq!(
        trip.patience_remaining,
        WAIT_PATIENCE_SECONDS - BUS_STOP_STAND_SECONDS
    );
    assert_eq!(fine.metrics.total_wait_seconds, BUS_STOP_STAND_SECONDS);
}

#[test]
fn save_check_refuses_a_stand_on_a_turn_and_an_unfinished_stand_while_moving() {
    let engine = bus_loop_engine(&[2, 12], ServicePattern::Shuttle);
    let state = engine.snapshot();
    let turn_index = state.transit.routes[0]
        .legs
        .iter()
        .position(|leg| leg.kind == RouteLegKind::TerminalReversal)
        .expect("a shuttle has turn legs");

    // A stand on a turn: turn legs have no stand, so any stood time is
    // impossible.
    let mut on_turn = state.clone();
    on_turn.transit.vehicles[0].itinerary_index = turn_index;
    on_turn.transit.vehicles[0].stood_seconds = BUS_STOP_STAND_SECONDS;
    let error = match GameEngine::from_snapshot(on_turn) {
        Err(error) => error,
        Ok(_) => panic!("a stand on a turn is refused"),
    };
    let SnapshotLoadError::InvalidSnapshot(diagnostic) = error else {
        panic!("expected an invalid-snapshot error")
    };
    assert!(diagnostic.contains("progressOutOfRange"), "{diagnostic}");

    // A moving vehicle has taken its riders: its stand must be complete.
    let mut moving = state.clone();
    moving.transit.vehicles[0].path_step_index = 1;
    moving.transit.vehicles[0].step_progress = 0.5;
    moving.transit.vehicles[0].stood_seconds = 0.0;
    let error = match GameEngine::from_snapshot(moving.clone()) {
        Err(error) => error,
        Ok(_) => panic!("an unfinished stand while moving is refused"),
    };
    let SnapshotLoadError::InvalidSnapshot(diagnostic) = error else {
        panic!("expected an invalid-snapshot error")
    };
    assert!(diagnostic.contains("progressOutOfRange"), "{diagnostic}");

    // The same moving vehicle with its stand complete loads.
    moving.transit.vehicles[0].stood_seconds = BUS_STOP_STAND_SECONDS;
    GameEngine::from_snapshot(moving).expect("a finished stand while moving loads");
}

#[test]
fn one_long_tick_equals_many_short_ones_for_a_bus_loop_and_a_metro_shuttle() {
    let run = |state: &caelum_core::GameSnapshot, long: bool| -> caelum_core::GameSnapshot {
        let mut engine = GameEngine::from_snapshot(state.clone()).expect("commuters load");
        engine = unpaused(engine);
        if long {
            engine.tick(17.0);
        } else {
            for _ in 0..17 {
                engine.tick(1.0);
            }
        }
        engine.snapshot()
    };

    // Bus loop: three riders — one boards at the stand end and alights, one
    // rides on, one boards at the far stop's stand end.
    let engine = unpaused(bus_loop_engine(&[2, 12], ServicePattern::Loop));
    let mut state = engine.snapshot();
    let near = Point { x: 2, y: 4 };
    let far = Point { x: 12, y: 4 };
    state.sims = vec![
        rider_sim("sim-001", near),
        rider_sim("sim-002", near),
        rider_sim("sim-003", far),
    ];
    let mut early = waiting_bus_rider(
        "trip-early",
        "sim-001",
        "route-001",
        near,
        0,
        0,
        far,
        WAIT_PATIENCE_SECONDS,
    );
    // The early rider steps off at stop-002 and walks away.
    early.route_plan = Some(plan(vec![
        transit_leg(
            TransitMode::Bus,
            "route-001",
            near,
            far,
            0,
            0,
            ServiceDirection::Loop,
        ),
        walk_leg(far, Point { x: 13, y: 4 }),
    ]));
    early.destination = Point { x: 13, y: 4 };
    // The through rider rides past stop-002, staying aboard.
    let through = waiting_bus_rider(
        "trip-through",
        "sim-002",
        "route-001",
        near,
        0,
        1,
        near,
        WAIT_PATIENCE_SECONDS,
    );
    // The far rider boards when leg 1's stand ends at 16.5 s.
    let far_rider = waiting_bus_rider(
        "trip-far",
        "sim-003",
        "route-001",
        far,
        1,
        1,
        near,
        WAIT_PATIENCE_SECONDS,
    );
    state.active_trips = vec![early, through, far_rider];

    let long = run(&state, true);
    let short = run(&state, false);

    assert_eq!(long.active_trips.len(), short.active_trips.len());
    for (one, other) in long.active_trips.iter().zip(&short.active_trips) {
        assert_eq!(one.id, other.id);
        assert_eq!(one.status, other.status, "trip {}", one.id);
        assert_eq!(one.current_leg_index, other.current_leg_index);
        assert!((one.patience_remaining - other.patience_remaining).abs() < 1e-9);
        assert!((one.current_leg_wait_seconds - other.current_leg_wait_seconds).abs() < 1e-9);
        assert!((one.position.x - other.position.x).abs() < 1e-9);
        assert!((one.position.y - other.position.y).abs() < 1e-9);
    }
    assert_eq!(long.transit.vehicles, short.transit.vehicles);
    assert!((long.metrics.total_wait_seconds - short.metrics.total_wait_seconds).abs() < 1e-9);
    assert_eq!(long.metrics.completed_trips, short.metrics.completed_trips);
    assert_eq!(
        long.transit.vehicles[0].stood_seconds,
        BUS_STOP_STAND_SECONDS
    );

    // Metro shuttle: a rider boards at the first stand end and alights at the
    // next station; another boards at the terminal's stand end.
    let engine = unpaused(metro_shuttle_engine(&[2, 6, 10]));
    let mut state = engine.snapshot();
    let first = Point { x: 2, y: 4 };
    let middle = Point { x: 6, y: 4 };
    let last = Point { x: 10, y: 4 };
    state.sims = vec![rider_sim("sim-001", first), rider_sim("sim-002", last)];
    let mut rider_a = waiting_rider(
        "trip-a",
        "sim-001",
        TransitMode::Metro,
        "metro-001",
        first,
        0,
        0,
        middle,
        WAIT_PATIENCE_SECONDS,
        ServiceDirection::Outbound,
    );
    rider_a.route_plan = Some(plan(vec![
        transit_leg(
            TransitMode::Metro,
            "metro-001",
            first,
            middle,
            0,
            0,
            ServiceDirection::Outbound,
        ),
        walk_leg(middle, Point { x: 6, y: 5 }),
    ]));
    rider_a.destination = Point { x: 6, y: 5 };
    // Rider B boards at the terminal once its stand ends (visit 3).
    let rider_b = waiting_rider(
        "trip-b",
        "sim-002",
        TransitMode::Metro,
        "metro-001",
        last,
        3,
        3,
        middle,
        WAIT_PATIENCE_SECONDS,
        ServiceDirection::Return,
    );
    state.active_trips = vec![rider_a, rider_b];

    let long = run(&state, true);
    let short = run(&state, false);
    assert_eq!(long.active_trips.len(), short.active_trips.len());
    for (one, other) in long.active_trips.iter().zip(&short.active_trips) {
        assert_eq!(one.id, other.id);
        assert_eq!(one.status, other.status);
        assert!((one.patience_remaining - other.patience_remaining).abs() < 1e-9);
        assert!((one.current_leg_wait_seconds - other.current_leg_wait_seconds).abs() < 1e-9);
    }
    assert_eq!(long.transit.vehicles, short.transit.vehicles);
    assert!((long.metrics.total_wait_seconds - short.metrics.total_wait_seconds).abs() < 1e-9);
}

#[test]
fn a_save_made_while_a_bus_stands_continues_the_same_after_loading() {
    let mut engine = unpaused(bus_loop_engine(&[2, 12], ServicePattern::Loop));
    engine.tick(1.0);
    let standing = engine.snapshot();
    assert_eq!(standing.transit.vehicles[0].stood_seconds, 1.0);

    let save = engine.snapshot_for_save();
    let mut loaded =
        unpaused(GameEngine::from_snapshot(save).expect("a save made mid-stand loads"));

    for delta in [0.5, 0.5, 1.0] {
        engine.tick(delta);
        loaded.tick(delta);
        assert_eq!(
            engine.snapshot(),
            loaded.snapshot(),
            "the loaded copy continues exactly like the original"
        );
    }
}

#[test]
fn more_stops_on_the_same_road_make_a_longer_round_trip() {
    let two_stops = bus_loop_engine(&[2, 12], ServicePattern::Loop);
    let three_stops = bus_loop_engine(&[2, 7, 12], ServicePattern::Loop);
    let short = published_round_trip(&two_stops, 0);
    let long = published_round_trip(&three_stops, 0);
    // The tiles travelled are the same; the extra stop costs its stand.
    assert!((leg_travel_seconds(&two_stops, 0) - leg_travel_seconds(&three_stops, 0)).abs() < 1e-9);
    assert!((long - short - BUS_STOP_STAND_SECONDS).abs() < 1e-9);
}

#[test]
fn new_vehicles_land_mid_leg_and_inside_a_stand_and_survive_a_save() {
    // Stops four and five tiles apart: legs of 5 s, 6.25 s and 11.25 s of
    // travel; a 28.5 s round trip. Two fleet vehicles land at offsets 0 and
    // 14.25 (mid-leg); "Add vehicle" then picks the largest-gap midpoint
    // 7.125, inside the second leg's stand.
    let mut engine = bus_route_engine(&[2, 6, 11], ServicePattern::Loop, false);
    let targeted = engine.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "route-001".to_string(),
        target_headway_seconds: 25,
    });
    assert!(targeted.applied, "{targeted:?}");
    let deployed = engine.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert!(deployed.applied, "{deployed:?}");
    let added = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".to_string(),
    });
    assert!(added.applied, "{added:?}");

    let save = engine.snapshot_for_save();
    let vehicles = &save.transit.vehicles;
    assert_eq!(vehicles.len(), 3, "two fleet vehicles plus one added");
    assert_eq!(save.transit.routes[0].vehicle_ids.len(), 3);

    // Fleet vehicle 2: in the middle of leg 1 (offset 14.25 s).
    let mid = &vehicles[1];
    assert_eq!(mid.itinerary_index, 1);
    assert!(mid.path_step_index > 0, "mid-leg means real steps consumed");
    assert!((mid.step_progress - 0.2).abs() < 1e-9);
    assert_eq!(mid.stood_seconds, BUS_STOP_STAND_SECONDS);

    // Added vehicle: inside leg 1's stand, 0.125 s in.
    let inside = &vehicles[2];
    assert_eq!(inside.itinerary_index, 1);
    assert_eq!(inside.path_step_index, 0);
    assert_eq!(inside.step_progress, 0.0);
    assert!((inside.stood_seconds - 0.125).abs() < 1e-9);

    // Saved right after buying, still paused, the loaded copy continues
    // exactly like the original once both run.
    let mut original = unpaused(GameEngine::from_snapshot(save).expect("the fresh purchase loads"));
    let mut engine = unpaused(engine);
    for _ in 0..10 {
        original.tick(1.0);
        engine.tick(1.0);
        assert_eq!(engine.snapshot(), original.snapshot());
    }
}

#[test]
fn a_new_fleet_is_evenly_spaced_when_one_place_falls_inside_a_stand() {
    // Legs of 17.5 s, 10 s and 27.5 s of travel: a 61 s round trip; the fleet
    // of three lands at offsets 0, 20.33 (inside the second leg's stand) and
    // 40.67 (mid-leg).
    let mut engine = bus_route_engine(&[2, 16, 24], ServicePattern::Loop, false);
    let targeted = engine.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "route-001".to_string(),
        target_headway_seconds: 25,
    });
    assert!(targeted.applied, "{targeted:?}");
    let deployed = engine.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert!(deployed.applied, "{deployed:?}");

    let nominal = published_round_trip(&engine, 0) / 3.0;
    let standing = &engine.snapshot().transit.vehicles[1];
    assert_eq!(standing.itinerary_index, 1);
    assert_eq!(standing.path_step_index, 0);
    assert!(
        standing.stood_seconds > 0.0 && standing.stood_seconds < BUS_STOP_STAND_SECONDS,
        "the second fleet place falls inside the stand"
    );

    engine = unpaused(engine);
    let legs = engine.snapshot().transit.routes[0].legs.clone();
    assert_eq!(
        legs[1].from_waypoint_id, "stop-002",
        "arrivals happen at stop-002"
    );
    let step = 0.5_f64;
    let mut elapsed = 0.0_f64;
    let mut previous: Vec<usize> = engine
        .snapshot()
        .transit
        .vehicles
        .iter()
        .map(|vehicle| vehicle.itinerary_index % legs.len())
        .collect();
    let mut arrivals: Vec<f64> = Vec::new();
    while arrivals.len() < 4 && elapsed < 120.0 {
        engine.tick(step);
        elapsed += step;
        for (index, vehicle) in engine.snapshot().transit.vehicles.iter().enumerate() {
            let leg_index = vehicle.itinerary_index % legs.len();
            if leg_index != previous[index] && leg_index == 1 {
                arrivals.push(elapsed);
            }
            previous[index] = leg_index;
        }
    }
    assert!(
        arrivals.len() >= 4,
        "expected four arrivals, got {arrivals:?}"
    );
    for pair in arrivals.windows(2) {
        let gap = pair[1] - pair[0];
        assert!(
            (gap - nominal).abs() <= 2.0 * step,
            "gaps stay at the nominal {nominal} s even with a fleet place inside a stand: {gap}"
        );
    }
}

#[test]
fn round_trip_and_vehicle_position_with_two_stops_on_one_tile() {
    let mut engine = sandbox_engine();
    let laid = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=8).map(|x| Point { x, y: 5 }).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(laid.applied, "{laid:?}");
    for point in [Point { x: 5, y: 4 }, Point { x: 5, y: 6 }] {
        let added = engine.dispatch(GameIntent::AddBusStop { point });
        assert!(added.applied, "{added:?}");
    }
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern: ServicePattern::Loop,
        waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
    });
    assert!(created.applied, "{created:?}");
    let assigned = engine.dispatch(GameIntent::AssignVehicle {
        mode: "bus".to_string(),
        line_id: "route-001".to_string(),
    });
    assert!(assigned.applied, "{assigned:?}");
    let targeted = engine.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "route-001".to_string(),
        target_headway_seconds: 25,
    });
    assert!(targeted.applied, "{targeted:?}");
    let added = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".to_string(),
    });
    assert!(added.applied, "{added:?}");

    let round_trip = published_round_trip(&engine, 0);
    assert!(
        (round_trip - 2.0 * BUS_STOP_STAND_SECONDS).abs() < 1e-9,
        "the round trip is two stands: {round_trip}"
    );

    // "Add vehicle" aims at half the round trip (2 s), which is exactly the
    // first leg's stand end: the vehicle stands there ready to leave.
    let second = &engine.snapshot().transit.vehicles[1];
    assert_eq!(second.itinerary_index, 0);
    assert_eq!(second.path_step_index, 0);
    assert_eq!(second.step_progress, 0.0);
    assert_eq!(second.stood_seconds, BUS_STOP_STAND_SECONDS);
}

#[test]
fn vehicles_pass_a_stop_at_the_every_interval_on_day_5_as_on_day_1() {
    let mut engine = bus_route_engine(&[2, 12], ServicePattern::Loop, false);
    let targeted = engine.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "route-001".to_string(),
        target_headway_seconds: 25,
    });
    assert!(targeted.applied, "{targeted:?}");
    let deployed = engine.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert!(deployed.applied, "{deployed:?}");
    let nominal = engine.snapshot().transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("metrics publish")
        .nominal_headway_seconds
        .expect("two vehicles give a nominal headway");
    engine = unpaused(engine);

    let legs = engine.snapshot().transit.routes[0].legs.clone();
    assert_eq!(legs[1].from_waypoint_id, "stop-002");
    let mut previous: Vec<usize> = engine
        .snapshot()
        .transit
        .vehicles
        .iter()
        .map(|vehicle| vehicle.itinerary_index % legs.len())
        .collect();
    let mut gaps_by_day: [Vec<f64>; 5] =
        [Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new()];
    let mut last_arrival: Option<f64> = None;
    let step = 1.0_f64;
    for _ in 0..6000 {
        engine.tick(step);
        let snapshot = engine.snapshot();
        let day = (snapshot.time / clock::GAME_DAY_SECONDS) as usize;
        for (index, vehicle) in snapshot.transit.vehicles.iter().enumerate() {
            let leg_index = vehicle.itinerary_index % legs.len();
            if leg_index != previous[index] && leg_index == 1 {
                if let Some(last) = last_arrival {
                    if day < 5 {
                        gaps_by_day[day].push(snapshot.time - last);
                    }
                }
                last_arrival = Some(snapshot.time);
            }
            previous[index] = leg_index;
        }
    }

    assert!(!gaps_by_day[0].is_empty() && !gaps_by_day[4].is_empty());
    // Every observed gap follows the Every interval on both days — not just
    // the average, which would pass with alternating short and long gaps.
    // The tolerance is the 1 s observation step's bounded error, doubled.
    for (day, gaps) in [0, 4].map(|day| (day, &gaps_by_day[day])) {
        for (index, gap) in gaps.iter().enumerate() {
            assert!(
                (gap - nominal).abs() <= 2.0,
                "day {} gap {} follows the Every interval: {gap} vs {nominal}",
                day + 1,
                index + 1,
            );
        }
    }
}
