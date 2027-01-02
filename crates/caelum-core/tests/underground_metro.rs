//! CAELUM-91 (CP1): Track runs below the surface as its own layer, stations
//! require empty land with track below, and zero-purchase unaffordable track
//! strokes report `InsufficientBudget`.

use caelum_core::engine::GameEngine;
use caelum_core::intent::{GameIntent, RoadPreset};
use caelum_core::model::{GameSnapshot, Point, RoundaboutSize, ServicePattern, TransitMode};
use caelum_core::preview::RoadMutationPreviewRequest;
use caelum_core::rejection::{BlockedTileReason, RejectionCode};
use caelum_core::road::RoadMutation;
use caelum_core::SandboxCreationRequest;

fn point(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn blank_engine(economy_preset: &str, starting_capital: f64) -> GameEngine {
    GameEngine::from_sandbox_request(SandboxCreationRequest::Sandbox {
        template_id: "blankGrid".to_string(),
        map_size: "small".to_string(),
        economy_preset: economy_preset.to_string(),
        starting_capital: Some(starting_capital),
        demand_multiplier: Some(1.0),
        driving_side: "right".to_string(),
    })
    .expect("blank grid sandbox builds")
}

fn engine_with_water_at(
    economy_preset: &str,
    starting_capital: f64,
    water_points: &[Point],
) -> GameEngine {
    let mut snapshot = blank_engine(economy_preset, starting_capital).snapshot();
    for water in water_points {
        let tile = snapshot
            .map
            .tile_mut(*water)
            .expect("water point must be inside map");
        tile.kind = "water".to_string();
    }
    restore_roundtrip(&snapshot)
}

fn apply(engine: &mut GameEngine, intent: GameIntent) {
    let result = engine.dispatch(intent.clone());
    assert!(result.applied, "{intent:?} should apply: {result:?}");
}

fn restore_roundtrip(snapshot: &GameSnapshot) -> GameEngine {
    let wire = serde_json::to_string(snapshot).expect("snapshot serializes");
    let decoded: GameSnapshot = serde_json::from_str(&wire).expect("snapshot deserializes");
    let mut restored = GameEngine::new();
    restored
        .restore_snapshot(decoded)
        .expect("snapshot should reload");
    restored
}

#[test]
fn track_stroke_lays_and_charges_under_building_junction_roundabout_stop_and_water() {
    // Row y=6 contains: house at (4,6), junction at (8,6), roundabout at
    // (12,6)-(13,7), bus stop at (16,6) beside road at (16,5), water at (20,6).
    let mut engine = engine_with_water_at("standard", 200_000.0, &[point(20, 6)]);
    apply(
        &mut engine,
        GameIntent::PaintAreaRectangle {
            area: "residential".to_string(),
            start: point(4, 6),
            end: point(5, 6),
        },
    );
    apply(
        &mut engine,
        GameIntent::PlaceBuilding {
            building_type: "smallHouse".to_string(),
            origin: point(4, 6),
            rotation: 0,
        },
    );
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (6..=10).map(|x| point(x, 6)).collect(),
            preset: RoadPreset::TwoWay,
        },
    );
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (4..=8).map(|y| point(8, y)).collect(),
            preset: RoadPreset::TwoWay,
        },
    );
    assert!(
        engine
            .snapshot()
            .map
            .tile(point(8, 6))
            .unwrap()
            .road_structure_id
            .is_some(),
        "fixture: (8,6) must be a junction"
    );
    apply(
        &mut engine,
        GameIntent::PlaceRoundabout {
            origin: point(12, 6),
            size: RoundaboutSize::Compact2x2,
        },
    );
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (15..=17).map(|x| point(x, 5)).collect(),
            preset: RoadPreset::TwoWay,
        },
    );
    apply(
        &mut engine,
        GameIntent::AddBusStop {
            point: point(16, 6),
        },
    );

    let before_budget = engine.snapshot().budget;
    let stroke: Vec<Point> = (2..=22).map(|x| point(x, 6)).collect();
    apply(
        &mut engine,
        GameIntent::LayTrackLine {
            points: stroke.clone(),
        },
    );

    assert_eq!(
        before_budget - engine.snapshot().budget,
        500 * stroke.len() as i32
    );
    for tile_point in &stroke {
        assert!(
            engine.snapshot().map.tile(*tile_point).unwrap().has_track,
            "expected track at {tile_point:?}"
        );
    }

    let reloaded = restore_roundtrip(&engine.snapshot());
    for tile_point in &stroke {
        assert!(
            reloaded.snapshot().map.tile(*tile_point).unwrap().has_track,
            "expected track at {tile_point:?} after reload"
        );
    }
}

