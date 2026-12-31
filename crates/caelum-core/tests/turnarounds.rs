//! Turnarounds derived from the lanes after every road change (HPA-862).
//!
//! A turnaround is the bend at every open 2-Lane road end: the two end tiles
//! become two-way and gain an edge between them. Strokes never see one — the
//! shared road-change sequence takes turnarounds off before the change and
//! puts them back after it (D1), and clears arrows that no longer fit their
//! tile (D5), so the saved city always loads.

mod common;

use caelum_core::model::{
    GameMap, Heading, Point, PortDirection, RoadStructure, RoundaboutSize, RouteLegStatus,
    ServicePattern, TransitMode,
};
use caelum_core::road::RoadMutation;
use caelum_core::{GameEngine, GameIntent, RejectionCode, RoadMutationPreviewRequest, RoadPreset};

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

/// Review reproduction: placing one road tile beside an open 2-Lane end turns
/// the end tile into a two-way bend. Demolishing that side tile must restore
/// the end tile's lane arrow, its turnaround, the loop using it, and the
/// player's ability to extend the road.
#[test]
fn demolishing_a_side_tile_restores_the_turnaround_loop_and_extension() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (3..=10).map(|x| point(x, 10)).collect());
    for stop in [point(5, 8), point(8, 11)] {
        let added = engine.dispatch(GameIntent::AddBusStop { point: stop });
        assert!(added.applied, "fixture stop should apply: {added:?}");
    }
    let created = engine.dispatch(GameIntent::CreateRoute {
        mode: TransitMode::Bus,
        pattern: ServicePattern::Loop,
        waypoint_ids: vec!["stop-001".to_string(), "stop-002".to_string()],
    });
    assert!(created.applied, "fixture loop should apply: {created:?}");
    assert!(
        engine.snapshot().transit.routes[0]
            .legs
            .iter()
            .all(|leg| leg.status == RouteLegStatus::Connected),
        "fixture loop starts connected: {:?}",
        engine.snapshot().transit.routes[0].legs
    );
    let before = engine.snapshot();
    assert_turnaround(&engine, point(10, 9), point(10, 10));

    let placed = engine.dispatch(GameIntent::LayRoad {
        point: point(10, 11),
    });
    assert!(placed.applied, "fixture side tile should apply: {placed:?}");
    let removed = engine.dispatch(GameIntent::RemoveAtTile {
        point: point(10, 11),
    });
    assert!(
        removed.applied,
        "fixture side tile removal should apply: {removed:?}"
    );

    assert_turnaround(&engine, point(10, 9), point(10, 10));
    assert_eq!(
        engine.snapshot().map,
        before.map,
        "place-then-demolish must restore the original road map"
    );
    assert!(
        engine.snapshot().transit.routes[0]
            .legs
            .iter()
            .all(|leg| leg.status == RouteLegStatus::Connected),
        "the loop must reconnect: {:?}",
        engine.snapshot().transit.routes[0].legs
    );
    let extended = engine.dispatch(GameIntent::LayRoadLine {
        points: (10..=14).map(|x| point(x, 10)).collect(),
        preset: RoadPreset::DualBidirectional,
    });
    assert!(
        extended.applied,
        "extending the restored end should apply: {extended:?}"
    );
}

/// Corner form of the same review reproduction: two 2-Lane roads meet side to
/// side at the first road's end. Demolishing the second road must restore the
/// first road exactly, including the turnaround hidden by the corner contact.
#[test]
fn demolishing_a_corner_touching_dual_road_restores_the_other_turnaround() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=12).rev().map(|y| point(10, y)).collect());
    let before = engine.snapshot().map;
    assert_turnaround(&engine, point(10, 12), point(11, 12));
    lay_dual(&mut engine, (2..=9).map(|x| point(x, 13)).collect());

    let removed = engine.dispatch(GameIntent::RemoveAtTiles {
        points: (2..=9).flat_map(|x| [point(x, 12), point(x, 13)]).collect(),
    });
    assert!(
        removed.applied,
        "fixture corner road removal should apply: {removed:?}"
    );

    assert_turnaround(&engine, point(10, 12), point(11, 12));
    assert_eq!(
        engine.snapshot().map,
        before,
        "demolishing the corner-touching road must restore the original map"
    );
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

