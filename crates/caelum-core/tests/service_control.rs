//! Transit service metric derivation and publication (HPA-624 Task 2).
//!
//! Rust owns all service timing and fleet math. These integration tests lock
//! the public contract: `GameEngine::snapshot()` publishes derived
//! `service_metrics` for bus routes and Metro lines, `snapshot_for_save()` keeps persisted
//! saves free of them, incoming `serviceMetrics` never becomes authority, and
//! a structurally operational bus route with zero vehicles is not a passenger
//! service until a vehicle is assigned.
//!
//! The exact cycle-time vectors (302s/402s shuttle, 600/601 fleet rounding)
//! live as unit tests inside `src/service_control.rs` next to the `pub(crate)`
//! functions they lock.

use caelum_core::model::{
    ActiveTrip, CitizenRoutine, EconomyPreset, Point, PrivateCarTrip, RouteLeg, RoutePlan,
    ServiceDirection, Sim, TransitMode, TransitPath, TripPosition, TripPurpose, TripStatus,
};
use caelum_core::traffic::RoadFlow;
use caelum_core::transit::{leg_stand_seconds, BUS_CAPACITY, BUS_COST, METRO_CAPACITY, METRO_COST};
use caelum_core::{router, GameEngine, GameIntent, RejectionCode, RoadPreset, SnapshotLoadError};

/// Network used by a connected loop bus route with no assigned vehicles.
fn bus_network_engine() -> GameEngine {
    let mut engine = GameEngine::new();
    let road = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=12).map(|x| Point { x, y: 5 }).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(road.applied, "fixture road should apply: {road:?}");
    for point in [Point { x: 2, y: 4 }, Point { x: 12, y: 4 }] {
        let stop = engine.dispatch(GameIntent::AddBusStop { point });
        assert!(stop.applied, "fixture stop should apply: {stop:?}");
    }
    engine
}

/// Connected loop bus route with no assigned vehicles.
fn bus_route_engine() -> GameEngine {
    let mut engine = bus_network_engine();
    let route = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern: caelum_core::model::ServicePattern::Loop,
        waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
    });
    assert!(route.applied, "fixture route should apply: {route:?}");
    engine
}

fn one_bus_service_engine() -> GameEngine {
    let mut engine = bus_route_engine();
    assert!(
        engine
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "route-001".into(),
                target_headway_seconds: 3_600,
            })
            .applied
    );
    assert!(
        engine
            .dispatch(GameIntent::DeployInitialFleet {
                line_id: "route-001".into(),
            })
            .applied
    );
    assert_eq!(engine.snapshot().transit.routes[0].vehicle_ids.len(), 1);
    engine
}

fn creative_one_bus_service_engine() -> GameEngine {
    let mut deployed = one_bus_service_engine();
    let mut snapshot = deployed.snapshot_for_save();
    snapshot.rules.economy_preset = EconomyPreset::Creative;
    snapshot.budget = 399;
    GameEngine::from_snapshot(snapshot).unwrap()
}

/// Connected loop bus route whose cycle exceeds the tightened 60-second
/// test target, so tightening to it requires at least two vehicles.
fn long_bus_route_engine() -> GameEngine {
    let mut engine = GameEngine::new();
    let road = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=27).map(|x| Point { x, y: 5 }).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(road.applied, "fixture road should apply: {road:?}");
    for point in [Point { x: 2, y: 4 }, Point { x: 27, y: 4 }] {
        let stop = engine.dispatch(GameIntent::AddBusStop { point });
        assert!(stop.applied, "fixture stop should apply: {stop:?}");
    }
    let route = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern: caelum_core::model::ServicePattern::Loop,
        waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
    });
    assert!(route.applied, "fixture route should apply: {route:?}");
    engine
}

/// Connected free-flow loop bus route sized so the 50 sim s (1 game-hour)
/// target deploys exactly two evenly spaced vehicles and the projected
/// nominal headway lands on the target. The medium blank grid fits the
/// 40-tile straight road whose round trip is exactly 100 sim s.
fn even_headway_loop_engine() -> GameEngine {
    let mut engine =
        GameEngine::from_sandbox_request(caelum_core::SandboxCreationRequest::Sandbox {
            template_id: "blankGrid".to_string(),
            map_size: "medium".to_string(),
            economy_preset: "standard".to_string(),
            starting_capital: Some(120_000.0),
            demand_multiplier: Some(1.0),
            driving_side: "right".to_string(),
        })
        .expect("medium blank-grid fixture should construct");
    let road = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=42).map(|x| Point { x, y: 5 }).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(road.applied, "fixture road should apply: {road:?}");
    for point in [Point { x: 2, y: 4 }, Point { x: 42, y: 4 }] {
        let stop = engine.dispatch(GameIntent::AddBusStop { point });
        assert!(stop.applied, "fixture stop should apply: {stop:?}");
    }
    let route = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern: caelum_core::model::ServicePattern::Loop,
        waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
    });
    assert!(route.applied, "fixture route should apply: {route:?}");
    engine
}

/// Connected metro network with no line or assigned vehicles.
fn metro_network_engine() -> GameEngine {
    let mut engine = GameEngine::new();
    let track = engine.dispatch(GameIntent::LayTrackLine {
        points: (2..=12).map(|x| Point { x, y: 4 }).collect(),
    });
    assert!(track.applied, "fixture track should apply: {track:?}");
    for point in [Point { x: 2, y: 4 }, Point { x: 12, y: 4 }] {
        let station = engine.dispatch(GameIntent::AddMetroStation { point });
        assert!(station.applied, "fixture station should apply: {station:?}");
    }
    engine
}

/// Connected metro line with no assigned vehicles.
fn metro_line_engine() -> GameEngine {
    let mut engine = metro_network_engine();
    let line = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Metro,
        pattern: caelum_core::model::ServicePattern::Loop,
        waypoint_ids: vec!["station-001".to_string(), "station-002".to_string()],
    });
    assert!(line.applied, "fixture line should apply: {line:?}");
    engine
}

fn long_metro_line_engine() -> GameEngine {
    let mut engine = GameEngine::new();
    engine.set_budget_for_test(200_000);
    for points in [
        (2..=25).map(|x| Point { x, y: 2 }).collect::<Vec<_>>(),
        (2..=15).map(|y| Point { x: 25, y }).collect::<Vec<_>>(),
        (2..=25)
            .rev()
            .map(|x| Point { x, y: 15 })
            .collect::<Vec<_>>(),
        (2..=15)
            .rev()
            .map(|y| Point { x: 2, y })
            .collect::<Vec<_>>(),
    ] {
        let track = engine.dispatch(GameIntent::LayTrackLine { points });
        assert!(track.applied, "fixture track should apply: {track:?}");
    }
    for point in [
        Point { x: 2, y: 2 },
        Point { x: 25, y: 2 },
        Point { x: 25, y: 15 },
        Point { x: 2, y: 15 },
    ] {
        let station = engine.dispatch(GameIntent::AddMetroStation { point });
        assert!(station.applied, "fixture station should apply: {station:?}");
    }
    let line = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Metro,
        pattern: caelum_core::model::ServicePattern::Shuttle,
        waypoint_ids: vec![
            "station-001".to_string(),
            "station-002".to_string(),
            "station-003".to_string(),
            "station-004".to_string(),
        ],
    });
    assert!(line.applied, "fixture metro line should apply: {line:?}");
    engine
}

/// Free-flow cycle time derived the same way `service_control` derives it: every
/// current-path step at its stored per-step duration (flow-free).
fn free_flow_cycle_seconds(engine: &GameEngine) -> f64 {
    let route = &engine.snapshot().transit.routes[0];
    route
        .legs
        .iter()
        .map(|leg| {
            leg_stand_seconds(TransitMode::Bus, leg.kind)
                + leg
                    .current_path
                    .as_ref()
                    .map_or(0.0, |path| path.total_travel_seconds())
        })
        .sum()
}

/// A traveller anchored by a hand-authored waiting trip for the same id.
fn waiting_sim(id: &str, position: Point) -> Sim {
    Sim {
        id: id.to_string(),
        home: position,
        position,
        routine: CitizenRoutine::Worker {
            shift_template: "standard".to_string(),
            workplace: None,
        },
        next_activity: None,
    }
}

fn waiting_transit_trip(
    id: &str,
    sim_id: &str,
    line_id: &str,
    mode: TransitMode,
    position: Point,
    destination: Point,
    patience_remaining: f64,
) -> ActiveTrip {
    ActiveTrip {
        used_transit: false,
        id: id.to_string(),
        sim_id: sim_id.to_string(),
        purpose: TripPurpose::CommuteOutbound,
        origin: position,
        destination,
        position: position.into(),
        status: TripStatus::Waiting,
        deadline: 9_999.0,
        route_plan: Some(RoutePlan {
            estimated_seconds: 100.0,
            legs: vec![RouteLeg {
                mode,
                from: position,
                to: destination,
                line_id: Some(line_id.to_string()),
                service_direction: Some(ServiceDirection::Loop),
                board_itinerary_index: Some(0),
                alight_itinerary_index: Some(0),
            }],
        }),
        current_leg_index: 0,
        patience_remaining,
        // Single-leg fixture: current-leg wait equals total elapsed wait
        // (WAIT_PATIENCE_SECONDS - patience_remaining). Mirrors trips.rs.
        current_leg_wait_seconds: (240.0 - patience_remaining).max(0.0),
        private_car_trip: None,
    }
}

#[test]
fn bus_route_creation_is_fleet_free_and_budget_free() {
    let mut engine = bus_network_engine();
    let before = engine.snapshot();
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern: caelum_core::model::ServicePattern::Loop,
        waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
    });
    assert!(created.applied, "fixture route should apply: {created:?}");

    assert_eq!(
        engine.snapshot().transit.routes[0].target_headway_seconds,
        Some(100),
        "new routes start at the 100 sim s (2 game-hour) default"
    );
    assert!(engine.snapshot().transit.routes[0].vehicle_ids.is_empty());
    assert!(engine.snapshot().transit.vehicles.is_empty());
    assert_eq!(engine.snapshot().budget, before.budget);
}

#[test]
fn metro_line_creation_sets_default_headway_without_fleet() {
    let mut engine = metro_network_engine();
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Metro,
        pattern: caelum_core::model::ServicePattern::Loop,
        waypoint_ids: vec!["station-001".to_string(), "station-002".to_string()],
    });
    assert!(created.applied, "fixture line should apply: {created:?}");

    assert_eq!(
        engine.snapshot().transit.metro_lines[0].target_headway_seconds,
        Some(100),
        "new Metro lines start at the same 2 game-hour default"
    );
    assert!(engine.snapshot().transit.metro_lines[0]
        .vehicle_ids
        .is_empty());
    assert!(engine.snapshot().transit.vehicles.is_empty());
}

#[test]
fn standard_daily_operating_cost_crosses_budget_below_zero_at_midnight() {
    let mut engine = one_bus_service_engine();
    engine.set_budget_for_test(399);
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );

    let result = engine.tick(caelum_core::clock::GAME_DAY_SECONDS);

    assert!(result.applied);
    assert_eq!(engine.snapshot().day, 1);
    assert_eq!(engine.snapshot().budget, -1);
}

#[test]
fn creative_keeps_budget_across_midnight() {
    let mut engine = creative_one_bus_service_engine();
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );
    let _result = engine.tick(caelum_core::clock::GAME_DAY_SECONDS);
    assert_eq!(engine.snapshot().budget, 399);
    let snapshot = engine.snapshot();
    let metrics = snapshot.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("creative midnight response has metrics");
    assert_eq!(metrics.daily_operating_cost, 400);
    assert_eq!(metrics.estimated_daily_operating_cost, None);
}

