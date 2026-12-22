//! Turnarounds derived from the lanes after every road change (HPA-862).
//!
//! A turnaround is the bend at every open 2-Lane road end: the two end tiles
//! become two-way and gain an edge between them. Strokes never see one — the
//! shared road-change sequence takes turnarounds off before the change and
//! puts them back after it (D1), and clears arrows that no longer fit their
//! tile (D5), so the saved city always loads.

mod common;

use caelum_core::model::{GameMap, Heading, Point, PortDirection, RoadStructure, RoundaboutSize};
use caelum_core::road::RoadMutation;
use caelum_core::{GameEngine, GameIntent, RejectionCode, RoadMutationPreviewRequest, RoadPreset};

fn point(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn blank_engine() -> GameEngine {
    let mut request = caelum_core::canonical_default_request();
    request.template_id = "blankGrid".to_string();
    GameEngine::from_sandbox_request(request)
        .expect("blank grid fixture request should remain valid")
}

fn lay_dual(engine: &mut GameEngine, points: Vec<Point>) {
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points,
        preset: RoadPreset::DualBidirectional,
    });
    assert!(
        result.applied,
        "fixture dual stroke should apply: {result:?}"
    );
}

/// D5 save bug on main: the southbound lane end at (10,12) picks up a lateral
/// west edge from the second stroke, leaving a one-way tile with an edge
/// across its arrow. Loading that snapshot used to fail with
/// `invalidOneWayAxis`; the D5 rule turns the tile into a bend (two-way) so
/// the city loads again from its own snapshot.
#[test]
fn two_dual_strokes_touching_at_a_corner_load_from_their_own_snapshot() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=12).rev().map(|y| point(10, y)).collect());
    lay_dual(&mut engine, (2..=9).map(|x| point(x, 13)).collect());

    let saved = engine.snapshot_for_save();
    GameEngine::from_snapshot(saved).expect("the city must load again from its own snapshot");
}

/// The pair lookup: assert `a` and `b` form a turnaround on the stored map —
/// both tiles two-way with a mutual edge.
fn assert_turnaround(engine: &GameEngine, a: Point, b: Point) {
    let map = &engine.snapshot().map;
    let a_tile = map.tile(a).expect("turnaround tile exists");
    let b_tile = map.tile(b).expect("turnaround tile exists");
    assert_eq!(a_tile.one_way, None, "turnaround tile {a:?} is two-way");
    assert_eq!(b_tile.one_way, None, "turnaround tile {b:?} is two-way");
    let across = common::heading_between(a, b);
    assert!(
        a_tile.road_connections.contains(&across),
        "turnaround tile {a:?} needs the edge toward {b:?}: {:?}",
        a_tile.road_connections
    );
    assert!(
        b_tile.road_connections.contains(&common::opposite(across)),
        "turnaround tile {b:?} needs the reciprocal edge: {:?}",
        b_tile.road_connections
    );
}

#[test]
fn open_dual_ends_get_a_turnaround_on_each_of_the_four_sides() {
    let mut engine = blank_engine();
    // Horizontal dual road (canonical east forward lane at y=7): open ends at
    // the west and east ends of the pair.
    lay_dual(&mut engine, (4..=8).map(|x| point(x, 7)).collect());
    assert_turnaround(&engine, point(4, 6), point(4, 7));
    assert_turnaround(&engine, point(8, 6), point(8, 7));

    // Vertical dual road (canonical south forward lane at x=10): open ends at
    // the north and south ends of the pair.
    lay_dual(&mut engine, (2..=6).map(|y| point(14, y)).collect());
    assert_turnaround(&engine, point(14, 2), point(15, 2));
    assert_turnaround(&engine, point(14, 6), point(15, 6));
}

#[test]
fn extending_in_two_strokes_equals_one_stroke() {
    let mut one_stroke = blank_engine();
    lay_dual(&mut one_stroke, (4..=10).map(|x| point(x, 7)).collect());

    let mut two_strokes = blank_engine();
    lay_dual(&mut two_strokes, (4..=7).map(|x| point(x, 7)).collect());
    // The extension starts on the previous stroke's end tile.
    lay_dual(&mut two_strokes, (7..=10).map(|x| point(x, 7)).collect());

    assert_eq!(
        two_strokes.snapshot().map,
        one_stroke.snapshot().map,
        "extending from the end tile must equal one stroke"
    );
}

#[test]
fn cutting_mid_road_gives_both_halves_a_turnaround_and_repairing_restores_the_map() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=12).map(|x| point(x, 7)).collect());
    let whole = engine.snapshot().map;

    engine.dispatch(GameIntent::RemoveAtTiles {
        points: vec![point(8, 6), point(8, 7)],
    });
    let cut = engine.snapshot().map;
    assert_ne!(cut, whole, "the cut must sever the road");
    // Both halves now end open at the cut and get a turnaround each.
    assert_turnaround(&engine, point(7, 6), point(7, 7));
    assert_turnaround(&engine, point(9, 6), point(9, 7));

    lay_dual(&mut engine, vec![point(7, 7), point(8, 7)]);
    let repaired = engine.snapshot().map;
    assert_eq!(repaired, whole, "repairing the cut must restore the map");
}

