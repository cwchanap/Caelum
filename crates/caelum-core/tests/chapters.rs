//! CAELUM-66 CP1: the West End chapter, its goals, trip counts and growth hint.

use caelum_core::building_catalog::building_definition;
use caelum_core::chapters::{self, ChapterGoal, ChapterGoalKind};
use caelum_core::clock::GAME_DAY_SECONDS;
use caelum_core::model::{
    ChapterId, ChapterProgress, CitizenRoutine, ClosedDayEconomy, DrivingSide, EconomyPreset,
    GameSnapshot, Point, RouteLeg, RoutePlan, SandboxMapSize, SandboxTemplateId, ScheduledActivity,
    ScheduledActivityKind, ServiceDirection, ServicePattern, Sim, TransitMode, TripPurpose,
    TripStatus,
};
use caelum_core::{
    create_sandbox_snapshot, GameEngine, GameIntent, GameplayUpdateResult, RoadPreset,
    SandboxCreationRequest,
};
use serde_json::json;

mod common;

use common::persistence_fixtures::travelling_worker_sim;

const EPSILON: f64 = 0.000_001;
const MIDNIGHT: f64 = GAME_DAY_SECONDS;

fn point(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn chapter_request() -> SandboxCreationRequest {
    SandboxCreationRequest::Chapter {
        chapter_id: ChapterId::WestEnd,
    }
}

fn sandbox_request(
    template_id: &str,
    map_size: &str,
    economy_preset: &str,
) -> SandboxCreationRequest {
    SandboxCreationRequest::Sandbox {
        template_id: template_id.to_string(),
        map_size: map_size.to_string(),
        driving_side: "right".to_string(),
        economy_preset: economy_preset.to_string(),
        starting_capital: Some(120_000.0),
        demand_multiplier: Some(1.0),
    }
}

fn chapter_snapshot() -> GameSnapshot {
    create_sandbox_snapshot(chapter_request()).expect("the West End chapter builds")
}

fn chapter_engine() -> GameEngine {
    GameEngine::from_sandbox_request(chapter_request()).expect("the West End chapter builds")
}

fn apply(engine: &mut GameEngine, intent: GameIntent) -> GameplayUpdateResult {
    let result = engine.dispatch(intent.clone());
    assert!(
        result.applied,
        "{intent:?} should apply: rejection={:?}",
        result.rejection
    );
    assert!(result.rejection.is_none());
    result
}

fn unpause(engine: &mut GameEngine) {
    apply(engine, GameIntent::SetPaused { paused: false });
}

fn add_bus_loop(engine: &mut GameEngine, stops: &[(i32, i32)], buses: usize) -> String {
    for &(x, y) in stops {
        apply(engine, GameIntent::AddBusStop { point: point(x, y) });
    }
    let waypoint_ids = engine
        .snapshot()
        .transit
        .stops
        .iter()
        .map(|stop| stop.id.clone())
        .collect();
    apply(
        engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Loop,
            waypoint_ids,
        },
    );
    let line_id = engine
        .snapshot()
        .transit
        .routes
        .last()
        .expect("the loop route was created")
        .id
        .clone();
    for _ in 0..buses {
        apply(
            engine,
            GameIntent::AssignVehicle {
                mode: "bus".to_string(),
                line_id: line_id.clone(),
            },
        );
    }
    line_id
}

fn goals(engine: &GameEngine) -> Vec<bool> {
    engine
        .snapshot()
        .chapter
        .expect("chapter city has progress")
        .met_goals
}

fn chapter_goals(engine: &GameEngine) -> caelum_core::presentation::ChapterPresentation {
    engine
        .presentation()
        .frame
        .chapter
        .expect("chapter city has a chapter frame")
}

#[test]
fn chapter_creation_request_is_tagged_and_carries_its_own_settings() {
    assert_eq!(
        serde_json::to_value(chapter_request()).unwrap(),
        json!({ "kind": "chapter", "chapterId": "westEnd" })
    );
    assert_eq!(
        serde_json::to_value(sandbox_request("blankGrid", "small", "standard")).unwrap()["kind"],
        json!("sandbox")
    );
    assert!(serde_json::from_value::<ChapterId>(json!("unknownChapter")).is_err());
    assert!(serde_json::from_value::<SandboxCreationRequest>(
        json!({ "kind": "chapter", "chapterId": "unknownChapter" })
    )
    .is_err());

    let snapshot = chapter_snapshot();
    assert_eq!(
        snapshot.rules.sandbox.template_id,
        SandboxTemplateId::WestEnd
    );
    assert_eq!(snapshot.rules.sandbox.map_size, SandboxMapSize::Medium);
    assert_eq!(snapshot.map.driving_side, DrivingSide::Right);
    assert_eq!(snapshot.rules.economy_preset, EconomyPreset::Standard);
    assert_eq!(snapshot.budget, 90_000);
    assert_eq!(
        snapshot.chapter,
        Some(ChapterProgress {
            id: ChapterId::WestEnd,
            met_goals: vec![false, false, false],
        })
    );
}