#[test]
fn service_metrics_split_actual_and_estimated_daily_cost() {
    let mut engine = bus_route_engine();
    let targeted = engine.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "route-001".into(),
        target_headway_seconds: 3_600,
    });
    assert!(targeted.applied, "target should apply: {targeted:?}");

    let snapshot = engine.snapshot();
    let setup = snapshot.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("setup response has metrics");
    assert_eq!(setup.daily_operating_cost, 0);
    assert_eq!(setup.estimated_daily_operating_cost, Some(400));

    let deployed = engine.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".into(),
    });
    assert!(deployed.applied, "deployment should apply: {deployed:?}");
    let snapshot = engine.snapshot();
    let metrics = snapshot.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("deployed response has metrics");
    assert_eq!(metrics.daily_operating_cost, 400);
    assert_eq!(metrics.estimated_daily_operating_cost, None);
}

#[test]
fn globally_paused_active_service_keeps_actual_daily_operating_cost() {
    let mut engine = one_bus_service_engine();
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: true })
            .applied
    );

    let paused = engine.snapshot();
    let metrics = paused.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("paused response has metrics");
    assert_eq!(metrics.daily_operating_cost, 400);
    assert_eq!(metrics.estimated_daily_operating_cost, None);
}

#[test]
fn daily_charge_is_identical_for_coarse_and_split_ticks() {
    let mut coarse = one_bus_service_engine();
    let mut split = one_bus_service_engine();
    coarse.set_budget_for_test(5_000);
    split.set_budget_for_test(5_000);
    assert!(
        coarse
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );
    assert!(
        split
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );

    let _coarse_result = coarse.tick(caelum_core::clock::GAME_DAY_SECONDS + 60.0);
    let _ = split.tick(caelum_core::clock::GAME_DAY_SECONDS - 10.0);
    let _split_result = split.tick(70.0);

    assert_eq!(coarse.snapshot().time, split.snapshot().time);
    assert_eq!(coarse.snapshot().day, split.snapshot().day);
    assert_eq!(coarse.snapshot().budget, split.snapshot().budget);
}

#[test]
fn restored_post_midnight_snapshot_does_not_charge_again_same_day() {
    let mut engine = one_bus_service_engine();
    engine.set_budget_for_test(1_000);
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );
    let _midnight = engine.tick(caelum_core::clock::GAME_DAY_SECONDS);
    assert_eq!(engine.snapshot().budget, 600);

    let saved = engine.snapshot_for_save();
    let mut restored = GameEngine::from_snapshot(saved).unwrap();
    assert!(
        restored
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );
    let _later = restored.tick(10.0);

    assert_eq!(restored.snapshot().day, 1);
    assert_eq!(restored.snapshot().budget, 600);
}

#[test]
fn paused_route_does_not_incur_daily_operating_cost() {
    let mut paused_route = one_bus_service_engine();
    paused_route.set_budget_for_test(1_000);
    assert!(
        paused_route
            .dispatch(GameIntent::SetRouteActive {
                route_id: "route-001".into(),
                active: false,
            })
            .applied
    );
    assert!(
        paused_route
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );
    let _result = paused_route.tick(caelum_core::clock::GAME_DAY_SECONDS);
    assert_eq!(paused_route.snapshot().budget, 1_000);
}

#[test]
fn broken_service_does_not_incur_daily_operating_cost() {
    let mut broken = one_bus_service_engine();
    broken.set_budget_for_test(1_000);
    assert!(
        broken
            .dispatch(GameIntent::RemoveAtTile {
                point: Point { x: 6, y: 5 },
            })
            .applied
    );
    assert!(
        broken
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );
    let _result = broken.tick(caelum_core::clock::GAME_DAY_SECONDS);
    assert_eq!(broken.snapshot().budget, 1_000);
}

#[test]
fn metro_line_creation_is_fleet_free_and_budget_free() {
    let mut engine = metro_network_engine();
    let before = engine.snapshot();
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Metro,
        pattern: caelum_core::model::ServicePattern::Loop,
        waypoint_ids: vec!["station-001".to_string(), "station-002".to_string()],
    });
    assert!(created.applied, "fixture line should apply: {created:?}");

    assert!(engine.snapshot().transit.metro_lines[0]
        .vehicle_ids
        .is_empty());
    assert!(engine.snapshot().transit.vehicles.is_empty());
    assert_eq!(engine.snapshot().budget, before.budget);
}

#[test]
fn target_headway_is_a_persistent_planning_input_and_enforces_the_minimum() {
    let mut engine = bus_route_engine();
    let before = engine.snapshot();
    let revision = before.transit.routes[0].revision;

    // Contract values, kept explicit so a constant change cannot silently
    // drift: the floor is 25 sim s (30 game minutes) and the default is
    // 100 sim s (2 game hours).
    assert_eq!(caelum_core::MIN_HEADWAY_SECONDS, 25);
    assert_eq!(caelum_core::DEFAULT_TARGET_HEADWAY_SECONDS, 100);
    assert_eq!(
        before.transit.routes[0].target_headway_seconds,
        Some(caelum_core::DEFAULT_TARGET_HEADWAY_SECONDS)
    );

    let invalid = engine.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "route-001".to_string(),
        target_headway_seconds: 24,
    });
    assert_eq!(
        invalid.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::InvalidHeadway),
        "24 sim s sits below the 30 game-minute floor"
    );
    assert_eq!(
        engine.snapshot().transit.routes[0].target_headway_seconds,
        Some(caelum_core::DEFAULT_TARGET_HEADWAY_SECONDS)
    );

    let applied = engine.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "route-001".to_string(),
        target_headway_seconds: 25,
    });
    assert!(applied.applied, "floor headway should apply: {applied:?}");
    assert_eq!(
        engine.snapshot().transit.routes[0].target_headway_seconds,
        Some(25)
    );
    assert_eq!(engine.snapshot().transit.routes[0].revision, revision);
    assert!(engine.snapshot().transit.routes[0].vehicle_ids.is_empty());
    assert_eq!(engine.snapshot().budget, before.budget);

    let unchanged = engine.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "route-001".to_string(),
        target_headway_seconds: 25,
    });
    assert!(
        !unchanged.applied,
        "same target should be a no-op: {unchanged:?}"
    );
    assert!(unchanged.rejection.is_none());
    assert_eq!(engine.snapshot().transit.routes[0].revision, revision);

    let one_game_hour = engine.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "route-001".to_string(),
        target_headway_seconds: 50,
    });
    assert!(
        one_game_hour.applied,
        "the 1 game-hour (50 sim s) ladder step should apply: {one_game_hour:?}"
    );
    assert_eq!(
        engine.snapshot().transit.routes[0].target_headway_seconds,
        Some(50)
    );

    // A deployed service can be retargeted: only the planning target moves;
    // every live vehicle and trip value is preserved.
    let mut deployed = one_bus_service_engine();
    let service_before = deployed.snapshot();
    let service_revision = service_before.transit.routes[0].revision;
    let retarget = deployed.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "route-001".to_string(),
        target_headway_seconds: 120,
    });
    assert!(
        retarget.applied,
        "deployed retarget should apply: {retarget:?}"
    );
    let service_after = deployed.snapshot();
    assert_eq!(
        service_after.transit.routes[0].target_headway_seconds,
        Some(120)
    );
    assert_eq!(
        service_after.transit.routes[0].revision, service_revision,
        "target edits do not change structural route revision"
    );
    assert_eq!(
        service_after.transit.routes[0].vehicle_ids, service_before.transit.routes[0].vehicle_ids,
        "vehicle IDs must survive retarget"
    );
    assert_eq!(
        service_after.transit.vehicles, service_before.transit.vehicles,
        "vehicle cursors, parked positions, and passengers must survive retarget"
    );
    assert_eq!(
        service_after.active_trips, service_before.active_trips,
        "trip state must survive retarget"
    );
    assert_eq!(service_after.budget, service_before.budget);
    let second_deploy = deployed.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert_eq!(
        second_deploy
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::FleetAlreadyAssigned),
        "retargeting must not unlock a second initial deployment"
    );

    // A tighter target raises the recommendation without changing the fleet;
    // a looser target leaves deployed surplus vehicles in place.
    let mut tuned = long_bus_route_engine();
    tuned.set_budget_for_test(10 * BUS_COST);
    assert!(
        tuned
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "route-001".to_string(),
                target_headway_seconds: 3_600,
            })
            .applied
    );
    assert!(
        tuned
            .dispatch(GameIntent::DeployInitialFleet {
                line_id: "route-001".to_string(),
            })
            .applied
    );
    let snapshot = tuned.snapshot();
    let metrics = snapshot.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("deployed route has metrics");
    assert_eq!(metrics.assigned_fleet, 1);
    assert_eq!(metrics.required_fleet, Some(1));
    let fleet = tuned.snapshot().transit.routes[0].vehicle_ids.clone();

    assert!(
        tuned
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "route-001".to_string(),
                target_headway_seconds: 60,
            })
            .applied
    );
    let snapshot = tuned.snapshot();
    let metrics = snapshot.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("tightened route has metrics");
    assert_eq!(
        metrics.assigned_fleet, 1,
        "required fleet is guidance; the fleet does not change"
    );
    assert!(
        metrics.required_fleet.unwrap_or(0) > 1,
        "tighter target should raise required fleet: {metrics:?}"
    );
    assert_eq!(tuned.snapshot().transit.routes[0].vehicle_ids, fleet);

    assert!(
        tuned
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );
    let topped_up = tuned.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".to_string(),
    });
    assert!(
        topped_up.applied,
        "shortfall top-up should apply: {topped_up:?}"
    );
    assert!(
        tuned
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "route-001".to_string(),
                target_headway_seconds: 3_600,
            })
            .applied
    );
    let snapshot = tuned.snapshot();
    let metrics = snapshot.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("loosened route has metrics");
    assert_eq!(metrics.required_fleet, Some(1));
    assert!(
        metrics.assigned_fleet > metrics.required_fleet.unwrap_or(0),
        "looser target leaves deployed surplus: {metrics:?}"
    );
    assert_eq!(tuned.snapshot().transit.routes[0].vehicle_ids.len(), 2);
    assert_eq!(tuned.snapshot().transit.vehicles.len(), 2);
}

#[test]
fn deployed_metro_retarget_updates_target_without_touching_live_state() {
    let mut engine = metro_line_engine();
    assert!(
        engine
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "metro-001".to_string(),
                target_headway_seconds: 3_600,
            })
            .applied
    );
    engine.set_budget_for_test(METRO_COST);
    assert!(
        engine
            .dispatch(GameIntent::DeployInitialFleet {
                line_id: "metro-001".to_string(),
            })
            .applied
    );

    // Representative Metro floor case on the same fixture: the 25 sim s
    // floor applies to Metro lines too, and 24 sim s is rejected without
    // building a candidate.
    let below_floor = engine.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "metro-001".to_string(),
        target_headway_seconds: 24,
    });
    assert_eq!(
        below_floor
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::InvalidHeadway),
        "24 sim s sits below the Metro floor too"
    );
    assert!(
        engine
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "metro-001".to_string(),
                target_headway_seconds: 25,
            })
            .applied,
        "the Metro floor target should apply"
    );
    assert!(
        engine
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "metro-001".to_string(),
                target_headway_seconds: 3_600,
            })
            .applied,
        "restore the fixture target for the retarget scenario"
    );

    let before = engine.snapshot();
    let revision = before.transit.metro_lines[0].revision;

    let retarget = engine.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "metro-001".to_string(),
        target_headway_seconds: 120,
    });
    assert!(
        retarget.applied,
        "metro retarget should apply: {retarget:?}"
    );
    let after = engine.snapshot();
    assert_eq!(
        after.transit.metro_lines[0].target_headway_seconds,
        Some(120)
    );
    assert_eq!(
        after.transit.metro_lines[0].revision, revision,
        "target edits do not change structural line revision"
    );
    assert_eq!(
        after.transit.vehicles, before.transit.vehicles,
        "metro fleet live state must survive retarget"
    );
    assert_eq!(
        after.transit.metro_lines[0].vehicle_ids,
        before.transit.metro_lines[0].vehicle_ids
    );
    assert_eq!(after.budget, before.budget);
}

