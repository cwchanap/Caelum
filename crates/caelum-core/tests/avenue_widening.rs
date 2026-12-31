use caelum_core::clock::GAME_DAY_SECONDS;
use caelum_core::model::{
    GameSnapshot, Heading, MovementKind, PathGeometry, Point, RouteLegKind, RouteLegStatus,
    ServicePattern, TransitMode, TripPosition,
};
use caelum_core::road::RoadMutation;
use caelum_core::transit::ROAD_COST;
use caelum_core::{
    GameEngine, GameIntent, RejectionCode, RoadMutationPreviewRequest, RoadPreset, RouteImpactKind,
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

fn dispatch(engine: &mut GameEngine, intent: GameIntent) {
    let result = engine.dispatch(intent);
    assert!(
        result.applied,
        "fixture dispatch should apply: rejection={:?}",
        result.rejection
    );
}

fn lay(engine: &mut GameEngine, points: Vec<Point>, preset: RoadPreset) {
    dispatch(engine, GameIntent::LayRoadLine { points, preset });
}

fn lay_street(engine: &mut GameEngine, y: i32) {
    lay(
        engine,
        (3..=24).map(|x| point(x, y)).collect(),
        RoadPreset::TwoWay,
    );
}

fn widen_stroke(x_range: std::ops::RangeInclusive<i32>, y: i32) -> RoadMutation {
    RoadMutation::LayRoadLine {
        points: x_range.map(|x| point(x, y)).collect(),
        preset: RoadPreset::DualBidirectional,
    }
}

fn preview(
    engine: &GameEngine,
    mutation: RoadMutation,
) -> caelum_core::RoadMutationPreviewResponse {
    engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation,
        generation: 7,
    })
}

fn commit(engine: &mut GameEngine, mutation: RoadMutation) -> caelum_core::GameplayUpdateResult {
    let RoadMutation::LayRoadLine { points, preset } = mutation else {
        panic!("test helper only commits road lines");
    };
    engine.dispatch(GameIntent::LayRoadLine { points, preset })
}

fn tile(snapshot: &GameSnapshot, point: Point) -> &caelum_core::model::Tile {
    snapshot
        .map
        .tile(point)
        .unwrap_or_else(|| panic!("tile {point:?} must exist"))
}

fn assert_map_and_budget_unchanged(engine: &GameEngine, before: &GameSnapshot) {
    assert_eq!(engine.snapshot().map, before.map);
    assert_eq!(engine.snapshot().budget, before.budget);
}

/// Dragging along the empty row beside a street takes that row over: the
/// street becomes one lane and only the new row is charged.
#[test]
fn dragging_along_the_empty_row_widens_the_street_to_that_side() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 5);
    let before = engine.snapshot();
    let stroke = widen_stroke(10..=18, 6);

    let preview = preview(&engine, stroke.clone());
    assert_eq!(preview.rejection, None, "preview: {:?}", preview.rejection);
    // Nine new lane tiles on the dragged row; the street row is reused free.
    assert_eq!(preview.cost, 9 * ROAD_COST);

    let result = commit(&mut engine, stroke);
    assert!(result.applied, "widening should apply: {result:?}");
    let after = engine.snapshot();
    assert_eq!(after.budget, before.budget - 9 * ROAD_COST);

    // The dragged row y=6 is the new eastbound lane; the street row y=5 is
    // now the westbound lane. Row y=4 stays empty: the side picked is the
    // dragged one. Every widened column is an avenue lane; the two end
    // columns merge back into the two-way street (narrowings), so only the
    // interior carries a one-way arrow.
    for x in 10..=18 {
        assert!(
            tile(&after, point(x, 5)).avenue_side.is_some()
                && tile(&after, point(x, 6)).avenue_side.is_some(),
            "both lanes carry an avenue side at x={x}"
        );
        assert!(
            tile(&after, point(x, 4)).kind != "road",
            "the far side stays empty at x={x}"
        );
    }
    for x in 12..=16 {
        assert_eq!(
            tile(&after, point(x, 6)).one_way,
            Some(Heading::East),
            "new eastbound lane at x={x}"
        );
        assert_eq!(
            tile(&after, point(x, 5)).one_way,
            Some(Heading::West),
            "taken-over westbound lane at x={x}"
        );
    }
    // The street continues two-way past the widened piece.
    assert_eq!(tile(&after, point(9, 5)).one_way, None);
    assert_eq!(tile(&after, point(19, 5)).one_way, None);
}