#[test]
fn the_chapters_goal_streets_exist_on_its_map() {
    let chapter = chapters::chapter(ChapterId::WestEnd);
    let streets: Vec<&str> = chapter
        .goals
        .iter()
        .find_map(|goal| match goal {
            ChapterGoal::BusLineServesStreets(streets) => Some(streets.to_vec()),
            _ => None,
        })
        .expect("West End has a streets goal");
    let scene = chapter_engine().presentation().scene.expect("scene");
    for street in streets {
        assert!(
            scene.map_names.iter().any(|name| {
                name.kind == caelum_core::MapNameKind::Street && name.name == street
            }),
            "street {} is on the West End map",
            street
        );
    }
}

#[test]
fn an_ordinary_west_end_city_has_no_chapter() {
    let mut engine =
        GameEngine::from_sandbox_request(sandbox_request("westEnd", "medium", "standard"))
            .expect("ordinary West End builds");
    assert_eq!(engine.snapshot().chapter, None);
    assert_eq!(engine.presentation().frame.chapter, None);
    unpause(&mut engine);
    engine.tick(300.0);
    let snapshot = engine.snapshot();
    assert_eq!(snapshot.chapter, None);
    assert!(!snapshot.paused, "no chapter check pauses an ordinary city");
    engine.reset().unwrap();
    assert_eq!(engine.snapshot().chapter, None);
}

#[test]
fn streets_goal_is_not_met_then_met_and_stays_met_after_the_line_closes() {
    let mut engine = chapter_engine();
    let line_id = add_bus_loop(&mut engine, &[(6, 26), (17, 2), (3, 11)], 0);
    unpause(&mut engine);
    engine.tick(300.0);
    assert!(!goals(&engine)[0], "a line without a bus does not count");

    apply(
        &mut engine,
        GameIntent::AssignVehicle {
            mode: "bus".to_string(),
            line_id: line_id.clone(),
        },
    );
    engine.tick(300.0);
    assert!(
        goals(&engine)[0],
        "one running bus serves all three streets"
    );

    apply(
        &mut engine,
        GameIntent::SetRouteActive {
            route_id: line_id,
            active: false,
        },
    );
    engine.tick(300.0);
    assert!(
        goals(&engine)[0],
        "a met streets goal stays met after the line closes"
    );
    let frame_goal = &chapter_goals(&engine).goals[0];
    assert_eq!(frame_goal.kind, ChapterGoalKind::Streets);
    assert!(frame_goal.met);
    assert_eq!(frame_goal.target, 3);
}

#[test]
fn corner_stop_counts_only_for_the_street_listed_first() {
    let mut engine = chapter_engine();
    // (1,1) touches the Robson/Denman corner road tile (2,1); Robson is listed
    // first, so the corner belongs to Robson and not Denman. With a Denman
    // stop as the other stop, the line serves Robson and Denman (2), not all
    // three, and never Denman alone.
    add_bus_loop(&mut engine, &[(1, 1), (3, 20)], 1);
    unpause(&mut engine);
    engine.tick(300.0);
    assert_eq!(goals(&engine), vec![false, false, false]);
    let frame_goal = &chapter_goals(&engine).goals[0];
    assert_eq!(frame_goal.kind, ChapterGoalKind::Streets);
    assert!(!frame_goal.met);
    assert_eq!(
        frame_goal.value, 2,
        "corner stop counts for Robson, not both"
    );
}

#[test]
fn both_rows_of_a_widened_street_count() {
    let mut engine = chapter_engine();
    // Widen Davie Street between Bute (x=37) and Thurlow (x=46) onto the row
    // below (y=28), then place the Davie stop beside the added row (y=29).
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (38..=45).map(|x| point(x, 28)).collect(),
            preset: RoadPreset::DualBidirectional,
        },
    );
    assert!(
        engine
            .snapshot()
            .map
            .tile(point(42, 28))
            .is_some_and(|tile| tile.avenue_side.is_some()),
        "fixture widened Davie to an avenue"
    );
    add_bus_loop(&mut engine, &[(42, 29), (17, 2), (3, 11)], 1);
    unpause(&mut engine);
    engine.tick(300.0);
    assert!(goals(&engine)[0], "the added avenue row counts for Davie");
    assert_eq!(chapter_goals(&engine).goals[0].value, 3);
}

