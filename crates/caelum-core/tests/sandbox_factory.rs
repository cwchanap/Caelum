use caelum_core::model::{
    DemandMultiplier, DrivingSide, EconomyPreset, Heading, MovementKind, Point, SandboxMapSize,
    SandboxTemplateId, StartingCapital,
};
use caelum_core::road_topology::{RoadState, RoadTopology};
use caelum_core::traffic::{private_car_candidate, RoadFlow};
use caelum_core::{create_sandbox_snapshot, SandboxCreationRequest};
use serde_json::{json, Value};

fn request(template_id: &str) -> SandboxCreationRequest {
    SandboxCreationRequest::Sandbox {
        template_id: template_id.to_string(),
        map_size: "small".to_string(),
        economy_preset: "creative".to_string(),
        starting_capital: Some(0.0),
        demand_multiplier: Some(1.5),
        driving_side: "right".to_string(),
    }
}

#[test]
fn identical_requests_produce_equal_complete_snapshots() {
    for template in ["blankGrid", "crossroads", "smallTown"] {
        let first = create_sandbox_snapshot(request(template)).unwrap();
        let second = create_sandbox_snapshot(request(template)).unwrap();
        assert_eq!(first, second);
    }
}

/// CAELUM-70 acceptance 1: Blank Grid, Crossroads and Small Town build on
/// both sides in every size. The right-side half goes through the same
/// `request` helper the pre-existing template tests use, so its snapshots
/// are the pre-existing right-side behavior by construction.
#[test]
fn blank_grid_crossroads_and_small_town_build_on_both_sides_in_every_size() {
    for template_id in ["blankGrid", "crossroads", "smallTown"] {
        for map_size in ["small", "medium", "large"] {
            let mut right = request(template_id);
            let SandboxCreationRequest::Sandbox {
                map_size: right_size,
                ..
            } = &mut right
            else {
                unreachable!("request is a sandbox");
            };
            *right_size = map_size.to_string();
            let right = create_sandbox_snapshot(right).unwrap();
            assert_eq!(right.map.driving_side, DrivingSide::Right);

            let mut left = request(template_id);
            let SandboxCreationRequest::Sandbox {
                map_size: left_size,
                driving_side,
                ..
            } = &mut left
            else {
                unreachable!("request is a sandbox");
            };
            *left_size = map_size.to_string();
            *driving_side = "left".to_string();
            let left = create_sandbox_snapshot(left).unwrap();
            assert_eq!(left.map.driving_side, DrivingSide::Left);
        }
    }
}

#[test]
fn blank_grid_contains_only_canonical_empty_tiles() {
    let snapshot = create_sandbox_snapshot(request("blankGrid")).unwrap();
    assert_eq!((snapshot.map.width, snapshot.map.height), (28, 18));
    assert_eq!(snapshot.map.tiles.len(), 28 * 18);
    assert!(snapshot.map.road_structures.is_empty());
    assert!(snapshot.map.tiles.iter().all(|tile| {
        tile.kind == "empty"
            && tile.area.is_none()
            && !tile.has_track
            && tile.one_way.is_none()
            && tile.road_connections.is_empty()
            && tile.road_structure_id.is_none()
    }));
    assert_eq!(snapshot.map.tiles[0].id, "tile-0-0");
    assert_eq!(snapshot.map.tiles[27].id, "tile-27-0");
    assert_eq!(snapshot.map.tiles[17 * 28].id, "tile-0-17");
    assert_eq!(snapshot.map.tiles[18 * 28 - 1].id, "tile-27-17");
    for (index, tile) in snapshot.map.tiles.iter().enumerate() {
        let x = index % 28;
        let y = index / 28;
        assert_eq!(tile.id, format!("tile-{x}-{y}"));
        assert_eq!((tile.x, tile.y), (x as i32, y as i32));
    }
    assert!(snapshot.buildings.is_empty());
    assert!(snapshot.sims.is_empty());
    assert!(snapshot.active_trips.is_empty());
    assert!(snapshot.transit.stops.is_empty());
    assert!(snapshot.transit.stations.is_empty());
    assert!(snapshot.transit.routes.is_empty());
    assert!(snapshot.transit.metro_lines.is_empty());
    assert!(snapshot.transit.vehicles.is_empty());
}