/// A city saved before D1 can still have plain open 2-Lane ends. A stroke
/// entirely inside that existing road authors nothing; restoring turnarounds
/// must not turn that no-op into a free accepted edit.
#[test]
fn interior_stroke_on_a_loaded_plain_road_is_refused_as_a_no_op() {
    let mut source = blank_engine();
    lay_dual(&mut source, (4..=8).map(|x| point(x, 7)).collect());
    let mut saved = source.snapshot_for_save();
    for (end, across, arrow) in [
        (point(4, 6), Heading::South, Heading::West),
        (point(4, 7), Heading::North, Heading::East),
        (point(8, 6), Heading::South, Heading::West),
        (point(8, 7), Heading::North, Heading::East),
    ] {
        let tile = saved.map.tile_mut(end).expect("turnaround end exists");
        tile.one_way = Some(arrow);
        tile.road_connections.retain(|edge| *edge != across);
    }
    let mut engine = GameEngine::from_snapshot(saved).expect("plain v15 ends still load");
    let before = engine.snapshot();
    let points: Vec<_> = (5..=7).map(|x| point(x, 7)).collect();

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::LayRoadLine {
            points: points.clone(),
            preset: RoadPreset::DualBidirectional,
        },
        generation: 1,
    });
    assert_eq!(
        preview.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::InvalidRoadStroke),
        "preview must keep the no-op refusal"
    );

    let result = engine.dispatch(GameIntent::LayRoadLine {
        points,
        preset: RoadPreset::DualBidirectional,
    });
    assert!(!result.applied, "the stroke authored nothing");
    assert_eq!(
        result.rejection.as_ref().map(|rejection| &rejection.code),
        Some(&RejectionCode::InvalidRoadStroke),
    );
    assert_eq!(engine.snapshot(), before);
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

/// Removing a stop or a building is not a road change: neither demolition
/// path may run the road steps, so the roads and their turnarounds stay
/// exactly as they were.
#[test]
fn removing_a_stop_or_a_building_leaves_turnarounds_alone() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=9).map(|x| point(x, 7)).collect());
    assert_turnaround(&engine, point(4, 6), point(4, 7));

    let stop = engine.dispatch(GameIntent::AddBusStop { point: point(5, 8) });
    assert!(
        stop.applied,
        "fixture stop should apply beside the road: {stop:?}"
    );
    let before_stop_removal = engine.snapshot().map;
    let removed_stop = engine.dispatch(GameIntent::RemoveAtTile { point: point(5, 8) });
    assert!(
        removed_stop.applied,
        "fixture stop removal should apply: {removed_stop:?}"
    );
    assert_eq!(
        engine.snapshot().map,
        before_stop_removal,
        "removing the stop must leave the roads and turnarounds alone"
    );

    engine.dispatch(GameIntent::PaintAreaRectangle {
        area: "residential".to_string(),
        start: point(2, 2),
        end: point(4, 4),
    });
    let house = engine.dispatch(GameIntent::PlaceBuilding {
        building_type: "largeHouse".to_string(),
        origin: point(2, 2),
        rotation: 0,
    });
    assert!(
        house.applied,
        "fixture house should apply in the zone: {house:?}"
    );
    let before_house_removal = engine.snapshot().map;
    let removed_house = engine.dispatch(GameIntent::RemoveAtTile { point: point(2, 2) });
    assert!(
        removed_house.applied,
        "fixture house removal should apply: {removed_house:?}"
    );
    assert_eq!(
        engine.snapshot().map,
        before_house_removal,
        "removing the building must leave the roads and turnarounds alone"
    );
    assert_turnaround(&engine, point(4, 6), point(4, 7));
}

