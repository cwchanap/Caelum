//! The West End map (CAELUM-65): it matches its text file, water refuses
//! every build, and a bus loop on the four main streets carries riders.

use caelum_core::engine::GameEngine;
use caelum_core::intent::{GameIntent, RoadPreset};
use caelum_core::model::{GameSnapshot, Point, RoundaboutSize, ServicePattern, TransitMode};
use caelum_core::preview::{RoadMutationPreviewRequest, WarningCode};
use caelum_core::rejection::BlockedTileReason;
use caelum_core::road::RoadMutation;
use caelum_core::{create_sandbox_snapshot, MapNameKind, SandboxCreationRequest};

const MAP_TEXT: &str = include_str!("../src/west_end_map.txt");
const WATER: Point = Point { x: 0, y: 32 };

fn request(map_size: &str, economy_preset: &str) -> SandboxCreationRequest {
    SandboxCreationRequest::Sandbox {
        template_id: "westEnd".to_string(),
        map_size: map_size.to_string(),
        economy_preset: economy_preset.to_string(),
        starting_capital: Some(120_000.0),
        demand_multiplier: Some(1.0),
        driving_side: "right".to_string(),
    }
}

fn west_end(economy_preset: &str) -> GameEngine {
    GameEngine::from_sandbox_request(request("medium", economy_preset)).unwrap()
}

fn at(x: i32, y: i32) -> Point {
    Point { x, y }
}

/// Redraws a map in the text file's symbols; beach is plain land.
fn drawn(snapshot: &GameSnapshot) -> Vec<String> {
    snapshot
        .map
        .tiles
        .chunks(usize::from(snapshot.map.width))
        .map(|row| {
            row.iter()
                .map(|tile| match (tile.kind.as_str(), tile.area.as_deref()) {
                    ("road", _) => '#',
                    ("water", _) => '~',
                    (_, Some("residential")) => 'r',
                    (_, Some("commercial")) => 'c',
                    (_, Some("office")) => 'o',
                    (_, Some("civic")) => 'v',
                    (_, Some("park")) => 'p',
                    _ => '.',
                })
                .collect()
        })
        .collect()
}

#[test]
fn the_map_matches_its_text_file() {
    let snapshot = create_sandbox_snapshot(request("medium", "standard")).unwrap();
    let expected: Vec<String> = MAP_TEXT
        .lines()
        .filter_map(|line| line.strip_prefix("row "))
        .map(|row| row.split_whitespace().last().unwrap().replace(',', "."))
        .collect();
    assert_eq!(drawn(&snapshot), expected);

    let roads = snapshot.map.tiles.iter().filter(|tile| tile.kind == "road");
    assert_eq!(roads.count(), 644);
    assert_eq!(snapshot.map.road_structures.len(), 70);
    let buildings: Vec<_> = snapshot
        .buildings
        .iter()
        .map(|building| (building.building_type.as_str(), building.origin))
        .collect();
    assert_eq!(
        buildings,
        [
            ("smallHouse", at(10, 10)),
            ("smallHouse", at(16, 10)),
            ("smallHouse", at(26, 15)),
            ("smallHouse", at(26, 19)),
            ("smallHouse", at(31, 28)),
            ("smallHouse", at(10, 28)),
            ("officeTower", at(47, 10)),
            ("supermarket", at(10, 24)),
            ("supermarket", at(31, 2)),
        ]
    );
    assert!(snapshot.transit.stops.is_empty());
    assert!(snapshot.transit.routes.is_empty());
}

#[test]
fn every_street_name_lies_on_its_street() {
    let update = west_end("standard").presentation();
    let scene = update.scene.unwrap();
    assert_eq!(scene.map_names.len(), 21);
    for name in &scene.map_names {
        for y in name.from.y..=name.to.y {
            for x in name.from.x..=name.to.x {
                let tile = scene.map.tile(at(x, y)).unwrap();
                match name.kind {
                    MapNameKind::Street => assert_eq!(tile.kind, "road", "{}", name.name),
                    MapNameKind::Park => {
                        assert_eq!(tile.area.as_deref(), Some("park"), "{}", name.name)
                    }
                    MapNameKind::Water => {}
                }
            }
        }
    }
    let davie = scene
        .map_names
        .iter()
        .find(|name| name.name == "Davie Street")
        .unwrap();
    assert_eq!((davie.from, davie.to), (at(2, 27), at(54, 27)));
}

