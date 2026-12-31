use caelum_core::model::{
    EconomyPreset, GameMap, GameSnapshot, Heading, Point, RoadStructure, RoundaboutSize,
    RouteLegStatus, ServicePattern, TransitMode,
};
use caelum_core::road::{apply_road_mutation, RoadMutation};
use caelum_core::state::create_initial_snapshot;
use caelum_core::transit::{ROAD_COST, TRACK_COST};
use caelum_core::{
    GameEngine, GameIntent, RejectionCode, RoadMutationPreviewRequest, RoadPreset, WarningCode,
};

fn point(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn blank_engine() -> GameEngine {
    let mut request = caelum_core::canonical_default_request();
    let caelum_core::SandboxCreationRequest::Sandbox { template_id, .. } = &mut request else {
        unreachable!("canonical default request is a sandbox");
    };
    *template_id = "blankGrid".to_string();
    GameEngine::from_sandbox_request(request)
        .expect("blank grid fixture request should remain valid")
}

fn one_way_engine(points: Vec<Point>) -> GameEngine {
    let mut engine = blank_engine();
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points,
        preset: RoadPreset::OneWay,
    });
    assert!(result.applied, "fixture OneWay should apply: {result:?}");
    engine
}

fn horizontal_points(y: i32) -> Vec<Point> {
    (2..=25).map(|x| point(x, y)).collect()
}

fn vertical_points(x: i32) -> Vec<Point> {
    (1..=16).map(|y| point(x, y)).collect()
}

fn lay_dual_horizontal(engine: &mut GameEngine, north_y: i32) {
    engine.dispatch(GameIntent::LayRoadLine {
        points: horizontal_points(north_y + 1),
        preset: RoadPreset::DualBidirectional,
    });
}

fn lay_dual_vertical(engine: &mut GameEngine, west_x: i32) {
    engine.dispatch(GameIntent::LayRoadLine {
        points: vertical_points(west_x),
        preset: RoadPreset::DualBidirectional,
    });
}

fn crossing_engine() -> (GameEngine, String) {
    let mut engine = GameEngine::new();
    lay_dual_horizontal(&mut engine, 8);
    lay_dual_vertical(&mut engine, 14);
    let id = engine
        .snapshot()
        .map
        .road_structures
        .iter()
        .find(|structure| structure.is_automatic_junction())
        .expect("crossing must generate a junction")
        .id()
        .to_string();
    (engine, id)
}

fn remove_points(engine: &mut GameEngine, points: &[Point]) {
    let result = engine.dispatch(GameIntent::RemoveAtTiles {
        points: points.to_vec(),
    });
    assert!(result.applied, "road removal should apply: {result:?}");
}

fn opposite(heading: Heading) -> Heading {
    match heading {
        Heading::North => Heading::South,
        Heading::East => Heading::West,
        Heading::South => Heading::North,
        Heading::West => Heading::East,
    }
}

fn offset(point: Point, heading: Heading) -> Point {
    match heading {
        Heading::North => Point {
            x: point.x,
            y: point.y - 1,
        },
        Heading::East => Point {
            x: point.x + 1,
            y: point.y,
        },
        Heading::South => Point {
            x: point.x,
            y: point.y + 1,
        },
        Heading::West => Point {
            x: point.x - 1,
            y: point.y,
        },
    }
}

fn assert_reciprocal_connections(map: &GameMap) {
    for tile in &map.tiles {
        let from = point(tile.x, tile.y);
        for heading in &tile.road_connections {
            let neighbor_point = offset(from, *heading);
            let neighbor = map
                .tile(neighbor_point)
                .unwrap_or_else(|| panic!("connection from {from:?} exits the map"));
            assert!(
                neighbor.road_connections.contains(&opposite(*heading)),
                "connection {from:?} {heading:?} is not reciprocal"
            );
        }
    }
}

fn stroke_fixture_with_budget(budget: i32) -> GameSnapshot {
    let mut state = create_initial_snapshot();
    state.budget = budget;
    state
        .map
        .tiles
        .iter_mut()
        .find(|tile| tile.x == 3 && tile.y == 2)
        .expect("fixture tile exists")
        .kind = "blocked".to_string();
    state
}

fn isolated_parallel_lane_fixture() -> GameSnapshot {
    let mut state = create_initial_snapshot();
    state.budget = 10_000;
    for points in [
        vec![point(2, 5), point(3, 5), point(4, 5)],
        vec![point(6, 5), point(7, 5), point(8, 5)],
        vec![point(4, 6), point(5, 6), point(6, 6)],
    ] {
        state = apply_road_mutation(
            &state,
            &RoadMutation::LayRoadLine {
                points,
                preset: RoadPreset::TwoWay,
            },
        )
        .expect("fixture road line should be authored")
        .snapshot;
    }
    state
}

fn tile(state: &GameSnapshot, point: Point) -> &caelum_core::model::Tile {
    state.map.tile(point).expect("fixture tile exists")
}

fn snapshot_for_preset(state: &GameSnapshot, preset: EconomyPreset, budget: i32) -> GameSnapshot {
    let mut candidate = state.clone();
    candidate.rules.economy_preset = preset;
    candidate.budget = budget;
    candidate
}

#[test]
fn same_axis_overlap_reuses_existing_road_and_builds_the_extension() {
    let mut engine = one_way_engine((3..=8).map(|x| point(x, 5)).collect());
    let before = engine.snapshot();

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (6..=12).map(|x| point(x, 5)).collect(),
        preset: RoadPreset::TwoWay,
    });

    assert!(
        result.applied,
        "compatible reuse should build the extension: {result:?}"
    );
    let after = engine.snapshot();
    // Overlapped tiles are kept as built road: their one-way arrows survive.
    for x in 6..=8 {
        let tile = after.map.tile(point(x, 5)).unwrap();
        assert_eq!(tile.one_way, Some(Heading::East), "reused arrow at x={x}");
        assert!(tile.road_connections.contains(&Heading::West));
        assert!(tile.road_connections.contains(&Heading::East));
    }
    // The empty tail is newly authored as two-way road.
    for x in 9..=12 {
        let tile = after.map.tile(point(x, 5)).unwrap();
        assert_eq!(tile.kind, "road", "extension tile x={x}");
        assert_eq!(tile.one_way, None, "extension tile x={x}");
    }
    assert_eq!(after.budget, before.budget - ROAD_COST * 4);
    assert_reciprocal_connections(&after.map);
}

#[test]
fn dual_reverse_lane_stop_rejects_before_forward_authoring() {
    // CAELUM-72 D3: the street in the reverse row no longer blocks — it is
    // taken over and becomes the row's lane. A bus stop in the same row
    // still refuses the whole stroke before any tile is authored.
    let mut engine = blank_engine();
    let street = engine.dispatch(GameIntent::LayRoadLine {
        points: (3..=6).map(|x| point(x, 5)).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(street.applied, "fixture street should apply: {street:?}");
    let stop = engine.dispatch(GameIntent::AddBusStop { point: point(7, 5) });
    assert!(stop.applied, "fixture stop should apply: {stop:?}");
    let before = engine.snapshot();

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (3..=8).map(|x| point(x, 6)).collect(),
        preset: RoadPreset::DualBidirectional,
    });

    assert!(!result.applied);
    assert_eq!(engine.snapshot(), before);
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile),
    );
    assert_eq!(
        result
            .rejection
            .as_ref()
            .and_then(|rejection| rejection.context.blocked_reason),
        Some(caelum_core::BlockedTileReason::BusStop),
    );
    assert_eq!(
        engine.snapshot().map.tile(point(3, 6)).unwrap().kind,
        "empty"
    );
    assert_eq!(engine.snapshot().budget, before.budget);
}

#[test]
fn perpendicular_through_crossing_remains_legal() {
    let mut engine = one_way_engine((3..=8).map(|x| point(x, 5)).collect());

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=8).map(|y| point(6, y)).collect(),
        preset: RoadPreset::TwoWay,
    });

    assert!(result.applied, "crossing should apply: {result:?}");
    let snapshot = engine.snapshot();
    let tile = snapshot.map.tile(point(6, 5)).unwrap();
    for heading in [Heading::North, Heading::East, Heading::South, Heading::West] {
        assert!(tile.road_connections.contains(&heading));
    }
}

#[test]
fn perpendicular_endpoint_contact_forms_a_t_junction() {
    let mut engine = one_way_engine((3..=6).map(|x| point(x, 5)).collect());

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=5).map(|y| point(6, y)).collect(),
        preset: RoadPreset::TwoWay,
    });

    assert!(result.applied, "T-junction should apply: {result:?}");
    let snapshot = engine.snapshot();
    let tile = snapshot.map.tile(point(6, 5)).unwrap();
    assert!(tile.road_connections.contains(&Heading::North));
    assert!(tile.road_connections.contains(&Heading::West));
    assert!(!tile.road_connections.contains(&Heading::South));
}

#[test]
fn adjacent_empty_road_extension_remains_legal() {
    let mut engine = one_way_engine((3..=6).map(|x| point(x, 5)).collect());

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (7..=10).map(|x| point(x, 5)).collect(),
        preset: RoadPreset::TwoWay,
    });

    assert!(result.applied, "extension should apply: {result:?}");
    assert!(engine
        .snapshot()
        .map
        .tile(point(6, 5))
        .unwrap()
        .road_connections
        .contains(&Heading::East));
    assert!(engine
        .snapshot()
        .map
        .tile(point(7, 5))
        .unwrap()
        .road_connections
        .contains(&Heading::West));
}