#[test]
fn a_metro_line_does_not_count_for_the_streets_goal() {
    let mut engine = chapter_engine();
    engine.set_budget_for_test(200_000);
    for x in 40..=42 {
        apply(
            &mut engine,
            GameIntent::LayTrackLine {
                points: vec![point(x, 27)],
            },
        );
    }
    for x in [40, 42] {
        apply(
            &mut engine,
            GameIntent::LayTrackLine {
                points: vec![point(x, 26)],
            },
        );
        apply(
            &mut engine,
            GameIntent::AddMetroStation {
                point: point(x, 26),
            },
        );
    }
    let station_ids = engine
        .snapshot()
        .transit
        .stations
        .iter()
        .map(|station| station.id.clone())
        .collect();
    apply(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Metro,
            pattern: ServicePattern::Loop,
            waypoint_ids: station_ids,
        },
    );
    let line_id = engine.snapshot().transit.metro_lines[0].id.clone();
    apply(
        &mut engine,
        GameIntent::AssignVehicle {
            mode: "metro".to_string(),
            line_id,
        },
    );
    unpause(&mut engine);
    engine.tick(300.0);
    assert!(!goals(&engine)[0], "a metro line is not a bus line");
    assert_eq!(chapter_goals(&engine).goals[0].value, 0);
}

fn idle_sim(index: usize, due_time: f64) -> Sim {
    let home = point(5 + (index as i32 % 20), 20 + (index as i32 / 20));
    Sim {
        id: format!("sim-{index:03}"),
        home,
        position: home,
        routine: CitizenRoutine::Worker {
            shift_template: "standard".to_string(),
            workplace: None,
        },
        next_activity: Some(ScheduledActivity {
            kind: ScheduledActivityKind::DailyRoutine,
            due_time,
        }),
    }
}

#[test]
fn residents_goal_is_not_met_then_met_and_stays_met_after_residents_decline() {
    let make_snapshot = |residents: usize| {
        let mut snapshot = chapter_snapshot();
        snapshot.buildings.clear();
        snapshot.sims = (1..=residents)
            .map(|index| idle_sim(index, 1_200.0))
            .collect();
        snapshot.next_citizen_ordinal = residents + 1;
        snapshot.paused = true;
        snapshot
    };

    let mut not_met = GameEngine::from_snapshot(make_snapshot(79)).unwrap();
    unpause(&mut not_met);
    not_met.tick(300.0);
    assert!(!goals(&not_met)[1]);
    assert_eq!(
        chapter_goals(&not_met).goals[1].kind,
        ChapterGoalKind::Residents
    );
    assert_eq!(chapter_goals(&not_met).goals[1].value, 79);
    assert_eq!(chapter_goals(&not_met).goals[1].target, 80);

    let mut met = GameEngine::from_snapshot(make_snapshot(80)).unwrap();
    unpause(&mut met);
    met.tick(300.0);
    assert!(goals(&met)[1]);
    let met_snapshot = met.snapshot();
    assert_eq!(chapter_goals(&met).goals[1].value, 80);

    let mut declined = met_snapshot.clone();
    declined.sims.pop();
    assert_eq!(declined.sims.len(), 79);
    let mut after_decline = GameEngine::from_snapshot(declined).unwrap();
    unpause(&mut after_decline);
    after_decline.tick(300.0);
    assert!(
        goals(&after_decline)[1],
        "a met residents goal stays met when residents decline"
    );
    assert_eq!(chapter_goals(&after_decline).goals[1].value, 79);
}

fn share_snapshot(trips: u32, transit_trips: u32) -> GameSnapshot {
    let mut snapshot = chapter_snapshot();
    snapshot.buildings.clear();
    snapshot.sims.clear();
    snapshot.chapter = Some(ChapterProgress {
        id: ChapterId::WestEnd,
        met_goals: vec![false, false, false],
    });
    snapshot.time = MIDNIGHT;
    snapshot.day_fares = 0;
    snapshot.day_trips = 0;
    snapshot.day_transit_trips = 0;
    snapshot.last_closed_day = Some(ClosedDayEconomy {
        day: 0,
        fares: 0,
        running_costs: 0,
        trips,
        transit_trips,
    });
    snapshot
}

