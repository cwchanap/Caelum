//! What blocked a refused build (CAELUM-62): the core names a building, a
//! roundabout or a road that does not match, the same way for every tool.

use caelum_core::model::{Point, RoundaboutSize};
use caelum_core::road::RoadMutation;
use caelum_core::BlockedTileReason::{self, Building, BusStop, DifferentRoad, Roundabout};
use caelum_core::{
    GameEngine, GameIntent, GameplayRejection, RejectionCode, RoadMutationPreviewRequest,
    RoadPreset,
};

fn at(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn row(y: i32, xs: std::ops::RangeInclusive<i32>) -> Vec<Point> {
    xs.map(|x| at(x, y)).collect()
}

fn blank() -> GameEngine {
    let mut request = caelum_core::canonical_default_request();
    let caelum_core::SandboxCreationRequest::Sandbox {
        template_id,
        economy_preset,
        ..
    } = &mut request
    else {
        unreachable!("canonical default request is a sandbox");
    };
    *template_id = "blankGrid".to_string();
    *economy_preset = "creative".to_string();
    GameEngine::from_sandbox_request(request).unwrap()
}

fn build(engine: &mut GameEngine, intent: GameIntent) {
    let result = engine.dispatch(intent.clone());
    assert!(result.applied, "{intent:?} gave {:?}", result.rejection);
}

/// The refusal of a build, after checking that the drag preview, for the
/// tools that have one, gives the same answer.
fn refused(engine: &mut GameEngine, intent: GameIntent) -> GameplayRejection {
    let mutation = match intent.clone() {
        GameIntent::LayRoadLine { points, preset } => {
            Some(RoadMutation::LayRoadLine { points, preset })
        }
        GameIntent::LayTrackLine { points } => Some(RoadMutation::LayTrackLine { points }),
        GameIntent::PlaceRoundabout { origin, size } => {
            Some(RoadMutation::PlaceRoundabout { origin, size })
        }
        _ => None,
    };
    let preview = mutation.map(|mutation| {
        engine.preview_road_mutation(RoadMutationPreviewRequest {
            mutation,
            generation: 1,
        })
    });
    let result = engine.dispatch(intent.clone());
    let rejection = result
        .rejection
        .unwrap_or_else(|| panic!("{intent:?} was not refused"));
    if let Some(preview) = preview {
        assert_eq!(preview.rejection.as_ref(), Some(&rejection), "{intent:?}");
    }
    rejection
}

fn street(points: Vec<Point>, preset: RoadPreset) -> GameIntent {
    GameIntent::LayRoadLine { points, preset }
}

fn zone(start: Point, end: Point) -> GameIntent {
    GameIntent::PaintAreaRectangle {
        area: "residential".to_string(),
        start,
        end,
    }
}

fn house(origin: Point) -> GameIntent {
    GameIntent::PlaceBuilding {
        building_type: "smallHouse".to_string(),
        origin,
        rotation: 0,
    }
}

/// Every tool that can be refused for what stands on `points`.
fn all_tools_on(points: Vec<Point>) -> Vec<GameIntent> {
    let first = points[0];
    vec![
        street(points.clone(), RoadPreset::TwoWay),
        street(points.clone(), RoadPreset::OneWay),
        street(points.clone(), RoadPreset::DualBidirectional),
        GameIntent::LayTrackLine { points },
        GameIntent::PlaceRoundabout {
            origin: first,
            size: RoundaboutSize::Compact2x2,
        },
        house(first),
        zone(first, first),
    ]
}

fn assert_cause(engine: &mut GameEngine, intents: Vec<GameIntent>, cause: BlockedTileReason) {
    let before = engine.snapshot();
    for intent in intents {
        let rejection = refused(engine, intent.clone());
        assert_eq!(
            rejection.context.blocked_reason,
            Some(cause),
            "{intent:?} gave {rejection:?}"
        );
    }
    assert_eq!(engine.snapshot(), before);
}

#[test]
fn a_building_in_the_way_is_named_for_every_tool() {
    let mut engine = blank();
    build(&mut engine, zone(at(5, 5), at(8, 6)));
    build(&mut engine, house(at(5, 5)));

    let mut tools = all_tools_on(row(5, 5..=6));
    tools.push(GameIntent::AddBusStop { point: at(5, 5) });
    // The house's first tile is free, its second one is not.
    tools.push(house(at(4, 5)));
    assert_cause(&mut engine, tools, Building);
}

#[test]
fn a_roundabout_in_the_way_is_named_for_every_tool() {
    let mut engine = blank();
    build(
        &mut engine,
        GameIntent::PlaceRoundabout {
            origin: at(10, 10),
            size: RoundaboutSize::Compact2x2,
        },
    );

    let mut tools = all_tools_on(row(10, 10..=11));
    // A street drawn across it, from open land on both sides.
    tools.push(street(row(10, 7..=14), RoadPreset::TwoWay));
    assert_cause(&mut engine, tools, Roundabout);
}

#[test]
fn a_road_that_does_not_match_the_stroke_is_named() {
    let mut engine = blank();
    build(&mut engine, street(row(4, 3..=9), RoadPreset::OneWay));
    build(&mut engine, street(row(8, 3..=9), RoadPreset::TwoWay));
    build(&mut engine, street(row(9, 3..=9), RoadPreset::TwoWay));
    build(
        &mut engine,
        street(row(14, 3..=9), RoadPreset::DualBidirectional),
    );

    let against: Vec<Point> = row(4, 3..=9).into_iter().rev().collect();
    assert_cause(
        &mut engine,
        vec![
            // A one-way street against the one that is there.
            street(against, RoadPreset::OneWay),
            // A one-way street along a street.
            street(row(8, 3..=9), RoadPreset::OneWay),
            // An avenue over old streets in both of its rows.
            street(row(9, 3..=9), RoadPreset::DualBidirectional),
            // An avenue over one lane of another avenue.
            street(row(15, 3..=9), RoadPreset::DualBidirectional),
        ],
        DifferentRoad,
    );
}

#[test]
fn a_stop_in_the_way_is_named_for_streets_and_track_too() {
    let mut engine = blank();
    build(&mut engine, street(row(4, 3..=9), RoadPreset::TwoWay));
    build(&mut engine, GameIntent::AddBusStop { point: at(5, 5) });
    assert_cause(&mut engine, all_tools_on(vec![at(5, 5)]), BusStop);
}

#[test]
fn a_block_without_a_named_cause_stays_plain() {
    let mut engine = blank();
    build(&mut engine, zone(at(3, 4), at(9, 6)));
    build(&mut engine, street(row(4, 3..=9), RoadPreset::TwoWay));
    let on_the_street = refused(&mut engine, house(at(5, 4)));
    assert_eq!(on_the_street.code, RejectionCode::BlockedFootprint);
    assert_eq!(on_the_street.context.blocked_reason, None);
}