#[test]
fn every_surface_build_and_city_growth_succeed_on_track() {
    let mut engine = blank_engine("creative", 0.0);
    for y in 1..15 {
        apply(
            &mut engine,
            GameIntent::LayTrackLine {
                points: (1..26).map(|x| point(x, y)).collect(),
            },
        );
    }

    // Street, avenue, avenue with bus lanes, roundabout.
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (2..=12).map(|x| point(x, 5)).collect(),
            preset: RoadPreset::TwoWay,
        },
    );
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (2..=8).map(|x| point(x, 10)).collect(),
            preset: RoadPreset::DualBidirectional,
        },
    );
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (10..=16).map(|x| point(x, 10)).collect(),
            preset: RoadPreset::DualBus,
        },
    );
    apply(
        &mut engine,
        GameIntent::PlaceRoundabout {
            origin: point(18, 10),
            size: RoundaboutSize::Compact2x2,
        },
    );

    // Zone, building, bus stop, terminal.
    apply(
        &mut engine,
        GameIntent::PaintAreaRectangle {
            area: "residential".to_string(),
            start: point(2, 2),
            end: point(5, 3),
        },
    );
    apply(
        &mut engine,
        GameIntent::PaintAreaRectangle {
            area: "office".to_string(),
            start: point(10, 2),
            end: point(14, 3),
        },
    );
    apply(
        &mut engine,
        GameIntent::PlaceBuilding {
            building_type: "smallHouse".to_string(),
            origin: point(2, 2),
            rotation: 0,
        },
    );
    apply(&mut engine, GameIntent::AddBusStop { point: point(2, 4) });
    apply(
        &mut engine,
        GameIntent::AddBusStop {
            point: point(12, 4),
        },
    );
    apply(
        &mut engine,
        GameIntent::PlaceBuilding {
            building_type: "busTerminal".to_string(),
            origin: point(6, 6),
            rotation: 0,
        },
    );

    // Run a bus line so growth develops zoned tiles that have track below.
    apply(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Loop,
            waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
        },
    );
    apply(
        &mut engine,
        GameIntent::AssignVehicle {
            mode: "bus".to_string(),
            line_id: "route-001".to_string(),
        },
    );
    apply(&mut engine, GameIntent::SetPaused { paused: false });
    let buildings_before = engine.snapshot().buildings.len();
    let grew = engine.tick(300.0);
    assert!(
        grew.update.scene.is_some(),
        "city growth should develop zoned tiles with track below"
    );
    assert!(engine.snapshot().buildings.len() > buildings_before);
}

#[test]
fn station_checks_surface_before_track() {
    let mut engine = engine_with_water_at("creative", 0.0, &[point(20, 6)]);
    // Street at (4,4)..=(6,4); only (5,4) gets track.
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (4..=6).map(|x| point(x, 4)).collect(),
            preset: RoadPreset::TwoWay,
        },
    );
    apply(
        &mut engine,
        GameIntent::LayTrackLine {
            points: vec![point(5, 4), point(6, 4)],
        },
    );
    // House at (10,6) without track.
    apply(
        &mut engine,
        GameIntent::PaintAreaRectangle {
            area: "residential".to_string(),
            start: point(10, 6),
            end: point(11, 6),
        },
    );
    apply(
        &mut engine,
        GameIntent::PlaceBuilding {
            building_type: "smallHouse".to_string(),
            origin: point(10, 6),
            rotation: 0,
        },
    );

    // Street WITH track and street WITHOUT track are refused with StationNeedsEmptyLand.
    for street in [point(5, 4), point(4, 4)] {
        let res = engine.dispatch(GameIntent::AddMetroStation { point: street });
        assert!(!res.applied);
        assert_eq!(
            res.rejection.as_ref().map(|r| &r.code),
            Some(&RejectionCode::StationNeedsEmptyLand),
            "street {street:?} must be refused with StationNeedsEmptyLand"
        );
        let bld = engine.dispatch(GameIntent::PlaceBuilding {
            building_type: "metroStation".to_string(),
            origin: street,
            rotation: 0,
        });
        assert!(!bld.applied);
        assert_eq!(
            bld.rejection.as_ref().map(|r| &r.code),
            Some(&RejectionCode::StationNeedsEmptyLand)
        );
    }

    // House without track names Building.
    let house_res = engine.dispatch(GameIntent::AddMetroStation {
        point: point(10, 6),
    });
    assert!(!house_res.applied);
    assert_eq!(
        house_res.rejection.as_ref().map(|r| &r.code),
        Some(&RejectionCode::BlockedTile)
    );
    assert_eq!(
        house_res
            .rejection
            .as_ref()
            .and_then(|r| r.context.blocked_reason),
        Some(BlockedTileReason::Building)
    );

    // Water without track names Water.
    let water_res = engine.dispatch(GameIntent::AddMetroStation {
        point: point(20, 6),
    });
    assert!(!water_res.applied);
    assert_eq!(
        water_res.rejection.as_ref().map(|r| &r.code),
        Some(&RejectionCode::BlockedTile)
    );
    assert_eq!(
        water_res
            .rejection
            .as_ref()
            .and_then(|r| r.context.blocked_reason),
        Some(BlockedTileReason::Water)
    );
}