#[test]
fn two_new_cities_are_identical_and_a_saved_one_loads() {
    let first = west_end("standard").snapshot();
    assert_eq!(first, west_end("standard").snapshot());

    let saved = serde_json::to_string(&first).unwrap();
    assert!(!saved.contains("Davie"), "names must not be saved");
    let mut engine = GameEngine::from_snapshot(serde_json::from_str(&saved).unwrap()).unwrap();
    assert_eq!(engine.snapshot(), first);
    assert_eq!(engine.presentation().scene.unwrap().map_names.len(), 21);
    engine.reset().unwrap();
    assert_eq!(engine.snapshot(), first);
}

#[test]
fn only_the_medium_size_is_offered() {
    for size in ["small", "large"] {
        let error = create_sandbox_snapshot(request(size, "standard")).unwrap_err();
        assert_eq!(error.context.field.as_deref(), Some("mapSize"));
        assert_eq!(error.context.template_id.as_deref(), Some("westEnd"));
    }
}

#[test]
fn every_build_on_water_is_refused_and_says_so() {
    let mut engine = west_end("creative");
    let before = engine.snapshot();
    let water_line = vec![WATER, at(1, 32), at(2, 32)];
    let mut intents = vec![
        GameIntent::LayRoad { point: WATER },
        GameIntent::PlaceRoundabout {
            origin: WATER,
            size: RoundaboutSize::Compact2x2,
        },
        GameIntent::AddBusStop { point: WATER },
        GameIntent::AddMetroStation { point: WATER },
        GameIntent::PlaceBuilding {
            building_type: "smallHouse".to_string(),
            origin: WATER,
            rotation: 0,
        },
        GameIntent::PaintAreaRectangle {
            area: "residential".to_string(),
            start: WATER,
            end: at(2, 32),
        },
    ];
    for preset in [
        RoadPreset::TwoWay,
        RoadPreset::OneWay,
        RoadPreset::DualBidirectional,
    ] {
        intents.push(GameIntent::LayRoadLine {
            points: water_line.clone(),
            preset,
        });
    }
    for intent in intents {
        let result = engine.dispatch(intent.clone());
        let rejection = result.rejection.unwrap_or_else(|| panic!("{intent:?}"));
        assert_eq!(
            rejection.context.blocked_reason,
            Some(BlockedTileReason::Water),
            "{intent:?} gave {rejection:?}"
        );
    }
    assert_eq!(engine.snapshot(), before);

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        generation: 1,
        mutation: RoadMutation::LayRoadLine {
            points: water_line,
            preset: RoadPreset::TwoWay,
        },
    });
    assert_eq!(
        preview.rejection.unwrap().context.blocked_reason,
        Some(BlockedTileReason::Water)
    );
}

#[test]
fn water_is_not_blamed_for_a_refusal_at_a_land_tile() {
    let street = |points: Vec<Point>, preset| GameIntent::LayRoadLine { points, preset };
    // Money: the beach tile could be built, but there is nothing left to pay.
    let mut poor = west_end("standard").snapshot();
    poor.budget = 50;
    let mut engine = GameEngine::from_snapshot(poor).unwrap();
    let into_the_bay = vec![at(2, 30), at(1, 30), at(0, 30)];
    let street_context = engine
        .dispatch(street(into_the_bay.clone(), RoadPreset::TwoWay))
        .rejection
        .unwrap()
        .context;
    assert_eq!(street_context.point, Some(at(2, 30)));
    assert_eq!(street_context.blocked_reason, None);
    let track_rejection = engine
        .dispatch(GameIntent::LayTrackLine {
            points: into_the_bay,
        })
        .rejection
        .unwrap();
    assert_eq!(
        track_rejection.code,
        caelum_core::RejectionCode::InsufficientBudget
    );
    assert_eq!(track_rejection.context.blocked_reason, None);

    // A one-way street against an existing one, reaching on into the water.
    let mut engine = west_end("creative");
    assert!(
        engine
            .dispatch(street(vec![at(3, 32), at(4, 32)], RoadPreset::OneWay))
            .applied
    );
    let against = (1..=4).rev().map(|x| at(x, 32)).collect();
    let refused = engine
        .dispatch(street(against, RoadPreset::OneWay))
        .rejection
        .unwrap();
    assert_eq!(
        refused.context.blocked_reason,
        Some(BlockedTileReason::DifferentRoad),
        "{refused:?}"
    );

    // Once the street reaches the shore, the water is what stops the rest.
    let to_the_shore = street(
        vec![at(3, 30), at(2, 30), at(1, 30), at(0, 30)],
        RoadPreset::TwoWay,
    );
    assert!(engine.dispatch(to_the_shore.clone()).applied);
    let refused = engine.dispatch(to_the_shore).rejection.unwrap();
    assert_eq!(refused.context.point, Some(at(1, 30)));
    assert_eq!(
        refused.context.blocked_reason,
        Some(BlockedTileReason::Water)
    );
}

