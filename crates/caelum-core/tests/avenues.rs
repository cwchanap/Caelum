//! Avenue type and driving time (CAELUM-72 D1, D2).
//!
//! The lanes decide the type: a one-way tile with the opposite arrow on the
//! tile beside it, on the oncoming side, is an avenue lane and stores which
//! side its other half is on in `avenue_side`. Everything else — streets,
//! one-way streets, junction tiles — carries no field. Avenue tiles (end
//! pieces included) drive at 0.8 s per tile; junction crossings take the
//! time of the road the vehicle comes from; roundabouts keep street time.

#![allow(deprecated)]

mod common;

use caelum_core::model::{
    DrivingSide, GameSnapshot, Heading, Point, RoadStructure, RoundaboutSize,
};
use caelum_core::road::RoadMutation;
use caelum_core::road_topology::{RoadState, RoadTopology};
use caelum_core::roundabouts::compile_roundabout_transitions;
use caelum_core::{GameEngine, GameIntent, RoadMutationPreviewRequest, RoadPreset};
use serde_json::json;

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

fn side_engine(side: DrivingSide) -> GameEngine {
    let mut request = caelum_core::canonical_default_request();
    let caelum_core::SandboxCreationRequest::Sandbox {
        template_id,
        driving_side,
        ..
    } = &mut request
    else {
        unreachable!("canonical default request is a sandbox");
    };
    *template_id = "blankGrid".to_string();
    *driving_side = match side {
        DrivingSide::Right => "right",
        DrivingSide::Left => "left",
    }
    .to_string();
    let mut engine = GameEngine::from_sandbox_request(request)
        .expect("blank grid fixture request should remain valid");
    engine.set_budget_for_test(500_000);
    engine
}

fn lane_arrow(engine: &GameEngine, point: Point) -> Option<Heading> {
    engine
        .snapshot()
        .map
        .tile(point)
        .expect("fixture tile exists")
        .one_way
}

fn tile_is_road(engine: &GameEngine, point: Point) -> bool {
    engine
        .snapshot()
        .map
        .tile(point)
        .is_some_and(|tile| tile.kind == "road")
}

fn lay(engine: &mut GameEngine, points: Vec<Point>, preset: RoadPreset) {
    let result = engine.dispatch(GameIntent::LayRoadLine { points, preset });
    assert!(result.applied, "fixture stroke should apply: {result:?}");
}

fn lay_dual(engine: &mut GameEngine, points: Vec<Point>) {
    lay(engine, points, RoadPreset::DualBidirectional);
}

fn avenue_side(engine: &GameEngine, point: Point) -> Option<Heading> {
    engine
        .snapshot()
        .map
        .tile(point)
        .expect("fixture tile exists")
        .avenue_side
}

fn assert_avenue(engine: &GameEngine, point: Point, side: Heading) {
    assert_eq!(
        avenue_side(engine, point),
        Some(side),
        "tile {point:?} should be an avenue lane with its other half to {side:?}"
    );
}

fn assert_not_avenue(engine: &GameEngine, point: Point) {
    assert_eq!(
        avenue_side(engine, point),
        None,
        "tile {point:?} should carry no avenue side"
    );
}

/// Mockup section "The lanes decide the type", one row per case.
#[test]
fn the_lanes_decide_the_type() {
    // Row 1 — a two-way road is a street.
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (4..=12).map(|x| point(x, 8)).collect(),
        RoadPreset::TwoWay,
    );
    for x in 4..=12 {
        assert_not_avenue(&engine, point(x, 8));
    }

    // Row 2 — a one-way road on its own is a one-way street.
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (4..=12).map(|x| point(x, 8)).collect(),
        RoadPreset::OneWay,
    );
    for x in 4..=12 {
        assert_not_avenue(&engine, point(x, 8));
    }

    // Row 3 — two one-way roads side by side, opposite ways, are an avenue.
    // The dual stroke lays the canonical pair: East on the dragged row y=7,
    // West on y=6. Each lane's `avenue_side` points at its own other half,
    // including the two-way turnaround pieces at the open ends.
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=12).map(|x| point(x, 7)).collect());
    for x in 4..=12 {
        assert_avenue(&engine, point(x, 6), Heading::South);
        assert_avenue(&engine, point(x, 7), Heading::North);
    }

    // Row 4 — an avenue after one side is demolished is a one-way street.
    let removed = engine.dispatch(GameIntent::RemoveAtTiles {
        points: (4..=12).map(|x| point(x, 6)).collect(),
    });
    assert!(
        removed.applied,
        "fixture lane demolition should apply: {removed:?}"
    );
    for x in 4..=12 {
        assert_not_avenue(&engine, point(x, 7));
    }
}