#[test]
fn two_way_drag_repairs_a_gap_in_a_dual_carriageway() {
    let mut engine = blank_engine();
    lay_dual_horizontal(&mut engine, 8);
    // Gap in the westbound carriageway, opposite through lane left intact.
    remove_points(&mut engine, &[point(10, 8)]);
    let before = engine.snapshot();
    let points: Vec<_> = (6..=14).map(|x| point(x, 8)).collect();

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayRoadLine {
            points: points.clone(),
            preset: RoadPreset::TwoWay,
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(preview.cost, ROAD_COST);
    // The missing tile and its changed reciprocal neighbors are reported;
    // surviving tiles are reused skips. The gap also left narrowings where
    // each broken carriageway end meets the continuing lane (D4); repairing
    // the gap takes those pieces off, so their partner tiles on y=9 change
    // too and are reported like any other tile the mutation touched.
    for changed in [
        point(9, 8),
        point(10, 8),
        point(11, 8),
        point(9, 9),
        point(11, 9),
    ] {
        assert!(
            preview.changed_tiles.contains(&changed),
            "changed tile {changed:?} missing from {:?}",
            preview.changed_tiles
        );
    }
    assert_eq!(preview.changed_tiles.len(), 5);
    assert!(preview.skipped_tiles.contains(&point(8, 8)));
    assert!(!preview.skipped_tiles.contains(&point(10, 8)));
    assert!(preview.warnings.is_empty());

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points,
        preset: RoadPreset::TwoWay,
    });
    assert!(result.applied, "gap repair should apply: {result:?}");

    let after = engine.snapshot();
    assert_eq!(after.budget, before.budget - preview.cost);
    let repaired = after.map.tile(point(10, 8)).unwrap();
    assert_eq!(repaired.kind, "road");
    // Filled like the existing single-click repair: ordinary two-way road,
    // not an inherited one-way arrow.
    assert_eq!(repaired.one_way, None);
    assert!(repaired.road_connections.contains(&Heading::East));
    assert!(repaired.road_connections.contains(&Heading::West));
    assert!(after
        .map
        .tile(point(9, 8))
        .unwrap()
        .road_connections
        .contains(&Heading::East));
    assert!(after
        .map
        .tile(point(11, 8))
        .unwrap()
        .road_connections
        .contains(&Heading::West));

    for x in 6..=14 {
        if x != 10 {
            assert_eq!(
                after.map.tile(point(x, 8)).unwrap().one_way,
                Some(Heading::West),
                "surviving westbound arrow at x={x}"
            );
        }
        assert_eq!(
            after.map.tile(point(x, 9)).unwrap().one_way,
            Some(Heading::East),
            "opposite through lane arrow at x={x}"
        );
        assert!(!after
            .map
            .tile(point(x, 8))
            .unwrap()
            .road_connections
            .contains(&Heading::South));
        assert!(!after
            .map
            .tile(point(x, 9))
            .unwrap()
            .road_connections
            .contains(&Heading::North));
    }
    assert_reciprocal_connections(&after.map);
}

#[test]
fn entirely_built_compatible_stroke_is_a_no_op() {
    let mut engine = blank_engine();
    lay_dual_horizontal(&mut engine, 8);
    let before = engine.snapshot();
    let points: Vec<_> = (4..=20).map(|x| point(x, 9)).collect();

    for preset in [RoadPreset::TwoWay, RoadPreset::DualBidirectional] {
        let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
            mutation: RoadMutation::LayRoadLine {
                points: points.clone(),
                preset,
            },
            generation: 2,
        });
        assert_eq!(
            preview.rejection.as_ref().map(|rejection| &rejection.code),
            Some(&RejectionCode::InvalidRoadStroke),
            "{preset:?} all-built stroke keeps the no-valid-tiles feedback"
        );
        assert_eq!(preview.cost, 0);

        let result = engine.dispatch(GameIntent::LayRoadLine {
            points: points.clone(),
            preset,
        });
        assert!(!result.applied, "{preset:?} all-built stroke is a no-op");
        assert_eq!(
            result.rejection.as_ref().map(|rejection| &rejection.code),
            Some(&RejectionCode::InvalidRoadStroke),
        );
        assert_eq!(engine.snapshot(), before);
    }
}

#[test]
fn two_way_extension_rejects_reusing_a_one_way_corner_that_would_join() {
    let mut engine = blank_engine();
    for (points, preset) in [
        (
            (5..=7).map(|x| point(x, 5)).collect::<Vec<_>>(),
            RoadPreset::TwoWay,
        ),
        (
            (3..=5).map(|y| point(7, y)).collect::<Vec<_>>(),
            RoadPreset::TwoWay,
        ),
    ] {
        let result = engine.dispatch(GameIntent::LayRoadLine { points, preset });
        assert!(result.applied, "L fixture should apply: {result:?}");
    }
    let corner = point(7, 5);
    let mut state = engine.snapshot();
    state.map.tile_mut(corner).unwrap().one_way = Some(Heading::East);
    let result = apply_road_mutation(
        &state,
        &RoadMutation::LayRoadLine {
            points: (7..=9).map(|x| point(x, 5)).collect(),
            preset: RoadPreset::TwoWay,
        },
    );

    assert!(
        result.is_err(),
        "the stroke must not clear the reused corner's arrow"
    );
}

fn severed_adjacent_road_engine() -> GameEngine {
    let mut engine = blank_engine();
    let laid = engine.dispatch(GameIntent::LayRoadLine {
        points: vec![point(5, 5), point(6, 5)],
        preset: RoadPreset::TwoWay,
    });
    assert!(laid.applied, "fixture road should apply: {laid:?}");
    let mut state = engine.snapshot();
    state
        .map
        .tile_mut(point(5, 5))
        .expect("west fixture tile")
        .road_connections
        .retain(|heading| *heading != Heading::East);
    state
        .map
        .tile_mut(point(6, 5))
        .expect("east fixture tile")
        .road_connections
        .retain(|heading| *heading != Heading::West);
    GameEngine::from_snapshot(state).expect("severed fixture snapshot is valid")
}

#[test]
fn drag_across_unjoined_existing_tiles_joins_their_shared_edge() {
    let mut engine = severed_adjacent_road_engine();
    let budget = engine.snapshot().budget;
    let mutation = RoadMutation::LayRoadLine {
        points: (4..=7).map(|x| point(x, 5)).collect(),
        preset: RoadPreset::TwoWay,
    };

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: mutation.clone(),
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(preview.cost, ROAD_COST * 2);
    assert!(preview.changed_tiles.contains(&point(5, 5)));
    assert!(preview.changed_tiles.contains(&point(6, 5)));

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (4..=7).map(|x| point(x, 5)).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(
        result.applied,
        "stroke with new end tiles should apply: {result:?}"
    );

    let snapshot = engine.snapshot();
    assert_eq!(snapshot.budget, budget - ROAD_COST * 2);
    assert!(snapshot
        .map
        .tile(point(5, 5))
        .expect("west fixture tile")
        .road_connections
        .contains(&Heading::East));
    assert!(snapshot
        .map
        .tile(point(6, 5))
        .expect("east fixture tile")
        .road_connections
        .contains(&Heading::West));
    assert_reciprocal_connections(&snapshot.map);
}

#[test]
fn all_existing_stroke_that_adds_a_missing_join_is_not_a_no_op() {
    let mut engine = severed_adjacent_road_engine();
    let mutation = RoadMutation::LayRoadLine {
        points: vec![point(5, 5), point(6, 5)],
        preset: RoadPreset::TwoWay,
    };

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: mutation.clone(),
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(preview.cost, 0);
    assert_eq!(preview.changed_tiles, vec![point(5, 5), point(6, 5)]);
    assert!(preview.skipped_tiles.is_empty());

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: vec![point(5, 5), point(6, 5)],
        preset: RoadPreset::TwoWay,
    });
    assert!(
        result.applied,
        "joining existing tiles is useful work even without new asphalt: {result:?}"
    );

    let snapshot = engine.snapshot();
    assert!(snapshot
        .map
        .tile(point(5, 5))
        .expect("west fixture tile")
        .road_connections
        .contains(&Heading::East));
    assert!(snapshot
        .map
        .tile(point(6, 5))
        .expect("east fixture tile")
        .road_connections
        .contains(&Heading::West));
    assert_reciprocal_connections(&snapshot.map);
}

#[test]
fn isolated_road_is_reused_and_joined_to_the_new_stroke() {
    let mut engine = blank_engine();
    let lone = engine.dispatch(GameIntent::LayRoad { point: point(5, 5) });
    assert!(lone.applied, "isolated fixture should apply: {lone:?}");
    let before = engine.snapshot();

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (3..=7).map(|x| point(x, 5)).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(result.applied, "stroke should apply: {result:?}");

    let after = engine.snapshot();
    assert_eq!(after.budget, before.budget - ROAD_COST * 4);
    let reused = after.map.tile(point(5, 5)).unwrap();
    assert_eq!(reused.one_way, None);
    assert_eq!(reused.road_connections, vec![Heading::East, Heading::West]);
    assert!(after
        .map
        .tile(point(4, 5))
        .unwrap()
        .road_connections
        .contains(&Heading::East));
    assert!(after
        .map
        .tile(point(6, 5))
        .unwrap()
        .road_connections
        .contains(&Heading::West));
    assert_reciprocal_connections(&after.map);
}

#[test]
fn two_way_stroke_rejects_isolated_perpendicular_one_way_tile() {
    let mut engine = blank_engine();
    let vertical = engine.dispatch(GameIntent::LayRoadLine {
        points: vec![point(5, 4), point(5, 5), point(5, 6)],
        preset: RoadPreset::OneWay,
    });
    assert!(
        vertical.applied,
        "fixture OneWay should apply: {vertical:?}"
    );
    remove_points(&mut engine, &[point(5, 4), point(5, 6)]);
    let isolated = engine.snapshot().map.tile(point(5, 5)).unwrap().clone();
    assert_eq!(isolated.one_way, Some(Heading::South));
    assert!(isolated.road_connections.is_empty());
    let before = engine.snapshot();

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (3..=7).map(|x| point(x, 5)).collect(),
        preset: RoadPreset::TwoWay,
    });

    assert!(!result.applied);
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile),
    );
    assert_eq!(engine.snapshot(), before);
}

