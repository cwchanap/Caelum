use caelum_core::clock::GAME_DAY_SECONDS;
use caelum_core::model::{
    ActiveTrip, ClosedDayEconomy, RouteLeg, RoutePlan, ServiceDirection, TransitMode, TripPurpose,
    TripStatus,
};
use caelum_core::{GameEngine, GameIntent};

mod common;

use common::persistence_fixtures::travelling_worker_sim;

fn road_line(engine: &mut GameEngine, y: i32, from_x: i32, to_x: i32) {
    for x in from_x..=to_x {
        let applied = engine
            .dispatch(GameIntent::LayRoad {
                point: (x, y).into(),
            })
            .applied;
        assert!(applied, "fixture road tile must lay");
    }
}

fn blank_engine_with_two_bus_fleet() -> GameEngine {
    let mut request = caelum_core::canonical_default_request();
    let caelum_core::SandboxCreationRequest::Sandbox { template_id, .. } = &mut request else {
        unreachable!("canonical default request is a sandbox");
    };
    *template_id = "blankGrid".to_string();
    let mut engine =
        GameEngine::from_sandbox_request(request).expect("blank grid fixture request stays valid");

    road_line(&mut engine, 5, 2, 12);
    for point in [(2, 4), (12, 4)] {
        let applied = engine
            .dispatch(GameIntent::AddBusStop {
                point: point.into(),
            })
            .applied;
        assert!(applied, "fixture bus stop must place");
    }
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern: caelum_core::model::ServicePattern::Loop,
        waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
    });
    assert!(created.applied, "fixture route must create");
    for _ in 0..2 {
        let assigned = engine.dispatch(GameIntent::AssignVehicle {
            mode: "bus".to_string(),
            line_id: "route-001".to_string(),
        });
        assert!(assigned.applied, "fixture bus must deploy");
    }
    engine
}

/// A trip walking its final one-tile leg, so it resolves exactly
/// `WALK_SECONDS_PER_TILE` (20s) after the state time it is injected at.
fn final_leg_walk_trip(start_time: f64) -> ActiveTrip {
    ActiveTrip {
        used_transit: false,
        id: "trip-rollover-001".to_string(),
        sim_id: "sim-001".to_string(),
        purpose: TripPurpose::CommuteOutbound,
        origin: (2, 4).into(),
        destination: (13, 4).into(),
        position: (12, 4).into(),
        status: TripStatus::Walking,
        deadline: start_time + 900.0,
        route_plan: Some(RoutePlan {
            estimated_seconds: 140.0,
            legs: vec![
                RouteLeg {
                    mode: TransitMode::Bus,
                    from: (2, 4).into(),
                    to: (12, 4).into(),
                    line_id: Some("route-001".to_string()),
                    service_direction: Some(ServiceDirection::Loop),
                    board_itinerary_index: Some(0),
                    alight_itinerary_index: Some(0),
                },
                RouteLeg {
                    mode: TransitMode::Walk,
                    from: (12, 4).into(),
                    to: (13, 4).into(),
                    line_id: None,
                    service_direction: None,
                    board_itinerary_index: None,
                    alight_itinerary_index: None,
                },
            ],
        }),
        current_leg_index: 1,
        patience_remaining: 240.0,
        current_leg_wait_seconds: 0.0,
        private_car_trip: None,
    }
}