/// Two avenues directly beside each other keep their own pairs: the inner
/// lanes point opposite ways but each lane's stored side names the half on
/// its own oncoming side, never the facing lane of the neighbouring avenue.
#[test]
fn two_avenues_side_by_side_pair_with_their_own_lanes() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=12).map(|x| point(x, 7)).collect());
    lay_dual(&mut engine, (4..=12).map(|x| point(x, 9)).collect());

    // First avenue: West on y=6, East on y=7. Second: West on y=8, East on y=9.
    for x in 4..=12 {
        assert_avenue(&engine, point(x, 6), Heading::South);
        assert_avenue(&engine, point(x, 7), Heading::North);
        assert_avenue(&engine, point(x, 8), Heading::South);
        assert_avenue(&engine, point(x, 9), Heading::North);
    }
    // The facing inner lanes (East y=7, West y=8) do not pair across the gap:
    // each keeps the side of its own carriageway.
    assert_eq!(avenue_side(&engine, point(6, 7)), Some(Heading::North));
    assert_eq!(avenue_side(&engine, point(6, 8)), Some(Heading::South));
}

/// A side street that joins only the near half turns that one tile into a
/// junction. The lane beside it has no partner there, but it stays avenue
/// because it leads to a pair along its own lane (D1).
#[test]
fn a_side_street_on_the_near_half_leaves_the_far_lane_an_avenue() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=12).map(|x| point(x, 7)).collect());

    // The street ends on the West lane's row at x=8: that tile becomes a
    // junction while the East lane beside it stays a lane.
    lay(
        &mut engine,
        (3..=6).map(|y| point(8, y)).collect(),
        RoadPreset::TwoWay,
    );

    let snapshot = engine.snapshot();
    let junction_tile = snapshot
        .map
        .tile(point(8, 6))
        .expect("junction tile exists");
    assert!(
        junction_tile.road_structure_id.is_some(),
        "the street's end tile joins the near lane into a junction: {junction_tile:?}"
    );
    assert_not_avenue(&engine, point(8, 6));

    // The far lane keeps its avenue side across the junction tile.
    for x in [7, 8, 9] {
        assert_avenue(&engine, point(x, 7), Heading::North);
    }
    // And the lanes on both sides of the junction still pair.
    for x in [6, 10] {
        assert_avenue(&engine, point(x, 6), Heading::South);
        assert_avenue(&engine, point(x, 7), Heading::North);
    }
}

/// A one-way street beside a two-way street, with a side street crossing
/// both, never becomes an avenue: there is no opposite-arrow partner.
#[test]
fn a_one_way_street_beside_a_two_way_street_with_a_side_street_stays_a_one_way_street() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (4..=12).map(|x| point(x, 6)).collect(),
        RoadPreset::OneWay,
    );
    lay(
        &mut engine,
        (4..=12).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    lay(
        &mut engine,
        (4..=8).map(|y| point(8, y)).collect(),
        RoadPreset::TwoWay,
    );

    assert!(
        engine
            .snapshot()
            .map
            .road_structures
            .iter()
            .any(|structure| structure.is_automatic_junction()),
        "fixture must form a junction at the crossing"
    );
    for tile in &engine.snapshot().map.tiles {
        assert_eq!(
            tile.avenue_side, None,
            "no tile may be an avenue without an opposite-arrow partner: {},{}",
            tile.x, tile.y
        );
    }
}