/// Deterministic arrival-spacing proof on a free-flow loop: after deploying
/// the actual fleet at the 50 sim s target, successive arrivals at one stop
/// are spaced one projected nominal headway apart. The observation is pure
/// Rust — fixed small engine ticks read vehicle itinerary transitions; no
/// wall clock, browser polling, or production arrival instrumentation.
#[test]
fn deployed_fleet_arrivals_match_the_nominal_headway_at_target() {
    let mut engine = even_headway_loop_engine();
    assert!(
        engine
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "route-001".to_string(),
                target_headway_seconds: 50,
            })
            .applied
    );
    assert!(
        engine
            .dispatch(GameIntent::DeployInitialFleet {
                line_id: "route-001".to_string(),
            })
            .applied
    );
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );

    // Nominal comes from the projected service metrics, not local arithmetic.
    let metrics = engine.snapshot().transit.routes[0]
        .service_metrics
        .clone()
        .expect("a deployed route publishes service metrics");
    assert_eq!(
        metrics.assigned_fleet, 3,
        "the fixture is sized so the 50 s target needs three vehicles once each leg's stand is counted"
    );
    let nominal = metrics
        .nominal_headway_seconds
        .expect("a deployed fleet publishes a nominal headway");
    assert!(
        nominal <= 50.0,
        "nominal must respect the target after initial deployment: {nominal}"
    );
    // Independently computed from the fixture's own route legs: every leg's
    // stand plus each path step at its stored per-step duration.
    let legs = engine.snapshot().transit.routes[0].legs.clone();
    let expected_round_trip: f64 = legs
        .iter()
        .map(|leg| {
            let path = leg.current_path.as_ref().expect("fixture leg has a path");
            leg_stand_seconds(TransitMode::Bus, leg.kind)
                + (0..path.step_count())
                    .map(|index| path.step(index).expect("indexed step").travel_seconds())
                    .sum::<f64>()
        })
        .sum();
    assert!(
        (expected_round_trip - 104.0).abs() < 1e-9,
        "fixture arithmetic: 2 legs x (40 steps x 1.25 s + 2 s stand) = 104 s, got {expected_round_trip}"
    );
    assert!(
        (metrics.round_trip_seconds - expected_round_trip).abs() < 1e-9,
        "the projected round trip is the stand-inclusive {}: got {}",
        expected_round_trip,
        metrics.round_trip_seconds
    );
    assert!(
        (nominal - expected_round_trip / 3.0).abs() < 1e-9,
        "nominal divides the independently computed {expected_round_trip} s round trip across the deployed fleet of 3: got {nominal}"
    );

    assert_eq!(legs.len(), 2, "two-stop Loop fixture has two service legs");
    let arrival_stop = "stop-002";
    assert_eq!(legs[1].from_waypoint_id, arrival_stop);

    // Initial placement is excluded: the baseline cursors are read after the
    // deployment and before any tick, so only in-motion transitions count.
    let mut previous: Vec<usize> = engine
        .snapshot()
        .transit
        .vehicles
        .iter()
        .map(|vehicle| vehicle.itinerary_index % legs.len())
        .collect();
    let step = 0.5_f64;
    let mut elapsed = 0.0_f64;
    let mut arrivals: Vec<f64> = Vec::new();
    while arrivals.len() < 3 && elapsed < 400.0 {
        engine.tick(step);
        elapsed += step;
        let snapshot = engine.snapshot();
        for (index, vehicle) in snapshot.transit.vehicles.iter().enumerate() {
            let leg_index = vehicle.itinerary_index % legs.len();
            if leg_index != previous[index] && legs[leg_index].from_waypoint_id == arrival_stop {
                arrivals.push(elapsed);
            }
            previous[index] = leg_index;
        }
    }
    assert!(
        arrivals.len() >= 3,
        "expected three arrivals at {arrival_stop}, got {arrivals:?}"
    );
    // Each arrival is observed within one tick and a gap spans two tick
    // boundaries, so only the bounded observation-step error is allowed.
    for pair in arrivals.windows(2) {
        let gap = pair[1] - pair[0];
        assert!(
            (gap - nominal).abs() <= 2.0 * step,
            "measured gap {gap} s must match nominal {nominal} s within the observation error"
        );
    }
}

#[test]
fn deployment_requires_target_and_existing_route_state() {
    let mut snapshot = bus_route_engine().snapshot_for_save();
    snapshot.transit.routes[0].target_headway_seconds = None;
    let mut missing_target = GameEngine::from_snapshot(snapshot).unwrap();
    let missing = missing_target.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert_eq!(
        missing.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::HeadwayNotSet),
    );

    let mut inactive = bus_route_engine();
    assert!(
        inactive
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "route-001".to_string(),
                target_headway_seconds: 60,
            })
            .applied
    );
    assert!(
        inactive
            .dispatch(GameIntent::SetRouteActive {
                route_id: "route-001".to_string(),
                active: false,
            })
            .applied
    );
    let inactive_result = inactive.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert_eq!(
        inactive_result
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::InactiveRoute),
    );

    let mut broken = bus_route_engine();
    assert!(
        broken
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "route-001".to_string(),
                target_headway_seconds: 60,
            })
            .applied
    );
    assert!(
        broken
            .dispatch(GameIntent::RemoveAtTile {
                point: Point { x: 6, y: 5 },
            })
            .applied
    );
    let broken_result = broken.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert_eq!(
        broken_result
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::DisconnectedLeg),
    );
}

#[test]
fn deployment_rejects_existing_fleet_before_target_or_route_state() {
    let mut before_target = bus_route_engine();
    let assigned = before_target.dispatch(GameIntent::AssignVehicle {
        mode: "bus".to_string(),
        line_id: "route-001".to_string(),
    });
    assert!(
        assigned.applied,
        "fixture vehicle should apply: {assigned:?}"
    );
    let missing_target = before_target.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert_eq!(
        missing_target
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::FleetAlreadyAssigned),
    );

    let mut paused = bus_route_engine();
    assert!(
        paused
            .dispatch(GameIntent::AssignVehicle {
                mode: "bus".to_string(),
                line_id: "route-001".to_string(),
            })
            .applied
    );
    assert!(
        paused
            .dispatch(GameIntent::SetRouteActive {
                route_id: "route-001".to_string(),
                active: false,
            })
            .applied
    );
    let paused_result = paused.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert_eq!(
        paused_result
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::FleetAlreadyAssigned),
    );

    let mut broken = bus_route_engine();
    assert!(
        broken
            .dispatch(GameIntent::AssignVehicle {
                mode: "bus".to_string(),
                line_id: "route-001".to_string(),
            })
            .applied
    );
    assert!(
        broken
            .dispatch(GameIntent::RemoveAtTile {
                point: Point { x: 6, y: 5 },
            })
            .applied
    );
    let broken_result = broken.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert_eq!(
        broken_result
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::FleetAlreadyAssigned),
    );
}

#[test]
fn metro_deployment_uses_line_id_and_metro_cost_atomically() {
    let mut setup = metro_line_engine();
    let targeted = setup.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "metro-001".to_string(),
        target_headway_seconds: 60,
    });
    assert!(targeted.applied, "metro target should apply: {targeted:?}");
    let required = setup.snapshot().transit.metro_lines[0]
        .service_metrics
        .as_ref()
        .and_then(|metrics| metrics.required_fleet)
        .expect("targeted metro line should expose required fleet");
    let total_cost = i32::try_from(required)
        .expect("fixture fleet fits i32")
        .checked_mul(METRO_COST)
        .expect("fixture fleet cost fits i32");
    let configured = setup.snapshot_for_save();

    let mut exact = GameEngine::from_snapshot(configured.clone()).expect("exact fixture loads");
    exact.set_budget_for_test(total_cost);
    let deployed = exact.dispatch(GameIntent::DeployInitialFleet {
        line_id: "metro-001".to_string(),
    });
    assert!(deployed.applied, "exact budget should deploy: {deployed:?}");
    assert_eq!(
        exact.snapshot().transit.metro_lines[0].vehicle_ids.len(),
        required
    );
    assert_eq!(exact.snapshot().transit.vehicles.len(), required);
    assert_eq!(exact.snapshot().budget, 0);

    let mut short = GameEngine::from_snapshot(configured.clone()).expect("short fixture loads");
    short.set_budget_for_test(total_cost - 1);
    let before = short.snapshot();
    let rejected = short.dispatch(GameIntent::DeployInitialFleet {
        line_id: "metro-001".to_string(),
    });
    assert_eq!(
        rejected.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::InsufficientBudget),
    );
    assert!(short.snapshot().transit.metro_lines[0]
        .vehicle_ids
        .is_empty());
    assert!(short.snapshot().transit.vehicles.is_empty());
    assert_eq!(short.snapshot().budget, before.budget);

    let mut creative_state = configured;
    creative_state.rules.economy_preset = EconomyPreset::Creative;
    creative_state.budget = 7;
    let mut creative = GameEngine::from_snapshot(creative_state).expect("creative fixture loads");
    let creative_budget = creative.snapshot().budget;
    let creative_result = creative.dispatch(GameIntent::DeployInitialFleet {
        line_id: "metro-001".to_string(),
    });
    assert!(
        creative_result.applied,
        "creative deploy should be free: {creative_result:?}"
    );
    assert_eq!(
        creative.snapshot().transit.metro_lines[0].vehicle_ids.len(),
        required
    );
    assert_eq!(creative.snapshot().budget, creative_budget);
}

#[test]
fn deployment_buys_the_whole_fleet_atomically_and_is_one_shot() {
    let mut exact = bus_route_engine();
    assert!(
        exact
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "route-001".to_string(),
                target_headway_seconds: 60,
            })
            .applied
    );
    let required = exact.snapshot().transit.routes[0]
        .service_metrics
        .as_ref()
        .and_then(|metrics| metrics.required_fleet)
        .expect("targeted route should expose required fleet");
    let cost = i32::try_from(required)
        .expect("fixture fleet fits i32")
        .checked_mul(BUS_COST)
        .expect("fixture fleet cost fits i32");
    exact.set_budget_for_test(cost);
    let deployed = exact.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert!(deployed.applied, "exact budget should deploy: {deployed:?}");
    assert_eq!(
        exact.snapshot().transit.routes[0].vehicle_ids.len(),
        required
    );
    assert_eq!(
        exact.snapshot().transit.vehicles.len(),
        required,
        "all vehicles must be added together"
    );
    assert_eq!(exact.snapshot().budget, 0);

    let second = exact.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert_eq!(
        second.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::FleetAlreadyAssigned),
    );

    let mut short = bus_route_engine();
    assert!(
        short
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "route-001".to_string(),
                target_headway_seconds: 60,
            })
            .applied
    );
    short.set_budget_for_test(cost - 1);
    let before = short.snapshot();
    let rejected = short.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert_eq!(
        rejected.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::InsufficientBudget),
    );
    assert_eq!(short.snapshot().transit.routes[0].vehicle_ids.len(), 0);
    assert_eq!(short.snapshot().transit.vehicles.len(), 0);
    assert_eq!(short.snapshot().budget, before.budget);

    let mut creative_state = bus_route_engine().snapshot_for_save();
    creative_state.transit.routes[0].target_headway_seconds = Some(60);
    creative_state.rules.economy_preset = EconomyPreset::Creative;
    creative_state.budget = 0;
    let mut creative = GameEngine::from_snapshot(creative_state).expect("creative fixture loads");
    let creative_result = creative.dispatch(GameIntent::DeployInitialFleet {
        line_id: "route-001".to_string(),
    });
    assert!(
        creative_result.applied,
        "creative deploy should be free: {creative_result:?}"
    );
    assert_eq!(
        creative.snapshot().transit.routes[0].vehicle_ids.len(),
        required
    );
    assert_eq!(creative.snapshot().budget, 0);
}

