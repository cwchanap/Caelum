//! Narrowings at avenue ends (CAELUM-72 D4).
//!
//! Where an avenue's paired lanes end, the two end tiles are looked at: if
//! one side goes on straight and no side street touches an end tile, both
//! end tiles become two-way and are joined — the narrowing piece. With a
//! side street on an end tile they are joined and become a junction. What
//! lies behind each tile decides — its own lane's arrow or a junction —
//! never the shape alone, so two parallel streets whose ends are joined
//! stay streets.
#![allow(deprecated)]

mod common;

use caelum_core::model::{GameMap, Heading, Point};
use caelum_core::road::RoadMutation;
use caelum_core::road_topology::RoadTopology;
use caelum_core::{
    GameEngine, GameIntent, GameSnapshot, RejectionCode, RoadMutationPreviewRequest, RoadPreset,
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

fn lay(engine: &mut GameEngine, points: Vec<Point>, preset: RoadPreset) {
    let result = engine.dispatch(GameIntent::LayRoadLine { points, preset });
    assert!(result.applied, "fixture stroke should apply: {result:?}");
}

fn lay_dual(engine: &mut GameEngine, points: Vec<Point>) {
    lay(engine, points, RoadPreset::DualBidirectional);
}

/// An avenue x=4..=12 whose dragged row is y=7: Eastbound lane on y=7,
/// Westbound lane on y=6, open east end at x=12.
fn avenue_ending_east(engine: &mut GameEngine) {
    lay_dual(engine, (4..=12).map(|x| point(x, 7)).collect());
}

fn tile(map: &GameMap, point: Point) -> &caelum_core::model::Tile {
    map.tile(point).expect("fixture tile exists")
}

/// The narrowing piece: both end tiles two-way, joined to each other, each
/// carrying the avenue side toward its other half.
fn assert_narrowing(engine: &GameEngine, a: Point, b: Point) {
    let map = engine.snapshot().map;
    let across = common::heading_between(a, b);
    for (tile_point, toward_partner) in [(a, across), (b, common::opposite(across))] {
        let tile = map.tile(tile_point).expect("narrowing tile exists");
        assert_eq!(
            tile.one_way, None,
            "narrowing tile {tile_point:?} must be two-way"
        );
        assert!(
            tile.road_connections.contains(&toward_partner),
            "narrowing tile {tile_point:?} needs the join edge: {:?}",
            tile.road_connections
        );
        assert_eq!(
            tile.avenue_side,
            Some(toward_partner),
            "narrowing tile {tile_point:?} keeps its avenue side"
        );
    }
}

fn topology(engine: &GameEngine) -> RoadTopology {
    RoadTopology::compile(&engine.snapshot().map).expect("fixture map must compile")
}

fn assert_connected(engine: &GameEngine, from: Point, to: Point) {
    let map = engine.snapshot().map.clone();
    let topo = topology(engine);
    assert!(
        topo.find_path(&map, &from, &to).is_some(),
        "no path {from:?} -> {to:?}"
    );
}

fn assert_connected_both_ways(engine: &GameEngine, from: Point, to: Point) {
    assert_connected(engine, from, to);
    assert_connected(engine, to, from);
}

/// D4 row 2 with a two-way street after the avenue's end: the Eastbound
/// side goes on as a street, the Westbound side ends — the end tiles
/// narrow to a two-way joined piece and both directions stay connected.
#[test]
fn a_two_way_street_after_the_avenue_end_narrows_the_piece() {
    let mut engine = blank_engine();
    avenue_ending_east(&mut engine);
    lay(
        &mut engine,
        (13..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );

    assert_narrowing(&engine, point(12, 6), point(12, 7));
    // The continuation is a street, not an avenue.
    let map = engine.snapshot().map;
    for x in 13..=18 {
        assert_eq!(
            map.tile(point(x, 7)).expect("street tile").avenue_side,
            None
        );
    }
    // Westbound lane still reaches the piece and Eastbound traffic reaches
    // the street; the piece joins them both ways.
    assert_connected_both_ways(&engine, point(12, 6), point(17, 7));
    assert_connected_both_ways(&engine, point(5, 7), point(17, 7));
}

/// D4 row 2 with a one-way street after the avenue's end (drawn first —
/// the spacing rule refuses a one-way stroke beside a live lane).
#[test]
fn a_one_way_street_after_the_avenue_end_narrows_the_piece() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (13..=20).map(|x| point(x, 7)).collect(),
        RoadPreset::OneWay,
    );
    avenue_ending_east(&mut engine);

    assert_narrowing(&engine, point(12, 6), point(12, 7));
    // Eastbound traffic flows from the avenue onto the one-way street —
    // the street itself only runs one way, so "both directions" here means
    // the avenue's own two directions: eastbound reaches the street and
    // the piece still joins the westbound lane.
    assert_connected(&engine, point(5, 7), point(17, 7));
    assert_connected(&engine, point(5, 7), point(5, 6));
    let map = engine.snapshot().map.clone();
    let topo = topology(&engine);
    assert!(
        topo.find_path(&map, &point(12, 6), &point(5, 6)).is_some(),
        "the westbound side must stay connected through the piece"
    );
}

/// D4 row 2 straight into a crossing: the continuing side runs into a
/// junction one tile later — still a narrowing, and traffic crosses.
#[test]
fn a_crossing_after_the_avenue_end_narrows_the_piece() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (5..=9).map(|y| point(15, y)).collect(),
        RoadPreset::TwoWay,
    );
    lay(
        &mut engine,
        (13..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::OneWay,
    );
    avenue_ending_east(&mut engine);

    assert!(
        engine
            .snapshot()
            .map
            .road_structures
            .iter()
            .any(|structure| structure.is_automatic_junction()),
        "fixture must form the crossing junction"
    );
    assert_narrowing(&engine, point(12, 6), point(12, 7));
    // Eastbound reaches the street and crosses the junction both ways on
    // the two-way crossing street; the piece still joins the avenue's two
    // directions.
    assert_connected(&engine, point(5, 7), point(16, 7));
    assert_connected(&engine, point(5, 7), point(15, 5));
    assert_connected(&engine, point(12, 6), point(15, 8));
    assert_connected(&engine, point(5, 7), point(5, 6));
}