/// An unpaired gap is a barrier, not a connector: a one-way street whose
/// oncoming side is shadowed by an unrelated junction stays a one-way
/// street even when the same lane run reaches a real pair further along.
/// Only structure-shadowed tiles inside a genuinely paired run keep the
/// field (D1).
#[test]
fn a_one_way_street_beside_an_unrelated_junction_stays_a_one_way_street() {
    let mut engine = blank_engine();
    // One-way street, eastbound, x=4..=24 on y=7.
    lay(
        &mut engine,
        (4..=24).map(|x| point(x, 7)).collect(),
        RoadPreset::OneWay,
    );
    // A two-way stub on y=6 gives the junction tiles their through edges
    // without pairing with the street (a two-way tile is no opposite lane).
    lay(
        &mut engine,
        (7..=13).map(|x| point(x, 6)).collect(),
        RoadPreset::TwoWay,
    );
    // Two side streets end on the stub at x=10 and x=12, junctioning those
    // tiles; the street tiles above them lose their oncoming-side partner.
    for x in [10, 12] {
        lay(
            &mut engine,
            (3..=6).map(|y| point(x, y)).collect(),
            RoadPreset::TwoWay,
        );
    }
    // An unrelated real avenue begins at x=15: the dual stroke reuses the
    // street's east lane and adds the west lane on y=6.
    lay_dual(&mut engine, (15..=21).map(|x| point(x, 7)).collect());

    // Fixture sanity: junctions formed on the stub and the distant pair
    // really is an avenue.
    let snapshot = engine.snapshot();
    assert!(
        snapshot
            .map
            .road_structures
            .iter()
            .any(|structure| structure.is_automatic_junction()),
        "fixture must form junctions at the side streets"
    );
    for x in [10, 12] {
        assert!(
            snapshot
                .map
                .tile(point(x, 6))
                .expect("stub tile")
                .road_structure_id
                .is_some(),
            "tile ({x},6) must be junction-owned"
        );
    }

    // The junction-shadowed tiles and every unpaired tile on the street
    // carry no field: the distant pair cannot reach them across the gap.
    for x in [9, 10, 11, 12, 13] {
        assert_not_avenue(&engine, point(x, 7));
    }
    // The real avenue still pairs on both rows.
    for x in 15..=21 {
        assert_avenue(&engine, point(x, 6), Heading::South);
        assert_avenue(&engine, point(x, 7), Heading::North);
    }
}

/// Final-review regression for D1's shadowed-lane rule at its narrowest:
/// a three-tile widened piece narrows at both ends, and a side street then
/// junctions only the reverse row in the middle. The middle lane has no
/// direct opposite-arrow pair anywhere in the piece, but it reaches the two
/// geometrically recognised narrowing pieces along its own lane. It must
/// stay an avenue lane — with avenue driving time and no one-way-street
/// arrow treatment — instead of degrading to a one-way street.
#[test]
fn a_middle_lane_shadowed_between_two_narrowings_stays_an_avenue() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (3..=24).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    lay_dual(&mut engine, (10..=12).map(|x| point(x, 7)).collect());
    lay(
        &mut engine,
        (1..=6).map(|y| point(11, y)).collect(),
        RoadPreset::TwoWay,
    );

    assert!(
        engine
            .snapshot()
            .map
            .tile(point(11, 6))
            .expect("junction tile")
            .road_structure_id
            .is_some(),
        "the side street must junction only the reverse row"
    );
    for end in [point(10, 6), point(10, 7), point(12, 6), point(12, 7)] {
        assert!(
            avenue_side(&engine, end).is_some(),
            "fixture end piece {end:?} must be recognised as avenue"
        );
    }
    assert_avenue(&engine, point(11, 7), Heading::North);
    let topology = topology(&engine);
    assert_eq!(
        step_travel_millis(&topology, point(11, 7), Heading::East, Heading::East),
        800,
        "the shadowed middle lane keeps avenue driving time"
    );
}

fn topology(engine: &GameEngine) -> RoadTopology {
    RoadTopology::compile(&engine.snapshot().map).expect("fixture map must compile")
}

fn step_travel_millis(
    topology: &RoadTopology,
    position: Point,
    incoming: Heading,
    outgoing: Heading,
) -> u32 {
    topology
        .transition_for(
            RoadState {
                position,
                incoming_heading: incoming,
            },
            outgoing,
        )
        .unwrap_or_else(|| {
            panic!("missing transition at {position:?} {incoming:?} -> {outgoing:?}")
        })
        .travel_millis
}