fn shortfall_bus_engine() -> GameEngine {
    let mut engine = long_bus_route_engine();
    let cycle = engine.snapshot().transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("fixture route has service metrics")
        .round_trip_seconds;
    assert!(cycle > 60.0, "fixture must support a multi-vehicle fleet");
    let target = ((cycle / 2.0).ceil() as u32).max(60);

    assert!(
        engine
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "route-001".into(),
                target_headway_seconds: target,
            })
            .applied
    );
    assert!(
        engine
            .dispatch(GameIntent::DeployInitialFleet {
                line_id: "route-001".into(),
            })
            .applied
    );
    assert!(
        engine.snapshot().transit.routes[0]
            .service_metrics
            .as_ref()
            .expect("deployed route has metrics")
            .assigned_fleet
            >= 2
    );

    let mut slowed = engine.snapshot_for_save();
    for leg in &mut slowed.transit.routes[0].legs {
        let Some(TransitPath::Road {
            steps,
            total_travel_seconds,
        }) = leg.current_path.as_mut()
        else {
            continue;
        };
        for step in steps.iter_mut() {
            step.travel_seconds *= 2.0;
        }
        *total_travel_seconds = steps.iter().map(|step| step.travel_seconds).sum();
    }
    let slowed_cycle: f64 = slowed.transit.routes[0]
        .legs
        .iter()
        .filter_map(|leg| leg.current_path.as_ref())
        .flat_map(|path| path.step_refs())
        .map(|step| step.travel_seconds())
        .sum();
    assert!(
        slowed_cycle > cycle,
        "timing fixture did not change: {slowed_cycle} vs {cycle}"
    );
    let traffic_path = slowed.transit.routes[0]
        .legs
        .iter()
        .filter_map(|leg| leg.current_path.as_ref())
        .find(|path| !path.road_steps().is_empty())
        .cloned()
        .expect("fixture has a road service path");
    for index in 0..8 {
        let suffix = format!("{:03}", index + 1);
        let sim_id = format!("sim-{suffix}");
        slowed.sims.push(Sim {
            id: sim_id.clone(),
            home: Point { x: 2, y: 4 },
            position: Point { x: 2, y: 4 },
            routine: CitizenRoutine::Worker {
                shift_template: "standard".to_string(),
                workplace: None,
            },
            // The driving trip below owns this citizen.
            next_activity: None,
        });
        slowed.active_trips.push(ActiveTrip {
            used_transit: false,
            id: format!("traffic-{suffix}"),
            sim_id,
            purpose: TripPurpose::CommuteOutbound,
            origin: Point { x: 2, y: 5 },
            destination: Point { x: 27, y: 5 },
            position: TripPosition { x: 2.0, y: 5.0 },
            status: TripStatus::Driving,
            deadline: 300.0,
            route_plan: None,
            current_leg_index: 0,
            patience_remaining: 30.0,
            current_leg_wait_seconds: 0.0,
            private_car_trip: Some(PrivateCarTrip {
                path: traffic_path.clone(),
                arrival_time: 100.0,
            }),
        });
    }
    let mut engine = GameEngine::from_snapshot(slowed).expect("slowed fixture loads");
    let resumed = engine.dispatch(GameIntent::SetPaused { paused: false });
    assert!(resumed.applied, "resume should apply: {resumed:?}");
    engine
}

#[test]
fn add_service_vehicle_fills_bus_shortfall_without_repositioning_existing_fleet() {
    let waiting_point = Point { x: 2, y: 4 };
    let destination = Point { x: 27, y: 4 };
    let mut state = shortfall_bus_engine().snapshot_for_save();
    state.paused = true;
    state.sims.push(waiting_sim("sim-009", waiting_point));
    state.active_trips.push(waiting_transit_trip(
        "waiting",
        "sim-009",
        "route-001",
        TransitMode::Bus,
        waiting_point,
        destination,
        59.0,
    ));
    let mut engine = GameEngine::from_snapshot(state.clone()).expect("shortfall waiter loads");
    let resumed = engine.dispatch(GameIntent::SetPaused { paused: false });
    assert!(resumed.applied, "resume should apply: {resumed:?}");

    let snapshot = engine.snapshot();
    let metrics = snapshot.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("slowed route has metrics");
    assert_eq!(metrics.waiting_at_risk_count, 1);
    assert!(metrics.longest_wait_seconds.is_some());
    assert_eq!(metrics.next_vehicle_cost, Some(BUS_COST));
    assert!(
        metrics.required_fleet.expect("target is set") > metrics.assigned_fleet,
        "slowed cycle should create a shortfall: {metrics:?}"
    );
    let before = snapshot;
    let wire_before = serde_json::to_value(&before).expect("shortfall response serializes");
    assert_eq!(
        wire_before["transit"]["routes"][0]["serviceMetrics"]["nextVehicleCost"],
        serde_json::json!(BUS_COST)
    );
    // An independent engine over the same durable snapshot stands in for the
    // paused service: global pause is a planning state, not a purchase lock.
    let paused = GameEngine::from_snapshot(state).expect("shortfall waiter loads");
    assert_eq!(
        paused.snapshot().transit.routes[0]
            .service_metrics
            .as_ref()
            .expect("paused response has metrics")
            .next_vehicle_cost,
        Some(BUS_COST),
        "globally paused service still publishes the purchase offer"
    );
    let existing = before.transit.vehicles.clone();
    let before_budget = before.budget;

    let added = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(added.applied, "top-up should apply: {added:?}");
    assert_eq!(engine.snapshot().transit.vehicles.len(), existing.len() + 1);
    assert_eq!(
        &engine.snapshot().transit.vehicles[..existing.len()],
        existing.as_slice(),
        "existing vehicles must remain byte-for-byte unchanged"
    );
    let snapshot = engine.snapshot();
    let new_vehicle = snapshot
        .transit
        .vehicles
        .last()
        .expect("top-up appends one vehicle");
    assert_eq!(new_vehicle.mode, TransitMode::Bus);
    assert_eq!(new_vehicle.capacity, BUS_CAPACITY);
    assert!(
        existing.iter().all(|vehicle| {
            (
                new_vehicle.itinerary_index,
                new_vehicle.path_step_index,
                new_vehicle.step_progress,
            ) != (
                vehicle.itinerary_index,
                vehicle.path_step_index,
                vehicle.step_progress,
            )
        }),
        "new vehicle cursor must occupy a distinct cycle offset"
    );
    assert_eq!(engine.snapshot().budget, before_budget - BUS_COST);
    assert_eq!(
        engine.snapshot().transit.routes[0]
            .service_metrics
            .as_ref()
            .expect("top-up response has metrics")
            .next_vehicle_cost,
        Some(BUS_COST),
        "the purchase offer stays available after an accepted purchase"
    );
    let wire = serde_json::to_value(engine.snapshot()).expect("top-up response serializes");
    assert_eq!(
        wire["transit"]["routes"][0]["serviceMetrics"]["nextVehicleCost"],
        serde_json::json!(BUS_COST)
    );
}

#[test]
fn globally_paused_active_service_still_publishes_and_accepts_one_add() {
    let mut engine = shortfall_bus_engine();
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: true })
            .applied
    );
    let before = engine.snapshot();
    assert_eq!(
        before.transit.routes[0]
            .service_metrics
            .as_ref()
            .expect("paused route has metrics")
            .next_vehicle_cost,
        Some(BUS_COST),
        "global pause must not hide the purchase offer"
    );

    let result = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(result.applied, "paused purchase should apply: {result:?}");
    assert_eq!(
        engine.snapshot().budget,
        before.budget - BUS_COST,
        "a paused purchase is a real paid purchase"
    );
    assert_eq!(
        engine.snapshot().transit.routes[0].vehicle_ids.len(),
        before.transit.routes[0].vehicle_ids.len() + 1
    );
}

#[test]
fn add_service_vehicle_is_free_in_creative_mode() {
    let mut state = shortfall_bus_engine().snapshot_for_save();
    state.rules.economy_preset = EconomyPreset::Creative;
    state.budget = 7;
    let mut engine = GameEngine::from_snapshot(state).expect("creative shortfall loads");
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );
    let before = engine.snapshot();
    let result = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(result.applied, "creative top-up should apply: {result:?}");
    assert_eq!(engine.snapshot().budget, before.budget);
    assert_eq!(
        engine.snapshot().transit.routes[0].vehicle_ids.len(),
        before.transit.routes[0].vehicle_ids.len() + 1
    );
}

#[test]
fn add_service_vehicle_rejects_insufficient_standard_budget_atomically() {
    let mut engine = shortfall_bus_engine();
    engine.set_budget_for_test(BUS_COST - 1);
    let before = engine.snapshot();
    let result = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".into(),
    });
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::InsufficientBudget)
    );
    assert_eq!(engine.snapshot().budget, before.budget);
    assert_eq!(
        engine.snapshot().transit.vehicles.len(),
        before.transit.vehicles.len()
    );
}

/// The recommendation is guidance, not a purchase cap: a bus exactly at the
/// recommendation accepts one Add, and a bus already above it accepts another
/// — each accepted dispatch appends exactly one vehicle and keeps the offer
/// available.
#[test]
fn repeated_add_actions_each_append_exactly_one_vehicle() {
    let mut engine = one_bus_service_engine();
    engine.set_budget_for_test(10 * BUS_COST);
    let before = engine.snapshot();
    let before_metrics = before.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("deployed route has metrics");
    assert_eq!(
        before_metrics.required_fleet,
        Some(before.transit.routes[0].vehicle_ids.len()),
        "fixture deploys exactly the recommended fleet"
    );
    assert_eq!(before_metrics.next_vehicle_cost, Some(BUS_COST));

    let first = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(
        first.applied,
        "at-recommendation add should apply: {first:?}"
    );
    let after_first = engine.snapshot();
    assert_eq!(
        after_first.transit.routes[0].vehicle_ids.len(),
        before.transit.routes[0].vehicle_ids.len() + 1
    );
    assert_eq!(after_first.budget, before.budget - BUS_COST);
    assert_eq!(
        after_first.transit.routes[0]
            .service_metrics
            .as_ref()
            .expect("metrics after first add")
            .next_vehicle_cost,
        Some(BUS_COST),
        "the offer stays available while otherwise eligible"
    );

    // The fleet is now above the recommendation; an explicit extra capacity
    // purchase is still accepted.
    let second = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(
        second.applied,
        "above-recommendation add should apply: {second:?}"
    );
    let after_second = engine.snapshot();
    assert_eq!(
        after_second.transit.routes[0].vehicle_ids.len(),
        after_first.transit.routes[0].vehicle_ids.len() + 1
    );
    assert_eq!(after_second.budget, after_first.budget - BUS_COST);
    let metrics = after_second.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("metrics after second add");
    assert!(
        after_second.transit.routes[0].vehicle_ids.len()
            > metrics.required_fleet.expect("target is set"),
        "fixture must end above the recommendation: {metrics:?}"
    );
    assert_eq!(metrics.next_vehicle_cost, Some(BUS_COST));
}