/// D4: an end may sit one tile past a side street, where turnarounds keep
/// their stricter rule — the tiles behind the end are junctions, which the
/// narrowing rule accepts on their own.
#[test]
fn an_end_one_tile_past_a_side_street_still_narrows() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (13..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::OneWay,
    );
    avenue_ending_east(&mut engine);
    // Side street crossing both lanes one tile before the end.
    lay(
        &mut engine,
        (3..=8).map(|y| point(11, y)).collect(),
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
        "fixture must junction the lane one tile back"
    );
    assert_narrowing(&engine, point(12, 6), point(12, 7));
    assert_connected(&engine, point(5, 7), point(17, 7));
    assert_connected(&engine, point(5, 7), point(5, 6));
    assert_connected(&engine, point(11, 3), point(17, 7));
}

/// D4 rejected alternative: a 3-tile avenue piece with a side street in
/// the middle narrows at its far end even though both tiles behind the
/// end are junctions — the arrows come from the end's direction and the
/// oncoming side, not from looking through the junction.
#[test]
fn a_three_tile_piece_with_a_side_street_in_the_middle_narrows() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (13..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::OneWay,
    );
    lay_dual(&mut engine, (10..=12).map(|x| point(x, 7)).collect());
    lay(
        &mut engine,
        (3..=8).map(|y| point(11, y)).collect(),
        RoadPreset::TwoWay,
    );

    // The near end sits one tile past the junction: no turnaround there,
    // the lane ends stay plain.
    let snapshot = engine.snapshot();
    let west_end_a = tile(&snapshot.map, point(10, 6));
    let west_end_b = tile(&snapshot.map, point(10, 7));
    assert!(
        west_end_a.one_way.is_some() && west_end_b.one_way.is_some(),
        "the near end keeps its lane arrows: {west_end_a:?} {west_end_b:?}"
    );
    assert!(
        !west_end_a.road_connections.contains(&Heading::South)
            && !west_end_b.road_connections.contains(&Heading::North),
        "the near end is not joined"
    );

    // The far end narrows despite the junctions behind it.
    assert_narrowing(&engine, point(12, 6), point(12, 7));
    let map = engine.snapshot().map.clone();
    let topo = topology(&engine);
    assert!(
        topo.find_path(&map, &point(10, 7), &point(17, 7)).is_some(),
        "eastbound must cross the piece onto the one-way street"
    );
    assert!(
        topo.find_path(&map, &point(12, 6), &point(10, 6)).is_some(),
        "the piece must join the westbound lane"
    );
    assert!(
        topo.find_path(&map, &point(10, 7), &point(10, 6)).is_some(),
        "the piece must join the avenue's two directions"
    );
    assert!(
        topo.find_path(&map, &point(11, 3), &point(17, 7)).is_some(),
        "the side street must reach the continuation"
    );
    assert!(
        topo.find_path(&map, &point(11, 3), &point(10, 6)).is_some(),
        "the side street must reach the westbound lane"
    );
    assert!(
        topo.find_path(&map, &point(11, 3), &point(12, 6)).is_some(),
        "the side street must reach the narrowing piece"
    );
}

