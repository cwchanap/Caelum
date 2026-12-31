//! Route-choice scale evidence. Not part of the default test run. Two scenes:
//! the HPA-348 batching rows time batched route spawning and one post-spawn
//! tick for the shared mixed/stress workload and record the batch's final
//! structural counts; the CAELUM-71 street grid times ordinary ticks through a
//! rush hour with many different trips. Execute with:
//!
//! ```bash
//! cargo test --release -p caelum-core --test route_choice_scale -- --ignored --nocapture
//! ```

mod common;

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

use caelum_core::commute::{is_day_off, shift_template_for_id};
use caelum_core::ids::entity_id;
use caelum_core::model::{
    CitizenRoutine, GameSnapshot, Point, ScheduledActivity, ScheduledActivityKind, Sim, TransitMode,
};
use caelum_core::{
    GameEngine, GameIntent, RoadPreset, RouteChoiceBatchStats, SandboxCreationRequest,
};
use common::route_choice_fixture::mixed_peak_snapshot;

/// The two scenes are timed one at a time, so neither slows the other down.
fn timing_lock() -> MutexGuard<'static, ()> {
    static TIMING: Mutex<()> = Mutex::new(());
    TIMING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Clone, Copy)]
struct ScaleRow {
    label: &'static str,
    count: usize,
    bus_route_count: usize,
}

const ROWS: [ScaleRow; 4] = [
    ScaleRow {
        label: "mixed-wave-1000",
        count: 1000,
        bus_route_count: 1,
    },
    ScaleRow {
        label: "mixed-wave-5000",
        count: 5000,
        bus_route_count: 1,
    },
    ScaleRow {
        label: "mixed-wave-20000",
        count: 20000,
        bus_route_count: 1,
    },
    ScaleRow {
        label: "transit-stress-20000",
        count: 20000,
        bus_route_count: 7,
    },
];

#[test]
#[ignore]
fn measures_batched_route_spawn_and_post_spawn_tick() {
    let _timing = timing_lock();
    let mut base_shape_count: Option<usize> = None;
    let mut stress_shape_count: Option<usize> = None;
    let mut any_access_paths_strictly_below_od = false;
    for row in ROWS {
        let evidence = measure_row(row);

        let expected_services = if row.bus_route_count == 1 { 2 } else { 8 };
        assert_eq!(
            evidence.stats.transit_service_count, expected_services,
            "{} must plan against {} active services",
            row.label, expected_services
        );
        assert!(
            evidence.stats.transit_shape_count > 0,
            "{} must enumerate batch-invariant route shapes",
            row.label
        );

        let shape_slot = if row.bus_route_count == 1 {
            &mut base_shape_count
        } else {
            &mut stress_shape_count
        };
        match *shape_slot {
            None => *shape_slot = Some(evidence.stats.transit_shape_count),
            Some(previous) => assert_eq!(
                evidence.stats.transit_shape_count, previous,
                "shape cardinality must not depend on demand count for the same service fixture"
            ),
        }

        assert!(
            evidence.stats.car_prepared_access_paths <= evidence.distinct_od,
            "{} prepared access paths are keyed per access pair, never per tile OD",
            row.label
        );
        any_access_paths_strictly_below_od |=
            evidence.stats.car_prepared_access_paths < evidence.distinct_od;
    }
    assert!(
        any_access_paths_strictly_below_od,
        "multi-tile buildings sharing one access pair must collapse several tile ODs onto one prepared path"
    );
}

struct RowEvidence {
    stats: RouteChoiceBatchStats,
    distinct_od: usize,
}