#[test]
fn add_service_vehicle_validates_service_state_before_budget() {
    let mut inactive = shortfall_bus_engine();
    inactive.set_budget_for_test(0);
    assert!(
        inactive
            .dispatch(GameIntent::SetRouteActive {
                route_id: "route-001".into(),
                active: false,
            })
            .applied
    );
    let inactive_result = inactive.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".into(),
    });
    assert_eq!(
        inactive_result
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::InactiveRoute)
    );

    let mut disconnected = shortfall_bus_engine();
    disconnected.set_budget_for_test(0);
    assert!(
        disconnected
            .dispatch(GameIntent::RemoveAtTile {
                point: Point { x: 6, y: 5 },
            })
            .applied
    );
    let disconnected_result = disconnected.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".into(),
    });
    assert_eq!(
        disconnected_result
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::DisconnectedLeg)
    );

    let mut missing = GameEngine::new();
    missing.set_budget_for_test(0);
    let missing_result = missing.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".into(),
    });
    assert_eq!(
        missing_result
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::RouteNotFound)
    );
}

/// `AddServiceVehicle` never bypasses initial deployment: a zero-fleet line
/// and a fleet assigned before any target exists both stay free no-ops.
#[test]
fn zero_fleet_and_missing_target_adds_stay_free_no_ops() {
    let mut zero = bus_route_engine();
    assert!(
        zero.dispatch(GameIntent::SetServiceTargetHeadway {
            line_id: "route-001".into(),
            target_headway_seconds: 60,
        })
        .applied
    );
    let zero_before = zero.snapshot();
    let zero_result = zero.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(!zero_result.applied);
    assert!(zero_result.rejection.is_none());
    assert_eq!(zero.snapshot().budget, zero_before.budget);
    assert!(zero.snapshot().transit.vehicles.is_empty());

    // The legacy AssignVehicle seam can put a vehicle on a line with no
    // target; Add must still not act as an alternate first-deployment path.
    let mut snapshot = bus_route_engine().snapshot_for_save();
    snapshot.transit.routes[0].target_headway_seconds = None;
    let mut missing_target = GameEngine::from_snapshot(snapshot).unwrap();
    let assigned = missing_target.dispatch(GameIntent::AssignVehicle {
        mode: "bus".to_string(),
        line_id: "route-001".to_string(),
    });
    assert!(
        assigned.applied,
        "fixture vehicle should apply: {assigned:?}"
    );
    let missing_before = missing_target.snapshot();
    let missing_result = missing_target.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(!missing_result.applied);
    assert!(missing_result.rejection.is_none());
    assert_eq!(missing_target.snapshot().budget, missing_before.budget);
    assert_eq!(
        missing_target.snapshot().transit.vehicles.len(),
        missing_before.transit.vehicles.len()
    );
}

#[test]
fn metro_shortfall_adds_one_metro_vehicle_by_line_id() {
    let mut engine = long_metro_line_engine();
    let cycle = engine.snapshot().transit.metro_lines[0]
        .service_metrics
        .as_ref()
        .expect("fixture line has service metrics")
        .round_trip_seconds;
    assert!(cycle > 60.0, "fixture must support a metro shortfall");
    assert!(
        engine
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "metro-001".into(),
                target_headway_seconds: 60,
            })
            .applied
    );
    let assigned = engine.dispatch(GameIntent::AssignVehicle {
        mode: "metro".into(),
        line_id: "metro-001".into(),
    });
    assert!(
        assigned.applied,
        "initial metro vehicle should apply: {assigned:?}"
    );
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );
    engine.set_budget_for_test(METRO_COST);
    let before = engine.snapshot();
    let metrics = before.transit.metro_lines[0]
        .service_metrics
        .as_ref()
        .expect("metro shortfall has metrics");
    assert!(metrics.required_fleet.expect("metro target is set") > metrics.assigned_fleet);
    assert_eq!(metrics.next_vehicle_cost, Some(METRO_COST));
    let result = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "metro-001".into(),
    });
    assert!(result.applied, "metro top-up should apply: {result:?}");
    assert_eq!(engine.snapshot().budget, before.budget - METRO_COST);
    assert_eq!(
        engine.snapshot().transit.metro_lines[0].vehicle_ids.len(),
        2
    );
    let snapshot = engine.snapshot();
    let vehicle = snapshot
        .transit
        .vehicles
        .last()
        .expect("metro vehicle appended");
    assert_eq!(vehicle.mode, TransitMode::Metro);
    assert_eq!(vehicle.capacity, METRO_CAPACITY);
}

/// Metro follows the same at/above-recommendation rule as bus: the
/// recommendation is guidance, so an at-recommendation line accepts one Add
/// and an above-recommendation line accepts another.
#[test]
fn metro_add_actions_follow_the_at_and_above_recommendation_rule() {
    let mut engine = metro_line_engine();
    engine.set_budget_for_test(10 * METRO_COST);
    assert!(
        engine
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "metro-001".into(),
                target_headway_seconds: 60,
            })
            .applied
    );
    assert!(
        engine
            .dispatch(GameIntent::DeployInitialFleet {
                line_id: "metro-001".into(),
            })
            .applied
    );
    let before = engine.snapshot();
    let before_metrics = before.transit.metro_lines[0]
        .service_metrics
        .as_ref()
        .expect("deployed line has metrics");
    assert_eq!(
        before_metrics.required_fleet,
        Some(before.transit.metro_lines[0].vehicle_ids.len()),
        "fixture deploys exactly the recommended fleet"
    );
    assert_eq!(before_metrics.next_vehicle_cost, Some(METRO_COST));

    let first = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "metro-001".into(),
    });
    assert!(
        first.applied,
        "at-recommendation metro add should apply: {first:?}"
    );
    let after_first = engine.snapshot();
    assert_eq!(
        after_first.transit.metro_lines[0].vehicle_ids.len(),
        before.transit.metro_lines[0].vehicle_ids.len() + 1
    );
    assert_eq!(after_first.budget, before.budget - METRO_COST);
    assert_eq!(
        after_first.transit.metro_lines[0]
            .service_metrics
            .as_ref()
            .expect("metrics after first add")
            .next_vehicle_cost,
        Some(METRO_COST),
        "the offer stays available while otherwise eligible"
    );

    let second = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "metro-001".into(),
    });
    assert!(
        second.applied,
        "above-recommendation metro add should apply: {second:?}"
    );
    let after_second = engine.snapshot();
    assert_eq!(
        after_second.transit.metro_lines[0].vehicle_ids.len(),
        after_first.transit.metro_lines[0].vehicle_ids.len() + 1
    );
    assert_eq!(after_second.budget, after_first.budget - METRO_COST);
    assert!(
        after_second.transit.metro_lines[0].vehicle_ids.len()
            > after_second.transit.metro_lines[0]
                .service_metrics
                .as_ref()
                .expect("metrics after second add")
                .required_fleet
                .expect("target is set"),
        "fixture must end above the recommendation"
    );
}

#[test]
fn zero_fleet_bus_route_is_not_a_passenger_service_until_a_vehicle_is_assigned() {
    let engine = bus_route_engine();
    let state = engine.snapshot();

    // Active, connected, but no vehicles: passengers must not plan on it.
    let no_service =
        router::find_route_plan(&state, &RoadFlow::new(), &(2, 4).into(), &(12, 4).into())
            .expect("walking fallback remains available");
    assert!(
        no_service
            .legs
            .iter()
            .all(|leg| leg.mode == TransitMode::Walk),
        "zero-fleet bus route must not appear in passenger plans: {no_service:?}"
    );

    // The route stays structurally operational: one low-level `AssignVehicle`
    // makes it passenger-service eligible again.
    let mut restored = GameEngine::from_snapshot(state).expect("zero-fleet state loads");
    let assigned = restored.dispatch(GameIntent::AssignVehicle {
        mode: "bus".to_string(),
        line_id: "route-001".to_string(),
    });
    assert!(
        assigned.applied,
        "AssignVehicle seam must stay valid: {assigned:?}"
    );

    let planned = router::find_route_plan(
        &restored.snapshot(),
        &RoadFlow::new(),
        &(2, 4).into(),
        &(12, 4).into(),
    )
    .expect("assigned route is routable");
    assert!(
        planned.legs.iter().any(|leg| leg.mode == TransitMode::Bus),
        "assigned bus route must be a passenger service: {planned:?}"
    );
}

#[test]
fn engine_snapshot_publishes_metro_service_metrics() {
    let engine = metro_line_engine();
    let snapshot = engine.snapshot();
    assert_eq!(
        snapshot.transit.metro_lines[0].target_headway_seconds,
        Some(100)
    );
    let metrics = snapshot.transit.metro_lines[0]
        .service_metrics
        .as_ref()
        .expect("snapshot() publishes metro service metrics");

    assert!(metrics.round_trip_seconds > 0.0);
    assert_eq!(metrics.assigned_fleet, 0);
    assert_eq!(metrics.required_fleet, Some(1));
    assert_eq!(metrics.estimated_deployment_cost, Some(METRO_COST));
    assert_eq!(metrics.daily_operating_cost, 0);
    assert_eq!(metrics.estimated_daily_operating_cost, Some(2_500));
    assert_eq!(metrics.next_vehicle_cost, None);
    assert_eq!(metrics.nominal_headway_seconds, None);
    assert_eq!(metrics.waiting_at_risk_count, 0);
    assert_eq!(metrics.longest_wait_seconds, None);

    let value = serde_json::to_value(&snapshot).expect("snapshot serializes");
    let line_json = &value["transit"]["metroLines"][0];
    assert!(line_json.get("serviceMetrics").is_some(), "{line_json}");
    assert_eq!(line_json["serviceMetrics"]["assignedFleet"], 0);
}

#[test]
fn deployed_metro_service_metrics_publish_actual_daily_cost() {
    let mut engine = metro_line_engine();
    let assigned = engine.dispatch(GameIntent::AssignVehicle {
        mode: "metro".into(),
        line_id: "metro-001".into(),
    });
    assert!(
        assigned.applied,
        "metro assignment should apply: {assigned:?}"
    );

    let snapshot = engine.snapshot();
    let metrics = snapshot.transit.metro_lines[0]
        .service_metrics
        .as_ref()
        .expect("deployed metro response has metrics");
    assert_eq!(metrics.daily_operating_cost, 2_500);
    assert_eq!(metrics.estimated_daily_operating_cost, None);
}

#[test]
fn engine_snapshot_publishes_bus_service_metrics() {
    let mut engine = bus_route_engine();
    let assigned = engine.dispatch(GameIntent::AssignVehicle {
        mode: "bus".to_string(),
        line_id: "route-001".to_string(),
    });
    assert!(
        assigned.applied,
        "fixture assignment should apply: {assigned:?}"
    );
    let mut state = engine.snapshot();
    state.transit.routes[0].target_headway_seconds = Some(120);
    let engine = GameEngine::from_snapshot(state).expect("targeted state loads");

    let cycle = free_flow_cycle_seconds(&engine);
    assert!(cycle > 0.0, "fixture route must have a positive cycle");

    let snapshot = engine.snapshot();
    let metrics = snapshot.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("snapshot() publishes bus service metrics");
    assert_eq!(metrics.round_trip_seconds, cycle);
    assert_eq!(metrics.assigned_fleet, 1);
    assert_eq!(
        metrics.required_fleet,
        Some((cycle / 120.0).ceil() as usize),
        "required fleet is ceil(cycle / target)"
    );
    assert_eq!(metrics.nominal_headway_seconds, Some(cycle));
    assert_eq!(
        metrics.next_vehicle_cost,
        Some(BUS_COST),
        "a deployed service always publishes the purchase offer"
    );
    assert_eq!(metrics.waiting_at_risk_count, 0);
    assert_eq!(metrics.longest_wait_seconds, None);

    // Hosts receive the derived metrics on the wire.
    let value = serde_json::to_value(&snapshot).expect("snapshot serializes");
    let route_json = &value["transit"]["routes"][0];
    assert!(route_json.get("serviceMetrics").is_some(), "{route_json}");
    assert_eq!(route_json["serviceMetrics"]["assignedFleet"], 1);
}