#[test]
fn larger_map_sizes_center_the_authored_templates() {
    let small_town = create_sandbox_snapshot(request("smallTown")).unwrap();
    for (size, expected_size, dimensions, offset) in [
        (
            "medium",
            SandboxMapSize::Medium,
            (56, 36),
            Point { x: 14, y: 9 },
        ),
        (
            "large",
            SandboxMapSize::Large,
            (84, 54),
            Point { x: 28, y: 18 },
        ),
    ] {
        let sized = |template: &str| {
            let mut sized_request = request(template);
            let SandboxCreationRequest::Sandbox { map_size, .. } = &mut sized_request else {
                unreachable!("request is a sandbox");
            };
            *map_size = size.to_string();
            create_sandbox_snapshot(sized_request).unwrap()
        };

        for template in ["blankGrid", "crossroads", "smallTown"] {
            let snapshot = sized(template);
            assert_eq!((snapshot.map.width, snapshot.map.height), dimensions);
            assert_eq!(
                snapshot.map.tiles.len(),
                usize::from(dimensions.0) * usize::from(dimensions.1)
            );
            assert_eq!(snapshot.rules.sandbox.map_size, expected_size);
        }

        // The Crossroads junction sits at the map center and its arterials
        // still cross the whole map.
        let crossroads = sized("crossroads");
        let junction = Point {
            x: 14 + offset.x,
            y: 8 + offset.y,
        };
        let mut footprint = crossroads.map.road_structures[0].footprint().to_vec();
        footprint.sort();
        assert_eq!(
            footprint,
            [
                junction,
                Point {
                    x: junction.x,
                    y: junction.y + 1
                },
                Point {
                    x: junction.x + 1,
                    y: junction.y
                },
                Point {
                    x: junction.x + 1,
                    y: junction.y + 1
                },
            ]
        );
        for edge in [
            Point {
                x: 0,
                y: junction.y,
            },
            Point {
                x: i32::from(dimensions.0) - 1,
                y: junction.y + 1,
            },
            Point {
                x: junction.x,
                y: 0,
            },
            Point {
                x: junction.x + 1,
                y: i32::from(dimensions.1) - 1,
            },
        ] {
            assert_eq!(crossroads.map.tile(edge).unwrap().kind, "road");
        }

        // Small Town is the Small layout shifted by a whole-tile offset.
        let town = sized("smallTown");
        assert_eq!(town.buildings.len(), small_town.buildings.len());
        for (sized_building, small_building) in town.buildings.iter().zip(&small_town.buildings) {
            assert_eq!(sized_building.building_type, small_building.building_type);
            assert_eq!(
                sized_building.origin,
                Point {
                    x: small_building.origin.x + offset.x,
                    y: small_building.origin.y + offset.y,
                }
            );
        }
    }
}