#[test]
fn one_tile_arms_get_no_turnaround_but_two_tile_arms_do() {
    let mut engine = blank_engine();
    // Two dual roads crossing: a 2x2 automatic junction in the middle, with
    // two-tile arms east/west and one-tile arms north/south.
    lay_dual(&mut engine, (5..=10).map(|x| point(x, 7)).collect());
    lay_dual(&mut engine, (5..=8).map(|y| point(7, y)).collect());
    let map = engine.snapshot().map;
    assert!(
        map.road_structures
            .iter()
            .any(|structure| structure.is_automatic_junction()),
        "fixture must form the crossing junction"
    );

    // The east/west arms are two tiles long: their ends get turnarounds.
    assert_turnaround(&engine, point(5, 6), point(5, 7));
    assert_turnaround(&engine, point(10, 6), point(10, 7));
    // The north/south arms are one tile long: no turnaround there.
    let snapshot = engine.snapshot();
    for point in [point(7, 5), point(8, 5), point(7, 8), point(8, 8)] {
        let tile = snapshot.map.tile(point).expect("arm tile exists");
        assert!(
            tile.one_way.is_some() || tile.road_connections.len() == 1,
            "one-tile arm end {point:?} must stay a plain lane tile"
        );
    }
}

/// Step 8 compares the final map with the player's map, turnarounds
/// included, so redrawing an existing road is still refused as a no-op —
/// even though the taken-off-and-restored map differs from the plain-lane
/// view the stroke was applied to.
#[test]
fn redrawing_an_existing_road_with_its_turnarounds_is_refused() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=8).map(|x| point(x, 7)).collect());
    assert_turnaround(&engine, point(4, 6), point(4, 7));
    let before = engine.snapshot();

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (4..=8).map(|x| point(x, 7)).collect(),
        preset: RoadPreset::DualBidirectional,
    });
    assert!(!result.applied, "redrawing the road is a no-op");
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::InvalidRoadStroke),
    );
    assert_eq!(engine.snapshot(), before);
}

/// Review case: from a 2-Lane road ending at (10,7), a One-Way stroke
/// starting at (10,7) is refused with the turnaround intact, and one
/// starting at (11,7) works — in the preview and on release.
#[test]
fn one_way_stroke_on_the_end_tile_is_refused_with_the_turnaround_intact() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (6..=10).map(|x| point(x, 7)).collect());
    let with_turnaround = engine.snapshot().map;
    assert_turnaround(&engine, point(10, 6), point(10, 7));

    for rejection in [
        engine
            .preview_road_mutation(RoadMutationPreviewRequest {
                mutation: RoadMutation::LayRoadLine {
                    points: (10..=12).map(|x| point(x, 7)).collect(),
                    preset: RoadPreset::OneWay,
                },
                generation: 1,
            })
            .rejection,
        engine
            .dispatch(GameIntent::LayRoadLine {
                points: (10..=12).map(|x| point(x, 7)).collect(),
                preset: RoadPreset::OneWay,
            })
            .rejection,
    ] {
        assert_eq!(
            rejection.as_ref().map(|rejection| &rejection.code),
            Some(&RejectionCode::OneWayParallelTooClose),
            "the stroke onto the end tile is too close to the other lane"
        );
    }
    assert_eq!(
        engine.snapshot().map,
        with_turnaround,
        "the refusal leaves the turnaround intact"
    );

    // Starting one tile further works, in the preview and on release.
    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayRoadLine {
            points: (11..=13).map(|x| point(x, 7)).collect(),
            preset: RoadPreset::OneWay,
        },
        generation: 2,
    });
    assert_eq!(preview.rejection, None);
    assert!(preview.changed_tiles.contains(&point(11, 7)));
    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (11..=13).map(|x| point(x, 7)).collect(),
        preset: RoadPreset::OneWay,
    });
    assert!(
        result.applied,
        "the offset One-Way stroke works: {result:?}"
    );
}