#[test]
fn engine_snapshot_publishes_waiting_health_for_bus_and_metro() {
    let mut bus = bus_route_engine();
    assert!(
        bus.dispatch(GameIntent::AssignVehicle {
            mode: "bus".to_string(),
            line_id: "route-001".to_string(),
        })
        .applied
    );
    let bus_waiting_point = Point { x: 2, y: 4 };
    let mut bus_state = bus.snapshot_for_save();
    bus_state.transit.routes[0].target_headway_seconds = Some(60);
    bus_state
        .sims
        .push(waiting_sim("sim-001", bus_waiting_point));
    bus_state.active_trips.push(waiting_transit_trip(
        "bus-health",
        "sim-001",
        "route-001",
        TransitMode::Bus,
        bus_waiting_point,
        Point { x: 12, y: 4 },
        150.0,
    ));
    let bus = GameEngine::from_snapshot(bus_state).expect("targeted bus waiter loads");
    let value = serde_json::to_value(bus.snapshot()).expect("bus snapshot serializes");
    assert_eq!(
        value["transit"]["routes"][0]["serviceMetrics"]["waitingAtRiskCount"],
        1
    );
    assert_eq!(
        value["transit"]["routes"][0]["serviceMetrics"]["longestWaitSeconds"],
        90.0
    );

    let metro_waiting_point = Point { x: 2, y: 4 };
    let mut metro_state = metro_line_engine().snapshot_for_save();
    metro_state.transit.metro_lines[0].target_headway_seconds = Some(60);
    metro_state
        .sims
        .push(waiting_sim("sim-001", metro_waiting_point));
    metro_state.active_trips.push(waiting_transit_trip(
        "metro-health",
        "sim-001",
        "metro-001",
        TransitMode::Metro,
        metro_waiting_point,
        Point { x: 12, y: 4 },
        150.0,
    ));
    let metro = GameEngine::from_snapshot(metro_state).expect("targeted metro waiter loads");
    let value = serde_json::to_value(metro.snapshot()).expect("metro snapshot serializes");
    assert_eq!(
        value["transit"]["metroLines"][0]["serviceMetrics"]["waitingAtRiskCount"],
        1
    );
    assert_eq!(
        value["transit"]["metroLines"][0]["serviceMetrics"]["longestWaitSeconds"],
        90.0
    );
}

/// Retarget characterization on the existing wait fixture: loosening the
/// target moves only the risk threshold — the waiter's accumulated wait and
/// patience are untouched, so the risk count clears without any trip change.
#[test]
fn retargeting_moves_only_the_wait_risk_threshold() {
    let waiting_point = Point { x: 2, y: 4 };
    let mut bus = bus_route_engine();
    assert!(
        bus.dispatch(GameIntent::AssignVehicle {
            mode: "bus".to_string(),
            line_id: "route-001".to_string(),
        })
        .applied
    );
    let mut state = bus.snapshot_for_save();
    state.transit.routes[0].target_headway_seconds = Some(60);
    state.sims.push(waiting_sim("sim-001", waiting_point));
    state.active_trips.push(waiting_transit_trip(
        "retarget-waiter",
        "sim-001",
        "route-001",
        TransitMode::Bus,
        waiting_point,
        Point { x: 12, y: 4 },
        // 240 - 150 = 90s current-leg wait: past the 60s target, while
        // patience (150s) stays above the separate 60s patience-risk floor.
        150.0,
    ));
    let mut engine = GameEngine::from_snapshot(state).expect("targeted bus waiter loads");

    let before = engine.snapshot();
    let before_metrics = before.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("targeted waiter has metrics");
    assert_eq!(before_metrics.longest_wait_seconds, Some(90.0));
    assert!(before_metrics.waiting_at_risk_count > 0);
    let trips_before = before.active_trips.clone();

    let retarget = engine.dispatch(GameIntent::SetServiceTargetHeadway {
        line_id: "route-001".to_string(),
        target_headway_seconds: 120,
    });
    assert!(
        retarget.applied,
        "deployed retarget should apply: {retarget:?}"
    );

    let after = engine.snapshot();
    assert_eq!(after.transit.routes[0].target_headway_seconds, Some(120));
    assert_eq!(
        after.active_trips, trips_before,
        "the same passenger/trip object must be unchanged"
    );
    let metrics = after.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("retargeted waiter has metrics");
    assert_eq!(
        metrics.longest_wait_seconds,
        Some(90.0),
        "the wait itself did not change"
    );
    assert_eq!(
        metrics.waiting_at_risk_count, 0,
        "only the target threshold moved"
    );
}

#[test]
fn snapshot_restore_rejects_bus_headway_below_floor() {
    // `MIN_HEADWAY_SECONDS` (25) is the authoritative floor enforced by
    // both `SetServiceTargetHeadway` and `DeployInitialFleet`. A persisted target
    // below it is a service state the gameplay API cannot create, so
    // `GameEngine::from_snapshot` must reject it rather than adopt it as
    // engine authority. 24 is one sim second below the floor.
    let engine = bus_route_engine();
    let mut state = engine.snapshot();
    state.transit.routes[0].target_headway_seconds = Some(24);
    let error = match GameEngine::from_snapshot(state) {
        Ok(_) => panic!("sub-floor headway should be rejected on restore"),
        Err(error) => error,
    };
    let SnapshotLoadError::InvalidSnapshot(diagnostic) = error else {
        panic!("expected an invalid snapshot diagnostic, got {error:?}");
    };
    let value: serde_json::Value =
        serde_json::from_str(&diagnostic).expect("diagnostic should be JSON");
    assert_eq!(value["code"], serde_json::json!("invalidNumericValue"));
    assert_eq!(
        value["context"]["field"],
        serde_json::json!("routeTargetHeadway")
    );
    assert_eq!(
        value["context"]["reason"]["kind"],
        serde_json::json!("outOfRange")
    );
    assert_eq!(value["context"]["reason"]["details"]["minimum"], 25.0);
    assert_eq!(value["context"]["reason"]["details"]["actual"], 24.0);
    assert_eq!(
        value["context"]["entity"]["kind"],
        serde_json::json!("busRoute")
    );
}

#[test]
fn snapshot_restore_accepts_bus_headway_at_floor() {
    // The floor itself (25) is valid and must load.
    let engine = bus_route_engine();
    let mut state = engine.snapshot();
    state.transit.routes[0].target_headway_seconds = Some(25);
    let restored = GameEngine::from_snapshot(state).expect("floor headway loads");
    assert_eq!(
        restored.snapshot().transit.routes[0].target_headway_seconds,
        Some(25)
    );
}

#[test]
fn snapshot_restore_rejects_metro_headway_below_floor() {
    let engine = metro_line_engine();
    let mut state = engine.snapshot();
    state.transit.metro_lines[0].target_headway_seconds = Some(24);
    let error = match GameEngine::from_snapshot(state) {
        Ok(_) => panic!("sub-floor metro headway should be rejected on restore"),
        Err(error) => error,
    };
    let SnapshotLoadError::InvalidSnapshot(diagnostic) = error else {
        panic!("expected an invalid snapshot diagnostic, got {error:?}");
    };
    let value: serde_json::Value =
        serde_json::from_str(&diagnostic).expect("diagnostic should be JSON");
    assert_eq!(value["code"], serde_json::json!("invalidNumericValue"));
    assert_eq!(
        value["context"]["field"],
        serde_json::json!("routeTargetHeadway")
    );
    assert_eq!(
        value["context"]["reason"]["kind"],
        serde_json::json!("outOfRange")
    );
    assert_eq!(value["context"]["reason"]["details"]["minimum"], 25.0);
    assert_eq!(value["context"]["reason"]["details"]["actual"], 24.0);
    assert_eq!(
        value["context"]["entity"]["kind"],
        serde_json::json!("metroLine")
    );
}

#[test]
fn snapshot_restore_accepts_metro_headway_at_floor() {
    let engine = metro_line_engine();
    let mut state = engine.snapshot();
    state.transit.metro_lines[0].target_headway_seconds = Some(25);
    let restored = GameEngine::from_snapshot(state).expect("metro floor headway loads");
    assert_eq!(
        restored.snapshot().transit.metro_lines[0].target_headway_seconds,
        Some(25)
    );
}

#[test]
fn snapshot_restore_rejects_current_leg_wait_above_trip_wide_elapsed_wait() {
    // `current_leg_wait_seconds` is persisted canonical state under schema v9
    // and feeds route-health derivation. It resets to zero on every leg
    // advance while the trip-wide patience budget is cumulative, so a per-leg
    // value above the trip-wide elapsed wait is an impossible state the
    // runtime cannot produce and would publish a false long-wait warning on
    // restore. `patience_remaining == 239` means `elapsed_wait == 1`, so a
    // persisted `current_leg_wait_seconds == 200` is well above the bound.
    let engine = bus_route_engine();
    let waiting_point = Point { x: 2, y: 4 };
    let mut state = engine.snapshot();
    state.sims.push(waiting_sim("sim-001", waiting_point));
    let mut trip = waiting_transit_trip(
        "leg-wait",
        "sim-001",
        "route-001",
        TransitMode::Bus,
        waiting_point,
        Point { x: 12, y: 4 },
        239.0,
    );
    trip.current_leg_wait_seconds = 200.0;
    state.active_trips.push(trip);
    let error = match GameEngine::from_snapshot(state) {
        Ok(_) => panic!("impossible current-leg wait should be rejected on restore"),
        Err(error) => error,
    };
    let SnapshotLoadError::InvalidSnapshot(diagnostic) = error else {
        panic!("expected an invalid snapshot diagnostic, got {error:?}");
    };
    let value: serde_json::Value =
        serde_json::from_str(&diagnostic).expect("diagnostic should be JSON");
    assert_eq!(value["code"], serde_json::json!("invalidNumericValue"));
    assert_eq!(
        value["context"]["field"],
        serde_json::json!("tripCurrentLegWaitSeconds")
    );
    assert_eq!(
        value["context"]["reason"]["kind"],
        serde_json::json!("outOfRange")
    );
    assert_eq!(value["context"]["reason"]["details"]["minimum"], 0.0);
    assert_eq!(value["context"]["reason"]["details"]["maximum"], 1.0);
    assert_eq!(value["context"]["reason"]["details"]["actual"], 200.0);
    assert_eq!(
        value["context"]["entity"]["kind"],
        serde_json::json!("activeTrip")
    );
}

#[test]
fn snapshot_restore_accepts_current_leg_wait_within_floating_point_tolerance() {
    // The engine accumulates `current_leg_wait_seconds` via `+= wait_seconds`
    // while `elapsed_wait` is derived as `WAIT_PATIENCE_SECONDS -
    // patience_remaining` (accumulated via `-=`). These are different
    // floating-point operation sequences and are not bit-identical: two
    // fractional waits of 0.1 then 0.2 produce
    // `current_leg_wait_seconds = 0.30000000000000004` but
    // `elapsed_wait = 0.29999999999998...`. A strict `>` comparison would
    // reject a snapshot the engine itself produced and saved, making a valid
    // city unloadable after save. The persistence boundary must tolerate
    // normal floating-point error while still rejecting large mismatches.
    let w1 = 0.1_f64;
    let w2 = 0.2_f64;
    let current_leg_wait_seconds = w1 + w2;
    let patience_remaining = 240.0 - w1 - w2;
    // Sanity-check the fixture reproduces the floating-point divergence the
    // strict comparison would reject, so this test is meaningful.
    let elapsed_wait = 240.0 - patience_remaining;
    assert!(
        current_leg_wait_seconds > elapsed_wait,
        "fixture should reproduce f64 divergence: {current_leg_wait_seconds} vs {elapsed_wait}"
    );

    let engine = bus_route_engine();
    let waiting_point = Point { x: 2, y: 4 };
    let mut state = engine.snapshot();
    state.sims.push(waiting_sim("sim-001", waiting_point));
    let mut trip = waiting_transit_trip(
        "fp-wait",
        "sim-001",
        "route-001",
        TransitMode::Bus,
        waiting_point,
        Point { x: 12, y: 4 },
        patience_remaining,
    );
    trip.current_leg_wait_seconds = current_leg_wait_seconds;
    state.active_trips.push(trip);
    let restored = GameEngine::from_snapshot(state)
        .expect("engine-produced fractional-wait snapshot should restore within f64 tolerance");
    let restored_snapshot = restored.snapshot();
    let restored_trip = restored_snapshot
        .active_trips
        .iter()
        .find(|trip| trip.id == "fp-wait")
        .expect("restored trip should be present");
    assert_eq!(
        restored_trip.current_leg_wait_seconds,
        current_leg_wait_seconds
    );
}