#[test]
fn reverse_lane_reuse_is_classified_before_forward_endpoint_links() {
    let mut request = caelum_core::canonical_default_request();
    let caelum_core::SandboxCreationRequest::Sandbox { template_id, .. } = &mut request else {
        unreachable!("canonical default request is a sandbox");
    };
    *template_id = "blankGrid".to_string();
    let mut state =
        caelum_core::create_sandbox_snapshot(request).expect("blank grid fixture should build");
    // A westbound tile left isolated in the reverse row.
    state = apply_road_mutation(
        &state,
        &RoadMutation::LayRoadLine {
            points: vec![point(11, 4), point(10, 4), point(9, 4)],
            preset: RoadPreset::OneWay,
        },
    )
    .expect("fixture one-way should apply")
    .snapshot;
    state = apply_road_mutation(
        &state,
        &RoadMutation::RemoveAtTiles {
            points: vec![point(9, 4), point(11, 4)],
        },
    )
    .expect("fixture removal should apply")
    .snapshot;
    let isolated = tile(&state, point(10, 4));
    assert_eq!(isolated.one_way, Some(Heading::West));
    assert!(isolated.road_connections.is_empty());

    let result = apply_road_mutation(
        &state,
        &RoadMutation::LayRoadLine {
            // Forward lane at y=5 builds beside the isolated reverse-row tile.
            points: (6..=14).map(|x| point(x, 5)).collect(),
            preset: RoadPreset::DualBidirectional,
        },
    )
    .expect("dual stroke should apply");

    // The forward endpoint link must not turn the reusable reverse tile into a
    // perpendicular contact that clears its arrow during reverse authoring.
    assert_eq!(
        tile(&result.snapshot, point(10, 4)).one_way,
        Some(Heading::West),
    );
    assert_eq!(result.cost, ROAD_COST * 17);
    assert!(result.blocked_tiles.is_empty());
}

#[test]
fn collinear_opposite_one_way_lane_blocks_before_authoring() {
    let mut engine = one_way_engine((3..=8).map(|x| point(x, 5)).collect());
    let before = engine.snapshot();
    let points: Vec<_> = (3..=8).rev().map(|x| point(x, 5)).collect();

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayRoadLine {
            points: points.clone(),
            preset: RoadPreset::OneWay,
        },
        generation: 2,
    });
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile),
    );

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points,
        preset: RoadPreset::OneWay,
    });
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
    assert_eq!(result.rejection.unwrap().context.point, Some(point(8, 5)));
    assert_eq!(engine.snapshot(), before);
}

#[test]
fn repair_stroke_fills_affordable_gaps_and_warns_blocked_and_unaffordable_tiles() {
    let mut engine = blank_engine();
    let points: Vec<_> = (3..=12).map(|x| point(x, 5)).collect();
    let built = engine.dispatch(GameIntent::LayRoadLine {
        points: points.clone(),
        preset: RoadPreset::TwoWay,
    });
    assert!(built.applied, "fixture road should apply: {built:?}");
    remove_points(&mut engine, &[point(6, 5), point(9, 5), point(12, 5)]);
    // A bus stop beside the cut road blocks rebuilding that tile.
    let stop = engine.dispatch(GameIntent::AddBusStop { point: point(9, 5) });
    assert!(stop.applied, "fixture bus stop should apply: {stop:?}");
    engine.set_budget_for_test(ROAD_COST);

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayRoadLine {
            points: points.clone(),
            preset: RoadPreset::TwoWay,
        },
        generation: 3,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(preview.cost, ROAD_COST);
    assert!(preview.changed_tiles.contains(&point(6, 5)));
    assert!(!preview.changed_tiles.contains(&point(12, 5)));
    let footprint = |code: WarningCode| {
        preview
            .warnings
            .iter()
            .find(|warning| warning.code == code)
            .map(|warning| warning.context.footprint.clone())
    };
    assert_eq!(
        footprint(WarningCode::TilesBlocked),
        Some(vec![point(9, 5)])
    );
    assert_eq!(
        footprint(WarningCode::TilesUnaffordable),
        Some(vec![point(12, 5)])
    );

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points,
        preset: RoadPreset::TwoWay,
    });
    assert!(result.applied, "partial repair should apply: {result:?}");
    let after = engine.snapshot();
    assert_eq!(after.budget, 0);
    assert_eq!(after.map.tile(point(6, 5)).unwrap().kind, "road");
    assert_eq!(after.map.tile(point(12, 5)).unwrap().kind, "empty");
    assert_eq!(after.map.tile(point(9, 5)).unwrap().kind, "empty");
    assert!(after
        .map
        .tile(point(5, 5))
        .unwrap()
        .road_connections
        .contains(&Heading::East));
    assert!(after
        .map
        .tile(point(7, 5))
        .unwrap()
        .road_connections
        .contains(&Heading::West));
}

#[test]
fn dual_bidirectional_crossing_preserves_both_corridors_and_lane_directions() {
    let mut engine = GameEngine::new();
    lay_dual_horizontal(&mut engine, 8);
    lay_dual_vertical(&mut engine, 14);

    let map = &engine.snapshot().map;
    let junction = map
        .road_structures
        .iter()
        .find(|structure| structure.is_automatic_junction())
        .expect("crossing must generate a junction");

    assert_eq!(
        junction.footprint(),
        &[point(14, 8), point(15, 8), point(14, 9), point(15, 9)]
    );
    assert_eq!(junction.ports().len(), 8);
    assert_eq!(map.tile(point(13, 8)).unwrap().one_way, Some(Heading::West));
    assert_eq!(map.tile(point(16, 8)).unwrap().one_way, Some(Heading::West));
    assert_eq!(
        map.tile(point(14, 7)).unwrap().one_way,
        Some(Heading::South)
    );
    assert_eq!(
        map.tile(point(14, 10)).unwrap().one_way,
        Some(Heading::South)
    );
}

#[test]
fn adjacent_opposing_lanes_do_not_connect_mid_block() {
    let mut engine = GameEngine::new();
    lay_dual_horizontal(&mut engine, 4);
    let map = &engine.snapshot().map;

    assert!(!map
        .tile(point(9, 4))
        .unwrap()
        .road_connections
        .contains(&Heading::South));
    assert!(!map
        .tile(point(9, 5))
        .unwrap()
        .road_connections
        .contains(&Heading::North));
}

#[test]
fn adjacent_same_direction_one_way_lanes_do_not_connect_laterally() {
    let mut engine = GameEngine::new();

    let standalone = engine.dispatch(GameIntent::LayRoadLine {
        points: (3..=10).rev().map(|x| point(x, 5)).collect(),
        preset: RoadPreset::OneWay,
    });
    assert!(
        standalone.applied,
        "fixture OneWay should apply: {standalone:?}"
    );

    // East-canonical Dual at y=7 generates a westbound reverse lane at y=6,
    // adjacent to the westbound standalone lane at y=5.
    let dual = engine.dispatch(GameIntent::LayRoadLine {
        points: (3..=10).map(|x| point(x, 7)).collect(),
        preset: RoadPreset::DualBidirectional,
    });
    assert!(dual.applied, "fixture Dual should apply: {dual:?}");

    let map = &engine.snapshot().map;
    // The lane ends of the dual road carry turnarounds (two-way bends); the
    // tiles between the ends stay plain one-way lanes with no lateral links.
    for x in [4, 9] {
        let outer = map.tile(point(x, 5)).expect("standalone lane tile");
        let inner = map.tile(point(x, 6)).expect("dual reverse lane tile");
        assert_eq!(outer.one_way, Some(Heading::West));
        assert_eq!(inner.one_way, Some(Heading::West));
        assert!(!outer.road_connections.contains(&Heading::South));
        assert!(!inner.road_connections.contains(&Heading::North));
        assert!(outer
            .road_connections
            .iter()
            .any(|edge| matches!(edge, Heading::East | Heading::West)));
        assert!(inner
            .road_connections
            .iter()
            .any(|edge| matches!(edge, Heading::East | Heading::West)));
    }
}

#[test]
fn standalone_one_way_spacing_is_three_tiles_and_longitudinally_local() {
    for y in [6, 7] {
        let mut engine = one_way_engine((3..=10).map(|x| point(x, 5)).collect());
        let before = engine.snapshot();
        let result = engine.dispatch(GameIntent::LayRoadLine {
            points: (3..=10).map(|x| point(x, y)).collect(),
            preset: RoadPreset::OneWay,
        });
        assert!(!result.applied);
        assert_eq!(
            result.rejection.as_ref().map(|rejection| &rejection.code),
            Some(&RejectionCode::OneWayParallelTooClose),
        );
        assert_eq!(engine.snapshot(), before);
    }

    let mut distance_three = one_way_engine((3..=10).map(|x| point(x, 5)).collect());
    assert!(
        distance_three
            .dispatch(GameIntent::LayRoadLine {
                points: (3..=10).map(|x| point(x, 8)).collect(),
                preset: RoadPreset::OneWay,
            })
            .applied
    );

    let mut non_overlapping = one_way_engine((3..=6).map(|x| point(x, 5)).collect());
    assert!(
        non_overlapping
            .dispatch(GameIntent::LayRoadLine {
                points: (8..=12).map(|x| point(x, 6)).collect(),
                preset: RoadPreset::OneWay,
            })
            .applied
    );

    let mut crossing = one_way_engine((3..=10).map(|x| point(x, 5)).collect());
    assert!(
        crossing
            .dispatch(GameIntent::LayRoadLine {
                points: (2..=8).map(|y| point(6, y)).collect(),
                preset: RoadPreset::OneWay,
            })
            .applied
    );
}