/// D2: avenue tiles — end pieces included — cost 0.8 s per tile while the
/// same trip on a street costs 1.25 s per tile.
#[test]
fn the_same_trip_is_faster_on_an_avenue() {
    let mut avenue_engine = blank_engine();
    lay_dual(&mut avenue_engine, (4..=12).map(|x| point(x, 7)).collect());
    let mut street_engine = blank_engine();
    lay(
        &mut street_engine,
        (4..=12).map(|x| point(x, 9)).collect(),
        RoadPreset::TwoWay,
    );

    let avenue = topology(&avenue_engine);
    let street = topology(&street_engine);

    // Straight steps leaving an avenue lane cost 800 ms; leaving a street
    // tile costs 1250 ms.
    assert_eq!(
        step_travel_millis(&avenue, point(6, 7), Heading::East, Heading::East),
        800
    );
    // The two-way end piece keeps avenue time: leaving (12,6) toward the
    // westbound lane is a left turn off the bend, 800 + 1000.
    assert_eq!(
        step_travel_millis(&avenue, point(12, 6), Heading::North, Heading::West),
        1_800,
        "the two-way end piece keeps avenue time"
    );
    assert_eq!(
        step_travel_millis(&street, point(6, 9), Heading::East, Heading::East),
        1_250
    );

    // The same nine-tile trip eastbound.
    let avenue_path = avenue
        .find_path(&avenue_engine.snapshot().map, &point(4, 7), &point(12, 7))
        .expect("avenue trip should route");
    let street_path = street
        .find_path(&street_engine.snapshot().map, &point(4, 9), &point(12, 9))
        .expect("street trip should route");
    assert!(
        avenue_path.total_travel_seconds() < street_path.total_travel_seconds(),
        "avenue {} s must beat street {} s",
        avenue_path.total_travel_seconds(),
        street_path.total_travel_seconds()
    );
    assert!(
        avenue_path
            .road_steps()
            .iter()
            .filter(|step| step.movement == caelum_core::model::MovementKind::Straight)
            .all(|step| (step.travel_seconds - 0.8).abs() < f64::EPSILON),
        "every straight avenue step takes 0.8 s: {:?}",
        avenue_path.road_steps()
    );
}

/// D2: crossing a junction takes the time of the road the vehicle comes
/// from — 0.8 s per junction tile from an avenue arm, 1.25 s from a street.
#[test]
fn junction_tiles_take_the_time_of_the_road_the_vehicle_comes_from() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=12).map(|x| point(x, 7)).collect());
    // The side street ends on the West lane's row at x=8, making a junction.
    lay(
        &mut engine,
        (3..=6).map(|y| point(8, y)).collect(),
        RoadPreset::TwoWay,
    );
    let topology = topology(&engine);

    // Westbound through the junction: the vehicle comes from the avenue, so
    // the one junction tile costs 800 ms (straight, no turn extra).
    assert_eq!(
        step_travel_millis(&topology, point(8, 6), Heading::West, Heading::West),
        800,
        "junction crossed from the avenue keeps avenue time"
    );
    // The same junction entered from the street arm costs street time plus
    // the right-turn extra and the quiet give-way: 1250 + 500 + 1000.
    assert_eq!(
        step_travel_millis(&topology, point(8, 6), Heading::South, Heading::West),
        2_750,
        "junction crossed from the street keeps street time"
    );
}

/// D2: roundabouts keep street time even in an avenue city — every
/// circulation edge costs BUS_TILE_MILLIS and entries add the roundabout
/// entry extra; nothing reads `avenue_side`.
#[test]
fn roundabout_transitions_keep_street_time() {
    let mut engine = blank_engine();
    let placed = engine.dispatch(GameIntent::PlaceRoundabout {
        origin: point(10, 8),
        size: RoundaboutSize::Compact2x2,
    });
    assert!(
        placed.applied,
        "fixture roundabout should apply: {placed:?}"
    );
    // An avenue ending at the roundabout's west port.
    lay_dual(&mut engine, (4..=9).map(|x| point(x, 9)).collect());

    let snapshot = engine.snapshot();
    let structure = snapshot
        .map
        .road_structures
        .iter()
        .find(|structure| matches!(structure, RoadStructure::Roundabout { .. }))
        .expect("fixture roundabout exists");
    let transitions = compile_roundabout_transitions(structure, DrivingSide::Right)
        .expect("fixture roundabout transitions should compile");
    assert!(!transitions.is_empty(), "fixture must emit transitions");
    for (state, transition) in &transitions {
        let expected = match transition.movement {
            caelum_core::model::MovementKind::RoundaboutEntry => 2_000,
            _ => 1_250,
        };
        assert_eq!(
            transition.travel_millis, expected,
            "roundabout transition at {state:?} must keep street time"
        );
    }
}