/// Review case: a One-Way stroke from (9,4) to (9,8) beside a compact
/// roundabout at (10,8) gives a two-way port at once, and an unrelated edit
/// does not change it — in the preview and on release. Ports are recorded
/// last, from the finished map where the stroke's end tile has become a
/// two-way bend.
#[test]
fn one_way_stroke_beside_a_roundabout_gives_a_two_way_port_at_once() {
    let mut engine = blank_engine();
    let placed = engine.dispatch(GameIntent::PlaceRoundabout {
        origin: point(10, 8),
        size: RoundaboutSize::Compact2x2,
    });
    assert!(
        placed.applied,
        "fixture roundabout should apply: {placed:?}"
    );

    let stroke = RoadMutation::LayRoadLine {
        points: (4..=8).map(|y| point(9, y)).collect(),
        preset: RoadPreset::OneWay,
    };
    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: stroke.clone(),
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(
        preview_port_directions(&preview.generated_structures),
        vec![(point(10, 8), Heading::West, PortDirection::TwoWay)],
        "the preview already shows the two-way port"
    );

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points: (4..=8).map(|y| point(9, y)).collect(),
        preset: RoadPreset::OneWay,
    });
    assert!(result.applied, "fixture stroke should apply: {result:?}");
    assert_eq!(
        stored_port_directions(&engine.snapshot().map),
        vec![(point(10, 8), Heading::West, PortDirection::TwoWay)],
        "the release records the two-way port"
    );
    // The stroke's end tile became a bend: two-way with the port edge.
    let snapshot = engine.snapshot();
    let end = snapshot
        .map
        .tile(point(9, 8))
        .expect("stroke end tile exists");
    assert_eq!(end.one_way, None, "the end tile is a two-way bend");
    assert!(end.road_connections.contains(&Heading::East));

    // An unrelated edit changes neither the port nor the bend.
    let unrelated = RoadMutation::LayRoadLine {
        points: vec![point(2, 2), point(3, 2)],
        preset: RoadPreset::TwoWay,
    };
    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: unrelated.clone(),
        generation: 2,
    });
    assert_eq!(preview.rejection, None);
    assert_eq!(
        preview_port_directions(&preview.generated_structures),
        vec![],
        "the unrelated preview leaves the roundabout unchanged"
    );
    let applied = engine.dispatch(GameIntent::LayRoadLine {
        points: vec![point(2, 2), point(3, 2)],
        preset: RoadPreset::TwoWay,
    });
    assert!(applied.applied, "fixture edit should apply: {applied:?}");
    assert_eq!(
        stored_port_directions(&engine.snapshot().map),
        vec![(point(10, 8), Heading::West, PortDirection::TwoWay)],
        "the unrelated edit does not change the port"
    );
}

/// The roundabout's west port direction from stored structures, sorted.
fn stored_port_directions(map: &GameMap) -> Vec<(Point, Heading, PortDirection)> {
    let mut ports = Vec::new();
    for structure in &map.road_structures {
        if let RoadStructure::Roundabout { ports: stored, .. } = structure {
            for port in stored {
                if let Some(direction) = port.direction {
                    ports.push((port.point, port.edge, direction));
                }
            }
        }
    }
    ports.sort_by_key(|(point, edge, _)| (*point, *edge));
    ports
}

/// The same, from a preview's generated structures.
fn preview_port_directions(structures: &[RoadStructure]) -> Vec<(Point, Heading, PortDirection)> {
    let mut ports = Vec::new();
    for structure in structures {
        if let RoadStructure::Roundabout {
            ports: generated, ..
        } = structure
        {
            for port in generated {
                if let Some(direction) = port.direction {
                    ports.push((port.point, port.edge, direction));
                }
            }
        }
    }
    ports.sort_by_key(|(point, edge, _)| (*point, *edge));
    ports
}

/// Track is not a road change (D1): neither the track preview nor the track
/// release may run the road steps. A city saved by the old build (which
/// recorded roundabout ports before arrows could change) carries a stale
/// port; running the steps anywhere would re-record it in the preview, while
/// the release leaves it alone.
#[test]
fn track_preview_matches_release_and_never_runs_the_road_steps() {
    let mut engine = blank_engine();
    let placed = engine.dispatch(GameIntent::PlaceRoundabout {
        origin: point(10, 8),
        size: RoundaboutSize::Compact2x2,
    });
    assert!(
        placed.applied,
        "fixture roundabout should apply: {placed:?}"
    );
    let stroked = engine.dispatch(GameIntent::LayRoadLine {
        points: (4..=8).map(|y| point(9, y)).collect(),
        preset: RoadPreset::OneWay,
    });
    assert!(stroked.applied, "fixture stroke should apply: {stroked:?}");

    // The old build recorded ports before arrows could change, so save the
    // city with the west port missing even though the map has the edge.
    let mut saved = engine.snapshot();
    for structure in &mut saved.map.road_structures {
        if let RoadStructure::Roundabout { ports, .. } = structure {
            ports.retain(|port| !(port.point == point(10, 8) && port.edge == Heading::West));
        }
    }
    let mut engine = GameEngine::from_snapshot(saved).expect("stale-port city loads");

    let track_points = vec![point(2, 2), point(3, 2)];
    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayTrackLine {
            points: track_points.clone(),
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    assert!(
        preview.generated_structures.is_empty(),
        "the track preview must not run the road steps: {:?}",
        preview.generated_structures
    );
    assert!(preview.route_impacts.is_empty());

    let result = engine.dispatch(GameIntent::LayTrackLine {
        points: track_points,
    });
    assert!(result.applied, "fixture track should apply: {result:?}");
    assert_eq!(
        stored_port_directions(&engine.snapshot().map),
        vec![],
        "release leaves the stale port alone"
    );
}