#[test]
fn valid_settings_change_rules_and_budget_without_changing_template_content() {
    let cases = [
        ("standard", 0, 1.0, EconomyPreset::Standard),
        ("creative", 120_000, 1.0, EconomyPreset::Creative),
        ("standard", i32::MAX, 2.75, EconomyPreset::Standard),
    ];

    for template in ["blankGrid", "crossroads", "smallTown"] {
        let canonical = create_sandbox_snapshot(SandboxCreationRequest::Sandbox {
            template_id: template.to_string(),
            map_size: "small".to_string(),
            economy_preset: "standard".to_string(),
            starting_capital: Some(120_000.0),
            demand_multiplier: Some(1.0),
            driving_side: "right".to_string(),
        })
        .unwrap();

        for (economy, starting_capital, demand_multiplier, expected_economy) in cases {
            let settings_request = SandboxCreationRequest::Sandbox {
                template_id: template.to_string(),
                map_size: "small".to_string(),
                economy_preset: economy.to_string(),
                starting_capital: Some(f64::from(starting_capital)),
                demand_multiplier: Some(demand_multiplier),
                driving_side: "right".to_string(),
            };
            let first = create_sandbox_snapshot(settings_request.clone()).unwrap();
            let second = create_sandbox_snapshot(settings_request).unwrap();

            assert_eq!(first, second);
            assert_eq!(first.map, canonical.map);
            assert_eq!(first.buildings, canonical.buildings);
            assert_eq!(first.sims, canonical.sims);
            assert_eq!(first.active_trips, canonical.active_trips);
            assert_eq!(first.transit, canonical.transit);
            assert_eq!(first.metrics, canonical.metrics);
            assert_eq!(first.budget, starting_capital);
            assert_eq!(first.rules.economy_preset, expected_economy);
            assert_eq!(
                first.rules.sandbox.template_id,
                match template {
                    "blankGrid" => SandboxTemplateId::BlankGrid,
                    "crossroads" => SandboxTemplateId::Crossroads,
                    "smallTown" => SandboxTemplateId::SmallTown,
                    _ => unreachable!(),
                }
            );
            assert_eq!(
                first.rules.sandbox.starting_capital,
                StartingCapital::new(starting_capital).unwrap()
            );
            assert_eq!(
                first.rules.sandbox.demand_multiplier,
                DemandMultiplier::new(demand_multiplier).unwrap()
            );
        }
    }
}

#[test]
fn crossroads_has_the_canonical_automatic_junction_and_required_movements() {
    let snapshot = create_sandbox_snapshot(request("crossroads")).unwrap();
    let topology = RoadTopology::compile(&snapshot.map).unwrap();
    let structure = snapshot
        .map
        .road_structures
        .iter()
        .find(|structure| structure.id().starts_with("junction-"))
        .expect("Crossroads automatic junction");
    let expected_id = "junction-14,8;14,9;15,8;15,9-14,8:north;14,8:west;14,9:south;14,9:west;15,8:north;15,8:east;15,9:east;15,9:south";
    assert_eq!(structure.id(), expected_id);

    let mut footprint = structure.footprint().to_vec();
    footprint.sort();
    assert_eq!(
        footprint,
        vec![
            Point { x: 14, y: 8 },
            Point { x: 14, y: 9 },
            Point { x: 15, y: 8 },
            Point { x: 15, y: 9 },
        ]
    );
    assert_eq!(
        structure.port_keys(),
        vec![
            (Point { x: 14, y: 8 }, Heading::North),
            (Point { x: 14, y: 8 }, Heading::West),
            (Point { x: 14, y: 9 }, Heading::South),
            (Point { x: 14, y: 9 }, Heading::West),
            (Point { x: 15, y: 8 }, Heading::North),
            (Point { x: 15, y: 8 }, Heading::East),
            (Point { x: 15, y: 9 }, Heading::East),
            (Point { x: 15, y: 9 }, Heading::South),
        ]
    );
    for point in &footprint {
        let tile = snapshot.map.tile(*point).unwrap();
        assert_eq!(tile.kind, "road");
        assert_eq!(tile.one_way, None);
        assert_eq!(tile.road_structure_id.as_deref(), Some(expected_id));
        assert_eq!(
            tile.road_connections,
            vec![Heading::North, Heading::East, Heading::South, Heading::West]
        );
    }

    let required = [
        (
            RoadState {
                position: Point { x: 14, y: 8 },
                incoming_heading: Heading::South,
            },
            [
                (Heading::South, MovementKind::Straight),
                (Heading::West, MovementKind::RightTurn),
                (Heading::East, MovementKind::LeftTurn),
            ],
        ),
        (
            RoadState {
                position: Point { x: 15, y: 8 },
                incoming_heading: Heading::West,
            },
            [
                (Heading::West, MovementKind::Straight),
                (Heading::North, MovementKind::RightTurn),
                (Heading::South, MovementKind::LeftTurn),
            ],
        ),
        (
            RoadState {
                position: Point { x: 15, y: 9 },
                incoming_heading: Heading::North,
            },
            [
                (Heading::North, MovementKind::Straight),
                (Heading::East, MovementKind::RightTurn),
                (Heading::West, MovementKind::LeftTurn),
            ],
        ),
        (
            RoadState {
                position: Point { x: 14, y: 9 },
                incoming_heading: Heading::East,
            },
            [
                (Heading::East, MovementKind::Straight),
                (Heading::South, MovementKind::RightTurn),
                (Heading::North, MovementKind::LeftTurn),
            ],
        ),
    ];

    for (entry, movements) in required {
        for (outgoing, expected_kind) in movements {
            let transition = topology
                .transition_for(entry, outgoing)
                .expect("required Crossroads movement");
            assert_eq!(transition.movement, expected_kind);
        }
    }
}