#[test]
fn snapshot_for_save_omits_derived_service_metrics() {
    let engine = bus_route_engine();
    let mut state = engine.snapshot();
    state.transit.routes[0].target_headway_seconds = Some(60);
    let waiting_point = Point { x: 2, y: 4 };
    state.sims.push(waiting_sim("sim-001", waiting_point));
    state.active_trips.push(waiting_transit_trip(
        "save-health",
        "sim-001",
        "route-001",
        TransitMode::Bus,
        waiting_point,
        Point { x: 12, y: 4 },
        150.0,
    ));
    let mut engine = GameEngine::from_snapshot(state).expect("targeted state loads");
    assert_eq!(
        engine.snapshot().transit.routes[0]
            .service_metrics
            .as_ref()
            .expect("derived metrics publish before save")
            .waiting_at_risk_count,
        1
    );

    let save = engine.snapshot_for_save();
    assert!(
        save.transit.routes[0].service_metrics.is_none(),
        "normalization must clear derived metrics before persistence"
    );
    let value = serde_json::to_value(&save).expect("save serializes");
    let route_json = &value["transit"]["routes"][0];
    assert!(
        route_json.get("serviceMetrics").is_none(),
        "persisted saves must omit serviceMetrics: {route_json}"
    );

    let metro_save = metro_line_engine().snapshot_for_save();
    assert!(
        metro_save.transit.metro_lines[0].service_metrics.is_none(),
        "normalization must clear metro derived metrics before persistence"
    );
    let metro_value = serde_json::to_value(&metro_save).expect("metro save serializes");
    let line_json = &metro_value["transit"]["metroLines"][0];
    assert!(
        line_json.get("serviceMetrics").is_none(),
        "persisted metro saves must omit serviceMetrics: {line_json}"
    );
}

#[test]
fn incoming_service_metrics_never_become_authority() {
    let mut engine = bus_route_engine();
    let assigned = engine.dispatch(GameIntent::AssignVehicle {
        mode: "bus".to_string(),
        line_id: "route-001".to_string(),
    });
    assert!(
        assigned.applied,
        "fixture assignment should apply: {assigned:?}"
    );
    // `engine.snapshot()` carries derived metrics; deserializing such a
    // payload must still land with `service_metrics = None` (serde skips the
    // field entirely).
    let value = serde_json::to_value(engine.snapshot()).expect("snapshot serializes");
    assert!(
        value["transit"]["routes"][0]
            .get("serviceMetrics")
            .is_some(),
        "fixture payload must carry derived metrics for this lock"
    );
    let restored: caelum_core::model::GameSnapshot =
        serde_json::from_value(value).expect("snapshot round-trips");
    assert!(
        restored.transit.routes[0].service_metrics.is_none(),
        "deserialized serviceMetrics must not become authority"
    );

    // A forged metric on a direct restore is cleared by normalization: the
    // engine never retains it internally (snapshot_for_save stays clean even
    // though snapshot() re-derives fresh values).
    let mut forged = engine.snapshot();
    forged.transit.routes[0].service_metrics = Some(caelum_core::model::ServiceMetrics {
        round_trip_seconds: 1.0,
        assigned_fleet: 99,
        required_fleet: Some(99),
        estimated_deployment_cost: Some(99),
        daily_operating_cost: 99,
        estimated_daily_operating_cost: Some(99),
        next_vehicle_cost: Some(99),
        nominal_headway_seconds: Some(1.0),
        rider_wait_seconds: Some(0.5),
        waiting_at_risk_count: 0,
        longest_wait_seconds: None,
        can_retire_vehicle: false,
    });
    let mut restored = GameEngine::from_snapshot(forged).expect("forged state loads");
    let save = restored.snapshot_for_save();
    assert!(
        save.transit.routes[0].service_metrics.is_none(),
        "forged metrics must be cleared, not retained"
    );
    let republished = restored.snapshot().transit.routes[0]
        .service_metrics
        .clone()
        .expect("snapshot() re-derives real metrics");
    assert_eq!(republished.assigned_fleet, 1);
}

fn two_vehicle_bus_engine() -> GameEngine {
    let mut engine = one_bus_service_engine();
    engine.set_budget_for_test(BUS_COST);
    let added = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(added.applied, "second bus should apply: {added:?}");
    assert_eq!(engine.snapshot().transit.routes[0].vehicle_ids.len(), 2);
    engine
}

fn two_vehicle_metro_engine() -> GameEngine {
    let mut engine = metro_line_engine();
    engine.set_budget_for_test(10 * METRO_COST);
    assert!(
        engine
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "metro-001".into(),
                target_headway_seconds: 3_600,
            })
            .applied
    );
    assert!(
        engine
            .dispatch(GameIntent::DeployInitialFleet {
                line_id: "metro-001".into(),
            })
            .applied
    );
    let added = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "metro-001".into(),
    });
    assert!(
        added.applied,
        "second metro vehicle should apply: {added:?}"
    );
    assert_eq!(
        engine.snapshot().transit.metro_lines[0].vehicle_ids.len(),
        2
    );
    engine
}

fn line_vehicle_ids(snapshot: &caelum_core::model::GameSnapshot, mode: TransitMode) -> Vec<String> {
    match mode {
        TransitMode::Bus => snapshot.transit.routes[0].vehicle_ids.clone(),
        TransitMode::Metro => snapshot.transit.metro_lines[0].vehicle_ids.clone(),
        TransitMode::Walk => unreachable!("fixture uses bus or metro"),
    }
}

fn riding_trip_on_line(line_id: &str, trip_id: &str, sim_id: &str) -> ActiveTrip {
    let mut trip = waiting_transit_trip(
        trip_id,
        sim_id,
        line_id,
        TransitMode::Bus,
        Point { x: 2, y: 4 },
        Point { x: 27, y: 4 },
        240.0,
    );
    trip.status = TripStatus::Riding;
    trip.position = TripPosition { x: 4.0, y: 5.0 };
    trip.deadline = 100.0;
    trip
}

fn occupy_vehicle(
    state: &mut caelum_core::model::GameSnapshot,
    vehicle_id: &str,
    trip: ActiveTrip,
) {
    let index = state
        .transit
        .vehicles
        .iter()
        .position(|vehicle| vehicle.id == vehicle_id)
        .expect("vehicle exists");
    state.transit.vehicles[index].passenger_ids = vec![trip.id.clone()];
    if !state.sims.iter().any(|sim| sim.id == trip.sim_id) {
        let sim = waiting_sim(&trip.sim_id, trip.origin);
        state.sims.push(sim);
    }
    state.active_trips.push(trip);
}

fn assert_retire_removes_newest_empty(line_id: &str, engine: &mut GameEngine, mode: TransitMode) {
    let before = engine.snapshot();
    let removed_id = line_vehicle_ids(&before, mode)
        .last()
        .expect("two vehicles")
        .clone();
    let budget = before.budget;
    let result = engine.dispatch(GameIntent::RetireServiceVehicle {
        line_id: line_id.to_string(),
    });
    assert!(
        result.applied,
        "retire should apply for {mode:?}: {result:?}"
    );
    let after = engine.snapshot();
    assert_eq!(after.budget, budget, "retirement is free");
    assert_eq!(line_vehicle_ids(&after, mode).len(), 1);
    assert!(
        !after
            .transit
            .vehicles
            .iter()
            .any(|vehicle| vehicle.id == removed_id),
        "newest empty vehicle must be removed"
    );
}

#[test]
fn retire_service_vehicle_removes_newest_empty_bus_vehicle() {
    let mut engine = two_vehicle_bus_engine();
    assert_retire_removes_newest_empty("route-001", &mut engine, TransitMode::Bus);
}

#[test]
fn retire_service_vehicle_removes_newest_empty_metro_vehicle() {
    let mut engine = two_vehicle_metro_engine();
    assert_retire_removes_newest_empty("metro-001", &mut engine, TransitMode::Metro);
}

#[test]
fn retire_service_vehicle_skips_occupied_newest_for_earlier_empty() {
    let mut state = two_vehicle_bus_engine().snapshot_for_save();
    let newest = state.transit.routes[0]
        .vehicle_ids
        .last()
        .expect("newest vehicle")
        .clone();
    let fallback = state.transit.routes[0].vehicle_ids[0].clone();
    occupy_vehicle(
        &mut state,
        &newest,
        riding_trip_on_line("route-001", "trip-002", "sim-002"),
    );
    let mut engine = GameEngine::from_snapshot(state).expect("occupied-newest fixture loads");
    let before = engine.snapshot();
    let result = engine.dispatch(GameIntent::RetireServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(
        result.applied,
        "retire should skip occupied newest: {result:?}"
    );
    let after = engine.snapshot();
    let kept = after
        .transit
        .vehicles
        .iter()
        .find(|vehicle| vehicle.id == newest)
        .expect("occupied newest vehicle remains");
    let kept_before = before
        .transit
        .vehicles
        .iter()
        .find(|vehicle| vehicle.id == newest)
        .expect("occupied newest vehicle present before");
    assert_eq!(
        kept.passenger_ids, kept_before.passenger_ids,
        "retiring an empty sibling must not drop the kept vehicle's riders"
    );
    let trip_after = after
        .active_trips
        .iter()
        .find(|trip| trip.id == "trip-002")
        .expect("riding trip survives");
    let trip_before = before
        .active_trips
        .iter()
        .find(|trip| trip.id == "trip-002")
        .expect("riding trip present before");
    assert_eq!(
        trip_after, trip_before,
        "retiring an empty sibling must leave the riding trip untouched"
    );
    assert!(
        after
            .transit
            .vehicles
            .iter()
            .any(|vehicle| vehicle.id == newest),
        "occupied newest vehicle must remain"
    );
    assert!(
        !after
            .transit
            .vehicles
            .iter()
            .any(|vehicle| vehicle.id == fallback),
        "earlier empty vehicle must be removed"
    );
}

#[test]
fn retire_service_vehicle_rejects_when_every_removable_vehicle_is_occupied() {
    let mut state = two_vehicle_bus_engine().snapshot_for_save();
    let vehicle_ids = state.transit.routes[0].vehicle_ids.clone();
    for (index, vehicle_id) in vehicle_ids.iter().enumerate() {
        let trip_id = format!("trip-{:03}", index + 1);
        let sim_id = format!("sim-{:03}", index + 1);
        occupy_vehicle(
            &mut state,
            vehicle_id,
            riding_trip_on_line("route-001", &trip_id, &sim_id),
        );
    }
    let mut engine = GameEngine::from_snapshot(state).expect("fully occupied fixture loads");
    let before = engine.snapshot();
    assert!(
        before.transit.routes[0]
            .service_metrics
            .as_ref()
            .expect("fully occupied route has metrics")
            .can_retire_vehicle,
        "a fully occupied fleet must still offer retire; otherwise this \
         snapshot-equality test would pass vacuously"
    );
    let result = engine.dispatch(GameIntent::RetireServiceVehicle {
        line_id: "route-001".into(),
    });
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::VehiclesOccupied)
    );
    assert_eq!(engine.snapshot(), before);
}