fn measure_row(row: ScaleRow) -> RowEvidence {
    let snapshot = mixed_peak_snapshot(row.count, row.bus_route_count);
    let mut engine = GameEngine::from_snapshot(snapshot).expect("fixture loads");
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );

    let demands = engine.run_due_and_drain_for_scale_harness(301.0);
    assert_eq!(demands.len(), row.count, "exactly count demands must drain");
    let spawn_start = Instant::now();
    let stats = engine.spawn_drained_demands_for_scale_harness(demands);
    let route_spawn_us = spawn_start.elapsed().as_micros();

    let snapshot = engine.snapshot();
    let services = snapshot
        .transit
        .routes
        .iter()
        .filter(|route| route.active)
        .count()
        + snapshot
            .transit
            .metro_lines
            .iter()
            .filter(|line| line.active)
            .count();
    let mut distinct_od = HashSet::new();
    let (mut walk, mut car, mut bus, mut metro, mut planless) = (0usize, 0, 0, 0, 0);
    for trip in &snapshot.active_trips {
        distinct_od.insert((trip.origin, trip.destination));
        if trip.private_car_trip.is_some() {
            car += 1;
        } else if let Some(plan) = &trip.route_plan {
            if plan.legs.iter().any(|leg| leg.mode == TransitMode::Bus) {
                bus += 1;
            } else if plan.legs.iter().any(|leg| leg.mode == TransitMode::Metro) {
                metro += 1;
            } else {
                walk += 1;
            }
        } else {
            planless += 1;
        }
    }
    let distinct_od = distinct_od.len();

    let tick_start = Instant::now();
    let _ = engine.tick(1.0);
    let post_spawn_tick_us = tick_start.elapsed().as_micros();

    println!(
        "{} count={} services={} distinct_od={} route_spawn_us={} post_spawn_tick_us={} walk={} car={} bus={} metro={} planless={} transit_service_count={} transit_shape_count={} transit_flow_refreshes={} car_prepared_access_paths={} car_traffic_searches={}",
        row.label, row.count, services, distinct_od, route_spawn_us, post_spawn_tick_us,
        walk, car, bus, metro, planless,
        stats.transit_service_count, stats.transit_shape_count, stats.transit_flow_refreshes,
        stats.car_prepared_access_paths, stats.car_traffic_searches,
    );
    RowEvidence { stats, distinct_od }
}

const COMMUTERS: usize = 2_000;
/// Departures fall on the 60 game minutes of one hour: 50 s from this time.
const HOUR_START: f64 = 300.0;
const SECONDS_PER_GAME_MINUTE: f64 = 50.0 / 60.0;

#[test]
#[ignore]
fn measures_rush_hour_ticks_on_a_street_grid() {
    let _timing = timing_lock();
    let snapshot = grid_rush_hour_snapshot();
    assert!(
        snapshot.active_trips.is_empty(),
        "the scene starts without trips"
    );
    let mut engine = GameEngine::from_snapshot(snapshot).expect("grid fixture loads");
    assert!(
        engine
            .dispatch(GameIntent::SetPaused { paused: false })
            .applied
    );

    // Ordinary 100 ms ticks at 4x, from just before the hour to just past it.
    let mut tick_ms = Vec::new();
    for _ in 0..128 {
        let start = Instant::now();
        let _ = engine.tick(0.1);
        tick_ms.push(start.elapsed().as_secs_f64() * 1_000.0);
    }
    let average = tick_ms.iter().sum::<f64>() / tick_ms.len() as f64;
    let worst = tick_ms.iter().copied().fold(0.0, f64::max);

    let snapshot = engine.snapshot();
    let left = snapshot.active_trips.len();
    let drivers = snapshot
        .active_trips
        .iter()
        .filter(|trip| trip.private_car_trip.is_some())
        .count();
    // Every building has its own road access, so a pair of buildings is one
    // trip on the road.
    let building_of: HashMap<Point, Point> = snapshot
        .buildings
        .iter()
        .flat_map(|building| {
            building
                .occupied_tiles
                .iter()
                .map(|tile| (*tile, building.origin))
        })
        .collect();
    let different_trips = snapshot
        .active_trips
        .iter()
        .map(|trip| (building_of[&trip.origin], building_of[&trip.destination]))
        .collect::<HashSet<_>>()
        .len();

    println!(
        "grid-rush-hour ticks={} average_tick_ms={average:.1} worst_tick_ms={worst:.1} left={left} drivers={drivers} different_trips={different_trips}",
        tick_ms.len(),
    );
    assert_eq!(left, COMMUTERS, "everyone leaves within the hour");
    assert!(drivers >= 1_500, "most commuters must drive, got {drivers}");
}