#[test]
fn station_refused_on_bus_stop_above_track_and_reload_rejects_bad_stations() {
    let mut engine = blank_engine("creative", 0.0);
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (4..=6).map(|x| point(x, 4)).collect(),
            preset: RoadPreset::TwoWay,
        },
    );
    apply(
        &mut engine,
        GameIntent::LayTrackLine {
            points: vec![point(4, 5), point(5, 5), point(5, 4)],
        },
    );
    apply(&mut engine, GameIntent::AddBusStop { point: point(5, 5) });

    let on_stop = engine.dispatch(GameIntent::AddMetroStation { point: point(5, 5) });
    assert!(!on_stop.applied);
    assert_eq!(
        on_stop.rejection.as_ref().map(|r| &r.code),
        Some(&RejectionCode::BlockedTile)
    );
    assert_eq!(
        on_stop
            .rejection
            .as_ref()
            .and_then(|r| r.context.blocked_reason),
        Some(BlockedTileReason::BusStop)
    );

    // Hand-craft a valid station at (4, 5) then move it onto the street (5, 4)
    // and onto the bus stop (5, 5) to confirm reload refuses both.
    apply(
        &mut engine,
        GameIntent::AddMetroStation { point: point(4, 5) },
    );
    for target in [point(5, 4), point(5, 5)] {
        let mut bad = engine.snapshot().clone();
        bad.transit.stations[0].position = target;
        if let Some(building) = bad
            .buildings
            .iter_mut()
            .find(|b| b.building_type == "metroStation")
        {
            building.origin = target;
            building.occupied_tiles = vec![target];
        }
        let mut fresh = GameEngine::new();
        assert!(
            fresh.restore_snapshot(bad).is_err(),
            "reload must refuse a station at {target:?}"
        );
    }
}

#[test]
fn add_metro_station_on_building_backed_station_returns_node_already_exists() {
    let mut engine = blank_engine("creative", 0.0);
    apply(
        &mut engine,
        GameIntent::LayTrackLine {
            points: vec![point(4, 4), point(5, 4)],
        },
    );
    apply(
        &mut engine,
        GameIntent::PlaceBuilding {
            building_type: "metroStation".to_string(),
            origin: point(4, 4),
            rotation: 0,
        },
    );

    let duplicate = engine.dispatch(GameIntent::AddMetroStation { point: point(4, 4) });
    assert!(!duplicate.applied);
    assert_eq!(
        duplicate.rejection.as_ref().map(|r| &r.code),
        Some(&RejectionCode::NodeAlreadyExists)
    );
}