#[test]
fn standalone_one_way_checks_existing_dual_lane_but_dual_self_authoring_remains_legal() {
    let mut engine = GameEngine::new();
    let dual = engine.dispatch(GameIntent::LayRoadLine {
        points: (3..=10).map(|x| point(x, 12)).collect(),
        preset: RoadPreset::DualBidirectional,
    });
    assert!(
        dual.applied,
        "Dual must self-author its paired lane: {dual:?}"
    );

    let before = engine.snapshot();
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (3..=10).map(|x| point(x, 14)).collect(),
        preset: RoadPreset::OneWay,
    });
    assert!(!result.applied);
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::OneWayParallelTooClose),
    );
    assert_eq!(engine.snapshot(), before);
}

#[test]
fn one_way_overlay_is_checked_before_merge_lane_direction() {
    let mut engine = one_way_engine((3..=10).map(|x| point(x, 5)).collect());
    let two_way = engine.dispatch(GameIntent::LayRoadLine {
        points: (3..=10).map(|x| point(x, 7)).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(two_way.applied, "TwoWay fixture should apply: {two_way:?}");

    let before = engine.snapshot();
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (3..=10).map(|x| point(x, 7)).collect(),
        preset: RoadPreset::OneWay,
    });
    assert!(!result.applied);
    assert_eq!(engine.snapshot(), before);
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile),
    );
    assert_eq!(engine.snapshot().budget, before.budget);
}

#[test]
fn one_way_spacing_rejection_matches_preview_and_commit() {
    let mut engine = one_way_engine((3..=10).map(|x| point(x, 5)).collect());
    let mutation = RoadMutation::LayRoadLine {
        points: (3..=10).map(|x| point(x, 6)).collect(),
        preset: RoadPreset::OneWay,
    };

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: mutation.clone(),
        generation: 1,
    });
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::OneWayParallelTooClose),
    );

    let before = engine.snapshot();
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (3..=10).map(|x| point(x, 6)).collect(),
        preset: RoadPreset::OneWay,
    });
    assert!(!result.applied);
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::OneWayParallelTooClose),
    );
    assert_eq!(engine.snapshot(), before);
}

#[test]
fn dual_reverse_lane_overlap_preview_and_commit_share_rejection_and_footprint() {
    // CAELUM-72 D3: the street in the reverse row is taken over, so the
    // blocker is a bus stop deeper in that same row. Preview and commit
    // must report the same rejection and the same attempted footprint.
    let mut engine = blank_engine();
    let street = engine.dispatch(GameIntent::LayRoadLine {
        points: (3..=4).map(|x| point(x, 5)).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(street.applied, "fixture street should apply: {street:?}");
    let stop = engine.dispatch(GameIntent::AddBusStop { point: point(5, 5) });
    assert!(stop.applied, "fixture stop should apply: {stop:?}");
    let points: Vec<_> = (3..=6).map(|x| point(x, 6)).collect();
    let mutation = RoadMutation::LayRoadLine {
        points: points.clone(),
        preset: RoadPreset::DualBidirectional,
    };

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation,
        generation: 41,
    });
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile),
    );
    assert_eq!(
        preview
            .rejection
            .as_ref()
            .and_then(|rejection| rejection.context.point),
        Some(point(5, 5)),
        "the reverse row's stop is the reported block"
    );
    assert_eq!(
        preview
            .rejection
            .as_ref()
            .and_then(|rejection| rejection.context.blocked_reason),
        Some(caelum_core::BlockedTileReason::BusStop),
    );
    // A rejected preview still reports the attempted footprint so the host
    // can render the invalid stroke.
    assert_eq!(
        preview.changed_tiles,
        vec![
            point(3, 6),
            point(4, 6),
            point(5, 6),
            point(6, 6),
            point(3, 5),
            point(4, 5),
            point(5, 5),
            point(6, 5),
        ],
    );

    let before = engine.snapshot();
    let committed = engine.dispatch(GameIntent::LayRoadLine {
        points,
        preset: RoadPreset::DualBidirectional,
    });
    assert!(!committed.applied);
    assert_eq!(engine.snapshot(), before);
    assert_eq!(committed.rejection, preview.rejection);
}

#[test]
fn direction_edit_removes_inherited_parallel_one_way_lateral_link() {
    let mut engine = GameEngine::new();
    for y in [5, 6] {
        let result = engine.dispatch(GameIntent::LayRoadLine {
            points: (3..=10).map(|x| point(x, y)).collect(),
            preset: RoadPreset::TwoWay,
        });
        assert!(result.applied, "fixture TwoWay should apply: {result:?}");
    }

    let before = engine.snapshot();
    assert!(before
        .map
        .tile(point(3, 5))
        .expect("upper endpoint")
        .road_connections
        .contains(&Heading::South));

    // None -> North -> East on each endpoint.
    let mut state = engine.snapshot();
    for point in [point(3, 5), point(3, 6)] {
        state.map.tile_mut(point).unwrap().one_way = Some(Heading::East);
    }
    let result = apply_road_mutation(
        &state,
        &RoadMutation::LayRoad {
            point: point(20, 1),
        },
    )
    .expect("canonicalizing mutation applies");

    let map = &result.snapshot.map;
    let upper = map.tile(point(3, 5)).expect("upper endpoint");
    let lower = map.tile(point(3, 6)).expect("lower endpoint");
    assert_eq!(upper.one_way, Some(Heading::East));
    assert_eq!(lower.one_way, Some(Heading::East));
    assert!(!upper.road_connections.contains(&Heading::South));
    assert!(!lower.road_connections.contains(&Heading::North));
    assert!(upper.road_connections.contains(&Heading::East));
    assert!(lower.road_connections.contains(&Heading::East));
}

#[test]
fn direction_edit_endpoints_strip_upstream_and_keep_downstream_lateral_links() {
    let mut engine = GameEngine::new();
    for y in [5, 6] {
        let result = engine.dispatch(GameIntent::LayRoadLine {
            points: (3..=10).map(|x| point(x, y)).collect(),
            preset: RoadPreset::TwoWay,
        });
        assert!(result.applied, "fixture TwoWay should apply: {result:?}");
    }

    // Left (upstream) ends: arrows point into the lanes, so the arrow-aligned
    // continuation evidence holds and the inherited bridge is stripped before
    // the D5 rule sees it. The tiles stay plain arrowed lane ends.
    let mut state = engine.snapshot();
    for point in [point(3, 5), point(3, 6)] {
        state.map.tile_mut(point).unwrap().one_way = Some(Heading::East);
    }
    let result = apply_road_mutation(
        &state,
        &RoadMutation::LayRoad {
            point: point(20, 1),
        },
    )
    .expect("canonicalizing mutation applies");
    let map = &result.snapshot.map;
    assert_eq!(
        map.tile(point(3, 5))
            .expect("upstream upper endpoint")
            .one_way,
        Some(Heading::East)
    );
    assert_eq!(
        map.tile(point(3, 6))
            .expect("upstream lower endpoint")
            .one_way,
        Some(Heading::East)
    );
    assert!(!map
        .tile(point(3, 5))
        .expect("upstream upper endpoint")
        .road_connections
        .contains(&Heading::South));
    assert!(!map
        .tile(point(3, 6))
        .expect("upstream lower endpoint")
        .road_connections
        .contains(&Heading::North));

    // Right (downstream) ends: arrows point off the lane ends, so no
    // arrow-aligned continuation exists and the bridge survives into the
    // D5 rule: an edge across the arrow makes the tile a bend (two-way).
    // This state is a rotation of the protected 2x2-loop transient
    // (loop_with_spur_repro), and keeping the dead-end bridge is the
    // accepted cost of preserving ring edges.
    for point in [point(10, 5), point(10, 6)] {
        state.map.tile_mut(point).unwrap().one_way = Some(Heading::East);
    }
    let result = apply_road_mutation(
        &state,
        &RoadMutation::LayRoad {
            point: point(21, 1),
        },
    )
    .expect("canonicalizing mutation applies");
    let map = &result.snapshot.map;
    let upper = map.tile(point(10, 5)).expect("downstream upper endpoint");
    let lower = map.tile(point(10, 6)).expect("downstream lower endpoint");
    assert_eq!(upper.one_way, None, "downstream bend is two-way");
    assert_eq!(lower.one_way, None, "downstream bend is two-way");
    assert!(upper.road_connections.contains(&Heading::South));
    assert!(lower.road_connections.contains(&Heading::North));
    assert!(upper.road_connections.contains(&Heading::West));
    assert!(lower.road_connections.contains(&Heading::West));
}

#[test]
fn direction_edit_intermediate_state_preserves_through_edges() {
    let mut engine = GameEngine::new();
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: vec![point(3, 5), point(4, 5)],
        preset: RoadPreset::TwoWay,
    });
    assert!(result.applied, "fixture TwoWay should apply: {result:?}");

    // One step per tile across separate dispatches: both arrows are transiently
    // North while the real through-edge between them stays East/West.
    let mut state = engine.snapshot();
    for point in [point(3, 5), point(4, 5)] {
        state.map.tile_mut(point).unwrap().one_way = Some(Heading::North);
    }
    let result = apply_road_mutation(
        &state,
        &RoadMutation::LayRoad {
            point: point(10, 10),
        },
    )
    .expect("canonicalizing mutation applies");
    let map = &result.snapshot.map;
    assert!(map
        .tile(point(3, 5))
        .expect("west tile")
        .road_connections
        .contains(&Heading::East));
    assert!(map
        .tile(point(4, 5))
        .expect("east tile")
        .road_connections
        .contains(&Heading::West));

    for point in [point(3, 5), point(4, 5)] {
        assert!(
            engine
                .dispatch(GameIntent::CycleRoadDirection { point })
                .applied
        );
    }

    let map = &engine.snapshot().map;
    assert_eq!(map.tile(point(3, 5)).unwrap().one_way, Some(Heading::East));
    assert_eq!(map.tile(point(4, 5)).unwrap().one_way, Some(Heading::East));
    assert!(map
        .tile(point(3, 5))
        .expect("west tile")
        .road_connections
        .contains(&Heading::East));
    assert!(map
        .tile(point(4, 5))
        .expect("east tile")
        .road_connections
        .contains(&Heading::West));
}