/// D4 row 3: a side street drawn onto a narrow end joins the end tiles
/// into a junction, and both directions stay connected through it.
#[test]
fn a_side_street_drawn_onto_a_narrow_end_joins_it_into_a_junction() {
    let mut engine = blank_engine();
    avenue_ending_east(&mut engine);
    lay(
        &mut engine,
        (13..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    assert_narrowing(&engine, point(12, 6), point(12, 7));

    // The side street ends one tile short of the end tile; the endpoint
    // link still touches it, so the end has a side street.
    lay(
        &mut engine,
        (3..=5).map(|y| point(12, y)).collect(),
        RoadPreset::TwoWay,
    );

    let map = engine.snapshot().map;
    for end in [point(12, 6), point(12, 7)] {
        let tile = map.tile(end).expect("end tile");
        assert!(
            tile.road_structure_id.is_some(),
            "end tile {end:?} must be junction-owned: {tile:?}"
        );
        assert_eq!(tile.avenue_side, None, "junction tiles carry no side");
    }
    assert!(
        map.road_structures
            .iter()
            .any(|structure| structure.is_automatic_junction()),
        "the joined end must become a junction"
    );
    assert_connected_both_ways(&engine, point(5, 7), point(17, 7));
    assert_connected_both_ways(&engine, point(12, 3), point(17, 7));
}

/// D4 behind rule, literal: an end one tile past a side street has a
/// junction immediately behind it, which is enough — no lane arrow is
/// required beyond the junction. A three-tile piece between two streets
/// narrows at BOTH ends; each end's immediate behind is the middle
/// crossing's junction, and neither narrowing may look through it for
/// arrows (the other end's stored piece is two-way and has none).
#[test]
fn narrowings_at_both_ends_of_a_three_tile_piece_survive_a_later_edit() {
    let mut engine = blank_engine();
    // Eastbound runs the whole way: two-way street, the three-tile dual
    // piece, then a one-way street. The westbound carriageway exists only
    // inside the piece, so both ends narrow.
    lay(
        &mut engine,
        (13..=20).map(|x| point(x, 7)).collect(),
        RoadPreset::OneWay,
    );
    lay_dual(&mut engine, (10..=12).map(|x| point(x, 7)).collect());
    lay(
        &mut engine,
        (4..=9).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    // A crossing in the piece's middle junctions both lanes one tile
    // behind each end.
    lay(
        &mut engine,
        (5..=15).map(|y| point(11, y)).collect(),
        RoadPreset::TwoWay,
    );

    assert_narrowing(&engine, point(10, 6), point(10, 7));
    assert_narrowing(&engine, point(12, 6), point(12, 7));

    // An unrelated road change takes the pieces off and puts them back:
    // recognition must not need arrows beyond the junction.
    lay(
        &mut engine,
        vec![point(2, 12), point(3, 12)],
        RoadPreset::TwoWay,
    );
    assert_narrowing(&engine, point(10, 6), point(10, 7));
    assert_narrowing(&engine, point(12, 6), point(12, 7));
    assert!(
        engine
            .snapshot()
            .map
            .tile(point(10, 6))
            .expect("tile")
            .avenue_side
            .is_some(),
        "the west narrowing keeps its stored side"
    );
    assert!(
        engine
            .snapshot()
            .map
            .tile(point(12, 7))
            .expect("tile")
            .avenue_side
            .is_some(),
        "the east narrowing keeps its stored side"
    );
}

/// D4 behind rule, literal once more: a side street touching only ONE
/// lane of a three-tile piece junctions that lane one tile behind each
/// end, while the other lane still carries its arrow. The lane behind
/// need not re-derive as a whole avenue — its arrow is enough — so both
/// narrowings survive a later edit.
#[test]
fn a_side_street_on_one_lane_of_a_three_tile_piece_keeps_both_narrowings() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (13..=20).map(|x| point(x, 7)).collect(),
        RoadPreset::OneWay,
    );
    lay_dual(&mut engine, (10..=12).map(|x| point(x, 7)).collect());
    lay(
        &mut engine,
        (4..=9).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    // The side street crosses only the Westbound lane row: it merges into
    // (11,6) as a junction while (11,7) stays a plain Eastbound lane.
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
            .expect("tile")
            .road_structure_id
            .is_some(),
        "fixture must junction the Westbound lane one tile back"
    );
    assert!(
        engine
            .snapshot()
            .map
            .tile(point(11, 7))
            .expect("tile")
            .road_structure_id
            .is_none(),
        "the Eastbound lane stays a plain lane"
    );
    assert_narrowing(&engine, point(10, 6), point(10, 7));
    assert_narrowing(&engine, point(12, 6), point(12, 7));

    // An unrelated road change takes the pieces off and puts them back:
    // recognition must not need the lane behind to re-derive as an
    // avenue — the arrow it carries is the whole rule.
    lay(
        &mut engine,
        vec![point(2, 12), point(3, 12)],
        RoadPreset::TwoWay,
    );
    assert_narrowing(&engine, point(10, 6), point(10, 7));
    assert_narrowing(&engine, point(12, 6), point(12, 7));
    for p in [point(10, 6), point(10, 7), point(12, 6), point(12, 7)] {
        assert!(
            engine
                .snapshot()
                .map
                .tile(p)
                .expect("tile")
                .avenue_side
                .is_some(),
            "narrowing tile {p:?} keeps its avenue side"
        );
    }
}

/// D4 creation strictness: two parallel two-way streets whose ends sit
/// one tile past a junction must never become a narrowing — junctions
/// alone do not make street ends into an avenue end piece, and no arrow
/// or avenue side may appear on them in later edits.
#[test]
fn street_ends_beside_a_junction_never_become_a_narrowing() {
    let mut engine = blank_engine();
    // Two parallel two-way streets crossed at x=11.
    lay(
        &mut engine,
        (4..=13).map(|x| point(x, 6)).collect(),
        RoadPreset::TwoWay,
    );
    lay(
        &mut engine,
        (4..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    lay(
        &mut engine,
        (5..=9).map(|y| point(11, y)).collect(),
        RoadPreset::TwoWay,
    );
    assert!(
        engine
            .snapshot()
            .map
            .road_structures
            .iter()
            .any(|structure| structure.is_automatic_junction()),
        "fixture must form the crossing junction"
    );

    let assert_plain_street_ends = |engine: &GameEngine| {
        let map = engine.snapshot().map;
        for p in [point(12, 6), point(12, 7)] {
            let tile = map.tile(p).expect("street tile");
            assert_eq!(tile.one_way, None, "street tile {p:?} gains no arrow");
            assert_eq!(tile.avenue_side, None, "street tile {p:?} is no avenue");
        }
        assert!(
            !map.tile(point(12, 6))
                .expect("tile")
                .road_connections
                .contains(&Heading::South)
                && !map
                    .tile(point(12, 7))
                    .expect("tile")
                    .road_connections
                    .contains(&Heading::North),
            "the street ends must not be joined into a piece"
        );
    };

    // Removing the upper street's last tile leaves (12,6) an end one
    // tile past the junction: the narrowing shape, but plain street tiles.
    let removed = engine.dispatch(GameIntent::RemoveAtTiles {
        points: vec![point(13, 6)],
    });
    assert!(
        removed.applied,
        "fixture demolition should apply: {removed:?}"
    );
    assert_plain_street_ends(&engine);

    // Trimming the crossing and then an unrelated edit must not resurrect
    // the pair: no arrows, no avenue sides, no join edge — ever.
    let trimmed = engine.dispatch(GameIntent::RemoveAtTiles {
        points: vec![point(11, 5), point(11, 8)],
    });
    assert!(
        trimmed.applied,
        "fixture demolition should apply: {trimmed:?}"
    );
    lay(
        &mut engine,
        vec![point(2, 12), point(3, 12)],
        RoadPreset::TwoWay,
    );
    assert_plain_street_ends(&engine);
}

/// D4 junction row needs avenue evidence: an unrelated one-way street
/// beside a two-way street end must not be joined just because junctions
/// and a matching arrow sit behind the pair — neither road is an avenue.
#[test]
fn mixed_street_ends_beside_junctions_never_join_into_a_piece() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (4..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::OneWay,
    );
    lay(
        &mut engine,
        (4..=12).map(|x| point(x, 6)).collect(),
        RoadPreset::TwoWay,
    );
    // Side streets junction the y=6 row one tile behind the candidate
    // pair: (11,6) becomes a junction and (12,6) carries a side street.
    lay(
        &mut engine,
        (1..=6).map(|y| point(11, y)).collect(),
        RoadPreset::TwoWay,
    );
    lay(
        &mut engine,
        (2..=6).map(|y| point(12, y)).collect(),
        RoadPreset::TwoWay,
    );

    let assert_plain = |engine: &GameEngine| {
        let map = engine.snapshot().map;
        let end = map.tile(point(12, 6)).expect("tile");
        assert_eq!(end.one_way, None, "the two-way street end stays two-way");
        assert_eq!(end.avenue_side, None, "the two-way street end is no avenue");
        let lane = map.tile(point(12, 7)).expect("tile");
        assert_eq!(
            lane.one_way,
            Some(Heading::East),
            "the one-way street keeps its arrow"
        );
        assert_eq!(lane.avenue_side, None, "the one-way street is no avenue");
        assert!(
            !end.road_connections.contains(&Heading::South)
                && !lane.road_connections.contains(&Heading::North),
            "the street ends must not be joined into a piece"
        );
    };
    assert_plain(&engine);

    // A later unrelated edit must not resurrect the pair either.
    lay(
        &mut engine,
        vec![point(2, 12), point(3, 12)],
        RoadPreset::TwoWay,
    );
    assert_plain(&engine);
}

/// Round-5 mixed-street fixture: a crafted one-tile lane pair at x=10 sits
/// west of the x=11 crossing, while the candidate end at x=12 is east of it.
fn mixed_streets_with_crafted_pair(engine: &mut GameEngine) {
    lay(
        engine,
        (4..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::OneWay,
    );
    lay(
        engine,
        (4..=12).map(|x| point(x, 6)).collect(),
        RoadPreset::TwoWay,
    );
    for _ in 0..2 {
        let cycled = engine.dispatch(GameIntent::CycleRoadDirection {
            point: point(10, 6),
        });
        assert!(cycled.applied, "fixture cycle should apply: {cycled:?}");
    }
    lay(
        engine,
        (1..=8).map(|y| point(11, y)).collect(),
        RoadPreset::TwoWay,
    );
}

/// The x=12 mixed-street end must stay unjoined: the crafted pair west of
/// the both-row junction is evidence for a different piece, not this one.
fn assert_mixed_street_end_unjoined(engine: &GameEngine) {
    let map = engine.snapshot().map;
    let street = map.tile(point(12, 6)).expect("street end");
    assert_eq!(street.one_way, None, "the two-way street end stays two-way");
    assert_eq!(
        street.avenue_side, None,
        "the two-way street end is no avenue"
    );
    let lane = map.tile(point(12, 7)).expect("one-way street end");
    assert_eq!(
        lane.one_way,
        Some(Heading::East),
        "the unrelated one-way street keeps its arrow"
    );
    assert_eq!(lane.avenue_side, None, "the one-way street is no avenue");
    assert!(
        lane.road_structure_id.is_none(),
        "the one-way street must not be absorbed into a junction: {lane:?}"
    );
    assert!(
        !street.road_connections.contains(&Heading::South)
            && !lane.road_connections.contains(&Heading::North),
        "the mixed street ends must not be joined"
    );
}

/// Reviewer round-5 finding 1: the both-row junction at x=11 severs the
/// piece. The correctly paired fragment at x=10 is behind that junction and
/// cannot prove that the x=12 street ends were an avenue.
#[test]
fn a_paired_fragment_behind_a_both_row_junction_does_not_join_mixed_streets() {
    let mut engine = blank_engine();
    mixed_streets_with_crafted_pair(&mut engine);
    lay(
        &mut engine,
        (2..=6).map(|y| point(12, y)).collect(),
        RoadPreset::TwoWay,
    );

    assert_mixed_street_end_unjoined(&engine);
    lay(
        &mut engine,
        vec![point(2, 12), point(3, 12)],
        RoadPreset::TwoWay,
    );
    assert_mixed_street_end_unjoined(&engine);
}

/// Reviewer round-5 finding 2: the final stroke authors through (10,6) and
/// clears the crafted pair's arrow. Its stale pre-change capture must not
/// prove the x=12 end after the evidence itself has been destroyed.
#[test]
fn destroyed_pair_evidence_does_not_join_mixed_streets() {
    let mut engine = blank_engine();
    mixed_streets_with_crafted_pair(&mut engine);
    let mut stroke: Vec<Point> = (2..=6).map(|y| point(12, y)).collect();
    stroke.extend([point(11, 6), point(10, 6)]);
    lay(&mut engine, stroke, RoadPreset::TwoWay);

    assert_eq!(
        engine
            .snapshot()
            .map
            .tile(point(10, 6))
            .expect("authored tile")
            .one_way,
        None,
        "fixture must destroy the crafted pair's westbound arrow"
    );
    assert_mixed_street_end_unjoined(&engine);
}

/// Adversarial mirror of finding 1: the candidate is the western end and
/// the crafted pair lies forward/east beyond the both-row junction. Piece
/// evidence is directional only in that it may look either way inside the
/// piece — never through the junction that severs it.
#[test]
fn a_paired_fragment_forward_of_a_both_row_junction_does_not_join_mixed_streets() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (4..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::OneWay,
    );
    lay(
        &mut engine,
        (12..=20).map(|x| point(x, 6)).collect(),
        RoadPreset::TwoWay,
    );
    for _ in 0..2 {
        let cycled = engine.dispatch(GameIntent::CycleRoadDirection {
            point: point(14, 6),
        });
        assert!(cycled.applied, "fixture cycle should apply: {cycled:?}");
    }
    lay(
        &mut engine,
        (1..=8).map(|y| point(13, y)).collect(),
        RoadPreset::TwoWay,
    );
    lay(
        &mut engine,
        (2..=6).map(|y| point(12, y)).collect(),
        RoadPreset::TwoWay,
    );

    assert_mixed_street_end_unjoined(&engine);
}

/// Vertical rotation of the boundary spoof: the crafted South/North pair
/// at y=10 is north of the both-row crossing at y=11, while the candidate
/// mixed end is south of it at y=12. The piece walk is axis-independent —
/// it must stop at the crossing rather than borrowing that pair.
#[test]
fn a_vertical_paired_fragment_behind_a_both_row_junction_does_not_join_mixed_streets() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (4..=18).map(|y| point(7, y)).collect(),
        RoadPreset::OneWay,
    );
    lay(
        &mut engine,
        (4..=12).map(|y| point(8, y)).collect(),
        RoadPreset::TwoWay,
    );
    // Vertical cycling starts at North, so one click makes (8,10) the
    // northbound half of the crafted pair with the southbound x=7 row.
    let cycled = engine.dispatch(GameIntent::CycleRoadDirection {
        point: point(8, 10),
    });
    assert!(cycled.applied, "fixture cycle should apply: {cycled:?}");
    lay(
        &mut engine,
        (1..=8).map(|x| point(x, 11)).collect(),
        RoadPreset::TwoWay,
    );
    // Approach the terminating x=8 row from its outer/eastern side. This
    // mirrors the horizontal repro; approaching from x=7 would make the
    // side-street edge itself the pair join and test nothing about D4.
    lay(
        &mut engine,
        (8..=15).map(|x| point(x, 12)).collect(),
        RoadPreset::TwoWay,
    );

    let map = engine.snapshot().map;
    let street = map.tile(point(8, 12)).expect("street end");
    assert_eq!(street.one_way, None, "the two-way street end stays two-way");
    assert_eq!(
        street.avenue_side, None,
        "the two-way street end is no avenue"
    );
    let lane = map.tile(point(7, 12)).expect("one-way street end");
    assert_eq!(
        lane.one_way,
        Some(Heading::South),
        "the unrelated one-way street keeps its arrow"
    );
    assert_eq!(lane.avenue_side, None, "the one-way street is no avenue");
    assert!(
        lane.road_structure_id.is_none(),
        "the one-way street must not be absorbed into a junction: {lane:?}"
    );
    assert!(
        !street.road_connections.contains(&Heading::West)
            && !lane.road_connections.contains(&Heading::East),
        "the mixed street ends must not be joined"
    );
}