/// Dragging along the street row itself widens to the other side: the
/// street becomes the forward lane and the new row sits north of it.
#[test]
fn dragging_along_the_street_row_widens_to_the_far_side() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 5);

    let result = commit(&mut engine, widen_stroke(10..=18, 5));
    assert!(result.applied, "widening should apply: {result:?}");
    let after = engine.snapshot();
    // Interior columns carry the arrows; the end columns are the narrowings
    // where the lanes fold back into the two-way street.
    for x in 12..=16 {
        assert_eq!(
            tile(&after, point(x, 5)).one_way,
            Some(Heading::East),
            "taken-over eastbound lane at x={x}"
        );
        assert_eq!(
            tile(&after, point(x, 4)).one_way,
            Some(Heading::West),
            "new westbound lane at x={x}"
        );
    }
}

/// Side streets crossing the widened street stay joined through the avenue.
#[test]
fn widening_across_side_streets_keeps_them_joined() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 5);
    lay(
        &mut engine,
        (3..=8).map(|y| point(10, y)).collect(),
        RoadPreset::TwoWay,
    );

    let preview = preview(&engine, widen_stroke(8..=14, 6));
    assert_eq!(preview.rejection, None, "preview: {:?}", preview.rejection);
    let result = commit(&mut engine, widen_stroke(8..=14, 6));
    assert!(result.applied, "widening across a side street: {result:?}");

    let after = engine.snapshot();
    // The side street's tiles inside both rows are junction tiles now.
    for point in [point(10, 5), point(10, 6)] {
        let tile = tile(&after, point);
        assert!(
            tile.road_structure_id.is_some(),
            "side street crossing {point:?} must be a junction, got {tile:?}"
        );
    }
    // Lanes on either side of the crossing still pair into the avenue.
    assert!(tile(&after, point(9, 5)).avenue_side.is_some());
    assert!(tile(&after, point(11, 5)).avenue_side.is_some());
}

/// The stroke may run right up to a crossing without taking it.
#[test]
fn widening_up_to_a_crossing_applies() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 5);
    // A two-way street crossing the old street at x=18: a junction already
    // stands at (18,5).
    lay(
        &mut engine,
        (3..=8).map(|y| point(18, y)).collect(),
        RoadPreset::TwoWay,
    );

    let preview = preview(&engine, widen_stroke(10..=17, 6));
    assert_eq!(preview.rejection, None, "preview: {:?}", preview.rejection);
    let result = commit(&mut engine, widen_stroke(10..=17, 6));
    assert!(result.applied, "widening up to a crossing: {result:?}");
    let after = engine.snapshot();
    // x=14 is interior to the widened piece (x=10 and x=17 are the ends).
    assert_eq!(tile(&after, point(14, 5)).one_way, Some(Heading::West));
    assert_eq!(tile(&after, point(14, 6)).one_way, Some(Heading::East));
}

/// A street corner may be the end of the stroke: it becomes a junction and
/// both directions stay connected.
#[test]
fn widening_up_to_a_street_corner_applies() {
    let mut engine = blank_engine();
    // L-shaped street: horizontal arm y=5 x3..=12, vertical arm x=12 y5..=9.
    lay(
        &mut engine,
        (3..=12).map(|x| point(x, 5)).collect(),
        RoadPreset::TwoWay,
    );
    lay(
        &mut engine,
        (6..=9).map(|y| point(12, y)).collect(),
        RoadPreset::TwoWay,
    );

    let preview = preview(&engine, widen_stroke(8..=12, 6));
    assert_eq!(preview.rejection, None, "preview: {:?}", preview.rejection);
    let result = commit(&mut engine, widen_stroke(8..=12, 6));
    assert!(result.applied, "widening up to a corner: {result:?}");
    let after = engine.snapshot();
    // The corner becomes a junction — never an avenue lane — and both
    // directions stay connected through it.
    for point in [point(12, 5), point(12, 6)] {
        let tile = tile(&after, point);
        assert!(
            tile.road_structure_id.is_some(),
            "corner tile {point:?} must be a junction, got {tile:?}"
        );
        assert!(
            tile.avenue_side.is_none(),
            "a junction carries no avenue side: {tile:?}"
        );
    }
}