/// A large map with a street every six tiles both ways, a small house or a
/// supermarket in each block, and [`COMMUTERS`] workers who leave evenly over
/// one hour.
fn grid_rush_hour_snapshot() -> GameSnapshot {
    let mut engine = GameEngine::from_sandbox_request(SandboxCreationRequest::Sandbox {
        template_id: "blankGrid".to_string(),
        map_size: "large".to_string(),
        economy_preset: "standard".to_string(),
        starting_capital: Some(1_000_000.0),
        demand_multiplier: Some(1.0),
        driving_side: "right".to_string(),
    })
    .expect("grid fixture must construct");
    let mut apply = |intent: GameIntent| {
        let result = engine.dispatch(intent);
        assert!(result.applied, "grid fixture must apply: {result:?}");
    };

    let east_west = (3..52)
        .step_by(6)
        .map(|y| (1..=82).map(|x| Point { x, y }).collect());
    let north_south = (3..82)
        .step_by(6)
        .map(|x| (1..=52).map(|y| Point { x, y }).collect());
    for points in east_west.chain(north_south) {
        apply(GameIntent::LayRoadLine {
            points,
            preset: RoadPreset::TwoWay,
        });
    }

    let mut block = 0;
    for y in (4..46).step_by(6) {
        for x in (4..76).step_by(6) {
            block += 1;
            let (building_type, area) = if (block * 5) % 7 < 4 {
                ("smallHouse", "residential")
            } else {
                ("supermarket", "commercial")
            };
            apply(GameIntent::PaintAreaRectangle {
                area: area.to_string(),
                start: Point { x, y },
                end: Point { x: x + 1, y: y + 1 },
            });
            apply(GameIntent::PlaceBuilding {
                building_type: building_type.to_string(),
                origin: Point { x, y },
                rotation: 0,
            });
        }
    }

    let mut snapshot = engine.snapshot();
    let tiles_of = |building_type: &str| -> Vec<Point> {
        snapshot
            .buildings
            .iter()
            .filter(|building| building.building_type == building_type)
            .flat_map(|building| building.occupied_tiles.iter().copied())
            .collect()
    };
    let homes = tiles_of("smallHouse");
    let jobs = tiles_of("supermarket");

    let mut sims = Vec::with_capacity(COMMUTERS);
    let mut ordinal = 0usize;
    while sims.len() < COMMUTERS {
        ordinal += 1;
        let id = entity_id("sim", ordinal);
        if shift_template_for_id(&id).is_none() || is_day_off(&id, 0) {
            continue;
        }
        let index = sims.len();
        // Coprime strides mix homes, jobs and minutes into many different trips.
        let home = homes[(index * 7919) % homes.len()];
        let workplace = jobs[(index * 104_729 + index / 3) % jobs.len()];
        let minute = (index * 37) % 60;
        sims.push(Sim {
            id,
            home,
            position: home,
            routine: CitizenRoutine::Worker {
                shift_template: "standard".to_string(),
                workplace: Some(workplace),
            },
            next_activity: Some(ScheduledActivity {
                kind: ScheduledActivityKind::DailyRoutine,
                due_time: HOUR_START + minute as f64 * SECONDS_PER_GAME_MINUTE,
            }),
        });
    }

    snapshot.day = 0;
    snapshot.time = HOUR_START - 1.0;
    snapshot.paused = true;
    snapshot.speed = 4;
    snapshot.active_trips.clear();
    snapshot.sims = sims;
    snapshot
}