#[test]
fn transit_share_goal_is_not_met_then_met_and_stays_met_after_the_share_drops() {
    let run_at_growth = |snapshot: GameSnapshot| {
        let mut engine = GameEngine::from_snapshot(snapshot).unwrap();
        unpause(&mut engine);
        engine.tick(300.0);
        engine
    };

    let not_met = run_at_growth(share_snapshot(10, 4));
    assert!(!goals(&not_met)[2]);
    assert_eq!(
        chapter_goals(&not_met).goals[2].kind,
        ChapterGoalKind::TransitShare
    );
    assert_eq!(chapter_goals(&not_met).goals[2].value, 40);
    assert_eq!(chapter_goals(&not_met).goals[2].target, 50);

    let met = run_at_growth(share_snapshot(10, 5));
    assert!(goals(&met)[2]);
    let mut met_snapshot = met.snapshot();
    // The closed day's share drops below half on a later check.
    met_snapshot.last_closed_day = Some(ClosedDayEconomy {
        day: 0,
        fares: 0,
        running_costs: 0,
        trips: 10,
        transit_trips: 2,
    });
    let mut after_drop = GameEngine::from_snapshot(met_snapshot).unwrap();
    unpause(&mut after_drop);
    after_drop.tick(300.0);
    assert!(
        goals(&after_drop)[2],
        "a met transit share goal stays met after the share drops"
    );
    assert_eq!(chapter_goals(&after_drop).goals[2].value, 20);
}

#[test]
fn hint_waits_for_a_served_stop_and_clears_when_zoning_creates_a_workplace_site() {
    let mut engine = chapter_engine();
    assert!(!chapter_goals(&engine).growth_waiting_for_jobs);
    assert_eq!(
        chapter_goals(&engine)
            .goals
            .iter()
            .map(|g| g.kind)
            .collect::<Vec<_>>(),
        vec![
            ChapterGoalKind::Streets,
            ChapterGoalKind::Residents,
            ChapterGoalKind::TransitShare
        ]
    );
    // Two residential-area stops: homes (24) already exceed jobs (12), and no
    // zoned workplace land is within reach of either stop.
    add_bus_loop(&mut engine, &[(12, 10), (12, 13)], 1);
    let snapshot = engine.snapshot();
    assert!(snapshot.paused);
    assert!(
        chapter_goals(&engine).growth_waiting_for_jobs,
        "the hint shows while paused once a stop is served"
    );

    let zoned = apply(
        &mut engine,
        GameIntent::PaintAreaRectangle {
            area: "commercial".to_string(),
            start: point(10, 11),
            end: point(14, 12),
        },
    );
    assert!(engine.snapshot().paused, "zoning keeps the game paused");
    assert!(
        !zoned.update.frame.chapter.unwrap().growth_waiting_for_jobs,
        "the zoning answer clears the hint immediately"
    );
}

fn active_trip(
    id: &str,
    sim_id: &str,
    destination: Point,
    legs: Vec<RouteLeg>,
    status: TripStatus,
    deadline: f64,
) -> caelum_core::model::ActiveTrip {
    let origin = point(12, 4);
    let position = point(12, 4).into();
    let current_leg_index = legs.len().saturating_sub(1);
    caelum_core::model::ActiveTrip {
        used_transit: false,
        id: id.to_string(),
        sim_id: sim_id.to_string(),
        purpose: TripPurpose::CommuteOutbound,
        origin,
        destination,
        position,
        status,
        deadline,
        route_plan: Some(RoutePlan {
            legs,
            estimated_seconds: 140.0,
        }),
        current_leg_index,
        patience_remaining: 240.0,
        current_leg_wait_seconds: 0.0,
        private_car_trip: None,
    }
}

fn walk_leg() -> RouteLeg {
    RouteLeg {
        mode: TransitMode::Walk,
        from: point(12, 4),
        to: point(13, 4),
        line_id: None,
        service_direction: None,
        board_itinerary_index: None,
        alight_itinerary_index: None,
    }
}

fn bus_leg() -> RouteLeg {
    RouteLeg {
        mode: TransitMode::Bus,
        from: point(2, 4),
        to: point(12, 4),
        line_id: Some("route-001".to_string()),
        service_direction: Some(ServiceDirection::Loop),
        board_itinerary_index: Some(0),
        alight_itinerary_index: Some(0),
    }
}