/// A side street that meets only the new row joins the widened piece: it
/// ends below the dragged row and never touches the street row.
#[test]
fn widening_up_to_a_side_street_meeting_only_the_new_row_applies() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 5);
    // Vertical street x=15 running y=7..=10 — its north end stops one tile
    // below the new row y=6 and it never reaches the street row y=5.
    lay(
        &mut engine,
        (7..=10).map(|y| point(15, y)).collect(),
        RoadPreset::TwoWay,
    );

    // The stroke ends at x=15 — exactly where the side street meets the
    // new row — so the junction lands on the stroke's endpoint.
    let stroke = widen_stroke(8..=15, 6);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(preview.rejection, None, "preview: {:?}", preview.rejection);
    // The preview works out the junction the side street will form: one
    // automatic junction whose footprint covers both row ends.
    assert!(
        preview.generated_structures.iter().any(|structure| {
            structure.is_automatic_junction()
                && structure.footprint().contains(&point(15, 5))
                && structure.footprint().contains(&point(15, 6))
        }),
        "preview must plan one junction over both row ends: {:?}",
        preview.generated_structures
    );

    let result = commit(&mut engine, stroke);
    assert!(result.applied, "widening up to the side street: {result:?}");
    let after = engine.snapshot();
    // The stroke's endpoint joins the side street through ONE automatic
    // junction covering both row ends: (15,5) and (15,6) share a structure
    // id and connect to each other reciprocally.
    let old_end = tile(&after, point(15, 5));
    let new_end = tile(&after, point(15, 6));
    let junction_id = old_end
        .road_structure_id
        .clone()
        .expect("(15,5) must carry a junction id");
    assert_eq!(
        new_end.road_structure_id.as_deref(),
        Some(junction_id.as_str()),
        "(15,6) must share the junction: {new_end:?}"
    );
    assert!(
        after.map.road_structures.iter().any(|structure| {
            structure.is_automatic_junction() && structure.id() == junction_id
        }),
        "the shared structure must be an automatic junction"
    );
    assert!(
        old_end.road_connections.contains(&Heading::South)
            && new_end.road_connections.contains(&Heading::North),
        "the two junction tiles must connect to each other: {old_end:?} / {new_end:?}"
    );
    // The new row's end reaches the side street through the same junction.
    assert!(
        new_end.road_connections.contains(&Heading::South),
        "the junction must reach the side street: {new_end:?}"
    );
    let stub = tile(&after, point(15, 7));
    assert!(
        stub.road_connections.contains(&Heading::North),
        "the side street's end must reach the new row: {stub:?}"
    );
}

/// A stop in either row refuses the whole stroke, in preview and commit,
/// leaving map and budget untouched.
#[test]
fn a_stop_in_one_row_refuses_the_whole_stroke() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 5);
    dispatch(
        &mut engine,
        GameIntent::AddBusStop {
            point: point(12, 6),
        },
    );
    let before = engine.snapshot();

    let stroke = widen_stroke(10..=14, 6);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile),
        "preview rejection: {:?}",
        preview.rejection
    );
    assert_eq!(
        preview
            .rejection
            .as_ref()
            .and_then(|r| r.context.blocked_reason),
        Some(caelum_core::BlockedTileReason::BusStop),
    );

    let result = commit(&mut engine, stroke);
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
    assert_map_and_budget_unchanged(&engine, &before);
}

/// Too little money refuses the whole stroke with the price of every new
/// tile, not the tiles that happened to fit.
#[test]
fn too_little_money_refuses_the_whole_stroke_with_the_full_price() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 5);
    engine.set_budget_for_test(500);
    let before = engine.snapshot();

    let stroke = widen_stroke(10..=18, 6);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::InsufficientBudget),
        "preview rejection: {:?}",
        preview.rejection
    );
    assert_eq!(
        preview
            .rejection
            .as_ref()
            .and_then(|r| r.context.required_budget),
        Some(9 * ROAD_COST),
        "the whole stroke is priced, not the affordable prefix"
    );
    assert_eq!(preview.cost, 9 * ROAD_COST);

    let result = commit(&mut engine, stroke);
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
    assert_map_and_budget_unchanged(&engine, &before);
}

/// A second row that falls outside the map refuses the stroke.
#[test]
fn a_row_outside_the_map_refuses_the_whole_stroke() {
    let mut engine = blank_engine();
    // Street on y=1; dragging along y=0 puts the reverse row at y=-1.
    lay_street(&mut engine, 1);
    let before = engine.snapshot();

    let stroke = widen_stroke(10..=14, 0);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::OutOfBounds),
        "preview rejection: {:?}",
        preview.rejection
    );

    let result = commit(&mut engine, stroke);
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
    assert_map_and_budget_unchanged(&engine, &before);
}