/// Change detection (D1): a preview whose stroke turns an existing
/// one-way street into half of an avenue reports that street's tiles —
/// their only change is `avenue_side`, and they still count as changed.
#[test]
fn a_preview_that_turns_a_one_way_street_into_half_of_an_avenue_reports_its_tiles() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (4..=12).map(|x| point(x, 8)).collect(),
        RoadPreset::OneWay,
    );

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayRoadLine {
            points: (4..=12).map(|x| point(x, 8)).collect(),
            preset: RoadPreset::DualBidirectional,
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None, "preview should apply: {preview:?}");

    let street_tile = preview
        .authored_tiles
        .iter()
        .find(|tile| tile.point == point(6, 8))
        .expect("the reused street tile must appear in the preview");
    assert_eq!(street_tile.one_way, Some(Heading::East));
    assert_eq!(
        street_tile.avenue_side,
        Some(Heading::North),
        "the street tile becomes the south half of the avenue"
    );
    let new_lane = preview
        .authored_tiles
        .iter()
        .find(|tile| tile.point == point(6, 7))
        .expect("the new lane tile must appear in the preview");
    assert_eq!(new_lane.one_way, Some(Heading::West));
    assert_eq!(new_lane.avenue_side, Some(Heading::South));

    // The commit agrees with the preview.
    lay_dual(&mut engine, (4..=12).map(|x| point(x, 8)).collect());
    assert_avenue(&engine, point(6, 8), Heading::North);
    assert_avenue(&engine, point(6, 7), Heading::South);
}

/// Saves (D1): `avenue_side` is worked out again on load, so a wrong or
/// missing value in the file is replaced by the derived one.
#[test]
fn a_wrong_or_missing_avenue_side_is_corrected_on_load() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=12).map(|x| point(x, 7)).collect());
    lay(
        &mut engine,
        (2..=5).map(|y| point(8, y)).collect(),
        RoadPreset::TwoWay,
    );
    let saved = engine.snapshot_for_save();
    let expected: Vec<_> = saved
        .map
        .tiles
        .iter()
        .map(|tile| (point(tile.x, tile.y), tile.avenue_side))
        .collect();

    // Wrong on every tile — including junction and non-road tiles.
    let mut wrong = saved.clone();
    for tile in &mut wrong.map.tiles {
        tile.avenue_side = Some(Heading::West);
    }
    let reloaded = GameEngine::from_snapshot(wrong).expect("wrong field must load");
    for (point, side) in &expected {
        assert_eq!(
            avenue_side(&reloaded, *point),
            *side,
            "tile {point:?} must reload with its derived side"
        );
    }

    // Missing on every tile: strip the key from the serialized save.
    let mut json = serde_json::to_value(&saved).expect("save must serialize");
    for tile in json["map"]["tiles"].as_array_mut().expect("tiles array") {
        tile.as_object_mut()
            .expect("tile object")
            .remove("avenueSide");
    }
    let missing: GameSnapshot =
        serde_json::from_value(json).expect("save without avenueSide must deserialize");
    let reloaded = GameEngine::from_snapshot(missing).expect("missing field must load");
    for (point, side) in &expected {
        assert_eq!(
            avenue_side(&reloaded, *point),
            *side,
            "tile {point:?} must reload with its derived side"
        );
    }
}