#[test]
fn trip_counts_leave_out_unserved_trips_and_start_again_at_midnight() {
    let mut snapshot =
        create_sandbox_snapshot(sandbox_request("blankGrid", "small", "standard")).unwrap();
    snapshot.time = MIDNIGHT - 30.0;
    snapshot.sims = vec![
        travelling_worker_sim("sim-001", point(2, 3)),
        travelling_worker_sim("sim-002", point(4, 3)),
        travelling_worker_sim("sim-003", point(6, 3)),
        travelling_worker_sim("sim-004", point(8, 3)),
    ];
    let mut planless = active_trip(
        "trip-planless",
        "sim-004",
        point(13, 4),
        vec![walk_leg()],
        TripStatus::Idle,
        MIDNIGHT + 900.0,
    );
    planless.route_plan = None;
    snapshot.active_trips = vec![
        active_trip(
            "trip-walk",
            "sim-001",
            point(13, 4),
            vec![walk_leg()],
            TripStatus::Walking,
            MIDNIGHT + 900.0,
        ),
        active_trip(
            "trip-transit",
            "sim-002",
            point(13, 4),
            vec![bus_leg(), walk_leg()],
            TripStatus::Walking,
            MIDNIGHT + 900.0,
        ),
        active_trip(
            "trip-unserved",
            "sim-003",
            point(13, 4),
            vec![walk_leg()],
            TripStatus::Walking,
            0.0,
        ),
        planless,
    ];
    let mut engine = GameEngine::from_snapshot(snapshot).unwrap();
    unpause(&mut engine);
    engine.tick(40.0);

    let state = engine.snapshot();
    assert_eq!(
        state.last_closed_day,
        Some(ClosedDayEconomy {
            day: 0,
            fares: 200,
            running_costs: 0,
            trips: 3,
            transit_trips: 1,
        }),
        "finished walking, planless and transit trips count; only transit counts as transit and the unserved trip does not"
    );
    assert_eq!(state.day_trips, 0, "the new day starts with no trips");
    assert_eq!(state.day_transit_trips, 0);
    assert_eq!(state.day_fares, 0);
}

#[test]
fn creative_closes_no_day_and_counts_no_trips() {
    let mut snapshot =
        create_sandbox_snapshot(sandbox_request("blankGrid", "small", "creative")).unwrap();
    snapshot.time = MIDNIGHT - 30.0;
    snapshot.sims = vec![travelling_worker_sim("sim-001", point(2, 3))];
    snapshot.active_trips = vec![active_trip(
        "trip-transit",
        "sim-001",
        point(13, 4),
        vec![bus_leg(), walk_leg()],
        TripStatus::Walking,
        MIDNIGHT + 900.0,
    )];
    let mut engine = GameEngine::from_snapshot(snapshot).unwrap();
    unpause(&mut engine);
    engine.tick(40.0);

    let state = engine.snapshot();
    assert_eq!(state.last_closed_day, None);
    assert_eq!(state.day_fares, 0);
    assert_eq!(state.day_trips, 0);
    assert_eq!(state.day_transit_trips, 0);
}

#[test]
fn a_rider_who_boarded_still_counts_as_transit_after_the_line_is_deleted() {
    let mut base =
        GameEngine::from_sandbox_request(sandbox_request("blankGrid", "small", "standard"))
            .unwrap();
    apply(
        &mut base,
        GameIntent::LayRoadLine {
            points: (2..=8).map(|x| point(x, 5)).collect(),
            preset: RoadPreset::TwoWay,
        },
    );
    let line_id = add_bus_loop(&mut base, &[(2, 4), (8, 4)], 1);
    let mut snapshot = base.snapshot();
    snapshot.time = MIDNIGHT - 300.0;
    snapshot.paused = true;
    snapshot.sims = vec![travelling_worker_sim("sim-001", point(2, 3))];
    snapshot.active_trips = vec![caelum_core::model::ActiveTrip {
        id: "trip-bus-then-walk".to_string(),
        sim_id: "sim-001".to_string(),
        purpose: TripPurpose::CommuteOutbound,
        origin: point(2, 4),
        destination: point(8, 4),
        position: point(2, 4).into(),
        status: TripStatus::Waiting,
        deadline: MIDNIGHT + 600.0,
        route_plan: Some(RoutePlan {
            legs: vec![RouteLeg {
                mode: TransitMode::Bus,
                from: point(2, 4),
                to: point(8, 4),
                line_id: Some(line_id.clone()),
                service_direction: Some(ServiceDirection::Loop),
                board_itinerary_index: Some(0),
                alight_itinerary_index: Some(0),
            }],
            estimated_seconds: 20.0,
        }),
        current_leg_index: 0,
        patience_remaining: 240.0,
        current_leg_wait_seconds: 0.0,
        used_transit: false,
        private_car_trip: None,
    }];
    let mut engine = GameEngine::from_snapshot(snapshot).unwrap();
    unpause(&mut engine);
    engine.tick(2.0);
    let waiting = engine.snapshot();
    assert!(
        waiting.active_trips.iter().any(|trip| {
            trip.id == "trip-bus-then-walk"
                && trip.status == TripStatus::Riding
                && trip.used_transit
        }),
        "the rider boarded a bus before the line was deleted"
    );

    let deleted = engine.dispatch(GameIntent::DeleteRoute { route_id: line_id });
    assert!(
        deleted.applied,
        "route deletion applies: {:?}",
        deleted.rejection
    );
    assert!(engine.snapshot().active_trips.iter().any(|trip| {
        trip.id == "trip-bus-then-walk"
            && trip.status == TripStatus::Idle
            && trip.route_plan.is_none()
    }));

    engine.tick(400.0);
    let state = engine.snapshot();
    assert_eq!(
        state.last_closed_day,
        Some(ClosedDayEconomy {
            day: 0,
            fares: 0,
            running_costs: 0,
            trips: 1,
            transit_trips: 1,
        }),
        "the replanned walk still counts as a transit trip, with fare semantics unchanged"
    );
}