/// The reverse construction order of the shadowed-middle-lane regression:
/// the side street already ends where the new reverse row will run. D4
/// explicitly allows this three-tile middle-side-street shape, so widening
/// must apply and the junction-shadowed middle lane must finish as avenue.
#[test]
fn widening_three_tiles_across_an_existing_middle_side_street_applies() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 7);
    lay(
        &mut engine,
        (1..=6).map(|y| point(11, y)).collect(),
        RoadPreset::TwoWay,
    );

    let stroke = widen_stroke(10..=12, 7);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(
        preview.rejection, None,
        "preview must accept the three-tile widening"
    );
    let result = commit(&mut engine, stroke);
    assert!(result.applied, "widening should apply: {result:?}");

    assert!(
        tile(&engine.snapshot(), point(11, 6))
            .road_structure_id
            .is_some(),
        "the side street must junction only the reverse row"
    );
    assert_eq!(
        tile(&engine.snapshot(), point(11, 7)).avenue_side,
        Some(Heading::North),
        "the shadowed middle lane keeps its avenue side"
    );
}

/// Two tiles between two street continuations leave no room to narrow:
/// both ends need at least one tile of avenue lane behind them.
#[test]
fn two_tiles_between_streets_refuses_with_no_room_to_narrow() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 5);
    let before = engine.snapshot();

    let stroke = widen_stroke(10..=11, 6);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::NoRoomToNarrow),
        "preview rejection: {:?}",
        preview.rejection
    );

    let result = commit(&mut engine, stroke);
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
    assert_map_and_budget_unchanged(&engine, &before);
}

/// Review reproduction: a two-tile widening at a street's dead end leaves the
/// taken-over end as a one-way lane with no turnaround behind it. Refuse the
/// stroke before charging so the shuttle and its road access survive.
#[test]
fn short_widening_at_a_street_dead_end_refuses_with_no_room_to_narrow() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (3..=20).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    dispatch(&mut engine, GameIntent::AddBusStop { point: point(3, 6) });
    dispatch(
        &mut engine,
        GameIntent::AddBusStop {
            point: point(16, 6),
        },
    );
    dispatch(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Shuttle,
            waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
        },
    );
    let before = engine.snapshot();

    let stroke = widen_stroke(3..=4, 8);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::NoRoomToNarrow),
        "preview rejection: {:?}",
        preview.rejection
    );

    let result = commit(&mut engine, stroke);
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
    assert_map_and_budget_unchanged(&engine, &before);
    let after = engine.snapshot();
    let route = after
        .transit
        .routes
        .iter()
        .find(|route| route.id == "route-001")
        .expect("fixture route");
    assert!(
        !route.path_broken
            && route
                .legs
                .iter()
                .all(|leg| leg.status == RouteLegStatus::Connected),
        "the refused stroke must preserve the shuttle: {:?}",
        route.legs
    );
}

/// Old streets in both rows would each lose a direction: refused.
#[test]
fn old_streets_in_both_rows_refuses_the_whole_stroke() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 5);
    lay_street(&mut engine, 6);
    let before = engine.snapshot();

    let stroke = widen_stroke(10..=14, 6);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile),
        "preview rejection: {:?}",
        preview.rejection
    );

    let result = commit(&mut engine, stroke);
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
    assert_map_and_budget_unchanged(&engine, &before);
}

/// A lane of another avenue is never taken: the stroke is refused.
#[test]
fn a_lane_of_another_avenue_refuses_the_whole_stroke() {
    let mut engine = blank_engine();
    // Avenue rows y=4 (westbound) + y=5 (eastbound).
    lay(
        &mut engine,
        (3..=24).map(|x| point(x, 5)).collect(),
        RoadPreset::DualBidirectional,
    );
    lay_street(&mut engine, 7);
    let before = engine.snapshot();

    // Dragging along y=6 puts rows y=6 + y=5; y=5's eastbound lane is the
    // other avenue's and mismatches the westbound row.
    let stroke = widen_stroke(10..=14, 6);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile),
        "preview rejection: {:?}",
        preview.rejection
    );

    let result = commit(&mut engine, stroke);
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
    assert_map_and_budget_unchanged(&engine, &before);
}

/// A stroke that is both blocked and too expensive reports the block.
#[test]
fn a_blocked_and_expensive_stroke_reports_the_block() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 5);
    dispatch(
        &mut engine,
        GameIntent::AddBusStop {
            point: point(12, 6),
        },
    );
    engine.set_budget_for_test(100);
    let before = engine.snapshot();

    let stroke = widen_stroke(10..=14, 6);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile),
        "the block wins over the price: {:?}",
        preview.rejection
    );

    let result = commit(&mut engine, stroke);
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
    assert_map_and_budget_unchanged(&engine, &before);
}

/// A stroke with no room to narrow never asks for money.
#[test]
fn a_stroke_with_no_room_to_narrow_never_asks_for_money() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 5);
    engine.set_budget_for_test(100);
    let before = engine.snapshot();

    let stroke = widen_stroke(10..=11, 6);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::NoRoomToNarrow),
        "room to narrow wins over the price: {:?}",
        preview.rejection
    );

    let result = commit(&mut engine, stroke);
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
    assert_map_and_budget_unchanged(&engine, &before);
}