#[test]
fn restored_road_endpoint_connects_to_new_adjacent_stroke() {
    let mut engine = GameEngine::new();
    let first = engine.dispatch(GameIntent::LayRoadLine {
        points: vec![point(1, 1), point(2, 1), point(3, 1)],
        preset: RoadPreset::TwoWay,
    });
    assert!(first.applied);

    let saved = engine.snapshot_for_save();
    let mut restored = GameEngine::from_snapshot(saved).expect("saved road snapshot restores");
    let second = restored.dispatch(GameIntent::LayRoadLine {
        points: vec![point(1, 2), point(2, 2), point(3, 2)],
        preset: RoadPreset::TwoWay,
    });
    assert!(second.applied);

    let map = &restored.snapshot().map;
    assert!(map
        .tile(point(1, 1))
        .unwrap()
        .road_connections
        .contains(&Heading::South));
    assert!(map
        .tile(point(1, 2))
        .unwrap()
        .road_connections
        .contains(&Heading::North));
}

#[test]
fn removing_one_crossing_arm_regenerates_or_dissolves_the_junction() {
    let (mut engine, original_id) = crossing_engine();
    remove_points(&mut engine, &[point(14, 7), point(15, 7)]);

    let remaining = &engine.snapshot().map.road_structures;
    assert!(remaining
        .iter()
        .all(|structure| structure.id() != original_id));
    assert_reciprocal_connections(&engine.snapshot().map);
}

#[test]
fn removing_both_vertical_approaches_dissolves_orphaned_crossing_edges() {
    let (mut engine, _) = crossing_engine();
    remove_points(
        &mut engine,
        &[point(14, 7), point(15, 7), point(14, 10), point(15, 10)],
    );

    let map = &engine.snapshot().map;
    assert!(map
        .road_structures
        .iter()
        .all(|structure| !structure.is_automatic_junction()));
    assert!(!map
        .tile(point(14, 8))
        .unwrap()
        .road_connections
        .contains(&Heading::South));
    assert_eq!(map.tile(point(14, 8)).unwrap().one_way, Some(Heading::West));
    assert_reciprocal_connections(map);
}

#[test]
fn cycling_a_structure_tile_is_a_silent_no_op() {
    let (mut engine, _) = crossing_engine();
    let before = engine.snapshot();

    let result = engine.dispatch(GameIntent::CycleRoadDirection {
        point: point(14, 8),
    });

    assert!(!result.applied);
    assert!(result.rejection.is_none());
    assert_eq!(engine.snapshot(), before);
}

#[test]
fn duplicate_point_host_stroke_retains_existing_merge_semantics() {
    let initial = create_initial_snapshot();
    let prepared = apply_road_mutation(&initial, &RoadMutation::LayRoad { point: point(2, 2) })
        .expect("fixture road should apply")
        .snapshot;

    let result = apply_road_mutation(
        &prepared,
        &RoadMutation::LayRoadLine {
            points: vec![point(2, 2), point(2, 2), point(3, 2)],
            preset: RoadPreset::TwoWay,
        },
    )
    .expect("degenerate host stroke keeps existing semantics");

    assert_eq!(result.snapshot.map.tile(point(2, 2)).unwrap().kind, "road");
    assert_eq!(result.snapshot.map.tile(point(3, 2)).unwrap().kind, "road");
    assert_eq!(result.cost, ROAD_COST);
}

#[test]
fn bent_dual_host_stroke_skips_existing_reverse_lane_tile() {
    let initial = create_initial_snapshot();
    let prepared = apply_road_mutation(
        &initial,
        &RoadMutation::LayRoadLine {
            points: (2..=6).map(|x| point(x, 3)).collect(),
            preset: RoadPreset::OneWay,
        },
    )
    .expect("fixture OneWay should apply")
    .snapshot;
    // The generated reverse lane turns south from the target; the existing
    // east-west connection is perpendicular to that bent leg.
    let target = point(4, 3);
    let before = tile(&prepared, target).clone();

    let result = apply_road_mutation(
        &prepared,
        &RoadMutation::LayRoadLine {
            points: vec![point(3, 4), point(4, 4), point(4, 5)],
            preset: RoadPreset::DualBidirectional,
        },
    )
    .expect("bent host stroke should apply");

    assert_eq!(tile(&result.snapshot, target).one_way, before.one_way);
    assert!(result.skipped_tiles.contains(&target));
    assert!(!result.changed_tiles.contains(&target));
}

/// A stroke that only runs over a junction along an existing arm reuses
/// every tile (D2 makes junction tiles reusable road), so nothing changes
/// and the no-op refusal keeps the map exactly as it was.
#[test]
fn stroke_running_over_a_junction_along_existing_road_is_refused_as_a_no_op() {
    let (mut engine, _) = crossing_engine();
    let before = engine.snapshot();

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: vec![point(14, 8), point(14, 9), point(14, 10)],
        preset: RoadPreset::TwoWay,
    });

    assert!(!result.applied);
    assert_eq!(engine.snapshot(), before);
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::InvalidRoadStroke),
    );
    assert_eq!(engine.snapshot().budget, before.budget);
}

fn lay_dual_stroke(engine: &mut GameEngine, points: Vec<Point>) {
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points,
        preset: RoadPreset::DualBidirectional,
    });
    assert!(
        result.applied,
        "fixture dual stroke should apply: {result:?}"
    );
}

/// A T-junction on the blank grid: dual roads crossing at (14..15, 8..9)
/// with the south arm removed, so the junction keeps north, east and west
/// arms only.
fn t_junction_engine() -> GameEngine {
    let mut engine = blank_engine();
    lay_dual_stroke(&mut engine, (4..=20).map(|x| point(x, 9)).collect());
    lay_dual_stroke(&mut engine, (1..=16).map(|y| point(14, y)).collect());
    let south_arm: Vec<Point> = (10..=16)
        .flat_map(|y| [point(14, y), point(15, y)])
        .collect();
    remove_points(&mut engine, &south_arm);
    engine
}

/// D2 trial: a T becomes a cross with 2-Lane, 1-Lane and One-Way strokes in
/// both drag directions, at the price of the new tiles only. Dragging away
/// from the junction starts on a junction tile; dragging up to it stops on
/// the tile beside one. The preview and the release agree, the junction
/// keeps its footprint and gains the south arm's ports, and the three
/// routes per case cover straight and both turn movements through the
/// finished cross.
#[test]
fn t_to_cross_strokes_join_the_junction_at_the_price_of_the_new_tiles() {
    for (preset, starts_inside, new_tiles) in [
        (RoadPreset::TwoWay, true, 7),
        (RoadPreset::OneWay, true, 7),
        (RoadPreset::DualBidirectional, true, 14),
        (RoadPreset::TwoWay, false, 7),
        (RoadPreset::OneWay, false, 7),
        (RoadPreset::DualBidirectional, false, 14),
    ] {
        let mut engine = t_junction_engine();
        let before = engine.snapshot();
        let points: Vec<Point> = if starts_inside {
            (9..=16).map(|y| point(14, y)).collect()
        } else {
            (10..=16).rev().map(|y| point(14, y)).collect()
        };
        let expected_cost = ROAD_COST * new_tiles;

        let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
            mutation: RoadMutation::LayRoadLine {
                points: points.clone(),
                preset,
            },
            generation: 1,
        });
        assert_eq!(preview.rejection, None, "{preset:?} preview should accept");
        assert_eq!(preview.cost, expected_cost, "{preset:?}");

        let result = engine.dispatch(GameIntent::LayRoadLine { points, preset });
        assert!(result.applied, "{preset:?} stroke should join: {result:?}");
        assert_eq!(
            engine.snapshot().budget,
            before.budget - expected_cost,
            "{preset:?} charges the new tiles only"
        );

        // Changed tiles are the badge's signal (D2): a joining stroke must
        // list the pre-stroke junction's footprint as changed and none of it
        // as skipped, and the committed map must agree tile for tile.
        let before_junction = before
            .map
            .road_structures
            .iter()
            .find(|structure| structure.is_automatic_junction())
            .expect("the T fixture starts with exactly one junction");
        for tile in before_junction.footprint() {
            assert!(
                preview.changed_tiles.contains(tile),
                "{preset:?} preview lists junction tile {tile:?} as changed"
            );
            assert!(
                !preview.skipped_tiles.contains(tile),
                "{preset:?} preview skips no junction tile"
            );
            assert_ne!(
                before.map.tile(*tile),
                engine.snapshot().map.tile(*tile),
                "{preset:?} commits a changed junction tile {tile:?}"
            );
        }

        let map = &engine.snapshot().map;
        let junctions: Vec<&RoadStructure> = map
            .road_structures
            .iter()
            .filter(|structure| structure.is_automatic_junction())
            .collect();
        assert_eq!(junctions.len(), 1, "{preset:?}");
        let junction = junctions[0];
        assert_eq!(
            junction.footprint(),
            &[point(14, 8), point(15, 8), point(14, 9), point(15, 9)],
            "{preset:?}"
        );
        let mut expected_ports = vec![
            (point(14, 9), Heading::South),
            (point(14, 8), Heading::North),
            (point(15, 8), Heading::North),
            (point(14, 8), Heading::West),
            (point(15, 9), Heading::East),
        ];
        // A 2-Lane stroke reconnects both lanes of the south arm at the
        // junction itself, whichever way it is dragged; the single-lane
        // presets lay only the x=14 lane, so their second south port stays
        // absent.
        if preset == RoadPreset::DualBidirectional {
            expected_ports.push((point(15, 9), Heading::South));
        }
        let ports = junction.port_keys();
        for port in expected_ports {
            assert!(ports.contains(&port), "{preset:?} missing port {port:?}");
        }
        assert_reciprocal_connections(map);

        // The one-way arms run with the drag direction, so the reachable
        // routes run into the arm it lays away from the junction and out of
        // the arm it drags up to it. A 2-Lane cross must carry traffic both
        // ways through the new arm, so its case asserts straight and both
        // turning routes in both directions: from the south arm into the
        // cross, and from the cross back into the south arm.
        let into_arm = [
            (point(14, 1), Heading::South, point(14, 16), Heading::South),
            (point(20, 8), Heading::West, point(14, 16), Heading::South),
            (point(4, 9), Heading::East, point(14, 16), Heading::South),
        ];
        let out_of_arm = [
            (point(14, 16), Heading::North, point(15, 1), Heading::North),
            (point(14, 16), Heading::North, point(20, 9), Heading::East),
            (point(14, 16), Heading::North, point(4, 8), Heading::West),
        ];
        let routes: Vec<(Point, Heading, Point, Heading)> =
            if preset == RoadPreset::DualBidirectional {
                into_arm.into_iter().chain(out_of_arm).collect()
            } else if starts_inside {
                into_arm.into_iter().collect()
            } else {
                out_of_arm.into_iter().collect()
            };
        for (from, from_heading, to, to_heading) in &routes {
            let path = engine
                .road_topology_for_test()
                .find_path_between_access_tiles(
                    map,
                    *from,
                    *to,
                    Some(*from_heading),
                    Some(*to_heading),
                );
            assert!(
                path.is_ok(),
                "{preset:?}: expected route {from:?} -> {to:?}, got {:?}",
                path.err()
            );
        }
    }
}