/// Ordering regression for the load path: the derived-side pass runs before
/// topology compilation because compilation reads `avenue_side` for driving
/// time (`persistence::map::validate_shell_rules_map_and_compile`). The typed
/// tile errors cover rejection of malformed grids; this covers the other
/// half of the ordering — a save whose stored fields are all wrong must
/// still compile avenue driving times. Read from the engine's own load-time
/// topology: recompiling in the test would hide the bug, since a fresh
/// compile reads the already-corrected tile fields.
#[test]
fn a_load_compiles_driving_time_from_re_derived_sides() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=12).map(|x| point(x, 7)).collect());
    assert_avenue(&engine, point(8, 7), Heading::North);
    let saved = engine.snapshot_for_save();

    let mut json = serde_json::to_value(&saved).expect("save must serialize");
    for tile in json["map"]["tiles"].as_array_mut().expect("tiles array") {
        tile.as_object_mut()
            .expect("tile object")
            .insert("avenueSide".to_string(), json!("west"));
    }
    let snapshot: GameSnapshot =
        serde_json::from_value(json).expect("wrong avenueSide must deserialize");
    let reloaded = GameEngine::from_snapshot(snapshot).expect("wrong field must load");

    assert_eq!(
        step_travel_millis(
            reloaded.road_topology_for_test(),
            point(8, 7),
            Heading::East,
            Heading::East
        ),
        800,
        "the load-time topology must price the re-derived avenue lane, not \
         the wrong stored field — compile runs after derivation"
    );
}