#[test]
fn midnight_rollover_closes_the_old_day_and_the_00_00_fare_belongs_to_the_new_day() {
    let engine = blank_engine_with_two_bus_fleet();
    let mut state = engine.snapshot();
    let starting_budget = state.budget;
    assert_eq!(state.transit.vehicles.len(), 2);
    assert_eq!(state.day_fares, 0);
    assert_eq!(state.last_closed_day, None);

    // Inject the trip so its final walk completes exactly at midnight: the
    // boundary charge closes day zero first, then the arrival posts its fare
    // to day one.
    let midnight = GAME_DAY_SECONDS;
    let walk_seconds = 20.0;
    state.time = midnight - walk_seconds;
    state.day = 0;
    state.clock_minutes = caelum_core::clock::clock_minutes(state.time);
    state.paused = false;
    // The sim exists (trips must reference a resident), but its home is far
    // from both stops: the follow-up return commute plans walk-only and posts
    // no fare, so the ledger arithmetic stays exactly $200/$800 per day.
    state.sims = vec![travelling_worker_sim("sim-001", (20, 3).into())];
    state.active_trips = vec![final_leg_walk_trip(state.time)];
    let mut engine = common::running_engine_from_fixture(state);

    let result = engine.tick(walk_seconds);
    assert!(result.rejection.is_none());
    let closed_day_zero = engine.snapshot();
    assert!((closed_day_zero.time - midnight).abs() < 1e-9);
    assert_eq!(closed_day_zero.day, 1);
    assert_eq!(
        closed_day_zero.last_closed_day,
        Some(ClosedDayEconomy {
            day: 0,
            fares: 0,
            running_costs: 800,
            trips: 0,
            transit_trips: 0,
        }),
        "day zero closes with the two-bus debit before the midnight fare"
    );
    assert_eq!(closed_day_zero.day_fares, 200);
    assert_eq!(closed_day_zero.metrics.completed_trips, 1);
    assert_eq!(closed_day_zero.budget, starting_budget - 800 + 200);

    // The next rollover keeps only the latest record and the budget stays
    // consistent with the posted amounts.
    let result = engine.tick(GAME_DAY_SECONDS);
    assert!(result.rejection.is_none());
    let closed_day_one = engine.snapshot();
    assert_eq!(closed_day_one.day, 2);
    assert_eq!(
        closed_day_one.last_closed_day,
        Some(ClosedDayEconomy {
            day: 1,
            fares: 200,
            running_costs: 800,
            trips: 2,
            transit_trips: 1,
        }),
    );
    assert_eq!(closed_day_one.day_fares, 0);
    assert_eq!(closed_day_one.budget, starting_budget - 1_600 + 200);
}

#[test]
fn a_strictly_pre_midnight_arrival_inside_epsilon_stays_on_the_old_day() {
    let engine = blank_engine_with_two_bus_fleet();
    let mut state = engine.snapshot();

    // The final one-tile walk ends 0.8 µs before midnight. That is inside the
    // growth-boundary epsilon, but it is still strictly part of day zero.
    let midnight = GAME_DAY_SECONDS;
    let arrival = midnight - 0.000_000_8;
    state.time = arrival - 20.0;
    state.day = 0;
    state.clock_minutes = caelum_core::clock::clock_minutes(state.time);
    state.paused = false;
    state.sims = vec![travelling_worker_sim("sim-001", (20, 3).into())];
    state.active_trips = vec![final_leg_walk_trip(state.time)];
    let mut engine = common::running_engine_from_fixture(state);

    let result = engine.tick(21.0);
    assert!(result.rejection.is_none());
    let snapshot = engine.snapshot();
    assert_eq!(snapshot.day, 1);
    assert_eq!(
        snapshot.last_closed_day,
        Some(ClosedDayEconomy {
            day: 0,
            fares: 200,
            running_costs: 800,
            trips: 1,
            transit_trips: 1,
        }),
        "the pre-midnight arrival is scored before the day-zero ledger closes"
    );
    assert_eq!(snapshot.day_fares, 0);
    assert_eq!(snapshot.day_trips, 0);
    assert_eq!(snapshot.day_transit_trips, 0);
}

#[test]
fn zero_cost_zero_fare_day_still_closes_a_real_summary() {
    let mut request = caelum_core::canonical_default_request();
    let caelum_core::SandboxCreationRequest::Sandbox { template_id, .. } = &mut request else {
        unreachable!("canonical default request is a sandbox");
    };
    *template_id = "blankGrid".to_string();
    let mut engine =
        GameEngine::from_sandbox_request(request).expect("blank grid fixture request stays valid");
    let starting_budget = engine.snapshot().budget;
    let result = engine.dispatch(GameIntent::SetPaused { paused: false });
    assert!(result.applied && result.rejection.is_none());

    let result = engine.tick(GAME_DAY_SECONDS + 1.0);
    assert!(result.rejection.is_none());
    let snapshot = engine.snapshot();
    assert_eq!(
        snapshot.last_closed_day,
        Some(ClosedDayEconomy {
            day: 0,
            fares: 0,
            running_costs: 0,
            trips: 0,
            transit_trips: 0,
        }),
    );
    assert_eq!(snapshot.day_fares, 0);
    assert_eq!(snapshot.budget, starting_budget);
}