/// A compact roundabout with a 2-Lane road drawn up to its west port: the
/// approach lane ends at the port, so it carries the port edge instead of a
/// turnaround while the roundabout stands.
fn roundabout_with_attached_dual_road() -> GameEngine {
    let mut engine = blank_engine();
    let placed = engine.dispatch(GameIntent::PlaceRoundabout {
        origin: point(10, 8),
        size: RoundaboutSize::Compact2x2,
    });
    assert!(
        placed.applied,
        "fixture roundabout should apply: {placed:?}"
    );
    lay_dual(&mut engine, (4..=9).map(|x| point(x, 9)).collect());
    let snapshot = engine.snapshot();
    for approach_point in [point(9, 8), point(9, 9)] {
        let approach = snapshot
            .map
            .tile(approach_point)
            .expect("approach tile exists");
        assert!(
            approach.road_connections.contains(&Heading::East),
            "fixture approach {approach_point:?} should attach to the roundabout port"
        );
    }
    engine
}

/// Removing a roundabout — by click or by drag — is a road change: the road
/// that ended at its port loses the port edge and gets its turnaround back
/// through the shared sequence, while the untouched open end keeps its
/// turnaround through take-off and put-back.
#[test]
fn removing_a_roundabout_by_click_and_by_drag_restores_the_turnarounds_on_the_roads_that_ended_at_it(
) {
    for removal in ["click", "drag"] {
        let mut engine = roundabout_with_attached_dual_road();

        let removed = match removal {
            "click" => engine.dispatch(GameIntent::RemoveAtTile {
                point: point(10, 8),
            }),
            _ => engine.dispatch(GameIntent::RemoveAtTiles {
                points: vec![point(10, 8), point(10, 9)],
            }),
        };
        assert!(
            removed.applied,
            "roundabout removal by {removal} should apply: {removed:?}"
        );
        assert!(
            !engine
                .snapshot()
                .map
                .road_structures
                .iter()
                .any(|structure| matches!(structure, RoadStructure::Roundabout { .. })),
            "the roundabout is gone"
        );
        // The road end that lost the port got its turnaround back.
        assert_turnaround(&engine, point(9, 8), point(9, 9));
        // The untouched open end keeps its turnaround.
        assert_turnaround(&engine, point(4, 8), point(4, 9));
    }
}

/// Mirror of the take-off rule, used to hand-edit a snapshot into the form
/// a city saved before derived turnarounds carries: restore each end tile's
/// arrow from the through tile behind it and drop the edge between the pair.
fn strip_turnaround(map: &mut GameMap, a: Point, b: Point) {
    let across = common::heading_between(a, b);
    let behind_edge = |map: &GameMap, tile_point: Point, exclude: Heading| {
        map.tile(tile_point)
            .expect("turnaround tile exists")
            .road_connections
            .iter()
            .copied()
            .find(|edge| *edge != exclude)
            .expect("turnaround tile has a behind edge")
    };
    let behind_a = offset_point(a, behind_edge(map, a, across));
    let behind_b = offset_point(b, behind_edge(map, b, common::opposite(across)));
    let arrow_a = map
        .tile(behind_a)
        .and_then(|tile| tile.one_way)
        .expect("behind tile carries the lane arrow");
    let arrow_b = map
        .tile(behind_b)
        .and_then(|tile| tile.one_way)
        .expect("behind tile carries the lane arrow");
    let tile_a = map.tile_mut(a).expect("turnaround tile exists");
    tile_a.one_way = Some(arrow_a);
    tile_a.road_connections.retain(|edge| *edge != across);
    let tile_b = map.tile_mut(b).expect("turnaround tile exists");
    tile_b.one_way = Some(arrow_b);
    tile_b
        .road_connections
        .retain(|edge| *edge != common::opposite(across));
}

