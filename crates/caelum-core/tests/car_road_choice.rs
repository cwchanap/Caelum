//! CAELUM-71: a car takes another road when its usual one is full.

use caelum_core::clock::GAME_DAY_SECONDS;
use caelum_core::commute::{is_day_off, shift_template_for_id};
use caelum_core::ids::entity_id;
use caelum_core::model::{
    ActiveTrip, CitizenRoutine, GameSnapshot, Point, PrivateCarTrip, ScheduledActivity,
    ScheduledActivityKind, Sim, TransitPath,
};
use caelum_core::road_topology::RoadState;
use caelum_core::{
    GameEngine, GameIntent, RoadPreset, RouteChoiceBatchStats, SandboxCreationRequest,
};

/// Row of the upper road. The home and work streets run along row 8.
const UPPER_Y: i32 = 4;
/// Row that makes the lower road as long as the upper one.
const EQUAL_Y: i32 = 12;
/// Row that makes the lower road four tiles longer.
const LONGER_Y: i32 = 14;
/// Row that makes the lower road more than twice as long as the upper one.
const FAR_Y: i32 = 30;

const HOME: Point = Point { x: 1, y: 9 };
const WORK: Point = Point { x: 24, y: 9 };

fn point(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn apply(engine: &mut GameEngine, intent: GameIntent) {
    let result = engine.dispatch(intent);
    assert!(result.applied, "fixture intent should apply: {result:?}");
}

fn lay(engine: &mut GameEngine, from: Point, to: Point) {
    let length = from.x.abs_diff(to.x) + from.y.abs_diff(to.y);
    let points = (0..=length as i32)
        .map(|step| {
            point(
                from.x + step * (to.x - from.x).signum(),
                from.y + step * (to.y - from.y).signum(),
            )
        })
        .collect();
    apply(
        engine,
        GameIntent::LayRoadLine {
            points,
            preset: RoadPreset::TwoWay,
        },
    );
}

/// The second road between the streets, along row `y`.
fn lay_lower_road(engine: &mut GameEngine, y: i32) {
    lay(engine, point(6, 8), point(6, y));
    lay(engine, point(21, 8), point(21, y));
    lay(engine, point(6, y), point(21, y));
}

/// A house on a home street and a supermarket on a work street, joined by the
/// upper road and, with `lower_y`, by a second one.
fn city(lower_y: Option<i32>) -> GameEngine {
    let mut engine = GameEngine::from_sandbox_request(SandboxCreationRequest {
        template_id: "blankGrid".to_string(),
        map_size: "medium".to_string(),
        economy_preset: "standard".to_string(),
        starting_capital: Some(1_000_000.0),
        demand_multiplier: Some(1.0),
    })
    .expect("fixture city must construct");
    lay(&mut engine, point(1, 8), point(6, 8));
    lay(&mut engine, point(6, 8), point(6, UPPER_Y));
    lay(&mut engine, point(6, UPPER_Y), point(21, UPPER_Y));
    lay(&mut engine, point(21, UPPER_Y), point(21, 8));
    lay(&mut engine, point(21, 8), point(26, 8));
    if let Some(y) = lower_y {
        lay_lower_road(&mut engine, y);
    }
    for (building_type, area, origin) in [
        ("smallHouse", "residential", HOME),
        ("supermarket", "commercial", WORK),
    ] {
        apply(
            &mut engine,
            GameIntent::PaintAreaRectangle {
                area: area.to_string(),
                start: origin,
                end: point(origin.x + 1, origin.y + 1),
            },
        );
        apply(
            &mut engine,
            GameIntent::PlaceBuilding {
                building_type: building_type.to_string(),
                origin,
                rotation: 0,
            },
        );
    }
    engine
}

/// `engine`'s city, running, with one commuter for each departure time. All of
/// them make the same trip by car.
fn with_commuters(engine: GameEngine, departures: &[f64]) -> GameEngine {
    let mut snapshot: GameSnapshot = engine.snapshot();
    let mut ordinal = 0;
    snapshot.sims = departures
        .iter()
        .map(|&due_time| {
            let id = loop {
                ordinal += 1;
                let id = entity_id("sim", ordinal);
                if shift_template_for_id(&id).is_some() && !is_day_off(&id, 0) {
                    break id;
                }
            };
            Sim {
                id,
                home: HOME,
                position: HOME,
                routine: CitizenRoutine::Worker {
                    shift_template: "standard".to_string(),
                    workplace: Some(WORK),
                },
                next_activity: Some(ScheduledActivity {
                    kind: ScheduledActivityKind::DailyRoutine,
                    due_time,
                }),
            }
        })
        .collect();
    snapshot.time = 299.0;
    snapshot.paused = true;
    snapshot.speed = 1;
    let mut engine = GameEngine::from_snapshot(snapshot).expect("fixture city loads");
    apply(&mut engine, GameIntent::SetPaused { paused: false });
    engine
}

/// `cars` commuters who set off at the same moment, in the order they chose,
/// with the counts of their batch.
fn set_off_together(city: GameEngine, cars: usize) -> (Vec<PrivateCarTrip>, RouteChoiceBatchStats) {
    let mut engine = with_commuters(city, &vec![300.0; cars]);
    let demands = engine.run_due_and_drain_for_scale_harness(1.0);
    assert_eq!(demands.len(), cars);
    let stats = engine.spawn_drained_demands_for_scale_harness(demands);
    let trips = car_trips(&engine.snapshot().active_trips);
    assert_eq!(trips.len(), cars, "every commuter drives");
    (trips, stats)
}

fn car_trips(trips: &[ActiveTrip]) -> Vec<PrivateCarTrip> {
    trips
        .iter()
        .filter_map(|trip| trip.private_car_trip.clone())
        .collect()
}

fn takes_upper_road(path: &TransitPath) -> bool {
    path.road_steps()
        .iter()
        .any(|step| step.position.y == UPPER_Y)
}

/// How many cars took the usual road of the first car, and how many the other.
fn split(cars: &[PrivateCarTrip]) -> (usize, usize) {
    let first = takes_upper_road(&cars[0].path);
    let usual = cars
        .iter()
        .filter(|car| takes_upper_road(&car.path) == first)
        .count();
    (usual, cars.len() - usual)
}

#[test]
fn two_equal_roads_fill_in_turn() {
    let (cars, _) = set_off_together(city(Some(EQUAL_Y)), 8);
    let roads: Vec<bool> = cars.iter().map(|car| takes_upper_road(&car.path)).collect();
    assert_eq!(roads[..4], [roads[0]; 4], "the first four share a road");
    assert_eq!(roads[4..], [!roads[0]; 4], "the next four use the other");

    let (cars, _) = set_off_together(city(Some(EQUAL_Y)), 20);
    assert_eq!(split(&cars), (10, 10));
}

/// Fails if a search that only finds the usual road forgets the other one: cars
/// 9 to 12 would then all take the usual road.
#[test]
fn a_slightly_longer_road_takes_half_of_the_cars() {
    let (cars, _) = set_off_together(city(Some(LONGER_Y)), 12);
    assert_eq!(split(&cars), (6, 6));
}

#[test]
fn a_much_longer_road_stays_empty_while_the_full_one_is_quicker() {
    let (cars, stats) = set_off_together(city(Some(FAR_Y)), 8);
    assert_eq!(split(&cars), (8, 0));
    assert!(stats.car_traffic_searches > 0, "the full road is searched");
}

#[test]
fn one_trip_searches_at_most_once_for_every_four_cars() {
    for lower_y in [Some(EQUAL_Y), None] {
        let (_, stats) = set_off_together(city(lower_y), 4);
        assert_eq!(stats.car_traffic_searches, 0, "there is room: {lower_y:?}");

        // Cars 5, 9, 13, 17 and 21 search.
        let (_, stats) = set_off_together(city(lower_y), 21);
        assert_eq!(stats.car_traffic_searches, 5, "{lower_y:?}");
    }
}

#[test]
fn a_new_road_is_used_by_the_next_car_while_driving_cars_keep_theirs() {
    let mut departures = vec![300.0; 8];
    departures.push(310.0);
    let mut engine = with_commuters(city(None), &departures);
    engine.tick(2.0);
    let before = car_trips(&engine.snapshot().active_trips);
    assert_eq!(before.len(), 8);

    lay_lower_road(&mut engine, LONGER_Y);
    engine.tick(10.0);

    let after = car_trips(&engine.snapshot().active_trips);
    assert_eq!(after.len(), 9);
    assert_eq!(after[..8], before[..], "cars already driving keep theirs");
    assert!(!takes_upper_road(&after[8].path), "the next car uses it");
}

#[test]
fn a_car_on_the_other_road_stores_empty_road_times() {
    let mut engine = with_commuters(city(Some(EQUAL_Y)), &[300.0; 8]);
    engine.tick(2.0);
    let cars = car_trips(&engine.snapshot().active_trips);
    let other = &cars[4].path;
    assert_ne!(takes_upper_road(other), takes_upper_road(&cars[0].path));

    let mut total_millis = 0;
    for step in other.road_steps() {
        let transition = engine
            .road_topology_for_test()
            .transition_for(
                RoadState {
                    position: step.position,
                    incoming_heading: step.entering_heading,
                },
                step.leaving_heading,
            )
            .expect("the car's step is on the road");
        assert_eq!(
            step.travel_seconds,
            f64::from(transition.travel_millis) / 1_000.0
        );
        total_millis += transition.travel_millis;
    }
    assert_eq!(
        other.total_travel_seconds(),
        f64::from(total_millis) / 1_000.0
    );
}

#[test]
fn the_same_city_gives_the_same_choices_in_long_and_short_ticks() {
    let departures: Vec<f64> = [300.0, 305.0, 312.0]
        .into_iter()
        .flat_map(|time| [time; 7])
        .collect();
    let run = |ticks: u32, delta: f64| {
        let mut engine = with_commuters(city(Some(EQUAL_Y)), &departures);
        for _ in 0..ticks {
            engine.tick(delta);
        }
        engine.snapshot()
    };

    let long = run(1, 20.0);
    assert_eq!(long, run(1, 20.0), "the same city, the same choices");

    let long = car_trips(&long.active_trips);
    let short = car_trips(&run(200, 0.1).active_trips);
    assert_eq!(long.len(), departures.len());
    assert_eq!(short.len(), departures.len());
    for (long, short) in long.iter().zip(&short) {
        assert_eq!(long.path, short.path);
        assert!((long.arrival_time - short.arrival_time).abs() < 1e-6);
    }
    let (usual, other) = split(&long);
    assert!(usual > 0 && other > 0, "both roads carry cars");
}

/// The played city: 14 small houses and 12 supermarkets on two streets, joined
/// by two equal roads, without transit. Before CAELUM-71 one road carried every
/// car.
#[test]
fn both_roads_of_a_played_city_carry_the_morning_rush() {
    let mut engine = GameEngine::from_sandbox_request(SandboxCreationRequest {
        template_id: "blankGrid".to_string(),
        map_size: "medium".to_string(),
        economy_preset: "standard".to_string(),
        starting_capital: Some(1_000_000.0),
        demand_multiplier: Some(1.0),
    })
    .expect("fixture city must construct");
    for (from, to) in [
        (point(1, 12), point(16, 12)),
        (point(16, 8), point(16, 16)),
        (point(36, 8), point(36, 16)),
        (point(16, 8), point(36, 8)),
        (point(16, 16), point(36, 16)),
        (point(36, 12), point(52, 12)),
    ] {
        lay(&mut engine, from, to);
    }
    let houses = (1..14).step_by(2).map(|x| (x, "smallHouse", "residential"));
    let shops = (38..50)
        .step_by(2)
        .map(|x| (x, "supermarket", "commercial"));
    for (x, building_type, area) in houses.chain(shops) {
        for y in [10, 13] {
            apply(
                &mut engine,
                GameIntent::PaintAreaRectangle {
                    area: area.to_string(),
                    start: point(x, y),
                    end: point(x + 1, y + 1),
                },
            );
            apply(
                &mut engine,
                GameIntent::PlaceBuilding {
                    building_type: building_type.to_string(),
                    origin: point(x, y),
                    rotation: 0,
                },
            );
        }
    }
    apply(&mut engine, GameIntent::SetPaused { paused: false });
    apply(&mut engine, GameIntent::SetSpeed { speed: 4 });

    // How full the Traffic overlay shows the (upper, lower) road at its fullest,
    // each morning.
    let mut mornings = [(0.0f64, 0.0f64); 2];
    loop {
        let frame = engine.tick(1.0).update.frame;
        let day = (frame.time / GAME_DAY_SECONDS) as usize;
        if day >= mornings.len() {
            break;
        }
        if frame.time % GAME_DAY_SECONDS >= GAME_DAY_SECONDS / 2.0 {
            continue;
        }
        let fullness = |y| {
            let middle = point(26, y);
            let row = frame.traffic_flow.iter().find(|row| row.point == middle);
            row.map_or(0.0, |row| row.fullness)
        };
        let (upper, lower) = (fullness(8), fullness(16));
        if upper + lower > mornings[day].0 + mornings[day].1 {
            mornings[day] = (upper, lower);
        }
    }

    for (upper, lower) in mornings {
        assert!(
            upper.min(lower) > 0.0 && upper.max(lower) <= 2.0 * upper.min(lower),
            "both roads must share the rush: {mornings:?}"
        );
    }
}