#[test]
fn small_town_has_authored_structure_and_connected_building_access() {
    let snapshot = create_sandbox_snapshot(request("smallTown")).unwrap();
    let topology = RoadTopology::compile(&snapshot.map).unwrap();

    assert_eq!((snapshot.map.width, snapshot.map.height), (28, 18));

    for x in 3..=24 {
        assert_eq!(snapshot.map.tile(Point { x, y: 8 }).unwrap().kind, "road");
    }
    for y in 2..=15 {
        assert_eq!(snapshot.map.tile(Point { x: 14, y }).unwrap().kind, "road");
    }

    assert_eq!(
        snapshot
            .map
            .tile(Point { x: 4, y: 6 })
            .unwrap()
            .area
            .as_deref(),
        Some("residential")
    );
    assert_eq!(
        snapshot
            .map
            .tile(Point { x: 18, y: 6 })
            .unwrap()
            .area
            .as_deref(),
        Some("commercial")
    );
    assert_eq!(
        snapshot
            .map
            .tile(Point { x: 15, y: 11 })
            .unwrap()
            .area
            .as_deref(),
        Some("industrial")
    );
    assert_eq!(
        snapshot
            .map
            .tile(Point { x: 21, y: 6 })
            .unwrap()
            .area
            .as_deref(),
        Some("office")
    );

    let authored = snapshot
        .buildings
        .iter()
        .map(|building| {
            (
                building.building_type.as_str(),
                building.origin,
                building.rotation,
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(
        authored,
        vec![
            ("smallHouse", Point { x: 4, y: 7 }, 0),
            ("smallHouse", Point { x: 8, y: 7 }, 0),
            ("smallHouse", Point { x: 6, y: 7 }, 0),
            ("officeTower", Point { x: 21, y: 6 }, 0),
            ("supermarket", Point { x: 18, y: 6 }, 0),
            ("factory", Point { x: 15, y: 11 }, 0),
        ]
    );

    assert!(snapshot.sims.is_empty());
    assert!(snapshot.active_trips.is_empty());
    assert!(snapshot.transit.stops.is_empty());
    assert!(snapshot.transit.stations.is_empty());
    assert!(snapshot.transit.routes.is_empty());
    assert!(snapshot.transit.metro_lines.is_empty());
    assert!(snapshot.transit.vehicles.is_empty());

    let flow = RoadFlow::new();
    for (home, work) in [
        (Point { x: 4, y: 7 }, Point { x: 18, y: 6 }),
        (Point { x: 8, y: 7 }, Point { x: 15, y: 11 }),
    ] {
        assert!(private_car_candidate(&snapshot, &topology, &flow, home, work).is_some());
    }
}

#[test]
fn crossroads_caps_provide_directed_return_for_each_arm_end_on_every_map_size() {
    for (size, dimensions) in [
        ("small", (28, 18)),
        ("medium", (56, 36)),
        ("large", (84, 54)),
    ] {
        let mut sized = request("crossroads");
        let SandboxCreationRequest::Sandbox { map_size, .. } = &mut sized else {
            unreachable!("request is a sandbox");
        };
        *map_size = size.to_string();
        let snapshot = create_sandbox_snapshot(sized).unwrap();
        let topology = RoadTopology::compile(&snapshot.map).unwrap();
        let (width, height) = dimensions;
        let junction = Point {
            x: 14 + (width - 28) / 2,
            y: 8 + (height - 18) / 2,
        };

        assert_eq!(snapshot.map.road_structures.len(), 1);
        assert!(snapshot.map.road_structures[0].is_automatic_junction());

        // (inbound lane tile, return lane tile, the cap tiles traversed)
        let ends = [
            (
                Point {
                    x: 1,
                    y: junction.y,
                },
                Point {
                    x: 1,
                    y: junction.y + 1,
                },
                [
                    Point {
                        x: 0,
                        y: junction.y,
                    },
                    Point {
                        x: 0,
                        y: junction.y + 1,
                    },
                ],
            ),
            (
                Point {
                    x: width - 2,
                    y: junction.y + 1,
                },
                Point {
                    x: width - 2,
                    y: junction.y,
                },
                [
                    Point {
                        x: width - 1,
                        y: junction.y + 1,
                    },
                    Point {
                        x: width - 1,
                        y: junction.y,
                    },
                ],
            ),
            (
                Point {
                    x: junction.x + 1,
                    y: 1,
                },
                Point {
                    x: junction.x,
                    y: 1,
                },
                [
                    Point {
                        x: junction.x + 1,
                        y: 0,
                    },
                    Point {
                        x: junction.x,
                        y: 0,
                    },
                ],
            ),
            (
                Point {
                    x: junction.x,
                    y: height - 2,
                },
                Point {
                    x: junction.x + 1,
                    y: height - 2,
                },
                [
                    Point {
                        x: junction.x,
                        y: height - 1,
                    },
                    Point {
                        x: junction.x + 1,
                        y: height - 1,
                    },
                ],
            ),
        ];
        for (inbound, outbound, caps) in ends {
            for cap in caps {
                let tile = snapshot.map.tile(cap).unwrap();
                assert_eq!(tile.kind, "road");
                assert_eq!(tile.one_way, None, "cap {cap:?} is a two-way bend");
                assert_eq!(tile.road_structure_id, None);
            }
            let path = topology
                .find_path_between_access_tiles(&snapshot.map, inbound, outbound, None, None)
                .unwrap_or_else(|failure| {
                    panic!("{size} crossroads end {inbound:?} must return: {failure:?}")
                });
            let steps = path.road_steps();
            for cap in caps {
                assert!(
                    steps.iter().any(|step| step.position == cap),
                    "{size} return path {inbound:?} must traverse cap {cap:?}"
                );
            }
        }
    }
}

#[test]
fn crossroads_current_compiler_exposes_four_center_uturns() {
    let snapshot = create_sandbox_snapshot(request("crossroads")).unwrap();
    let topology = RoadTopology::compile(&snapshot.map).unwrap();
    let characterized = [
        (
            RoadState {
                position: Point { x: 14, y: 8 },
                incoming_heading: Heading::South,
            },
            Heading::North,
        ),
        (
            RoadState {
                position: Point { x: 15, y: 8 },
                incoming_heading: Heading::West,
            },
            Heading::East,
        ),
        (
            RoadState {
                position: Point { x: 15, y: 9 },
                incoming_heading: Heading::North,
            },
            Heading::South,
        ),
        (
            RoadState {
                position: Point { x: 14, y: 9 },
                incoming_heading: Heading::East,
            },
            Heading::West,
        ),
    ];

    let uturns = characterized
        .into_iter()
        .filter(|(entry, outgoing)| {
            topology
                .transition_for(*entry, *outgoing)
                .is_some_and(|transition| transition.movement == MovementKind::UTurn)
        })
        .count();
    assert_eq!(uturns, 4);
}

fn entity_ids(collection: &Value) -> Vec<String> {
    collection
        .as_array()
        .expect("entity collection must be an array")
        .iter()
        .map(|entity| {
            entity["id"]
                .as_str()
                .expect("characterized entity must have an id")
                .to_string()
        })
        .collect()
}

fn template_review(template_id: &str) -> Value {
    let snapshot = create_sandbox_snapshot(SandboxCreationRequest::Sandbox {
        template_id: template_id.to_string(),
        map_size: "small".to_string(),
        economy_preset: "standard".to_string(),
        starting_capital: Some(120_000.0),
        demand_multiplier: Some(1.0),
        driving_side: "right".to_string(),
    })
    .unwrap();
    let snapshot_json = serde_json::to_value(&snapshot).unwrap();
    let non_default_tiles = snapshot
        .map
        .tiles
        .iter()
        .filter(|tile| {
            tile.kind != "empty"
                || tile.area.is_some()
                || tile.has_track
                || tile.one_way.is_some()
                || !tile.road_connections.is_empty()
                || tile.road_structure_id.is_some()
                || tile.avenue_side.is_some()
        })
        .map(|tile| serde_json::to_value(tile).unwrap())
        .collect::<Vec<_>>();

    json!({
        "dimensions": {
            "width": snapshot.map.width,
            "height": snapshot.map.height,
        },
        "drivingSide": snapshot.map.driving_side,
        "orderedTileIds": snapshot
            .map
            .tiles
            .iter()
            .map(|tile| tile.id.clone())
            .collect::<Vec<_>>(),
        "nonDefaultTiles": non_default_tiles,
        "roadStructures": snapshot_json["map"]["roadStructures"].clone(),
        "rules": snapshot_json["rules"].clone(),
        "budget": snapshot.budget,
        "counters": {
            "schemaVersion": snapshot.schema_version,
            "time": snapshot.time,
            "day": snapshot.day,
            "clockMinutes": snapshot.clock_minutes,
            "speed": snapshot.speed,
            "paused": snapshot.paused,
            "dayFares": snapshot.day_fares,
            "dayTrips": snapshot.day_trips,
            "dayTransitTrips": snapshot.day_transit_trips,
            "lastClosedDay": snapshot_json["lastClosedDay"].clone(),
            "chapter": snapshot_json["chapter"].clone(),
            "tripSequenceDay": snapshot.trip_sequence_day,
            "nextTripSequence": snapshot.next_trip_sequence,
            "metrics": snapshot_json["metrics"].clone(),
        },
        "entityIds": {
            "buildings": entity_ids(&snapshot_json["buildings"]),
            "sims": entity_ids(&snapshot_json["sims"]),
            "activeTrips": entity_ids(&snapshot_json["activeTrips"]),
            "stops": entity_ids(&snapshot_json["transit"]["stops"]),
            "stations": entity_ids(&snapshot_json["transit"]["stations"]),
            "routes": entity_ids(&snapshot_json["transit"]["routes"]),
            "metroLines": entity_ids(&snapshot_json["transit"]["metroLines"]),
            "vehicles": entity_ids(&snapshot_json["transit"]["vehicles"]),
        },
    })
}

#[test]
fn sandbox_templates_match_the_reviewed_characterization_fixture() {
    let actual = serde_json::to_string_pretty(&json!({
        "blankGrid": template_review("blankGrid"),
        "crossroads": template_review("crossroads"),
        "smallTown": template_review("smallTown"),
    }))
    .unwrap()
        + "\n";

    if std::env::var_os("UPDATE_SANDBOX_FIXTURE").is_some() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/sandbox_templates.json");
        std::fs::write(path, actual).unwrap();
        return;
    }

    assert_eq!(
        actual,
        include_str!("fixtures/sandbox_templates.json"),
        "sandbox template characterization changed"
    );
}