/// A bus terminal covers six tiles but stores its stop at one: whichever
/// covered tile blocks the stroke, the cause is the stop.
#[test]
fn a_bus_terminal_in_the_way_reports_a_stop_on_every_tile_it_covers() {
    let mut engine = blank_engine();
    // Road at y=3 gives the terminal its access; the terminal at (2,4)
    // covers x 2..=4, y 4..=5 and stores its stop at the origin (2,4).
    lay(
        &mut engine,
        (1..=8).map(|x| point(x, 3)).collect(),
        RoadPreset::TwoWay,
    );
    let placed = engine.dispatch(GameIntent::PlaceBuilding {
        building_type: "busTerminal".to_string(),
        origin: point(2, 4),
        rotation: 0,
    });
    assert!(placed.applied, "terminal placement: {placed:?}");
    let before = engine.snapshot();

    // Rows y=6 (new) + y=5 (street row); only (4,5) of the footprint is
    // covered by the terminal — and it is not the tile holding the stop.
    let stroke = widen_stroke(4..=9, 6);
    let preview = preview(&engine, stroke.clone());
    let rejection = preview
        .rejection
        .as_ref()
        .expect("the terminal must block the stroke");
    assert_eq!(rejection.code, RejectionCode::BlockedTile);
    assert_eq!(rejection.context.point, Some(point(4, 5)));
    assert_eq!(
        rejection.context.blocked_reason,
        Some(caelum_core::BlockedTileReason::BusStop),
    );

    let result = commit(&mut engine, stroke);
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
    assert_map_and_budget_unchanged(&engine, &before);
}

/// The current vehicle progress triple at one checkpoint.
fn progress_samples(engine: &GameEngine) -> Vec<(usize, usize, f64)> {
    engine
        .snapshot()
        .transit
        .vehicles
        .iter()
        .map(|vehicle| {
            (
                vehicle.itinerary_index,
                vehicle.path_step_index,
                vehicle.step_progress,
            )
        })
        .collect()
}

/// Widening the middle of a street a shuttle runs on charges only the new
/// tiles, an immediate Undo restores the exact map, and widening again lets
/// the shuttle run a full game day still connected. Undo is checked first:
/// it lasts 50 s of game time and a save ends it.
#[test]
fn widening_a_shuttled_street_costs_only_new_tiles_and_undo_restores_the_map() {
    let mut engine = blank_engine();
    lay_street(&mut engine, 5);
    // One stop per end of the street, beside the road.
    let stop_id = |engine: &mut GameEngine, at: Point| -> String {
        dispatch(engine, GameIntent::AddBusStop { point: at });
        engine
            .snapshot()
            .transit
            .stops
            .iter()
            .find(|stop| stop.position == at)
            .map(|stop| stop.id.clone())
            .expect("stop must exist after placement")
    };
    let west = stop_id(&mut engine, point(5, 4));
    let east = stop_id(&mut engine, point(20, 4));
    dispatch(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Shuttle,
            waypoint_ids: vec![west, east],
        },
    );
    for _ in 0..2 {
        dispatch(
            &mut engine,
            GameIntent::AssignVehicle {
                mode: "bus".to_string(),
                line_id: "route-001".to_string(),
            },
        );
    }
    // The engine starts paused and dispatches never advance the clock, so
    // the widen and the undo below cost no game time.

    let street_snapshot = engine.snapshot();
    let widen = widen_stroke(10..=18, 6);

    // The preview prices only the nine new tiles on the dragged row.
    let preview = preview(&engine, widen.clone());
    assert_eq!(preview.rejection, None, "preview: {:?}", preview.rejection);
    assert_eq!(preview.cost, 9 * ROAD_COST);

    let result = commit(&mut engine, widen);
    assert!(result.applied, "widening should apply: {result:?}");
    assert_eq!(
        engine.snapshot().budget,
        street_snapshot.budget - 9 * ROAD_COST,
        "only the new tiles are charged"
    );

    // An immediate Undo restores the exact map the street had.
    let undone = engine.dispatch(GameIntent::UndoLastBuild);
    assert!(undone.applied, "undo should apply: {undone:?}");
    assert_eq!(
        engine.snapshot().map,
        street_snapshot.map,
        "undo restores the exact pre-widening map"
    );
    assert_eq!(engine.snapshot().budget, street_snapshot.budget);

    // Widen again and run the shuttle for a full game day.
    let result = commit(&mut engine, widen_stroke(10..=18, 6));
    assert!(result.applied, "second widening should apply: {result:?}");
    dispatch(&mut engine, GameIntent::SetPaused { paused: false });

    let checkpoints = 10;
    let chunk = GAME_DAY_SECONDS / f64::from(checkpoints);
    let mut samples = vec![progress_samples(&engine)];
    for _ in 0..checkpoints {
        engine.tick(chunk);
        samples.push(progress_samples(&engine));
    }

    let final_state = engine.snapshot();
    let route = final_state
        .transit
        .routes
        .iter()
        .find(|route| route.id == "route-001")
        .expect("fixture route");
    assert!(
        !route.path_broken
            && route
                .legs
                .iter()
                .all(|leg| leg.status == RouteLegStatus::Connected),
        "the shuttle must stay connected after a game day: {:?}",
        route.legs
    );
    assert_eq!(final_state.transit.vehicles.len(), 2);
    for (index, vehicle) in final_state.transit.vehicles.iter().enumerate() {
        let history: Vec<(usize, usize, f64)> =
            samples.iter().map(|sample| sample[index]).collect();
        assert_ne!(
            history[0],
            history[history.len() - 1],
            "vehicle {} must move during the game day: {:?}",
            vehicle.id,
            history
        );
    }
}