/// Positive evidence probe: a pair created by the edit itself is valid
/// piece evidence. The pre-change scan for the second direction cycle
/// still sees x=13 unpaired; only the finished piece contains the new
/// pair. The side-street end must therefore join — evidence is not only
/// what the city used to be.
#[test]
fn a_pair_created_by_the_edit_joins_a_side_street_end() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (4..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::OneWay,
    );
    lay(
        &mut engine,
        (12..=18).map(|x| point(x, 6)).collect(),
        RoadPreset::TwoWay,
    );
    // End one tile short, as a player-drawn side street does: it touches
    // (12,6) without authoring the end tile or joining it to (12,7).
    lay(
        &mut engine,
        (2..=5).map(|y| point(12, y)).collect(),
        RoadPreset::TwoWay,
    );
    let before = engine.snapshot().map;
    assert!(
        !before
            .tile(point(12, 6))
            .expect("end tile")
            .road_connections
            .contains(&Heading::South),
        "fixture must begin with the end pair unjoined"
    );

    for _ in 0..2 {
        let cycled = engine.dispatch(GameIntent::CycleRoadDirection {
            point: point(13, 6),
        });
        assert!(cycled.applied, "fixture cycle should apply: {cycled:?}");
    }

    let map = engine.snapshot().map;
    for end in [point(12, 6), point(12, 7)] {
        let tile = map.tile(end).expect("end tile");
        assert!(
            tile.road_structure_id.is_some(),
            "end tile {end:?} must join into the junction: {tile:?}"
        );
    }
    assert!(
        map.tile(point(12, 6))
            .expect("end tile")
            .road_connections
            .contains(&Heading::South)
            && map
                .tile(point(12, 7))
                .expect("end tile")
                .road_connections
                .contains(&Heading::North),
        "the end tiles must carry their join edge"
    );
}