fn offset_point(point: Point, heading: Heading) -> Point {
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

/// Review case: an unrelated track drag in a city saved with plain 2-Lane
/// ends (the form every pre-turnaround build saved) changes only the track
/// tiles, and the ends stay plain until the next road change — in the
/// preview and on release.
#[test]
fn a_track_drag_in_a_city_with_plain_dual_ends_changes_only_the_track_tiles() {
    let mut engine = blank_engine();
    lay_dual(&mut engine, (4..=9).map(|x| point(x, 8)).collect());
    assert_turnaround(&engine, point(4, 7), point(4, 8));
    assert_turnaround(&engine, point(9, 7), point(9, 8));
    let mut saved = engine.snapshot();
    strip_turnaround(&mut saved.map, point(4, 7), point(4, 8));
    strip_turnaround(&mut saved.map, point(9, 7), point(9, 8));
    let mut engine = GameEngine::from_snapshot(saved.clone()).expect("old-style city loads");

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
    let mut changed = preview.changed_tiles.clone();
    changed.sort();
    assert_eq!(changed, track_points, "only the track tiles change");

    let applied = engine.dispatch(GameIntent::LayTrackLine {
        points: track_points,
    });
    assert!(applied.applied, "fixture track should apply: {applied:?}");
    let after = engine.snapshot();
    for tile in &after.map.tiles {
        let expected_track = (tile.x, tile.y) == (2, 2) || (tile.x, tile.y) == (3, 2);
        assert_eq!(
            tile.has_track, expected_track,
            "only the track tiles carry track: {},{}",
            tile.x, tile.y
        );
        if expected_track {
            continue;
        }
        let old = saved.map.tile(point(tile.x, tile.y)).expect("same grid");
        assert_eq!(
            tile.road_connections, old.road_connections,
            "track drag must not touch road edges at {},{}",
            tile.x, tile.y
        );
        assert_eq!(
            tile.one_way, old.one_way,
            "track drag must not touch lane arrows at {},{}",
            tile.x, tile.y
        );
    }
    for end in [point(4, 7), point(4, 8), point(9, 7), point(9, 8)] {
        let tile = after.map.tile(end).expect("end tile exists");
        assert!(
            tile.one_way.is_some(),
            "dual end {end:?} stays a plain lane until the next road change"
        );
        assert_eq!(
            tile.road_connections.len(),
            1,
            "dual end {end:?} stays plain: {:?}",
            tile.road_connections
        );
    }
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

/// Review case: two opposing one-way ends whose bodies point away from each
/// other — an eastbound lane ending at (5,7) with its body to the west and a
/// westbound lane ending at (5,6) with its body to the east — are two
/// separate road ends, not the end of one paired road. The engine refuses
/// the second lane when drawn adjacently (`OneWayParallelTooClose`), so the
/// arrangement is built by snapshot restoration, the way `strip_turnaround`
/// hand-builds an old save. No turnaround may appear at that facing end,
/// and a later road change — which takes turnarounds off and puts them
/// back — must leave the arrangement exactly as it was.
#[test]
fn two_opposing_one_way_ends_are_not_joined_into_a_turnaround() {
    let mut engine = blank_engine();
    let eastbound = engine.dispatch(GameIntent::LayRoadLine {
        points: (1..=5).map(|x| point(x, 7)).collect(),
        preset: RoadPreset::OneWay,
    });
    assert!(
        eastbound.applied,
        "fixture eastbound lane should apply: {eastbound:?}"
    );

    // Hand-add the westbound lane ending at (5,6) with its body to the east,
    // one lane above the eastbound lane: tiles carry only lane-axis edges,
    // so the arrangement is a loadable city.
    let mut saved = engine.snapshot();
    for (x, connections) in [
        (5, vec![Heading::East]),
        (6, vec![Heading::East, Heading::West]),
        (7, vec![Heading::East, Heading::West]),
        (8, vec![Heading::West]),
    ] {
        let tile = saved
            .map
            .tile_mut(point(x, 6))
            .expect("blank-grid tile exists");
        tile.kind = "road".to_string();
        tile.one_way = Some(Heading::West);
        tile.road_connections = connections;
    }
    let mut engine = GameEngine::from_snapshot(saved).expect("the arrangement loads");

    // No turnaround at the facing end: both end tiles keep their one-way
    // arrows and their single lane edge.
    let arrangement = engine.snapshot().map.clone();
    let east_end = arrangement.tile(point(5, 7)).expect("end tile exists");
    assert_eq!(east_end.one_way, Some(Heading::East));
    assert_eq!(east_end.road_connections, vec![Heading::West]);
    let west_end = arrangement.tile(point(5, 6)).expect("end tile exists");
    assert_eq!(west_end.one_way, Some(Heading::West));
    assert_eq!(west_end.road_connections, vec![Heading::East]);

    // An unrelated road change runs take-off + put-back; the opposing ends
    // must come out unchanged.
    lay_dual(&mut engine, (2..=5).map(|x| point(x, 12)).collect());
    let after = engine.snapshot().map;
    for (x, y) in [(5, 6), (5, 7), (6, 6), (8, 6), (1, 7), (4, 7)] {
        let tile = after.tile(point(x, y)).expect("arrangement tile exists");
        let before = arrangement
            .tile(point(x, y))
            .expect("arrangement tile exists");
        assert_eq!(
            (tile.one_way, &tile.road_connections),
            (before.one_way, &before.road_connections),
            "opposing end tile {},{} must survive a road change unchanged",
            x,
            y
        );
    }
    let east_end = after.tile(point(5, 7)).expect("end tile exists");
    assert!(
        !east_end.road_connections.contains(&Heading::North),
        "no edge joins the opposing ends"
    );
}

/// Review case: a mixed demolition drag removes a compact roundabout AND
/// road tiles of the dual road leading to it. The drag must finish the road
/// change once, after all its removals: the shortened road ends with a
/// turnaround at its new open end, and nothing stale is left behind. The
/// preview and the commit share `remove_at_tiles`, so both must agree.
#[test]
fn a_mixed_drag_removing_a_roundabout_and_road_tiles_finishes_the_road_change_once() {
    let mut engine = roundabout_with_attached_dual_road();
    let drag = vec![point(10, 8), point(9, 8), point(9, 9)];

    let preview = engine.preview_road_mutation(RoadMutationPreviewRequest {
        mutation: RoadMutation::RemoveAtTiles {
            points: drag.clone(),
        },
        generation: 1,
    });
    assert_eq!(preview.rejection, None);
    for point in &drag {
        assert!(
            preview.changed_tiles.contains(point),
            "the preview reports the dragged tile {point:?}"
        );
    }

    let removed = engine.dispatch(GameIntent::RemoveAtTiles {
        points: drag.clone(),
    });
    assert!(removed.applied, "the mixed drag should apply: {removed:?}");

    // The roundabout and the dragged road tiles are gone.
    let map = &engine.snapshot().map;
    assert!(
        !map.road_structures
            .iter()
            .any(|structure| matches!(structure, RoadStructure::Roundabout { .. })),
        "no roundabout (and so no stale ports) remains"
    );
    for gone in [
        point(10, 8),
        point(10, 9),
        point(11, 8),
        point(11, 9),
        point(9, 8),
        point(9, 9),
    ] {
        let tile = map.tile(gone).expect("tile exists");
        assert_eq!(tile.kind, "empty", "dragged tile {gone:?} is cleared");
        assert!(
            tile.road_connections.is_empty(),
            "dragged tile {gone:?} keeps no edges"
        );
    }
    // The shortened road ends with a turnaround at its new open end, and the
    // untouched open end keeps its own.
    assert_turnaround(&engine, point(8, 8), point(8, 9));
    assert_turnaround(&engine, point(4, 8), point(4, 9));

    // The city loads again from its own snapshot.
    let saved = engine.snapshot_for_save();
    GameEngine::from_snapshot(saved).expect("the city must load from its own snapshot");
}