#[test]
fn save_and_load_in_the_middle_keeps_goals_and_counts_and_reset_clears_them() {
    let mut snapshot = chapter_snapshot();
    snapshot.time = GAME_DAY_SECONDS;
    snapshot.chapter = Some(ChapterProgress {
        id: ChapterId::WestEnd,
        met_goals: vec![true, false, true],
    });
    snapshot.day_fares = 600;
    snapshot.day_trips = 4;
    snapshot.day_transit_trips = 2;
    snapshot.last_closed_day = Some(ClosedDayEconomy {
        day: 0,
        fares: 400,
        running_costs: 800,
        trips: 5,
        transit_trips: 3,
    });
    let mut engine = GameEngine::from_snapshot(snapshot).unwrap();
    let saved = engine.snapshot_for_save();
    let mut restored = GameEngine::from_snapshot(saved).unwrap();
    let state = restored.snapshot();
    assert_eq!(
        state.chapter,
        Some(ChapterProgress {
            id: ChapterId::WestEnd,
            met_goals: vec![true, false, true],
        })
    );
    assert_eq!(state.day_fares, 600);
    assert_eq!(state.day_trips, 4);
    assert_eq!(state.day_transit_trips, 2);
    assert_eq!(
        state.last_closed_day,
        Some(ClosedDayEconomy {
            day: 0,
            fares: 400,
            running_costs: 800,
            trips: 5,
            transit_trips: 3,
        })
    );

    let update = restored.reset().unwrap();
    let reset_state = restored.snapshot();
    assert_eq!(
        reset_state.chapter,
        Some(ChapterProgress {
            id: ChapterId::WestEnd,
            met_goals: vec![false, false, false],
        })
    );
    assert_eq!(reset_state.day_fares, 0);
    assert_eq!(reset_state.day_trips, 0);
    assert_eq!(reset_state.day_transit_trips, 0);
    assert_eq!(reset_state.last_closed_day, None);
    assert_eq!(reset_state.budget, 90_000);
    let frame_chapter = update.frame.chapter.expect("reset keeps the chapter");
    assert!(frame_chapter.goals.iter().all(|goal| !goal.met));
    assert!(!frame_chapter.finished);
}

fn resident_80_snapshot() -> GameSnapshot {
    let mut snapshot = chapter_snapshot();
    snapshot.buildings.retain(|building| {
        building_definition(&building.building_type)
            .is_none_or(|definition| definition.resident_capacity == 0)
    });
    let mut placed =
        caelum_core::buildings::place_building_core(&snapshot, "smallHouse", &point(12, 10), 0)
            .expect("fixture house fits on residential land");
    placed.buildings.last_mut().unwrap().placed_at = 300.0;
    placed.sims = (1..=79).map(|index| idle_sim(index, 1_200.0)).collect();
    placed.next_citizen_ordinal = 80;
    placed.time = 250.0;
    placed.chapter = Some(ChapterProgress {
        id: ChapterId::WestEnd,
        met_goals: vec![true, false, true],
    });
    placed
}

#[test]
fn the_80th_resident_arriving_at_a_growth_time_finishes_and_pauses_in_the_same_tick() {
    let mut engine = GameEngine::from_snapshot(resident_80_snapshot()).unwrap();
    assert_eq!(engine.presentation().frame.population_count, 79);
    unpause(&mut engine);
    let result = engine.tick(50.0);
    let state = engine.snapshot();
    assert_eq!(state.time, 300.0);
    assert!(state.paused, "the finishing tick pauses at the growth time");
    assert_eq!(
        state.chapter.as_ref().unwrap().met_goals,
        vec![true, true, true]
    );
    assert_eq!(state.sims.len(), 80);
    assert_eq!(result.update.frame.population_count, 80);
    assert!(result.update.frame.paused);
    let chapter = result.update.frame.chapter.expect("chapter frame");
    assert!(chapter.finished);
    assert!(chapter.goals.iter().all(|goal| goal.met));
}