/// Adversarial probe: even without a both-row junction in the way, an
/// unpaired stretch of street inside the walk ends the piece. The crafted
/// pair farther west must not be borrowed through it.
#[test]
fn unpaired_street_tiles_block_borrowed_pair_evidence() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (4..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::OneWay,
    );
    lay(
        &mut engine,
        (4..=12).map(|x| point(x, 6)).collect(),
        RoadPreset::TwoWay,
    );
    // Craft a correct-looking pair at x=9, then make x=10 a correct-arrow
    // but unpaired westbound tile beside a two-way tile.
    for p in [point(9, 6), point(10, 6), point(10, 7)] {
        for _ in 0..2 {
            let cycled = engine.dispatch(GameIntent::CycleRoadDirection { point: p });
            assert!(cycled.applied, "fixture cycle should apply: {cycled:?}");
        }
    }
    // The x=11 side street touches only y=6, so x=11 is the kind of
    // one-row junction a piece walk may pass. x=10 is the unpaired break.
    lay(
        &mut engine,
        (1..=6).map(|y| point(11, y)).collect(),
        RoadPreset::TwoWay,
    );
    lay(
        &mut engine,
        (2..=6).map(|y| point(12, y)).collect(),
        RoadPreset::TwoWay,
    );

    assert_mixed_street_end_unjoined(&engine);
}

/// Reviewer round-5 finding 3: the both-row junction at x=11 is the
/// piece's western boundary. Evidence inside the piece eastward — the
/// paired lanes beyond the demolished westbound tile — still proves the
/// junction-shadowed end, so the side-street row joins it.
#[test]
fn a_junction_at_the_avenue_boundary_keeps_piece_evidence_eastward() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (11..=18).map(|x| point(x, 7)).collect());
    lay(
        &mut engine,
        (2..=8).map(|y| point(11, y)).collect(),
        RoadPreset::TwoWay,
    );
    lay(
        &mut engine,
        (2..=6).map(|y| point(12, y)).collect(),
        RoadPreset::TwoWay,
    );
    let removed = engine.dispatch(GameIntent::RemoveAtTiles {
        points: vec![point(13, 6)],
    });
    assert!(removed.applied, "fixture removal should apply: {removed:?}");

    let map = engine.snapshot().map;
    for end in [point(12, 6), point(12, 7)] {
        let tile = map.tile(end).expect("end tile");
        assert!(
            tile.road_structure_id.is_some(),
            "end tile {end:?} must join into the junction: {tile:?}"
        );
    }
    assert!(
        map.tile(point(12, 6))
            .expect("end tile")
            .road_connections
            .contains(&Heading::South)
            && map
                .tile(point(12, 7))
                .expect("end tile")
                .road_connections
                .contains(&Heading::North),
        "the end tiles must carry their join edge"
    );
}