#[test]
fn unaffordable_track_stroke_from_existing_track_rejects_for_budget_in_preview_and_commit() {
    let mut engine = engine_with_water_at("standard", 20_000.0, &[point(3, 2)]);
    apply(
        &mut engine,
        GameIntent::PaintAreaRectangle {
            area: "residential".to_string(),
            start: point(4, 2),
            end: point(5, 2),
        },
    );
    apply(
        &mut engine,
        GameIntent::PlaceBuilding {
            building_type: "smallHouse".to_string(),
            origin: point(4, 2),
            rotation: 0,
        },
    );
    apply(
        &mut engine,
        GameIntent::LayTrackLine {
            points: vec![point(2, 2)],
        },
    );
    apply(&mut engine, GameIntent::SetBudget { budget: 499 });

    for target in [point(3, 2), point(4, 2)] {
        let stroke = vec![point(2, 2), target];
        let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
            generation: 1,
            mutation: RoadMutation::LayTrackLine {
                points: stroke.clone(),
            },
        });
        let preview_rejection = preview.rejection.expect("preview should be rejected");
        assert_eq!(preview_rejection.code, RejectionCode::InsufficientBudget);
        assert_eq!(preview_rejection.context.required_budget, Some(500));
        assert_eq!(preview_rejection.context.available_budget, Some(499));
        assert_eq!(preview_rejection.context.blocked_reason, None);

        let commit = engine.dispatch(GameIntent::LayTrackLine { points: stroke });
        assert!(!commit.applied);
        let commit_rejection = commit.rejection.expect("commit should be rejected");
        assert_eq!(commit_rejection.code, RejectionCode::InsufficientBudget);
        assert_eq!(commit_rejection.context.required_budget, Some(500));
        assert_eq!(commit_rejection.context.available_budget, Some(499));
        assert_eq!(commit_rejection.context.blocked_reason, None);
    }

    // All-existing stroke remains a free no-op.
    let existing = engine.dispatch(GameIntent::LayTrackLine {
        points: vec![point(2, 2), point(2, 2)],
    });
    assert_eq!(existing.rejection, None);
    assert_eq!(engine.snapshot().budget, 499);

    // Partial purchase pays as far as budget reaches and skips the rest.
    apply(&mut engine, GameIntent::SetBudget { budget: 500 });
    let partial = engine.dispatch(GameIntent::LayTrackLine {
        points: vec![point(2, 2), point(3, 2), point(4, 2)],
    });
    assert!(partial.applied);
    assert_eq!(engine.snapshot().budget, 0);
    assert!(engine.snapshot().map.tile(point(3, 2)).unwrap().has_track);
    assert!(!engine.snapshot().map.tile(point(4, 2)).unwrap().has_track);
}

#[test]
fn metro_line_under_buildings_carries_riders_and_survives_reload() {
    let mut engine = blank_engine("standard", 500_000.0);
    let track: Vec<Point> = (4..=16).map(|x| point(x, 6)).collect();
    apply(&mut engine, GameIntent::LayTrackLine { points: track });
    apply(
        &mut engine,
        GameIntent::AddMetroStation { point: point(4, 6) },
    );
    apply(
        &mut engine,
        GameIntent::AddMetroStation {
            point: point(16, 6),
        },
    );

    // Homes and offices directly over the tunnel between the stations.
    apply(
        &mut engine,
        GameIntent::PaintAreaRectangle {
            area: "residential".to_string(),
            start: point(5, 5),
            end: point(8, 7),
        },
    );
    apply(
        &mut engine,
        GameIntent::PlaceBuilding {
            building_type: "smallHouse".to_string(),
            origin: point(5, 6),
            rotation: 0,
        },
    );
    apply(
        &mut engine,
        GameIntent::PaintAreaRectangle {
            area: "office".to_string(),
            start: point(12, 5),
            end: point(15, 7),
        },
    );
    apply(
        &mut engine,
        GameIntent::PlaceBuilding {
            building_type: "officeTower".to_string(),
            origin: point(13, 6),
            rotation: 0,
        },
    );
    apply(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Metro,
            pattern: ServicePattern::Loop,
            waypoint_ids: vec!["station-001".to_string(), "station-002".to_string()],
        },
    );
    apply(
        &mut engine,
        GameIntent::AssignVehicle {
            mode: "metro".to_string(),
            line_id: "metro-001".to_string(),
        },
    );
    apply(&mut engine, GameIntent::SetPaused { paused: false });

    let mut saw_riders = false;
    for _ in 0..240 {
        engine.tick(10.0);
        if engine
            .snapshot()
            .transit
            .vehicles
            .iter()
            .any(|vehicle| !vehicle.passenger_ids.is_empty())
            || engine.snapshot().day_transit_trips > 0
        {
            saw_riders = true;
            break;
        }
    }
    assert!(
        saw_riders,
        "expected metro line under buildings to carry riders"
    );

    let mut reloaded = restore_roundtrip(&engine.snapshot());
    assert!(reloaded.snapshot().transit.metro_lines[0].active);
    reloaded.tick(10.0);
    assert!(reloaded.snapshot().transit.metro_lines[0].active);
}