#[test]
fn a_stroke_into_the_bay_stops_at_the_waterline_and_says_why() {
    // From Beach Avenue across the sand and on into the water.
    let points: Vec<Point> = (0..=3).rev().map(|x| at(x, 30)).collect();
    let skipped = |mutation| {
        let preview = west_end("creative").preview_road_mutation(RoadMutationPreviewRequest {
            generation: 1,
            mutation,
        });
        assert_eq!(preview.rejection, None);
        preview
            .warnings
            .into_iter()
            .map(|warning| {
                assert_eq!(warning.code, WarningCode::TilesBlocked);
                (warning.context.footprint, warning.context.blocked_reason)
            })
            .collect::<Vec<_>>()
    };
    let water = (vec![at(1, 30), at(0, 30)], Some(BlockedTileReason::Water));
    assert_eq!(
        skipped(RoadMutation::LayRoadLine {
            points: points.clone(),
            preset: RoadPreset::TwoWay,
        }),
        std::slice::from_ref(&water)
    );
    // Track runs beneath both Beach Avenue and the water without warnings.
    assert_eq!(
        skipped(RoadMutation::LayTrackLine {
            points: points.clone(),
        }),
        []
    );

    let mut engine = west_end("creative");
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points,
        preset: RoadPreset::TwoWay,
    });
    assert!(result.applied);
    let map = engine.snapshot().map;
    assert_eq!(map.tile(at(2, 30)).unwrap().kind, "road");
    assert_eq!(map.tile(at(1, 30)).unwrap().kind, "water");
}

#[test]
fn a_save_with_zoned_water_is_refused() {
    let mut snapshot = west_end("standard").snapshot();
    snapshot.map.tile_mut(WATER).unwrap().area = Some("park".to_string());
    assert!(GameEngine::from_snapshot(snapshot).is_err());
}

#[test]
fn a_bus_loop_on_the_four_main_streets_carries_riders() {
    let mut engine = west_end("standard");
    let send = |engine: &mut GameEngine, intent: GameIntent| {
        let result = engine.dispatch(intent.clone());
        assert!(result.applied, "{intent:?}: {:?}", result.rejection);
    };
    // Davie, Burrard, Robson, Denman.
    for (x, y) in [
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
    ] {
        send(&mut engine, GameIntent::AddBusStop { point: at(x, y) });
    }
    let waypoint_ids = engine
        .snapshot()
        .transit
        .stops
        .iter()
        .map(|stop| stop.id.clone())
        .collect();
    send(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Loop,
            waypoint_ids,
        },
    );
    let line_id = engine.snapshot().transit.routes[0].id.clone();
    for _ in 0..3 {
        send(
            &mut engine,
            GameIntent::AssignVehicle {
                mode: "bus".to_string(),
                line_id: line_id.clone(),
            },
        );
    }
    send(&mut engine, GameIntent::SetPaused { paused: false });
    for _ in 0..2 * 1200 {
        engine.tick(1.0);
    }
    let fares = engine.snapshot().last_closed_day.unwrap().fares;
    assert!(fares > 0, "nobody rode the loop");
}