/// D4 row 3 one tile past a junction: a narrow end whose tiles sit beside
/// a junction one row back still joins into a junction when a side street
/// is drawn onto it — and both directions keep working, including the
/// return path back along the avenue.
#[test]
fn a_side_street_on_a_narrow_end_one_tile_past_a_junction_keeps_both_directions() {
    let mut engine = blank_engine();
    avenue_ending_east(&mut engine);
    lay(
        &mut engine,
        (13..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    // Side street crossing both lanes one tile before the end: the narrow
    // end now sits one tile past a junction.
    lay(
        &mut engine,
        (3..=8).map(|y| point(11, y)).collect(),
        RoadPreset::TwoWay,
    );
    assert_narrowing(&engine, point(12, 6), point(12, 7));

    // A second side street drawn onto the narrow end joins it into the
    // junction; the end tiles must not be left unjoined.
    lay(
        &mut engine,
        (3..=5).map(|y| point(12, y)).collect(),
        RoadPreset::TwoWay,
    );

    let map = engine.snapshot().map;
    for end in [point(12, 6), point(12, 7)] {
        let tile = map.tile(end).expect("end tile");
        assert!(
            tile.road_structure_id.is_some(),
            "end tile {end:?} must be junction-owned: {tile:?}"
        );
    }
    assert_connected_both_ways(&engine, point(5, 7), point(17, 7));
    assert_connected_both_ways(&engine, point(5, 6), point(17, 7));
    assert_connected(&engine, point(17, 7), point(5, 7));
}

/// D4 row 3 with the side street drawn ONTO the end tile itself: the
/// stroke authors (12,6), clearing the narrowing end's arrow before the
/// finish step runs — the pre-change lane evidence must still prove the
/// pair was an avenue end, so the tiles rejoin into the junction.
#[test]
fn a_side_street_authored_onto_a_narrow_end_tile_rejoins_it() {
    let mut engine = blank_engine();
    avenue_ending_east(&mut engine);
    lay(
        &mut engine,
        (13..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    assert_narrowing(&engine, point(12, 6), point(12, 7));

    // The stroke's southernmost point IS the westbound end tile: authoring
    // merges it as a crossing and clears its arrow before evidence capture.
    lay(
        &mut engine,
        (3..=6).map(|y| point(12, y)).collect(),
        RoadPreset::TwoWay,
    );

    let map = engine.snapshot().map;
    for end in [point(12, 6), point(12, 7)] {
        let tile = map.tile(end).expect("end tile");
        assert!(
            tile.road_structure_id.is_some(),
            "end tile {end:?} must be junction-owned: {tile:?}"
        );
    }
    assert!(
        map.road_structures
            .iter()
            .any(|structure| structure.is_automatic_junction()),
        "the joined end must become a junction"
    );
    assert_connected_both_ways(&engine, point(5, 7), point(17, 7));
    assert_connected_both_ways(&engine, point(12, 3), point(17, 7));
}

/// D4 row 3 for a junction-shadowed end: a side street touching only the
/// Westbound lane junctions that lane mid-avenue while the Eastbound lane
/// continues. Removing the lane tile past the junction leaves an end
/// pair whose tiles never carried arrows at capture time — the paired
/// lanes behind the junction are the evidence, and the end must still
/// join so the continuation keeps its path to the westbound lane.
#[test]
fn a_demolition_past_a_one_sided_junction_still_joins_the_end() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=18).map(|x| point(x, 7)).collect());
    // The side street junctions only the Westbound lane (y=6) at x=12.
    lay(
        &mut engine,
        (2..=6).map(|y| point(12, y)).collect(),
        RoadPreset::TwoWay,
    );
    assert!(
        engine
            .snapshot()
            .map
            .tile(point(12, 6))
            .expect("tile")
            .road_structure_id
            .is_some(),
        "fixture must junction the Westbound lane mid-avenue"
    );
    assert!(
        engine
            .snapshot()
            .map
            .tile(point(12, 7))
            .expect("tile")
            .road_structure_id
            .is_none(),
        "the Eastbound lane stays a plain lane"
    );

    // Removing the Westbound lane one tile past the junction leaves the
    // end pair: the junction shrinks and (12,6) becomes an avenue end.
    let removed = engine.dispatch(GameIntent::RemoveAtTiles {
        points: vec![point(13, 6)],
    });
    assert!(
        removed.applied,
        "fixture demolition should apply: {removed:?}"
    );

    let map = engine.snapshot().map;
    for end in [point(12, 6), point(12, 7)] {
        let tile = map.tile(end).expect("end tile");
        assert!(
            tile.road_structure_id.is_some(),
            "end tile {end:?} must be junction-owned: {tile:?}"
        );
    }
    // The westbound lane still reaches the continuing eastbound side, and
    // eastbound traffic can still turn onto the westbound lane at the join
    // (the tile east of the gap is a one-way lane, so there is no
    // westbound path back along it — that is the demolition's doing).
    assert_connected(&engine, point(5, 6), point(17, 7));
    assert_connected(&engine, point(5, 7), point(5, 6));
    assert_connected(&engine, point(12, 3), point(17, 7));
}

/// D4 row 3 with a crossing avenue drawn onto the narrow end afterwards:
/// the stroke takes the piece off, junctions the tiles, and puts back
/// whatever end remains — both directions stay connected.
#[test]
fn a_crossing_avenue_drawn_onto_a_narrow_end_keeps_both_directions() {
    let mut engine = blank_engine();
    avenue_ending_east(&mut engine);
    lay(
        &mut engine,
        (13..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    assert_narrowing(&engine, point(12, 6), point(12, 7));

    // A vertical avenue crossing the narrow end.
    lay_dual(&mut engine, (3..=10).map(|y| point(12, y)).collect());

    let map = engine.snapshot().map;
    assert!(
        map.road_structures
            .iter()
            .any(|structure| structure.is_automatic_junction()),
        "the crossing must junction the end tiles"
    );
    assert_connected_both_ways(&engine, point(5, 7), point(17, 7));
    assert_connected_both_ways(&engine, point(12, 3), point(17, 7));
    assert_connected_both_ways(&engine, point(5, 6), point(12, 10));
}

/// Two parallel two-way streets whose ends the endpoint link joins,
/// where the upper street goes on: the stored shape is identical to a
/// narrowing, but the tiles behind are streets with no arrows — it must
/// stay streets through a road change.
fn streets_with_joined_ends(engine: &mut GameEngine) {
    lay(
        engine,
        (4..=12).map(|x| point(x, 6)).collect(),
        RoadPreset::TwoWay,
    );
    lay(
        engine,
        (4..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    // The longer street's endpoint links the two ends into the narrowing
    // shape — a shape alone must never make it an avenue end piece.
    let snapshot = engine.snapshot();
    for (p, edge) in [
        (point(12, 6), Heading::South),
        (point(12, 7), Heading::North),
    ] {
        let tile = snapshot.map.tile(p).expect("street tile");
        assert!(
            tile.road_connections.contains(&edge),
            "fixture must join the street ends: {tile:?}"
        );
    }
}

fn assert_street_pair_unchanged(engine: &GameEngine, before: &GameMap) {
    let map = engine.snapshot().map;
    for p in [
        point(12, 6),
        point(12, 7),
        point(11, 6),
        point(11, 7),
        point(13, 7),
    ] {
        let now = map.tile(p).expect("tile");
        let old = before.tile(p).expect("tile");
        assert_eq!(
            (now.one_way, &now.road_connections, now.avenue_side),
            (old.one_way, &old.road_connections, old.avenue_side),
            "street tile {p:?} must survive a road change unchanged"
        );
    }
    for p in [point(12, 6), point(12, 7)] {
        let tile = map.tile(p).expect("tile");
        assert_eq!(tile.one_way, None, "streets carry no arrows");
        assert_eq!(tile.avenue_side, None, "streets are not avenues");
    }
}

/// Two parallel two-way streets with joined ends, one going on, keep all
/// their tiles through a later road change — the narrowing shape alone is
/// never enough.
#[test]
fn parallel_streets_with_joined_ends_stay_streets() {
    let mut engine = blank_engine();
    streets_with_joined_ends(&mut engine);
    let before = engine.snapshot().map.clone();

    lay(
        &mut engine,
        vec![point(2, 10), point(3, 10)],
        RoadPreset::TwoWay,
    );
    assert_street_pair_unchanged(&engine, &before);
}

/// The same beside a crossing street: junctions nearby must not turn the
/// joined street ends into an avenue end piece either.
#[test]
fn parallel_streets_with_joined_ends_beside_a_crossing_stay_streets() {
    let mut engine = blank_engine();
    streets_with_joined_ends(&mut engine);
    // A crossing street junctions both rows well away from the joined end.
    lay(
        &mut engine,
        (7..=9).map(|y| point(8, y)).collect(),
        RoadPreset::TwoWay,
    );
    let before = engine.snapshot().map.clone();
    assert!(
        engine
            .snapshot()
            .map
            .road_structures
            .iter()
            .any(|structure| structure.is_automatic_junction()),
        "fixture must form the crossing junction"
    );

    lay(
        &mut engine,
        vec![point(2, 12), point(3, 12)],
        RoadPreset::TwoWay,
    );
    assert_street_pair_unchanged(&engine, &before);
}

/// Taking a narrowing off and putting it back is exact: strip the stored
/// piece by hand into the plain-lane form a pre-D4 save would carry, let a
/// road change run the shared sequence, and the piece must come back
/// identical — arrows derived from the end, not read through anything.
#[test]
fn a_narrowing_round_trips_through_a_road_change() {
    let mut engine = blank_engine();
    avenue_ending_east(&mut engine);
    lay(
        &mut engine,
        (13..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    assert_narrowing(&engine, point(12, 6), point(12, 7));
    let stored = engine.snapshot().map.clone();

    // Hand-strip the piece into plain lanes: restore the lane arrows and
    // drop the join edge, the form `take_turnarounds_off` produces.
    let mut stripped = stored.clone();
    {
        let a = stripped.tile_mut(point(12, 6)).expect("tile");
        a.one_way = Some(Heading::West);
        a.road_connections.retain(|edge| *edge != Heading::South);
        let b = stripped.tile_mut(point(12, 7)).expect("tile");
        b.one_way = Some(Heading::East);
        b.road_connections.retain(|edge| *edge != Heading::North);
    }
    let mut engine = GameEngine::from_snapshot(GameSnapshot {
        map: stripped,
        ..engine.snapshot()
    })
    .expect("plain-lane city loads");

    // An unrelated road change runs take-off + put-back; the piece must
    // come back exactly as stored.
    lay(
        &mut engine,
        vec![point(2, 12), point(3, 12)],
        RoadPreset::TwoWay,
    );
    let after = engine.snapshot().map;
    for p in [point(12, 6), point(12, 7)] {
        let now = after.tile(p).expect("tile");
        let old = stored.tile(p).expect("tile");
        assert_eq!(
            (now.one_way, &now.road_connections, now.avenue_side),
            (old.one_way, &old.road_connections, old.avenue_side),
            "narrowing tile {p:?} must round-trip exactly"
        );
    }
}

/// Final-review regression: a two-tile avenue filling the gap between two
/// streets would narrow at both ends, and each end's only lane evidence is
/// the other end. D4's three-tile rule refuses the stroke atomically rather
/// than charging for four plain street tiles.
#[test]
fn a_two_tile_avenue_between_two_streets_refuses_atomically() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (3..=9).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    lay(
        &mut engine,
        (12..=18).map(|x| point(x, 7)).collect(),
        RoadPreset::TwoWay,
    );
    let before = engine.snapshot();
    let points: Vec<Point> = (10..=11).map(|x| point(x, 7)).collect();

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayRoadLine {
            points: points.clone(),
            preset: RoadPreset::DualBidirectional,
        },
        generation: 9,
    });
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::NoRoomToNarrow),
        "preview rejection: {:?}",
        preview.rejection
    );

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points,
        preset: RoadPreset::DualBidirectional,
    });
    assert!(!result.applied, "the unstable narrowing pair must refuse");
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::NoRoomToNarrow),
        "commit rejection: {:?}",
        result.rejection
    );
    assert_eq!(engine.snapshot().map, before.map);
    assert_eq!(engine.snapshot().budget, before.budget);
}