#[test]
fn the_finishing_tick_drains_a_trip_due_at_its_growth_time_before_pausing() {
    let mut snapshot = chapter_snapshot();
    snapshot.buildings.retain(|building| {
        building_definition(&building.building_type)
            .is_none_or(|definition| definition.resident_capacity == 0)
    });
    let workplace = snapshot
        .buildings
        .iter()
        .find_map(|building| {
            building_definition(&building.building_type)
                .is_some_and(|definition| definition.job_capacity > 0)
                .then_some(building.occupied_tiles[0])
        })
        .expect("West End has a starting job building");
    let home = point(5, 20);
    let mut commuter = idle_sim(1, 1_200.0);
    commuter.home = home;
    commuter.position = home;
    commuter.routine = CitizenRoutine::Worker {
        shift_template: "standard".to_string(),
        workplace: Some(workplace),
    };
    commuter.next_activity = Some(ScheduledActivity {
        kind: ScheduledActivityKind::DailyRoutine,
        due_time: 300.0,
    });
    snapshot.sims = std::iter::once(commuter)
        .chain((2..=80).map(|index| idle_sim(index, 1_200.0)))
        .collect();
    snapshot.next_citizen_ordinal = 81;
    snapshot.time = 250.0;
    snapshot.chapter = Some(ChapterProgress {
        id: ChapterId::WestEnd,
        met_goals: vec![true, false, true],
    });

    let mut engine = GameEngine::from_snapshot(snapshot).unwrap();
    unpause(&mut engine);
    let result = engine.tick(50.0);
    assert!(result.update.frame.paused, "the last goal pauses at 06:00");
    assert_eq!(engine.snapshot().time, 300.0);
    let saved = engine.snapshot_for_save();
    assert!(
        saved
            .active_trips
            .iter()
            .any(|trip| trip.sim_id == "sim-001"),
        "the demand due at the finishing growth time was spawned before pausing"
    );
    GameEngine::from_snapshot(saved).expect("the saved finishing snapshot loads");
}

#[test]
fn a_coarse_tick_and_many_fine_ticks_finish_at_the_same_moment_with_the_same_snapshot() {
    let mut coarse = GameEngine::from_snapshot(resident_80_snapshot()).unwrap();
    unpause(&mut coarse);
    coarse.tick(50.0);

    let mut fine = GameEngine::from_snapshot(resident_80_snapshot()).unwrap();
    unpause(&mut fine);
    for _ in 0..50 {
        fine.tick(1.0);
    }

    assert_eq!(coarse.snapshot(), fine.snapshot());
    assert_eq!(coarse.snapshot().time, 300.0);
    assert!(coarse.snapshot().paused);
    assert_eq!(coarse.snapshot().sims.len(), 80);
}

fn midnight_share_engine(transit_trips: u32) -> GameEngine {
    let mut snapshot = chapter_snapshot();
    snapshot.buildings.clear();
    snapshot.sims.clear();
    snapshot.chapter = Some(ChapterProgress {
        id: ChapterId::WestEnd,
        met_goals: vec![true, true, false],
    });
    snapshot.time = MIDNIGHT - 20.0;
    snapshot.day_trips = 10;
    snapshot.day_transit_trips = transit_trips;
    GameEngine::from_snapshot(snapshot).unwrap()
}

#[test]
fn a_tick_ending_at_or_half_epsilon_before_midnight_finishes_the_chapter_at_midnight() {
    let run = |delta: f64| {
        let mut engine = midnight_share_engine(6);
        unpause(&mut engine);
        engine.tick(delta);
        engine.snapshot()
    };
    let exact = run(20.0);
    let before = run(20.0 - 0.5 * EPSILON);
    for state in [&exact, &before] {
        assert_eq!(state.time, MIDNIGHT);
        assert!(state.paused);
        assert_eq!(state.day, 1);
        assert_eq!(
            state.chapter.as_ref().unwrap().met_goals,
            vec![true, true, true]
        );
        assert_eq!(
            state.last_closed_day,
            Some(ClosedDayEconomy {
                day: 0,
                fares: 0,
                running_costs: 0,
                trips: 10,
                transit_trips: 6,
            })
        );
    }
    assert_eq!(exact, before);
}