/// A lane whose pair position a junction shadows is still an avenue lane:
/// the stroke must neither take it over nor flip its arrow (CAELUM-72 D3).
#[test]
fn a_lane_shadowed_by_a_junction_is_never_taken_over() {
    let mut engine = blank_engine();
    // Avenue rows y=5 (westbound) + y=6 (eastbound).
    lay(
        &mut engine,
        (3..=24).map(|x| point(x, 6)).collect(),
        RoadPreset::DualBidirectional,
    );
    // Side streets ending on the westbound row shadow the eastbound lanes'
    // pair positions at x=10..=12.
    for x in 10..=12 {
        lay(
            &mut engine,
            (3..=5).map(|y| point(x, y)).collect(),
            RoadPreset::TwoWay,
        );
    }
    let fixture = engine.snapshot();
    let shadowed = tile(&fixture, point(11, 6));
    assert_eq!(
        shadowed.one_way,
        Some(Heading::East),
        "fixture: the shadowed lane keeps its eastbound arrow"
    );
    assert!(
        shadowed.avenue_side.is_some(),
        "fixture: the shadowed lane is still avenue: {shadowed:?}"
    );
    let before = engine.snapshot();

    // Dragging an avenue over x=10..=12 at y=7 puts the eastbound lanes in
    // its reverse row, which needs westbound arrows they cannot give.
    let stroke = widen_stroke(10..=12, 7);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile),
        "preview rejection: {:?}",
        preview.rejection
    );

    let result = commit(&mut engine, stroke);
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
    assert_map_and_budget_unchanged(&engine, &before);
    assert_eq!(
        tile(&engine.snapshot(), point(11, 6)).one_way,
        Some(Heading::East),
        "the shadowed lane keeps its arrow"
    );
}

/// A street corner in a row takes no arrow: it counts as a crossing and
/// becomes a junction (CAELUM-72 D3). Runs the scenario with the dragged
/// street continuing past the corner column and with it ending at x=11 —
/// the original review repro — since the stroke-end tile (12,6) is a reuse
/// in one variant and a fresh build in the other.
fn assert_corner_in_row_becomes_crossing(build_street: impl Fn(&mut GameEngine)) {
    let mut engine = blank_engine();
    // Street along y=6; the widening covers only its x=8..=12 segment,
    // which ends at the corner column.
    build_street(&mut engine);
    // An L-corner at (12,5): arms east to (14,5) and north to (12,4). The
    // corner tile has connections [East, North] — one edge leaves the row.
    lay(
        &mut engine,
        (12..=14).map(|x| point(x, 5)).collect(),
        RoadPreset::TwoWay,
    );
    lay(
        &mut engine,
        (4..=5).map(|y| point(12, y)).collect(),
        RoadPreset::TwoWay,
    );
    let fixture = engine.snapshot();
    let corner = tile(&fixture, point(12, 5));
    assert_eq!(
        corner.road_connections.len(),
        2,
        "fixture corner: {corner:?}"
    );
    assert!(corner.road_connections.contains(&Heading::East));
    assert!(corner.road_connections.contains(&Heading::North));

    // Widening the y=6 street eastward: the reverse row y=5 meets the
    // corner, which must become a junction — not an arrowed lane, and not
    // a second street row.
    let stroke = widen_stroke(8..=12, 6);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(preview.rejection, None, "preview: {:?}", preview.rejection);
    let result = commit(&mut engine, stroke);
    assert!(result.applied, "corner stroke should apply: {result:?}");
    let after = engine.snapshot();
    let corner = tile(&after, point(12, 5));
    assert!(
        corner.road_structure_id.is_some(),
        "the corner must become a junction: {corner:?}"
    );
    assert_eq!(corner.one_way, None, "a junction carries no arrow");
    // Both street directions stay connected through the junction.
    for heading in [Heading::West, Heading::East, Heading::North] {
        assert!(
            corner.road_connections.contains(&heading),
            "junction must keep its {heading:?} edge: {corner:?}"
        );
    }
}

