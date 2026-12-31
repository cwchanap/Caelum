//! CAELUM-74 acceptance: the real fleet interval changes day-two mode choice.

use caelum_core::clock::GAME_DAY_SECONDS;
use caelum_core::commute::{is_day_off, shift_template_for_id};
use caelum_core::ids::entity_id;
use caelum_core::model::{
    CitizenRoutine, Point, ScheduledActivity, ScheduledActivityKind, ServicePattern, Sim,
    TransitMode,
};
use caelum_core::{GameEngine, GameIntent, SandboxCreationRequest};
use std::collections::HashSet;

fn apply(engine: &mut GameEngine, intent: GameIntent, label: &str) {
    let result = engine.dispatch(intent);
    assert!(result.applied, "{label} must apply: {result:?}");
    assert!(result.rejection.is_none(), "{label} rejected: {result:?}");
}

fn stop_id_at(engine: &GameEngine, point: Point) -> String {
    engine
        .snapshot()
        .transit
        .stops
        .iter()
        .find(|stop| stop.position == point)
        .unwrap_or_else(|| panic!("bus stop at {point:?} must appear in the snapshot"))
        .id
        .clone()
}

/// The medium ring city from the CAELUM-74 plan: homes on the west side,
/// shops on the east side, an eight-stop bus loop, two initial buses, and 60
/// workers who are not students and are not off on either test day.
fn ring_city_snapshot() -> caelum_core::GameSnapshot {
    let mut engine = GameEngine::from_sandbox_request(SandboxCreationRequest::Sandbox {
        template_id: "blankGrid".to_string(),
        map_size: "medium".to_string(),
        economy_preset: "standard".to_string(),
        starting_capital: Some(2_000_000.0),
        demand_multiplier: Some(1.0),
        driving_side: "right".to_string(),
    })
    .expect("ring-city fixture must construct");

    for x in 5..=50 {
        for y in [5, 30] {
            apply(
                &mut engine,
                GameIntent::LayRoad {
                    point: Point { x, y },
                },
                "ring road horizontal",
            );
        }
    }
    for y in 6..30 {
        for x in [5, 50] {
            apply(
                &mut engine,
                GameIntent::LayRoad {
                    point: Point { x, y },
                },
                "ring road vertical",
            );
        }
    }

    for y in [8, 14, 20, 26] {
        apply(
            &mut engine,
            GameIntent::PaintAreaRectangle {
                area: "residential".to_string(),
                start: Point { x: 6, y },
                end: Point { x: 7, y },
            },
            "residential footprint",
        );
        apply(
            &mut engine,
            GameIntent::PaintAreaRectangle {
                area: "commercial".to_string(),
                start: Point { x: 48, y },
                end: Point { x: 49, y: y + 1 },
            },
            "commercial footprint",
        );
        apply(
            &mut engine,
            GameIntent::PlaceBuilding {
                building_type: "smallHouse".to_string(),
                origin: Point { x: 6, y },
                rotation: 0,
            },
            "west-side home",
        );
        apply(
            &mut engine,
            GameIntent::PlaceBuilding {
                building_type: "supermarket".to_string(),
                origin: Point { x: 48, y },
                rotation: 0,
            },
            "east-side shop",
        );
    }

    let stop_points = [
        Point { x: 4, y: 8 },
        Point { x: 4, y: 14 },
        Point { x: 4, y: 20 },
        Point { x: 4, y: 26 },
        Point { x: 51, y: 26 },
        Point { x: 51, y: 20 },
        Point { x: 51, y: 14 },
        Point { x: 51, y: 8 },
    ];
    let waypoint_ids = stop_points
        .into_iter()
        .map(|point| {
            apply(
                &mut engine,
                GameIntent::AddBusStop { point },
                "ring bus stop",
            );
            stop_id_at(&engine, point)
        })
        .collect::<Vec<_>>();
    apply(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Loop,
            waypoint_ids,
        },
        "ring bus loop",
    );
    for _ in 0..2 {
        apply(
            &mut engine,
            GameIntent::AssignVehicle {
                mode: "bus".to_string(),
                line_id: "route-001".to_string(),
            },
            "initial ring bus",
        );
    }

    let mut snapshot = engine.snapshot();
    let home_tiles = snapshot
        .buildings
        .iter()
        .filter(|building| building.building_type == "smallHouse")
        .flat_map(|building| building.occupied_tiles.iter().copied())
        .collect::<Vec<_>>();
    let job_tiles = snapshot
        .buildings
        .iter()
        .filter(|building| building.building_type == "supermarket")
        .flat_map(|building| building.occupied_tiles.iter().copied())
        .collect::<Vec<_>>();
    assert_eq!(home_tiles.len(), 8);
    assert_eq!(job_tiles.len(), 16);

    let mut sims = Vec::with_capacity(60);
    let mut ordinal = 0usize;
    while sims.len() < 60 {
        ordinal += 1;
        let id = entity_id("sim", ordinal);
        let Some(template) = shift_template_for_id(&id) else {
            continue;
        };
        if is_day_off(&id, 0) || is_day_off(&id, 1) {
            continue;
        }
        let index = sims.len();
        let home = home_tiles[index % home_tiles.len()];
        let band = (index % home_tiles.len()) / 2;
        let workplace = job_tiles[band * 4 + index % 4];
        sims.push(Sim {
            id,
            home,
            position: home,
            routine: CitizenRoutine::Worker {
                shift_template: template.to_string(),
                workplace: Some(workplace),
            },
            next_activity: Some(ScheduledActivity {
                kind: ScheduledActivityKind::DailyRoutine,
                due_time: 300.0,
            }),
        });
    }

    snapshot.sims = sims;
    snapshot
}