/// D2 trial: cutting an arm beside the cross and dragging back up to it
/// restores the original tiles and the line, in the preview and on release.
#[test]
fn cutting_an_arm_beside_the_cross_and_dragging_back_restores_the_tiles() {
    let (mut engine, _) = crossing_engine();
    // A bus line crosses the arm about to be cut, so the demolition must
    // sever it and the repair drag must restore it unchanged.
    for stop in [point(16, 12), point(16, 5)] {
        let result = engine.dispatch(GameIntent::AddBusStop { point: stop });
        assert!(result.applied, "fixture stop should apply: {result:?}");
    }
    let result = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern: ServicePattern::Loop,
        waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
    });
    assert!(result.applied, "fixture line should apply: {result:?}");
    let line_before = engine.snapshot().transit.routes[0].legs.clone();
    assert!(
        line_before
            .iter()
            .all(|leg| leg.status == RouteLegStatus::Connected),
        "fixture line starts connected: {line_before:?}"
    );

    let whole = engine.snapshot().map;
    remove_points(&mut engine, &[point(14, 10), point(15, 10)]);
    assert_ne!(engine.snapshot().map, whole, "the cut must sever the arm");
    let severed = &engine.snapshot().transit.routes[0].legs;
    assert!(
        severed
            .iter()
            .all(|leg| leg.status == RouteLegStatus::NetworkDisconnected),
        "cutting the arm must sever the line: {severed:?}"
    );

    let repair: Vec<Point> = (10..=16).map(|y| point(14, y)).collect();
    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayRoadLine {
            points: repair.clone(),
            preset: RoadPreset::DualBidirectional,
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(
        preview.cost,
        ROAD_COST * 2,
        "only the cut tiles are charged"
    );
    assert!(preview.changed_tiles.contains(&point(14, 10)));
    assert!(preview.changed_tiles.contains(&point(15, 10)));
    // The repair also rebuilds the junction — it regains the south arm's
    // ports — so the preview lists the junction's tiles as changed too: the
    // joining signal, seen from the repair direction.
    let cut_state = engine.snapshot();
    let before_junction = cut_state
        .map
        .road_structures
        .iter()
        .find(|structure| structure.is_automatic_junction())
        .expect("the cross keeps its junction through the cut");
    for tile in before_junction.footprint() {
        assert!(preview.changed_tiles.contains(tile));
        assert!(!preview.skipped_tiles.contains(tile));
    }

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: repair,
        preset: RoadPreset::DualBidirectional,
    });
    assert!(result.applied, "the repair should apply: {result:?}");
    assert_eq!(
        engine.snapshot().map,
        whole,
        "dragging back up to the cross restores the tiles"
    );
    assert_eq!(
        engine.snapshot().transit.routes[0].legs,
        line_before,
        "the repair restores the line's original legs"
    );
}

#[test]
fn road_line_contact_with_roundabout_is_rejected_atomically() {
    let mut engine = GameEngine::new();
    let horizontal = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=10).map(|x| point(x, 5)).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(
        horizontal.applied,
        "horizontal fixture should apply: {horizontal:?}"
    );
    let vertical = engine.dispatch(GameIntent::LayRoadLine {
        points: (1..=9).map(|y| point(6, y)).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(
        vertical.applied,
        "vertical fixture should apply: {vertical:?}"
    );
    let placed = engine.dispatch(GameIntent::PlaceRoundabout {
        origin: point(5, 4),
        size: RoundaboutSize::Standard3x3,
    });
    assert!(
        placed.applied,
        "roundabout fixture should apply: {placed:?}"
    );

    let before = engine.snapshot();
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: vec![point(6, 4), point(5, 4), point(4, 4), point(3, 4)],
        preset: RoadPreset::TwoWay,
    });

    assert!(!result.applied);
    assert_eq!(engine.snapshot(), before);
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile),
    );
    assert_eq!(engine.snapshot().budget, before.budget);
}

#[test]
fn partial_stroke_skips_invalid_tiles_in_input_order() {
    let state = stroke_fixture_with_budget(ROAD_COST * 2);
    let result = apply_road_mutation(
        &state,
        &RoadMutation::LayRoadLine {
            points: vec![point(2, 2), point(3, 2), point(4, 2), point(5, 2)],
            preset: RoadPreset::TwoWay,
        },
    )
    .unwrap();
    assert_eq!(result.changed_tiles, vec![point(2, 2), point(4, 2)]);
    assert_eq!(result.skipped_tiles, vec![point(3, 2), point(5, 2)]);
    assert_eq!(result.snapshot.budget, state.budget - ROAD_COST * 2);
}

#[test]
fn budget_limited_road_stroke_diverges_only_by_ordered_affordability() {
    let prepared = create_initial_snapshot();
    let mutation = RoadMutation::LayRoadLine {
        points: vec![point(2, 2), point(3, 2), point(4, 2)],
        preset: RoadPreset::TwoWay,
    };
    let standard = apply_road_mutation(
        &snapshot_for_preset(&prepared, EconomyPreset::Standard, ROAD_COST * 2),
        &mutation,
    )
    .expect("standard stroke should partially apply");
    let creative = apply_road_mutation(
        &snapshot_for_preset(&prepared, EconomyPreset::Creative, ROAD_COST * 2),
        &mutation,
    )
    .expect("creative stroke should apply");

    assert_eq!(standard.changed_tiles, vec![point(2, 2), point(3, 2)]);
    assert_eq!(standard.skipped_tiles, vec![point(4, 2)]);
    assert_eq!(standard.cost, ROAD_COST * 2);
    assert_eq!(standard.snapshot.budget, 0);
    assert_eq!(
        creative.changed_tiles,
        vec![point(2, 2), point(3, 2), point(4, 2)]
    );
    assert!(creative.skipped_tiles.is_empty());
    assert_eq!(creative.cost, ROAD_COST * 3);
    assert_eq!(creative.snapshot.budget, ROAD_COST * 2);
}

#[test]
fn duplicate_road_points_contribute_nominal_cost_once() {
    let prepared = create_initial_snapshot();
    let mutation = RoadMutation::LayRoadLine {
        points: vec![point(2, 2), point(2, 2), point(2, 2)],
        preset: RoadPreset::TwoWay,
    };

    for preset in [EconomyPreset::Standard, EconomyPreset::Creative] {
        let budget = ROAD_COST;
        let result =
            apply_road_mutation(&snapshot_for_preset(&prepared, preset, budget), &mutation)
                .expect("duplicate stroke should author its unique tile once");

        assert_eq!(result.changed_tiles, vec![point(2, 2)]);
        assert!(result.skipped_tiles.is_empty());
        assert_eq!(result.cost, ROAD_COST);
        assert_eq!(
            result.snapshot.budget,
            if preset == EconomyPreset::Standard {
                0
            } else {
                budget
            }
        );
    }
}

#[test]
fn dual_bidirectional_overlapping_carriageways_charge_each_new_tile_once() {
    let prepared = create_initial_snapshot();
    let mutation = RoadMutation::LayRoadLine {
        // The reverse east-bound carriageway is shifted north, so its middle
        // point overlaps the final forward-carriageway point at (4, 2).
        points: vec![point(3, 3), point(4, 3), point(4, 2)],
        preset: RoadPreset::DualBidirectional,
    };

    for preset in [EconomyPreset::Standard, EconomyPreset::Creative] {
        let budget = ROAD_COST * 5;
        let result =
            apply_road_mutation(&snapshot_for_preset(&prepared, preset, budget), &mutation)
                .expect("overlapping dual stroke should apply");

        assert_eq!(result.cost, ROAD_COST * 5);
        assert_eq!(
            result.snapshot.budget,
            if preset == EconomyPreset::Standard {
                0
            } else {
                budget
            }
        );
    }
}

#[test]
fn fully_skipped_paired_stroke_retains_invalid_road_stroke() {
    let mut prepared = create_initial_snapshot();
    prepared.map.tile_mut(point(2, 2)).unwrap().kind = "blocked".to_string();
    let mutation = RoadMutation::LayRoadLine {
        points: vec![point(2, 2)],
        preset: RoadPreset::TwoWay,
    };

    for preset in [EconomyPreset::Standard, EconomyPreset::Creative] {
        let state = snapshot_for_preset(&prepared, preset, ROAD_COST);
        let rejection = match apply_road_mutation(&state, &mutation) {
            Ok(_) => panic!("fully skipped stroke should reject"),
            Err(rejection) => rejection,
        };
        assert_eq!(rejection.code, RejectionCode::InvalidRoadStroke);
        assert_eq!(rejection.context.point, Some(point(2, 2)));
    }
}