#[test]
fn demolish_leaves_track_across_surface_and_rejects_track_only_tile() {
    let mut engine = blank_engine("standard", 200_000.0);
    // Track along y=6 from (2,6) to (10,6).
    apply(
        &mut engine,
        GameIntent::LayTrackLine {
            points: (2..=10).map(|x| point(x, 6)).collect(),
        },
    );
    // Street along y=6 across (3,6)-(5,6) and a connected road beside bus stop (6,6).
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (3..=5).map(|x| point(x, 6)).collect(),
            preset: RoadPreset::TwoWay,
        },
    );
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: vec![point(6, 5), point(7, 5)],
            preset: RoadPreset::TwoWay,
        },
    );
    apply(&mut engine, GameIntent::AddBusStop { point: point(6, 6) });
    // House at (8,6).
    apply(
        &mut engine,
        GameIntent::PaintAreaRectangle {
            area: "residential".to_string(),
            start: point(8, 6),
            end: point(9, 6),
        },
    );
    apply(
        &mut engine,
        GameIntent::PlaceBuilding {
            building_type: "smallHouse".to_string(),
            origin: point(8, 6),
            rotation: 0,
        },
    );

    // Demolish across street (4,6), bus stop (6,6), house (8,6).
    apply(
        &mut engine,
        GameIntent::RemoveAtTiles {
            points: vec![point(4, 6), point(6, 6), point(8, 6)],
        },
    );
    let after = engine.snapshot();
    assert_eq!(after.map.tile(point(4, 6)).unwrap().kind, "empty");
    assert!(after.map.tile(point(4, 6)).unwrap().has_track);
    assert!(
        after.transit.stops.is_empty(),
        "bus stop at (6,6) should be demolished"
    );
    assert!(after.map.tile(point(6, 6)).unwrap().has_track);
    assert!(
        after.buildings.is_empty(),
        "house at (8,6) should be demolished"
    );
    assert!(after.map.tile(point(8, 6)).unwrap().has_track);

    // Track-only tile (2,6): Demolish finds nothing to remove.
    let single = engine.dispatch(GameIntent::RemoveAtTile { point: point(2, 6) });
    assert!(!single.applied);
    assert_eq!(
        single.rejection.map(|r| r.code),
        Some(RejectionCode::BlockedTile)
    );
    assert!(engine.snapshot().map.tile(point(2, 6)).unwrap().has_track);

    let multi = engine.dispatch(GameIntent::RemoveAtTiles {
        points: vec![point(2, 6), point(10, 6)],
    });
    assert!(!multi.applied);
    assert_eq!(
        multi.rejection.map(|r| r.code),
        Some(RejectionCode::BlockedTile)
    );
    assert!(engine.snapshot().map.tile(point(2, 6)).unwrap().has_track);
    assert!(engine.snapshot().map.tile(point(10, 6)).unwrap().has_track);
}

#[test]
fn remove_track_clears_track_for_free_and_leaves_surface_untouched() {
    let mut engine = engine_with_water_at("standard", 200_000.0, &[point(10, 6)]);
    apply(
        &mut engine,
        GameIntent::LayTrackLine {
            points: (2..=10).map(|x| point(x, 6)).collect(),
        },
    );
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (3..=5).map(|x| point(x, 6)).collect(),
            preset: RoadPreset::TwoWay,
        },
    );
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: vec![point(6, 5), point(7, 5)],
            preset: RoadPreset::TwoWay,
        },
    );
    apply(&mut engine, GameIntent::AddBusStop { point: point(6, 6) });
    apply(
        &mut engine,
        GameIntent::PaintAreaRectangle {
            area: "residential".to_string(),
            start: point(8, 6),
            end: point(9, 6),
        },
    );
    apply(
        &mut engine,
        GameIntent::PlaceBuilding {
            building_type: "smallHouse".to_string(),
            origin: point(8, 6),
            rotation: 0,
        },
    );

    let budget_before = engine.snapshot().budget;
    let street_before = engine.snapshot().map.tile(point(4, 6)).cloned().unwrap();

    // Remove track across street, stop, house, and water.
    apply(
        &mut engine,
        GameIntent::RemoveTrack {
            points: vec![point(4, 6), point(6, 6), point(8, 6), point(10, 6)],
        },
    );
    let after = engine.snapshot();
    assert_eq!(after.budget, budget_before, "RemoveTrack is free");
    for x in [4, 6, 8, 10] {
        assert!(
            !after.map.tile(point(x, 6)).unwrap().has_track,
            "track at ({x},6) should be removed"
        );
    }
    assert_eq!(after.map.tile(point(4, 6)).unwrap().kind, "road");
    assert_eq!(
        after.map.tile(point(4, 6)).unwrap().road_connections,
        street_before.road_connections
    );
    assert_eq!(after.transit.stops.len(), 1);
    assert_eq!(after.buildings.len(), 1);
    assert_eq!(after.map.tile(point(10, 6)).unwrap().kind, "water");

    // Single-tile [point] RemoveTrack works.
    apply(
        &mut engine,
        GameIntent::RemoveTrack {
            points: vec![point(2, 6)],
        },
    );
    assert!(!engine.snapshot().map.tile(point(2, 6)).unwrap().has_track);
    assert!(engine.snapshot().map.tile(point(3, 6)).unwrap().has_track);
}