fn unpaused(mut engine: GameEngine) -> GameEngine {
    let result = engine.dispatch(GameIntent::SetPaused { paused: false });
    assert!(result.applied, "unpause must apply: {result:?}");
    engine
}

#[derive(Default, Debug, PartialEq, Eq)]
struct DayTwoModeCount {
    car: usize,
    bus: usize,
    other: usize,
    seen: usize,
    issued: usize,
}

fn run_second_day(state: caelum_core::GameSnapshot, add_two_buses: bool) -> DayTwoModeCount {
    let day_prefix = format!("trip-day-{}-trip-", state.day);
    let mut engine = unpaused(GameEngine::from_snapshot(state).expect("day-one state reloads"));
    if add_two_buses {
        for _ in 0..2 {
            apply(
                &mut engine,
                GameIntent::AssignVehicle {
                    mode: "bus".to_string(),
                    line_id: "route-001".to_string(),
                },
                "day-two ring bus",
            );
        }
    }

    let start = engine.snapshot().time;
    let end = start + GAME_DAY_SECONDS;
    let observe_until = end - 0.5;
    let mut seen = HashSet::new();
    let mut count = DayTwoModeCount::default();

    // Ten seconds is far below this city's shortest trip: car access alone is
    // 120 seconds, while walking and transit cross the ring.
    while engine.snapshot().time < observe_until {
        let delta = (observe_until - engine.snapshot().time).min(10.0);
        engine.tick(delta);
        for trip in &engine.snapshot().active_trips {
            if !trip.id.starts_with(&day_prefix) || seen.contains(&trip.id) {
                continue;
            }
            seen.insert(trip.id.clone());
            if trip.private_car_trip.is_some() {
                count.car += 1;
            } else if trip
                .route_plan
                .as_ref()
                .is_some_and(|plan| plan.legs.iter().any(|leg| leg.mode == TransitMode::Bus))
            {
                count.bus += 1;
            } else {
                count.other += 1;
            }
        }
    }

    let snapshot = engine.snapshot();
    count.seen = seen.len();
    count.issued = snapshot.next_trip_sequence.saturating_sub(1) as usize;
    count
}

#[test]
fn four_buses_shift_day_two_ring_commuters_from_cars_to_the_bus() {
    let mut first_day = unpaused(
        GameEngine::from_snapshot(ring_city_snapshot()).expect("ring-city fixture must load"),
    );
    first_day.tick(GAME_DAY_SECONDS);
    let day_one_end = first_day.snapshot();
    assert_eq!(day_one_end.day, 1);

    let two_buses = run_second_day(day_one_end.clone(), false);
    let four_buses = run_second_day(day_one_end, true);

    assert_eq!(
        two_buses.seen, two_buses.issued,
        "the two-bus run observed every day-two trip ID before the day ended"
    );
    assert_eq!(
        four_buses.seen, four_buses.issued,
        "the four-bus run observed every day-two trip ID before the day ended"
    );
    assert_eq!(
        two_buses.other, 0,
        "the two-bus fixture should produce only car or bus commutes"
    );
    assert_eq!(
        four_buses.other, 0,
        "the four-bus fixture should produce only car or bus commutes"
    );
    assert!(
        four_buses.bus > two_buses.bus,
        "four buses must attract more bus trips: four={four_buses:?}, two={two_buses:?}"
    );
    assert!(
        four_buses.car < two_buses.car,
        "four buses must leave fewer car trips: four={four_buses:?}, two={two_buses:?}"
    );
}