#[test]
fn single_road_is_budget_first_in_standard_and_geometry_first_in_creative() {
    let prepared = create_initial_snapshot();
    let mut standard = GameEngine::from_snapshot(snapshot_for_preset(
        &prepared,
        EconomyPreset::Standard,
        ROAD_COST - 1,
    ))
    .expect("standard fixture snapshot should be valid");
    let mut creative = GameEngine::from_snapshot(snapshot_for_preset(
        &prepared,
        EconomyPreset::Creative,
        ROAD_COST - 1,
    ))
    .expect("creative fixture snapshot should be valid");
    let standard_before = standard.snapshot();
    let creative_before = creative.snapshot();
    let standard_topology = standard.road_topology_for_test().clone();
    let creative_topology = creative.road_topology_for_test().clone();

    let standard_result = standard.dispatch(GameIntent::LayRoad {
        point: point(-1, 0),
    });
    let creative_result = creative.dispatch(GameIntent::LayRoad {
        point: point(-1, 0),
    });
    let standard_rejection = standard_result.rejection.expect("standard rejection");
    let creative_rejection = creative_result.rejection.expect("creative rejection");

    assert_eq!(standard_rejection.code, RejectionCode::InsufficientBudget);
    assert_eq!(standard_rejection.context.required_budget, Some(ROAD_COST));
    assert_eq!(
        standard_rejection.context.available_budget,
        Some(ROAD_COST - 1)
    );
    assert_eq!(creative_rejection.code, RejectionCode::OutOfBounds);
    assert_eq!(creative_rejection.context.point, Some(point(-1, 0)));
    assert_eq!(standard.snapshot(), standard_before);
    assert_eq!(creative.snapshot(), creative_before);
    assert_eq!(standard.road_topology_for_test(), &standard_topology);
    assert_eq!(creative.road_topology_for_test(), &creative_topology);
}

#[test]
fn laying_a_road_against_an_automatic_junction_extends_its_ports() {
    let (mut engine, _junction_id) = crossing_engine();
    // Drop the north arm, then re-lay one approach tile against the junction.
    remove_points(&mut engine, &[point(14, 7), point(15, 7)]);
    let after_removal = engine
        .snapshot()
        .map
        .road_structures
        .iter()
        .find(|structure| structure.is_automatic_junction())
        .map(|structure| structure.ports().len());

    let result = engine.dispatch(GameIntent::LayRoad {
        point: point(14, 7),
    });
    assert!(result.applied, "{result:?}");
    let after_snapshot = engine.snapshot();
    let junction = after_snapshot
        .map
        .road_structures
        .iter()
        .find(|structure| structure.is_automatic_junction())
        .expect("junction should still exist or regenerate with the new arm");
    let after_ports = junction.ports().len();
    assert!(
        after_ports >= after_removal.unwrap_or(0),
        "re-laid approach must connect into the junction (after_removal={after_removal:?}, after={after_ports})"
    );
    assert!(
        junction
            .port_keys()
            .contains(&(point(14, 8), Heading::North)),
        "re-laid approach must restore the north-facing port adjoining (14, 7), got {:?}",
        junction.port_keys()
    );
    assert!(after_snapshot
        .map
        .tile(point(14, 7))
        .unwrap()
        .road_connections
        .contains(&Heading::South));
    assert_reciprocal_connections(&after_snapshot.map);
}

#[test]
fn single_point_road_connects_only_neighbor_endpoints() {
    let state = isolated_parallel_lane_fixture();
    let result =
        apply_road_mutation(&state, &RoadMutation::LayRoad { point: point(5, 5) }).unwrap();
    assert_eq!(
        tile(&result.snapshot, point(5, 5)).road_connections,
        vec![Heading::East, Heading::West]
    );
    assert!(tile(&result.snapshot, point(5, 6))
        .road_connections
        .iter()
        .all(|edge| *edge != Heading::North));
    assert_reciprocal_connections(&result.snapshot.map);
}

#[test]
fn unrelated_structure_ownership_is_independent_of_tile_kind() {
    let mut state = create_initial_snapshot();
    let structure_point = point(1, 1);
    state
        .map
        .tile_mut(structure_point)
        .expect("fixture tile exists")
        .road_structure_id = Some("roundabout-fixture".to_string());
    state.map.road_structures.push(RoadStructure::Roundabout {
        id: "roundabout-fixture".to_string(),
        origin: structure_point,
        size: RoundaboutSize::Compact2x2,
        footprint: vec![structure_point],
        ports: Vec::new(),
    });

    let result =
        apply_road_mutation(&state, &RoadMutation::LayRoad { point: point(2, 2) }).unwrap();

    assert_eq!(
        result
            .snapshot
            .map
            .tile(structure_point)
            .unwrap()
            .road_structure_id
            .as_deref(),
        Some("roundabout-fixture")
    );
}

#[test]
fn direction_cycle_visits_only_the_connected_axis() {
    let mut engine = blank_engine();
    let horizontal = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=10).map(|x| point(x, 5)).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(horizontal.applied, "horizontal fixture: {horizontal:?}");

    let mid = point(5, 5);
    for expected in [Some(Heading::East), Some(Heading::West), None] {
        let result = engine.dispatch(GameIntent::CycleRoadDirection { point: mid });
        assert!(result.applied, "cycle should apply: {result:?}");
        assert_eq!(engine.snapshot().map.tile(mid).unwrap().one_way, expected);
    }

    let vertical = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=10).map(|y| point(14, y)).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(vertical.applied, "vertical fixture: {vertical:?}");

    let mid = point(14, 6);
    for expected in [Some(Heading::North), Some(Heading::South), None] {
        let result = engine.dispatch(GameIntent::CycleRoadDirection { point: mid });
        assert!(result.applied, "cycle should apply: {result:?}");
        assert_eq!(engine.snapshot().map.tile(mid).unwrap().one_way, expected);
    }
}

#[test]
fn direction_cycle_on_a_degree_one_dead_end_uses_its_axis() {
    let mut engine = blank_engine();
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=10).map(|x| point(x, 5)).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(result.applied, "fixture: {result:?}");

    let dead_end = point(10, 5);
    assert_eq!(
        engine
            .snapshot()
            .map
            .tile(dead_end)
            .unwrap()
            .road_connections,
        vec![Heading::West]
    );
    for expected in [Some(Heading::East), Some(Heading::West), None] {
        let result = engine.dispatch(GameIntent::CycleRoadDirection { point: dead_end });
        assert!(result.applied, "cycle should apply: {result:?}");
        assert_eq!(
            engine.snapshot().map.tile(dead_end).unwrap().one_way,
            expected
        );
    }
}

#[test]
fn direction_cycle_corrects_an_off_axis_heading_to_two_way() {
    let mut engine = blank_engine();
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=10).map(|x| point(x, 5)).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(result.applied, "fixture: {result:?}");

    let mut state = engine.snapshot();
    state.map.tile_mut(point(5, 5)).unwrap().one_way = Some(Heading::North);

    let result = apply_road_mutation(
        &state,
        &RoadMutation::CycleRoadDirection { point: point(5, 5) },
    )
    .expect("off-axis cycle applies");

    assert_eq!(result.snapshot.map.tile(point(5, 5)).unwrap().one_way, None);
    assert_eq!(result.changed_tiles, vec![point(5, 5)]);
}

#[test]
fn direction_cycle_rejects_corner_mixed_axis_and_isolated_tiles() {
    let mut engine = blank_engine();
    let ring = engine.dispatch(GameIntent::LayRoadLine {
        points: vec![point(5, 5), point(6, 5), point(6, 6), point(5, 6)],
        preset: RoadPreset::TwoWay,
    });
    assert!(ring.applied, "ring fixture: {ring:?}");
    let lone = engine.dispatch(GameIntent::LayRoad { point: point(9, 9) });
    assert!(lone.applied, "isolated fixture: {lone:?}");

    for target in [point(5, 5), point(9, 9)] {
        let before = engine.snapshot();
        let result = engine.dispatch(GameIntent::CycleRoadDirection { point: target });
        assert!(!result.applied);
        assert_eq!(
            result.rejection.as_ref().map(|rejection| &rejection.code),
            Some(&RejectionCode::RoadDirectionNeedsStraightRoad),
        );
        assert_eq!(result.rejection.unwrap().context.point, Some(target));
        assert_eq!(engine.snapshot(), before);
    }
}

#[test]
fn direction_cycle_rejects_non_road_and_missing_tiles() {
    let mut engine = blank_engine();
    let empty = engine.dispatch(GameIntent::CycleRoadDirection { point: point(3, 3) });
    assert!(!empty.applied);
    assert_eq!(
        empty.rejection.map(|rejection| rejection.code),
        Some(RejectionCode::RoadRequired)
    );

    let missing = engine.dispatch(GameIntent::CycleRoadDirection {
        point: point(-1, 0),
    });
    assert!(!missing.applied);
    assert_eq!(
        missing.rejection.map(|rejection| rejection.code),
        Some(RejectionCode::OutOfBounds)
    );
}