#[test]
fn remove_track_skips_present_station_and_allows_missing_station_tombstone() {
    let mut engine = blank_engine("standard", 200_000.0);
    apply(
        &mut engine,
        GameIntent::LayTrackLine {
            points: (4..=10).map(|x| point(x, 6)).collect(),
        },
    );
    apply(
        &mut engine,
        GameIntent::AddMetroStation { point: point(4, 6) },
    );
    apply(
        &mut engine,
        GameIntent::AddMetroStation {
            point: point(10, 6),
        },
    );
    apply(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Metro,
            pattern: ServicePattern::Loop,
            waypoint_ids: vec!["station-001".to_string(), "station-002".to_string()],
        },
    );

    // Drag across station (4,6) and adjacent track (5,6): removes (5,6), skips (4,6).
    let mixed_preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::RemoveTrack {
            points: vec![point(4, 6), point(5, 6)],
        },
        generation: 1,
    });
    assert!(mixed_preview.rejection.is_none());
    assert_eq!(mixed_preview.changed_tiles, vec![point(5, 6)]);
    assert_eq!(mixed_preview.skipped_tiles, vec![point(4, 6)]);
    assert!(
        mixed_preview
            .warnings
            .iter()
            .all(|w| w.code != caelum_core::preview::WarningCode::TilesBlocked),
        "station-skipped tile should not emit a generic TilesBlocked warning: {:?}",
        mixed_preview.warnings
    );

    apply(
        &mut engine,
        GameIntent::RemoveTrack {
            points: vec![point(4, 6), point(5, 6)],
        },
    );
    assert!(engine.snapshot().map.tile(point(4, 6)).unwrap().has_track);
    assert!(!engine.snapshot().map.tile(point(5, 6)).unwrap().has_track);

    // Station tile alone is refused with BlockedTileReason::Station (also in preview).
    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::RemoveTrack {
            points: vec![point(4, 6)],
        },
        generation: 2,
    });
    let preview_rejection = preview.rejection.expect("station preview rejects");
    assert_eq!(preview_rejection.code, RejectionCode::BlockedTile);
    assert_eq!(
        preview_rejection.context.blocked_reason,
        Some(BlockedTileReason::Station)
    );
    assert_eq!(preview_rejection.context.point, Some(point(4, 6)));

    let refused = engine.dispatch(GameIntent::RemoveTrack {
        points: vec![point(4, 6)],
    });
    assert!(!refused.applied);
    let rejection = refused.rejection.expect("station dispatch rejects");
    assert_eq!(rejection.code, RejectionCode::BlockedTile);
    assert_eq!(
        rejection.context.blocked_reason,
        Some(BlockedTileReason::Station)
    );
    assert!(engine.snapshot().map.tile(point(4, 6)).unwrap().has_track);

    // Demolish the referenced station -> Missing tombstone -> track beneath can be removed.
    apply(&mut engine, GameIntent::RemoveAtTile { point: point(4, 6) });
    assert_eq!(
        engine
            .snapshot()
            .transit
            .stations
            .iter()
            .find(|s| s.id == "station-001")
            .unwrap()
            .status,
        caelum_core::model::TransitNodeStatus::Missing
    );
    apply(
        &mut engine,
        GameIntent::RemoveTrack {
            points: vec![point(4, 6)],
        },
    );
    assert!(!engine.snapshot().map.tile(point(4, 6)).unwrap().has_track);
}