#[test]
fn retire_service_vehicle_is_free_no_op_with_one_vehicle() {
    let mut engine = one_bus_service_engine();
    let before = engine.snapshot();
    let result = engine.dispatch(GameIntent::RetireServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(!result.applied);
    assert!(result.rejection.is_none());
    assert_eq!(engine.snapshot(), before);
}

#[test]
fn retire_service_vehicle_validates_service_state_before_occupancy() {
    // Every vehicle is occupied, so a retire that checked occupancy first
    // would reject with VehiclesOccupied; the asserted codes prove service
    // state is validated before occupancy.
    let mut occupied_inactive = {
        let mut engine = two_vehicle_bus_engine();
        assert!(
            engine
                .dispatch(GameIntent::SetRouteActive {
                    route_id: "route-001".into(),
                    active: false,
                })
                .applied
        );
        let mut state = engine.snapshot_for_save();
        for (index, vehicle_id) in state.transit.routes[0]
            .vehicle_ids
            .clone()
            .iter()
            .enumerate()
        {
            let trip_id = format!("trip-{:03}", index + 1);
            let sim_id = format!("sim-{:03}", index + 1);
            occupy_vehicle(
                &mut state,
                vehicle_id,
                riding_trip_on_line("route-001", &trip_id, &sim_id),
            );
        }
        GameEngine::from_snapshot(state).expect("occupied inactive fixture loads")
    };
    let inactive_result = occupied_inactive.dispatch(GameIntent::RetireServiceVehicle {
        line_id: "route-001".into(),
    });
    assert_eq!(
        inactive_result
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::InactiveRoute)
    );

    let mut occupied_disconnected = {
        let mut engine = two_vehicle_bus_engine();
        assert!(
            engine
                .dispatch(GameIntent::RemoveAtTile {
                    point: Point { x: 6, y: 5 },
                })
                .applied
        );
        let mut state = engine.snapshot_for_save();
        for (index, vehicle_id) in state.transit.routes[0]
            .vehicle_ids
            .clone()
            .iter()
            .enumerate()
        {
            let trip_id = format!("trip-{:03}", index + 1);
            let sim_id = format!("sim-{:03}", index + 1);
            occupy_vehicle(
                &mut state,
                vehicle_id,
                riding_trip_on_line("route-001", &trip_id, &sim_id),
            );
        }
        GameEngine::from_snapshot(state).expect("occupied disconnected fixture loads")
    };
    let disconnected_result = occupied_disconnected.dispatch(GameIntent::RetireServiceVehicle {
        line_id: "route-001".into(),
    });
    assert_eq!(
        disconnected_result
            .rejection
            .as_ref()
            .map(|rejection| &rejection.code),
        Some(&RejectionCode::DisconnectedLeg)
    );
}

#[test]
fn globally_paused_active_service_still_publishes_and_accepts_one_retire() {
    let mut engine = two_vehicle_bus_engine();
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: true })
            .applied
    );
    let before = engine.snapshot();
    assert!(
        before.transit.routes[0]
            .service_metrics
            .as_ref()
            .expect("paused route has metrics")
            .can_retire_vehicle,
        "global pause must not hide the retire offer"
    );
    let result = engine.dispatch(GameIntent::RetireServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(
        result.applied,
        "retire should apply while paused: {result:?}"
    );
    assert_eq!(engine.snapshot().budget, before.budget);
    assert_eq!(
        engine.snapshot().transit.routes[0].vehicle_ids.len(),
        before.transit.routes[0].vehicle_ids.len() - 1
    );
}

#[test]
fn retire_service_vehicle_may_drop_assigned_fleet_below_required_fleet() {
    let mut engine = shortfall_bus_engine();
    engine.set_budget_for_test(10 * BUS_COST);
    loop {
        let snapshot = engine.snapshot();
        let metrics = snapshot.transit.routes[0]
            .service_metrics
            .as_ref()
            .expect("shortfall route has metrics");
        let required = metrics.required_fleet.expect("target is set");
        if metrics.assigned_fleet >= required {
            break;
        }
        assert!(
            engine
                .dispatch(GameIntent::AddServiceVehicle {
                    line_id: "route-001".into(),
                })
                .applied
        );
    }
    let before = engine.snapshot();
    let metrics = before.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("shortfall route has metrics");
    assert!(
        metrics.can_retire_vehicle,
        "shortfall fixture must still allow retirement"
    );
    assert!(
        metrics.assigned_fleet >= metrics.required_fleet.expect("target is set"),
        "fixture must reach the recommendation before retiring: {metrics:?}"
    );
    assert!(
        metrics.assigned_fleet >= 2,
        "fixture must keep a removable vehicle"
    );
    let result = engine.dispatch(GameIntent::RetireServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(result.applied, "retire should apply: {result:?}");
    let snapshot = engine.snapshot();
    let after = snapshot.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("metrics after retire");
    assert!(
        after.assigned_fleet < after.required_fleet.expect("target is set"),
        "retirement may leave the line below recommendation"
    );
}

#[test]
fn retire_service_vehicle_updates_derived_metrics_without_changing_add_offer() {
    let mut engine = two_vehicle_bus_engine();
    let before = engine.snapshot();
    let before_metrics = before.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("two-vehicle route has metrics");
    assert!(before_metrics.can_retire_vehicle);
    let assigned_before = before_metrics.assigned_fleet;
    let nominal_before = before_metrics
        .nominal_headway_seconds
        .expect("two vehicles publish nominal headway");
    let daily_before = before_metrics.daily_operating_cost;
    let next_vehicle_cost_before = before_metrics.next_vehicle_cost;
    let waiting_before = before_metrics.waiting_at_risk_count;
    let longest_before = before_metrics.longest_wait_seconds;

    let result = engine.dispatch(GameIntent::RetireServiceVehicle {
        line_id: "route-001".into(),
    });
    assert!(result.applied, "retire should apply: {result:?}");

    let snapshot = engine.snapshot();
    let after_metrics = snapshot.transit.routes[0]
        .service_metrics
        .as_ref()
        .expect("metrics after retire");
    assert_eq!(after_metrics.assigned_fleet, assigned_before - 1);
    assert!(
        after_metrics
            .nominal_headway_seconds
            .expect("nominal headway")
            > nominal_before,
        "smaller fleet should widen nominal headway"
    );
    assert!(after_metrics.daily_operating_cost < daily_before);
    assert_eq!(after_metrics.next_vehicle_cost, next_vehicle_cost_before);
    assert_eq!(after_metrics.waiting_at_risk_count, waiting_before);
    assert_eq!(after_metrics.longest_wait_seconds, longest_before);
    assert!(
        !after_metrics.can_retire_vehicle,
        "one remaining vehicle must not offer retirement"
    );
}

/// The rider wait on a line is half its interval: the stand-inclusive round
/// trip divided by the vehicles on the line, divided by two. Twice the
/// vehicles, half the wait — for a bus line and a metro line alike. A line
/// without vehicles has no interval, so its wait is absent.
#[test]
fn rider_wait_is_half_the_interval_and_halves_with_twice_the_vehicles() {
    let one_bus = one_bus_service_engine();
    let metrics = one_bus.snapshot().transit.routes[0]
        .service_metrics
        .clone()
        .expect("metrics for a running line");
    // Road legs are 12.5 s each way; the stand-inclusive round trip is
    // (12.5 + 2) + (12.5 + 2) = 29 s, so one vehicle waits 29 / 1 / 2.
    assert_eq!(metrics.round_trip_seconds, 29.0);
    assert_eq!(metrics.rider_wait_seconds, Some(14.5));

    let two_buses = two_vehicle_bus_engine();
    let metrics = two_buses.snapshot().transit.routes[0]
        .service_metrics
        .clone()
        .expect("metrics for a running line");
    assert_eq!(metrics.rider_wait_seconds, Some(7.25));

    let no_vehicle = bus_route_engine();
    let metrics = no_vehicle.snapshot().transit.routes[0]
        .service_metrics
        .clone()
        .expect("metrics exist without vehicles");
    assert_eq!(
        metrics.rider_wait_seconds, None,
        "no vehicles, no interval to wait for"
    );

    let mut engine = metro_line_engine();
    engine.set_budget_for_test(10 * METRO_COST);
    assert!(
        engine
            .dispatch(GameIntent::SetServiceTargetHeadway {
                line_id: "metro-001".into(),
                target_headway_seconds: 3_600,
            })
            .applied
    );
    assert!(
        engine
            .dispatch(GameIntent::DeployInitialFleet {
                line_id: "metro-001".into(),
            })
            .applied
    );
    let metrics = engine.snapshot().transit.metro_lines[0]
        .service_metrics
        .clone()
        .expect("metrics for a running line");
    // Track legs are 6.25 s each way with 3 s stands: (6.25 + 3) * 2 = 18.5.
    assert_eq!(metrics.round_trip_seconds, 18.5);
    assert_eq!(metrics.rider_wait_seconds, Some(9.25));

    let added = engine.dispatch(GameIntent::AddServiceVehicle {
        line_id: "metro-001".into(),
    });
    assert!(added.applied, "second train should apply: {added:?}");
    let metrics = engine.snapshot().transit.metro_lines[0]
        .service_metrics
        .clone()
        .expect("metrics after the second train");
    assert_eq!(metrics.rider_wait_seconds, Some(4.625));
}

/// The round trip follows road traffic for buses, so the wait does too: cars
/// congesting the corridor stretch the interval and the rider wait with it.
#[test]
fn traffic_on_a_bus_line_makes_its_wait_longer() {
    let mut engine = one_bus_service_engine();
    let free_wait = engine.snapshot().transit.routes[0]
        .service_metrics
        .clone()
        .expect("free-flow metrics")
        .rider_wait_seconds;
    assert_eq!(free_wait, Some(14.5));

    // Twelve driving cars on the leg's road tiles: multiplier 3 there.
    let mut snapshot = engine.snapshot_for_save();
    let path = snapshot.transit.routes[0].legs[0]
        .current_path
        .clone()
        .expect("bus route has a captured path");
    snapshot.active_trips = (0..12)
        .map(|id| ActiveTrip {
            used_transit: false,
            id: format!("car-trip-{id:03}"),
            sim_id: format!("sim-{:03}", 100 + id),
            purpose: TripPurpose::CommuteOutbound,
            origin: Point { x: 1, y: 1 },
            destination: Point { x: 13, y: 1 },
            position: Point { x: 1, y: 1 }.into(),
            status: TripStatus::Driving,
            deadline: 900.0,
            route_plan: None,
            current_leg_index: 0,
            patience_remaining: 240.0,
            current_leg_wait_seconds: 0.0,
            private_car_trip: Some(PrivateCarTrip {
                path: path.clone(),
                arrival_time: 900.0,
            }),
        })
        .collect();
    snapshot.sims = (0..12)
        .map(|id| waiting_sim(&format!("sim-{:03}", 100 + id), Point { x: 1, y: 1 }))
        .collect();
    let engine = GameEngine::from_snapshot(snapshot).expect("congested state loads");
    let metrics = engine.snapshot().transit.routes[0]
        .service_metrics
        .clone()
        .expect("metrics under congestion");
    // Multiplier 3 on the ten shared tiles x=2..=11 (y=5): leg 0 rides
    // 10 * 1.25 * 3 = 37.5 s; leg 1 shares nine of them (9 * 3.75 = 33.75)
    // plus its free tile x=12 (1.25) = 35 s. The wait is half the
    // stand-inclusive round trip: (37.5 + 2 + 35 + 2) / 2 = 38.25 s.
    assert_eq!(metrics.round_trip_seconds, 76.5);
    assert_eq!(metrics.rider_wait_seconds, Some(38.25));
}