/// The vertical two-tile piece from the final-review reproduction: its lower
/// end is a valid narrowing onto the street, while its upper end is still a
/// plain open lane end because a two-tile arm has no room for a turnaround.
fn vertical_two_tile_piece_fixture() -> GameEngine {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (11..=13).map(|y| point(6, y)).collect(),
        RoadPreset::TwoWay,
    );
    lay_dual(&mut engine, (9..=10).map(|y| point(5, y)).collect());
    assert_two_tile_vertical_piece(&engine);
    engine
}

fn horizontal_dependence_stroke() -> GameIntent {
    GameIntent::LayRoadLine {
        points: (6..=11).map(|x| point(x, 8)).collect(),
        preset: RoadPreset::DualBidirectional,
    }
}

fn assert_two_tile_vertical_piece(engine: &GameEngine) {
    assert_narrowing(engine, point(5, 10), point(6, 10));
    let map = engine.snapshot().map;
    let southbound = map.tile(point(5, 9)).expect("southbound end");
    let northbound = map.tile(point(6, 9)).expect("northbound end");
    assert_eq!(southbound.one_way, Some(Heading::South));
    assert_eq!(southbound.avenue_side, Some(Heading::East));
    assert_eq!(northbound.one_way, Some(Heading::North));
    assert_eq!(northbound.avenue_side, Some(Heading::West));
    for p in [point(5, 9), point(6, 9), point(5, 10), point(6, 10)] {
        assert!(
            map.tile(p).expect("piece tile").road_structure_id.is_none(),
            "piece tile {p:?} must never be absorbed into a junction"
        );
    }
}