#[test]
fn remove_track_preview_names_broken_line_omits_road_tiles_and_skips_naming_cause() {
    let mut engine = engine_with_water_at("standard", 200_000.0, &[point(2, 2)]);
    // Build a house at (4,2) with no track.
    apply(
        &mut engine,
        GameIntent::PaintAreaRectangle {
            area: "residential".to_string(),
            start: point(4, 2),
            end: point(5, 2),
        },
    );
    apply(
        &mut engine,
        GameIntent::PlaceBuilding {
            building_type: "smallHouse".to_string(),
            origin: point(4, 2),
            rotation: 0,
        },
    );
    // Metro line along y=6 crossing a connected street at (7,5)-(7,7).
    apply(
        &mut engine,
        GameIntent::LayTrackLine {
            points: (4..=10).map(|x| point(x, 6)).collect(),
        },
    );
    apply(
        &mut engine,
        GameIntent::LayRoadLine {
            points: (5..=7).map(|y| point(7, y)).collect(),
            preset: RoadPreset::TwoWay,
        },
    );
    apply(
        &mut engine,
        GameIntent::AddMetroStation { point: point(4, 6) },
    );
    apply(
        &mut engine,
        GameIntent::AddMetroStation {
            point: point(10, 6),
        },
    );
    apply(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Metro,
            pattern: ServicePattern::Loop,
            waypoint_ids: vec!["station-001".to_string(), "station-002".to_string()],
        },
    );

    // Cut under the connected street at (7,6): returns changed tile and broken metro line, NO authored_tiles.
    let cut_preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::RemoveTrack {
            points: vec![point(7, 6)],
        },
        generation: 1,
    });
    assert!(cut_preview.rejection.is_none());
    assert_eq!(cut_preview.changed_tiles, vec![point(7, 6)]);
    assert!(
        cut_preview.authored_tiles.is_empty(),
        "removeTrack preview must not include road tiles: {:?}",
        cut_preview.authored_tiles
    );
    assert_eq!(
        cut_preview.route_impacts,
        vec![caelum_core::preview::RouteImpact {
            route_id: "metro-001".to_string(),
            kind: caelum_core::preview::RouteImpactKind::Broken,
        }]
    );

    // Empty drag over water (2,2) and house (4,2) with no track does NOT name water/building cause.
    let empty_preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::RemoveTrack {
            points: vec![point(2, 2), point(4, 2)],
        },
        generation: 2,
    });
    let rejection = empty_preview.rejection.expect("empty drag rejects");
    assert_eq!(rejection.code, RejectionCode::BlockedTile);
    assert_eq!(rejection.context.blocked_reason, None);

    let empty_dispatch = engine.dispatch(GameIntent::RemoveTrack {
        points: vec![point(2, 2), point(4, 2)],
    });
    assert!(!empty_dispatch.applied);
    let dispatch_rejection = empty_dispatch.rejection.expect("empty drag rejects");
    assert_eq!(dispatch_rejection.code, RejectionCode::BlockedTile);
    assert_eq!(dispatch_rejection.context.blocked_reason, None);

    // Empty points vec is rejected cleanly.
    let none_dispatch = engine.dispatch(GameIntent::RemoveTrack { points: vec![] });
    assert!(!none_dispatch.applied);
    assert_eq!(
        none_dispatch.rejection.map(|r| r.code),
        Some(RejectionCode::BlockedTile)
    );
}

#[test]
fn remove_track_is_not_undoable_and_clears_prior_build_undo() {
    let mut engine = blank_engine("standard", 200_000.0);
    apply(
        &mut engine,
        GameIntent::LayTrackLine {
            points: (2..=5).map(|x| point(x, 6)).collect(),
        },
    );
    apply(
        &mut engine,
        GameIntent::RemoveTrack {
            points: vec![point(3, 6)],
        },
    );
    assert!(!engine.snapshot().map.tile(point(3, 6)).unwrap().has_track);

    let undo = engine.dispatch(GameIntent::UndoLastBuild);
    assert!(!undo.applied);
    assert_eq!(
        undo.rejection.map(|r| r.code),
        Some(RejectionCode::NothingToUndo)
    );
    assert!(!engine.snapshot().map.tile(point(3, 6)).unwrap().has_track);
    assert!(engine.snapshot().map.tile(point(2, 6)).unwrap().has_track);
}