#[test]
fn a_street_corner_in_a_row_becomes_a_crossing() {
    // Street along y=6 from x=3 to x=24, continuing past the corner column.
    assert_corner_in_row_becomes_crossing(|engine| lay_street(engine, 6));
}

#[test]
fn a_street_corner_in_a_row_becomes_a_crossing_when_the_street_ends_before_it() {
    // The x=3..=11 variant of the original review repro: the stroke-end
    // tile (12,6) is empty land the widening builds fresh.
    assert_corner_in_row_becomes_crossing(|engine| {
        lay(
            engine,
            (3..=11).map(|x| point(x, 6)).collect(),
            RoadPreset::TwoWay,
        );
    });
}

/// Host-sent coordinates near the i32 extremes must reject cleanly in both
/// preview and commit — the direction helpers subtract consecutive points
/// and would overflow before the stroke's own guard runs.
#[test]
fn extreme_stroke_coordinates_reject_without_panicking() {
    let mut engine = blank_engine();
    let points = vec![point(i32::MIN, 3), point(i32::MAX, 3)];
    let mutation = RoadMutation::LayRoadLine {
        points: points.clone(),
        preset: RoadPreset::DualBidirectional,
    };

    let preview = preview(&engine, mutation.clone());
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::InvalidRoadStroke),
        "preview rejection: {:?}",
        preview.rejection
    );

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points,
        preset: RoadPreset::DualBidirectional,
    });
    assert!(!result.applied);
    assert_eq!(result.rejection, preview.rejection);
}

/// D1: widening derives lane membership from the pre-stroke geometry, never
/// from the stored `avenue_side` field. The public snapshot API can hand
/// `apply_road_mutation` / `preview_road_mutation` a snapshot whose field is
/// wrong — load-time refresh does not run on that path — and the stroke
/// must decide identically either way (CAELUM-72 D3).
#[test]
fn avenue_takeover_reads_lane_geometry_not_the_stored_field() {
    // A lane whose pair a junction shadows is refused even when the
    // snapshot clears the field that marks it.
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (3..=24).map(|x| point(x, 6)).collect(),
        RoadPreset::DualBidirectional,
    );
    for x in 10..=12 {
        lay(
            &mut engine,
            (3..=5).map(|y| point(x, y)).collect(),
            RoadPreset::TwoWay,
        );
    }
    let mut cleared = engine.snapshot();
    for tile in &mut cleared.map.tiles {
        tile.avenue_side = None;
    }
    let stroke = widen_stroke(10..=12, 7);
    let preview = caelum_core::preview::preview_road_mutation(
        &cleared,
        RoadMutationPreviewRequest {
            mutation: stroke.clone(),
            generation: 7,
        },
    );
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::BlockedTile),
        "preview must still refuse the shadowed lane: {:?}",
        preview.rejection
    );
    let Err(rejection) = caelum_core::road::apply_road_mutation(&cleared, &stroke) else {
        panic!("the shadowed lane must still refuse the stroke");
    };
    assert_eq!(rejection.code, RejectionCode::BlockedTile);

    // An unpaired one-way street stays takeable even when the snapshot
    // sets the field on it.
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (3..=24).map(|x| point(x, 5)).collect(),
        RoadPreset::OneWay,
    );
    let mut marked = engine.snapshot();
    for tile in &mut marked.map.tiles {
        if tile.y == 5 && (8..=14).contains(&tile.x) {
            tile.avenue_side = Some(Heading::North);
        }
    }
    let result = caelum_core::road::apply_road_mutation(&marked, &widen_stroke(8..=14, 6));
    let result = result.expect("an unpaired street must stay takeable");
    assert_eq!(
        result
            .snapshot
            .map
            .tile(point(10, 5))
            .and_then(|tile| tile.one_way),
        Some(Heading::West),
        "the taken-over street takes the reverse row's arrow"
    );
}