/// Final-review reproduction without track: the horizontal avenue would make
/// the vertical piece narrow at its second end too. Both narrowings would use
/// the other as their only evidence, so the stroke must refuse atomically;
/// a later unrelated edit and a save/load round trip then leave the original
/// piece exactly stable.
#[test]
fn mutually_dependent_narrowings_refuse_and_survive_an_unrelated_edit_and_load() {
    let mut engine = vertical_two_tile_piece_fixture();
    let before = engine.snapshot();

    let result = engine.dispatch(horizontal_dependence_stroke());
    assert!(!result.applied, "the dependent narrowing must refuse");
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::NoRoomToNarrow),
        "commit rejection: {:?}",
        result.rejection
    );
    assert_eq!(engine.snapshot().map, before.map);
    assert_eq!(engine.snapshot().budget, before.budget);

    let saved = engine.snapshot_for_save();
    let mut restored = GameEngine::from_snapshot(saved).expect("city must load");
    let unrelated = restored.dispatch(GameIntent::LayRoad {
        point: point(26, 16),
    });
    assert!(
        unrelated.applied,
        "unrelated street click must apply: {unrelated:?}"
    );
    assert_two_tile_vertical_piece(&restored);
}

/// The same reproduction with the track present. Track itself is not a road
/// change, so it must neither hide nor trigger the lifecycle failure: after
/// the atomic refusal, unrelated street and avenue strokes anywhere else on
/// the map still apply before and after a save/load round trip.
#[test]
fn mutually_dependent_narrowings_with_track_never_fail_a_later_unrelated_edit() {
    let mut engine = vertical_two_tile_piece_fixture();
    let result = engine.dispatch(horizontal_dependence_stroke());
    assert!(!result.applied, "the dependent narrowing must refuse");

    let track = engine.dispatch(GameIntent::LayTrackLine {
        points: vec![point(4, 9), point(5, 9)],
    });
    assert!(track.applied, "fixture track should apply: {track:?}");
    let saved = engine.snapshot_for_save();
    let mut restored = GameEngine::from_snapshot(saved).expect("city must load");

    let street = restored.dispatch(GameIntent::LayRoad {
        point: point(26, 16),
    });
    assert!(
        street.applied,
        "unrelated street click must apply: {street:?}"
    );
    let avenue = restored.dispatch(GameIntent::LayRoadLine {
        points: (20..=24).map(|x| point(x, 12)).collect(),
        preset: RoadPreset::DualBidirectional,
    });
    assert!(
        avenue.applied,
        "unrelated avenue stroke must apply: {avenue:?}"
    );
    let saved = restored.snapshot_for_save();
    let reloaded = GameEngine::from_snapshot(saved).expect("city must load again");
    assert_two_tile_vertical_piece(&reloaded);
    let reloaded_snapshot = reloaded.snapshot();
    let tracked = reloaded_snapshot
        .map
        .tile(point(5, 9))
        .expect("tracked road tile");
    assert!(tracked.has_track, "the track survives the round trip");
    assert!(tracked.road_structure_id.is_none());
}

/// Review reproduction: ordinary street strokes continuing a two-tile avenue
/// are not avenue widenings. An unstable end piece must downgrade to plain
/// lanes rather than refuse the unrelated street with `NoRoomToNarrow`.
#[test]
fn ordinary_streets_continue_a_two_tile_avenue_without_widening_rejection() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (9..=10).map(|y| point(4, y)).collect());
    lay(
        &mut engine,
        (6..=8).map(|y| point(4, y)).collect(),
        RoadPreset::TwoWay,
    );

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (11..=13).map(|y| point(4, y)).collect(),
        preset: RoadPreset::TwoWay,
    });

    assert!(
        result.applied,
        "the ordinary street continuation must apply: {result:?}"
    );
}

/// Review reproduction: joining end pairs beside side streets must reach a
/// fixpoint in the same road change. Otherwise the next unrelated stroke
/// anywhere on the map finishes the join and rewrites the avenue.
#[test]
fn side_street_end_pairs_join_before_an_unrelated_edit() {
    let mut engine = blank_engine();
    lay(
        &mut engine,
        (13..=14).map(|x| point(x, 10)).collect(),
        RoadPreset::TwoWay,
    );
    lay_dual(&mut engine, (11..=14).map(|x| point(x, 9)).collect());
    lay_dual(&mut engine, (10..=11).map(|y| point(11, y)).collect());

    let before = engine.snapshot().map;
    let end_tile = before.tile(point(14, 8)).expect("avenue end tile");
    assert_eq!(
        end_tile.one_way, None,
        "the side-street end pair must join immediately: {end_tile:?}"
    );
    assert!(
        end_tile.road_structure_id.is_some(),
        "the joined end pair must be absorbed into a junction: {end_tile:?}"
    );

    lay(
        &mut engine,
        (24..=26).map(|x| point(x, 16)).collect(),
        RoadPreset::TwoWay,
    );
    assert_eq!(
        engine.snapshot().map.tile(point(14, 8)),
        before.tile(point(14, 8)),
        "an unrelated street must not rewrite the avenue end"
    );
}