#[test]
fn a_pre_midnight_transit_arrival_inside_epsilon_is_checked_at_midnight() {
    let arrival = MIDNIGHT - 0.8 * EPSILON;
    let mut snapshot = midnight_share_engine(5).snapshot();
    snapshot.day_trips = 11;
    snapshot.time = arrival - 20.0;
    snapshot.clock_minutes = caelum_core::clock::clock_minutes(snapshot.time);
    snapshot.sims = vec![travelling_worker_sim("sim-001", point(20, 3))];
    snapshot.active_trips = vec![active_trip(
        "trip-pre-midnight",
        "sim-001",
        point(13, 4),
        vec![bus_leg(), walk_leg()],
        TripStatus::Walking,
        MIDNIGHT + 900.0,
    )];
    let mut engine = GameEngine::from_snapshot(snapshot).unwrap();
    unpause(&mut engine);

    engine.tick(21.0);

    let state = engine.snapshot();
    assert_eq!(state.time, MIDNIGHT);
    assert!(state.paused);
    assert_eq!(
        state.chapter.as_ref().unwrap().met_goals,
        vec![true, true, true]
    );
    assert_eq!(
        state.last_closed_day,
        Some(ClosedDayEconomy {
            day: 0,
            fares: 200,
            running_costs: 0,
            trips: 12,
            transit_trips: 6,
        })
    );
}

#[test]
fn loading_refuses_a_chapter_that_does_not_match_its_own_data() {
    let expect_refused =
        |snapshot: GameSnapshot, needle: &str| match GameEngine::from_snapshot(snapshot) {
            Err(caelum_core::SnapshotLoadError::InvalidSnapshot(diagnostic)) => assert!(
                diagnostic.contains(needle),
                "diagnostic {diagnostic:?} should name {needle}"
            ),
            Err(error) => panic!("expected invalid snapshot, got {error:?}"),
            Ok(_) => panic!("mismatched chapter should be refused"),
        };

    let mut wrong_template = chapter_snapshot();
    wrong_template.rules.sandbox.template_id = SandboxTemplateId::BlankGrid;
    expect_refused(wrong_template, "templateId");

    let mut wrong_economy = chapter_snapshot();
    wrong_economy.rules.economy_preset = EconomyPreset::Creative;
    expect_refused(wrong_economy, "economyPreset");

    let mut wrong_goals = chapter_snapshot();
    wrong_goals.chapter.as_mut().unwrap().met_goals.pop();
    expect_refused(wrong_goals, "goalCount");

    let mut wrong_size = chapter_snapshot();
    wrong_size.rules.sandbox.map_size = SandboxMapSize::Small;
    expect_refused(wrong_size, "mapSize");

    let mut wrong_side = chapter_snapshot();
    wrong_side.map.driving_side = DrivingSide::Left;
    expect_refused(wrong_side, "drivingSide");

    let mut too_many_transit = chapter_snapshot();
    too_many_transit.day_trips = 2;
    too_many_transit.day_transit_trips = 3;
    expect_refused(too_many_transit, "invalidTripCounts");

    let mut bad_closed_day = chapter_snapshot();
    bad_closed_day.time = GAME_DAY_SECONDS;
    bad_closed_day.last_closed_day = Some(ClosedDayEconomy {
        day: 0,
        fares: 0,
        running_costs: 0,
        trips: 2,
        transit_trips: 3,
    });
    expect_refused(bad_closed_day, "invalidTripCounts");
}

const LOOP_STOPS: [(i32, i32); 11] = [
    (6, 26),
    (17, 26),
    (28, 26),
    (41, 26),
    (53, 20),
    (53, 11),
    (50, 2),
    (34, 2),
    (17, 2),
    (3, 11),
    (3, 20),
];

#[test]
fn four_buses_finish_the_west_end_chapter_within_seven_days() {
    let mut engine = chapter_engine();
    add_bus_loop(&mut engine, &LOOP_STOPS, 4);
    assert_eq!(engine.snapshot().budget, 90_000 - 54_000);
    unpause(&mut engine);
    let ticks = (7.0 * GAME_DAY_SECONDS / 10.0).ceil() as usize;
    for _ in 0..ticks {
        engine.tick(10.0);
        if engine.snapshot().paused {
            break;
        }
    }
    let state = engine.snapshot();
    assert!(state.paused, "four buses finish the chapter");
    assert_eq!(
        state.chapter.as_ref().unwrap().met_goals,
        vec![true, true, true]
    );
    assert!(
        state.time <= 7.0 * GAME_DAY_SECONDS,
        "finished at {:.1}s, within seven days",
        state.time
    );
}

#[test]
fn one_bus_does_not_meet_the_transit_share_goal_in_ten_days() {
    let mut engine = chapter_engine();
    add_bus_loop(&mut engine, &LOOP_STOPS, 1);
    assert_eq!(engine.snapshot().budget, 90_000 - 30_000);
    unpause(&mut engine);
    let ticks = (10.0 * GAME_DAY_SECONDS / 10.0).ceil() as usize;
    for _ in 0..ticks {
        engine.tick(10.0);
    }
    let state = engine.snapshot();
    assert!(!state.paused, "one bus does not finish the chapter");
    assert!(
        !state.chapter.as_ref().unwrap().met_goals[2],
        "one bus never reaches a 50% transit share"
    );
}