/// Review reproduction: widening exactly the road tiles serving both shuttle
/// stops turns those tiles into narrowings. The shuttle must still reverse at
/// them and keep every leg connected.
#[test]
fn widening_exactly_between_two_shuttle_stops_keeps_the_shuttle_connected() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (3..=20).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    dispatch(&mut engine, GameIntent::AddBusStop { point: point(8, 6) });
    dispatch(
        &mut engine,
        GameIntent::AddBusStop {
            point: point(16, 6),
        },
    );
    dispatch(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Shuttle,
            waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
        },
    );

    let result = commit(&mut engine, widen_stroke(8..=16, 8));
    assert!(result.applied, "widening should apply: {result:?}");

    let snapshot = engine.snapshot();
    let route = snapshot
        .transit
        .routes
        .iter()
        .find(|route| route.id == "route-001")
        .expect("fixture route");
    assert!(
        !route.path_broken
            && route
                .legs
                .iter()
                .all(|leg| leg.status == RouteLegStatus::Connected),
        "the shuttle must stay connected after widening its stop tiles: {:?}",
        route.legs
    );
    let terminal_turns: Vec<_> = route
        .legs
        .iter()
        .filter(|leg| leg.kind == RouteLegKind::TerminalReversal)
        .map(|leg| {
            let [step] = leg
                .current_path
                .as_ref()
                .expect("terminal reversal path")
                .road_steps()
            else {
                panic!("narrowing terminal turn must be one in-place step: {leg:?}");
            };
            let PathGeometry::QuadraticBezier { from, to, .. } = &step.geometry else {
                panic!("narrowing terminal turn must use an in-place curve: {step:?}");
            };
            assert_eq!(from, &TripPosition::from(step.position));
            assert_eq!(to, &TripPosition::from(step.position));
            (
                step.position,
                step.entering_heading,
                step.leaving_heading,
                step.movement,
            )
        })
        .collect();
    assert_eq!(
        terminal_turns,
        vec![
            (
                point(16, 7),
                Heading::North,
                Heading::West,
                MovementKind::LeftTurn
            ),
            (
                point(8, 7),
                Heading::West,
                Heading::South,
                MovementKind::LeftTurn
            ),
        ]
    );
}

/// Review reproduction: widening a whole dead-end street serving both shuttle
/// stops turns its ends into turnarounds. Those end pieces must offer the same
/// in-place quarter turn a narrowing does, in preview and after commit.
#[test]
fn widening_the_full_street_between_two_shuttle_stops_keeps_turnaround_reversals_connected() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (3..=20).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    dispatch(&mut engine, GameIntent::AddBusStop { point: point(3, 6) });
    dispatch(
        &mut engine,
        GameIntent::AddBusStop {
            point: point(20, 6),
        },
    );
    dispatch(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Shuttle,
            waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
        },
    );

    let stroke = widen_stroke(3..=20, 8);
    let preview = preview(&engine, stroke.clone());
    assert_eq!(preview.rejection, None, "preview: {:?}", preview.rejection);
    assert!(
        !preview
            .route_impacts
            .iter()
            .any(|impact| impact.kind == RouteImpactKind::Broken),
        "turnarounds must keep the shuttle out of the broken-route preview: {:?}",
        preview.route_impacts
    );

    let result = commit(&mut engine, stroke);
    assert!(result.applied, "widening should apply: {result:?}");
    let snapshot = engine.snapshot();
    let route = snapshot
        .transit
        .routes
        .iter()
        .find(|route| route.id == "route-001")
        .expect("fixture route");
    assert!(
        !route.path_broken
            && route
                .legs
                .iter()
                .all(|leg| leg.status == RouteLegStatus::Connected),
        "the shuttle must stay connected after widening the whole street: {:?}",
        route.legs
    );
    let reversals: Vec<_> = route
        .legs
        .iter()
        .filter(|leg| leg.kind == RouteLegKind::TerminalReversal)
        .collect();
    assert_eq!(
        reversals.len(),
        2,
        "shuttle reversal legs: {:?}",
        route.legs
    );
    for leg in reversals {
        let [step] = leg
            .current_path
            .as_ref()
            .expect("terminal reversal path")
            .road_steps()
        else {
            panic!("turnaround terminal turn must be one in-place step: {leg:?}");
        };
        assert!(
            matches!(
                step.movement,
                MovementKind::RightTurn | MovementKind::LeftTurn
            ),
            "turnaround terminal turn must be a quarter turn: {step:?}"
        );
        let PathGeometry::QuadraticBezier { from, to, .. } = &step.geometry else {
            panic!("turnaround terminal turn must use an in-place curve: {step:?}");
        };
        assert_eq!(from, &TripPosition::from(step.position));
        assert_eq!(to, &TripPosition::from(step.position));
    }
}