/// CAELUM-70 D3: the same drags cover the same tiles for the same price on
/// both sides. The applied/refused answers match, the stored avenue sides are
/// the same, and only the two rows' arrows swap. A roundabout refuses the
/// same stroke on either side, for the same budget afterwards.
#[test]
fn the_same_drags_cover_the_same_tiles_at_the_same_price_on_both_sides() {
    let mut right = side_engine(DrivingSide::Right);
    let mut left = side_engine(DrivingSide::Left);

    let drags = vec![
        GameIntent::LayRoadLine {
            points: (4..=12).map(|x| point(x, 7)).collect(),
            preset: RoadPreset::DualBidirectional,
        },
        GameIntent::LayRoadLine {
            points: (2..=15).map(|y| point(8, y)).collect(),
            preset: RoadPreset::DualBidirectional,
        },
        GameIntent::LayRoadLine {
            points: (16..=24).map(|x| point(x, 11)).collect(),
            preset: RoadPreset::DualBus,
        },
    ];
    for drag in &drags {
        let right_answer = right.dispatch(drag.clone());
        let left_answer = left.dispatch(drag.clone());
        assert!(
            right_answer.applied,
            "fixture drag should apply on the right: {right_answer:?}"
        );
        assert_eq!(
            right_answer.applied, left_answer.applied,
            "the same drag must get the same answer on both sides: {drag:?}"
        );
    }
    assert_eq!(
        right.snapshot().budget,
        left.snapshot().budget,
        "the same drags must cost the same on both sides"
    );

    // A structure blocks the same stroke on both sides, again for the same
    // price.
    for engine in [&mut right, &mut left] {
        let placed = engine.dispatch(GameIntent::PlaceRoundabout {
            origin: point(20, 14),
            size: RoundaboutSize::Compact2x2,
        });
        assert!(
            placed.applied,
            "fixture roundabout should apply: {placed:?}"
        );
    }
    let blocked_points = (18..=22).map(|x| point(x, 14)).collect();
    let blocked = GameIntent::LayRoadLine {
        points: blocked_points,
        preset: RoadPreset::DualBidirectional,
    };
    let right_refused = right.dispatch(blocked.clone());
    let left_refused = left.dispatch(blocked);
    assert!(
        !right_refused.applied,
        "the roundabout should refuse the stroke on the right: {right_refused:?}"
    );
    assert_eq!(
        right_refused.applied, left_refused.applied,
        "the same refused drag must get the same answer on both sides"
    );
    assert_eq!(
        right.snapshot().budget,
        left.snapshot().budget,
        "refusals must not charge on either side"
    );

    // Same tiles, swapped arrows, same stored avenue sides. The four tiles
    // where the two avenues cross become a junction on both sides: no arrows,
    // no avenue sides, just the shared junction id presence.
    for x in 4..=12 {
        assert!(tile_is_road(&right, point(x, 7)) && tile_is_road(&left, point(x, 7)));
        assert!(tile_is_road(&right, point(x, 6)) && tile_is_road(&left, point(x, 6)));
        if x == 8 || x == 9 {
            for engine in [&right, &left] {
                let snapshot = engine.snapshot();
                for y in [6, 7] {
                    let tile = snapshot.map.tile(point(x, y)).unwrap();
                    assert_eq!(tile.one_way, None, "junction tile carries no arrow");
                    assert!(tile.road_structure_id.is_some());
                }
            }
            continue;
        }
        if x == 4 || x == 12 {
            // The open ends are derived two-way turnaround pieces: no arrows,
            // the same on both sides.
            assert_eq!(lane_arrow(&right, point(x, 7)), None);
            assert_eq!(lane_arrow(&left, point(x, 7)), None);
            assert_eq!(lane_arrow(&right, point(x, 6)), None);
            assert_eq!(lane_arrow(&left, point(x, 6)), None);
        } else {
            assert_eq!(lane_arrow(&right, point(x, 7)), Some(Heading::East));
            assert_eq!(lane_arrow(&left, point(x, 7)), Some(Heading::West));
            assert_eq!(lane_arrow(&right, point(x, 6)), Some(Heading::West));
            assert_eq!(lane_arrow(&left, point(x, 6)), Some(Heading::East));
        }
        assert_eq!(avenue_side(&right, point(x, 7)), Some(Heading::North));
        assert_eq!(avenue_side(&left, point(x, 7)), Some(Heading::North));
        assert_eq!(avenue_side(&right, point(x, 6)), Some(Heading::South));
        assert_eq!(avenue_side(&left, point(x, 6)), Some(Heading::South));
    }
    for y in 2..=15 {
        if y == 6 || y == 7 {
            continue;
        }
        assert!(tile_is_road(&right, point(8, y)) && tile_is_road(&left, point(8, y)));
        assert!(tile_is_road(&right, point(9, y)) && tile_is_road(&left, point(9, y)));
        if y == 2 || y == 15 {
            assert_eq!(lane_arrow(&right, point(8, y)), None);
            assert_eq!(lane_arrow(&left, point(8, y)), None);
            assert_eq!(lane_arrow(&right, point(9, y)), None);
            assert_eq!(lane_arrow(&left, point(9, y)), None);
        } else {
            assert_eq!(lane_arrow(&right, point(8, y)), Some(Heading::South));
            assert_eq!(lane_arrow(&left, point(8, y)), Some(Heading::North));
            assert_eq!(lane_arrow(&right, point(9, y)), Some(Heading::North));
            assert_eq!(lane_arrow(&left, point(9, y)), Some(Heading::South));
        }
        assert_eq!(avenue_side(&right, point(8, y)), Some(Heading::East));
        assert_eq!(avenue_side(&left, point(8, y)), Some(Heading::East));
        assert_eq!(avenue_side(&right, point(9, y)), Some(Heading::West));
        assert_eq!(avenue_side(&left, point(9, y)), Some(Heading::West));
    }
    for x in 16..=24 {
        if x == 16 || x == 24 {
            assert_eq!(lane_arrow(&right, point(x, 11)), None);
            assert_eq!(lane_arrow(&left, point(x, 11)), None);
            assert_eq!(lane_arrow(&right, point(x, 10)), None);
            assert_eq!(lane_arrow(&left, point(x, 10)), None);
            continue;
        }
        assert_eq!(
            lane_arrow(&right, point(x, 11)),
            Some(Heading::East),
            "bus drag row arrow on the right at {x:?}"
        );
        assert_eq!(lane_arrow(&left, point(x, 11)), Some(Heading::West));
        assert_eq!(lane_arrow(&right, point(x, 10)), Some(Heading::West));
        assert_eq!(lane_arrow(&left, point(x, 10)), Some(Heading::East));
        for engine in [&right, &left] {
            let snapshot = engine.snapshot();
            let tile = snapshot.map.tile(point(x, 11)).unwrap();
            assert!(tile.bus_lane, "bus lane mark must follow by itself");
            let reverse = snapshot.map.tile(point(x, 10)).unwrap();
            assert!(reverse.bus_lane);
        }
    }
}