#[test]
fn direction_cycle_preview_matches_commit_on_axis_and_rejection() {
    let mut engine = blank_engine();
    let ring = engine.dispatch(GameIntent::LayRoadLine {
        points: vec![point(5, 5), point(6, 5), point(6, 6), point(5, 6)],
        preset: RoadPreset::TwoWay,
    });
    assert!(ring.applied, "ring fixture: {ring:?}");
    let line = engine.dispatch(GameIntent::LayRoadLine {
        points: (2..=10).map(|x| point(x, 9)).collect(),
        preset: RoadPreset::TwoWay,
    });
    assert!(line.applied, "line fixture: {line:?}");

    let mutation = RoadMutation::CycleRoadDirection { point: point(5, 5) };
    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation,
        generation: 7,
    });
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::RoadDirectionNeedsStraightRoad),
    );
    let before = engine.snapshot();
    let committed = engine.dispatch(GameIntent::CycleRoadDirection { point: point(5, 5) });
    assert!(!committed.applied);
    assert_eq!(committed.rejection, preview.rejection);
    assert_eq!(engine.snapshot(), before);

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::CycleRoadDirection { point: point(5, 9) },
        generation: 8,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(preview.changed_tiles, vec![point(5, 9)]);
    let committed = engine.dispatch(GameIntent::CycleRoadDirection { point: point(5, 9) });
    assert!(committed.applied);
    assert_eq!(
        engine.snapshot().map.tile(point(5, 9)).unwrap().one_way,
        Some(Heading::East),
    );
}

#[test]
fn track_line_preview_and_commit_agree_on_tiles_and_cost() {
    let mut engine = blank_engine();
    let points = vec![point(2, 2), point(3, 2), point(4, 2)];

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayTrackLine {
            points: points.clone(),
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(preview.changed_tiles, points);
    assert_eq!(preview.cost, TRACK_COST * 3);
    assert!(preview.skipped_tiles.is_empty());
    assert!(preview.warnings.is_empty());
    assert!(preview.authored_tiles.is_empty());

    let before_budget = engine.snapshot().budget;
    let committed = engine.dispatch(GameIntent::LayTrackLine {
        points: points.clone(),
    });
    assert!(committed.applied, "{committed:?}");
    let after = engine.snapshot();
    assert_eq!(after.budget, before_budget - TRACK_COST * 3);
    for point in &points {
        assert!(after.map.tile(*point).unwrap().has_track);
    }
}

#[test]
fn track_over_road_level_crossing_authors_no_road_tiles() {
    let mut engine = blank_engine();
    let road_points = vec![point(3, 4), point(4, 4), point(5, 4)];
    let laid = engine.dispatch(GameIntent::LayRoadLine {
        points: road_points.clone(),
        preset: RoadPreset::TwoWay,
    });
    assert!(laid.applied, "road fixture: {laid:?}");

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayTrackLine {
            points: road_points.clone(),
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(preview.changed_tiles, road_points);
    assert!(preview.authored_tiles.is_empty());
    assert_eq!(preview.cost, TRACK_COST * 3);

    let committed = engine.dispatch(GameIntent::LayTrackLine {
        points: road_points.clone(),
    });
    assert!(committed.applied, "{committed:?}");
    let after = engine.snapshot();
    for point in &road_points {
        let tile = after.map.tile(*point).unwrap();
        assert!(tile.has_track);
        assert_eq!(tile.kind, "road");
    }
}

#[test]
fn blocked_track_stroke_warns_only_the_blocked_tiles() {
    let mut engine = blank_engine();
    let placed = engine.dispatch(GameIntent::PlaceRoundabout {
        origin: point(3, 2),
        size: RoundaboutSize::Compact2x2,
    });
    assert!(placed.applied, "roundabout fixture: {placed:?}");
    let points = vec![point(2, 2), point(3, 2), point(4, 2)];

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayTrackLine {
            points: points.clone(),
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(preview.changed_tiles, vec![point(2, 2)]);
    assert_eq!(preview.skipped_tiles, vec![point(3, 2), point(4, 2)]);
    assert_eq!(preview.cost, TRACK_COST);
    let blocked = preview
        .warnings
        .iter()
        .find(|warning| warning.code == WarningCode::TilesBlocked)
        .expect("partial stroke should warn about the blocked tiles");
    assert_eq!(blocked.context.footprint, vec![point(3, 2), point(4, 2)]);
    assert!(preview
        .warnings
        .iter()
        .all(|warning| warning.code != WarningCode::TilesUnaffordable));

    let committed = engine.dispatch(GameIntent::LayTrackLine { points });
    assert!(committed.applied, "{committed:?}");
    let after = engine.snapshot();
    assert!(after.map.tile(point(2, 2)).unwrap().has_track);
    assert!(!after.map.tile(point(3, 2)).unwrap().has_track);
    assert!(!after.map.tile(point(4, 2)).unwrap().has_track);
}

#[test]
fn blocked_road_stroke_warns_only_the_blocked_tiles() {
    let mut engine = blank_engine();
    let points = vec![point(2, 2), point(3, 2), point(99, 2)];

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayRoadLine {
            points: points.clone(),
            preset: RoadPreset::TwoWay,
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(preview.changed_tiles, vec![point(2, 2), point(3, 2)]);
    assert_eq!(preview.skipped_tiles, vec![point(99, 2)]);
    assert_eq!(preview.cost, ROAD_COST * 2);
    let blocked = preview
        .warnings
        .iter()
        .find(|warning| warning.code == WarningCode::TilesBlocked)
        .expect("partial stroke should warn about the blocked tile");
    assert_eq!(blocked.context.footprint, vec![point(99, 2)]);
    assert!(preview
        .warnings
        .iter()
        .all(|warning| warning.code != WarningCode::TilesUnaffordable));

    let before_budget = engine.snapshot().budget;
    let committed = engine.dispatch(GameIntent::LayRoadLine {
        points,
        preset: RoadPreset::TwoWay,
    });
    assert!(committed.applied, "{committed:?}");
    let after = engine.snapshot();
    assert_eq!(after.budget, before_budget - preview.cost);
    assert_eq!(
        after
            .map
            .tiles
            .iter()
            .filter(|tile| tile.kind == "road")
            .count(),
        preview.changed_tiles.len()
    );
    for changed in &preview.changed_tiles {
        assert_eq!(after.map.tile(*changed).unwrap().kind, "road");
    }
    for skipped in &preview.skipped_tiles {
        assert!(after.map.tile(*skipped).is_none());
    }
}

#[test]
fn existing_track_is_a_harmless_skip_not_a_blocked_cause() {
    let mut engine = blank_engine();
    let laid = engine.dispatch(GameIntent::LayTrack { point: point(2, 2) });
    assert!(laid.applied, "track fixture: {laid:?}");

    let points = vec![point(2, 2), point(3, 2), point(4, 2)];
    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayTrackLine {
            points: points.clone(),
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(preview.changed_tiles, vec![point(3, 2), point(4, 2)]);
    assert_eq!(preview.skipped_tiles, vec![point(2, 2)]);
    assert!(preview.warnings.is_empty());
}

#[test]
fn a_blocked_tile_that_gains_an_approach_port_still_reports_its_cause() {
    let mut engine = blank_engine();
    let placed = engine.dispatch(GameIntent::PlaceRoundabout {
        origin: point(3, 3),
        size: RoundaboutSize::Compact2x2,
    });
    assert!(placed.applied, "roundabout fixture: {placed:?}");

    let points = vec![point(2, 2), point(3, 2), point(3, 3)];
    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayRoadLine {
            points: points.clone(),
            preset: RoadPreset::TwoWay,
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(
        preview.changed_tiles,
        vec![point(2, 2), point(3, 2), point(3, 3)]
    );
    assert!(preview.skipped_tiles.is_empty());
    let blocked = preview
        .warnings
        .iter()
        .find(|warning| warning.code == WarningCode::TilesBlocked)
        .expect("roundabout-owned skip should warn even when the tile changes");
    assert_eq!(blocked.context.footprint, vec![point(3, 3)]);
}

#[test]
fn existing_road_is_a_harmless_skip_not_a_blocked_cause() {
    let mut engine = blank_engine();
    let laid = engine.dispatch(GameIntent::LayRoadLine {
        points: vec![point(2, 2), point(3, 2)],
        preset: RoadPreset::TwoWay,
    });
    assert!(laid.applied, "road fixture: {laid:?}");

    let points = vec![point(2, 2), point(3, 2), point(3, 3)];
    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayRoadLine {
            points: points.clone(),
            preset: RoadPreset::TwoWay,
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(preview.changed_tiles, vec![point(3, 2), point(3, 3)]);
    assert_eq!(preview.skipped_tiles, vec![point(2, 2)]);
    assert!(preview.warnings.is_empty());
}

#[test]
fn fully_skipped_track_stroke_is_a_no_op_not_a_rejection() {
    // Every requested tile already carries track: same harmless skip the line
    // applies per tile mid-stroke — never a rejection, a warning, or a charge.
    let mut engine = blank_engine();
    for point in [point(2, 2), point(3, 2)] {
        let laid = engine.dispatch(GameIntent::LayTrack { point });
        assert!(laid.applied, "track fixture: {laid:?}");
    }
    let points = vec![point(2, 2), point(3, 2)];

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayTrackLine {
            points: points.clone(),
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert!(preview.changed_tiles.is_empty());
    assert_eq!(preview.skipped_tiles, points);
    assert_eq!(preview.cost, 0);
    assert!(preview.warnings.is_empty());

    let committed = engine.dispatch(GameIntent::LayTrackLine {
        points: points.clone(),
    });
    assert!(!committed.applied);
    assert_eq!(committed.rejection, None);
}

#[test]
fn single_track_tile_on_existing_track_is_a_no_op() {
    // Single-tile parity with the line stroke: already-laid track is skipped
    // instead of rejected, matching "already-built tiles never warn".
    let mut engine = blank_engine();
    let laid = engine.dispatch(GameIntent::LayTrack { point: point(2, 2) });
    assert!(laid.applied, "track fixture: {laid:?}");

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayTrack { point: point(2, 2) },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert!(preview.changed_tiles.is_empty());
    assert_eq!(preview.skipped_tiles, vec![point(2, 2)]);
    assert_eq!(preview.cost, 0);

    let committed = engine.dispatch(GameIntent::LayTrack { point: point(2, 2) });
    assert!(!committed.applied);
    assert_eq!(committed.rejection, None);
}
