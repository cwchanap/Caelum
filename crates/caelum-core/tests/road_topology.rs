#![allow(deprecated)]

use caelum_core::model::{
    DrivingSide, GameMap, Heading, LegFailureReason, MovementKind, PathGeometry, Point,
    RoadStructure, RoundaboutSize, Tile, TransitPath, TripPosition,
};
use caelum_core::road_topology::{
    RoadState, RoadTopology, BUS_TILE_MILLIS, CROSS_TURN_MILLIS, NEAR_TURN_MILLIS,
};
use caelum_core::roundabouts::{roundabout_structure_id, roundabout_template};

fn point(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn blank_map(width: u8, height: u8) -> GameMap {
    let tiles = (0..i32::from(height))
        .flat_map(|y| {
            (0..i32::from(width)).map(move |x| Tile {
                id: format!("tile-{x}-{y}"),
                x,
                y,
                kind: "empty".to_string(),
                area: None,
                has_track: false,
                one_way: None,
                road_connections: Vec::new(),
                road_structure_id: None,
                avenue_side: None,
                bus_lane: false,
            })
        })
        .collect();
    GameMap {
        width,
        height,
        driving_side: DrivingSide::Right,
        tiles,
        road_structures: Vec::new(),
    }
}

fn heading_between(from: Point, to: Point) -> Heading {
    match (to.x - from.x, to.y - from.y) {
        (0, -1) => Heading::North,
        (1, 0) => Heading::East,
        (0, 1) => Heading::South,
        (-1, 0) => Heading::West,
        delta => panic!("fixture points are not adjacent: {delta:?}"),
    }
}

fn opposite(heading: Heading) -> Heading {
    match heading {
        Heading::North => Heading::South,
        Heading::East => Heading::West,
        Heading::South => Heading::North,
        Heading::West => Heading::East,
    }
}

fn offset(position: Point, heading: Heading) -> Point {
    match heading {
        Heading::North => point(position.x, position.y - 1),
        Heading::East => point(position.x + 1, position.y),
        Heading::South => point(position.x, position.y + 1),
        Heading::West => point(position.x - 1, position.y),
    }
}

fn road(map: &mut GameMap, position: Point, one_way: Option<Heading>) {
    let tile = map.tile_mut(position).expect("fixture road is in bounds");
    tile.kind = "road".to_string();
    tile.one_way = one_way;
}

fn connect(map: &mut GameMap, first: Point, second: Point) {
    let heading = heading_between(first, second);
    road(map, first, map.tile(first).and_then(|tile| tile.one_way));
    road(map, second, map.tile(second).and_then(|tile| tile.one_way));
    map.tile_mut(first).unwrap().road_connections.push(heading);
    map.tile_mut(second)
        .unwrap()
        .road_connections
        .push(opposite(heading));
}

fn corridor(map: &mut GameMap, points: &[Point], one_way: Option<Heading>) {
    for position in points {
        road(map, *position, one_way);
    }
    for pair in points.windows(2) {
        connect(map, pair[0], pair[1]);
    }
}

fn automatic_junction(
    map: &mut GameMap,
    id: &str,
    footprint: Vec<Point>,
    port_keys: &[(Point, Heading)],
) {
    for position in &footprint {
        road(map, *position, None);
        map.tile_mut(*position).unwrap().road_structure_id = Some(id.to_string());
    }
    let ports = port_keys
        .iter()
        .enumerate()
        .map(|(index, (position, edge))| caelum_core::model::RoadPort {
            id: format!("{id}-port-{index}"),
            point: *position,
            edge: *edge,
            direction: None,
        })
        .collect();
    map.road_structures.push(RoadStructure::AutomaticJunction {
        id: id.to_string(),
        footprint,
        ports,
        control: caelum_core::model::JunctionControl::None,
        waiting_port_ids: Vec::new(),
    });
}

fn four_way_topology() -> RoadTopology {
    four_way_topology_on(DrivingSide::Right)
}

fn four_way_topology_on(driving_side: DrivingSide) -> RoadTopology {
    let mut map = blank_map(7, 7);
    map.driving_side = driving_side;
    let center = point(3, 3);
    for neighbor in [point(3, 2), point(4, 3), point(3, 4), point(2, 3)] {
        connect(&mut map, center, neighbor);
    }
    automatic_junction(
        &mut map,
        "cross",
        vec![center],
        &[
            (center, Heading::North),
            (center, Heading::East),
            (center, Heading::South),
            (center, Heading::West),
        ],
    );
    RoadTopology::compile(&map).unwrap()
}

fn junction_state(incoming_heading: Heading) -> RoadState {
    RoadState {
        position: point(3, 3),
        incoming_heading,
    }
}

#[test]
fn classifies_all_ordinary_junction_movements() {
    let topology = four_way_topology();
    let cases = [
        (Heading::North, Heading::North, MovementKind::Straight),
        (Heading::North, Heading::East, MovementKind::RightTurn),
        (Heading::North, Heading::West, MovementKind::LeftTurn),
        (Heading::North, Heading::South, MovementKind::UTurn),
    ];

    for (incoming, outgoing, expected) in cases {
        assert_eq!(
            topology
                .transition_for(junction_state(incoming), outgoing)
                .unwrap()
                .movement,
            expected
        );
    }
}

/// CAELUM-70 D2: on the left the turn towards the oncoming side is the right
/// turn, so the costs swap — the right turn crosses traffic (1 s) and the
/// left turn keeps to the near side (0.5 s). One junction tile crossing adds
/// the approach road's tile rate on top of either.
#[test]
fn left_side_junction_swaps_the_turn_costs() {
    let topology = four_way_topology_on(DrivingSide::Left);
    let cases = [
        (
            Heading::North,
            Heading::East,
            MovementKind::RightTurn,
            BUS_TILE_MILLIS + CROSS_TURN_MILLIS,
        ),
        (
            Heading::North,
            Heading::West,
            MovementKind::LeftTurn,
            BUS_TILE_MILLIS + NEAR_TURN_MILLIS,
        ),
    ];

    for (incoming, outgoing, expected_movement, expected_millis) in cases {
        let transition = topology
            .transition_for(junction_state(incoming), outgoing)
            .unwrap();
        assert_eq!(transition.movement, expected_movement);
        assert_eq!(transition.travel_millis, expected_millis);
    }
}

struct DualCrossFixture {
    map: GameMap,
    topology: RoadTopology,
}

impl DualCrossFixture {
    fn enters_lane_wrong_way(&self, step: &caelum_core::model::RoadPathStep) -> bool {
        let destination = match &step.geometry {
            PathGeometry::Line { to, .. } | PathGeometry::QuadraticBezier { to, .. } => {
                point(to.x.round() as i32, to.y.round() as i32)
            }
        };
        self.map
            .tile(destination)
            .and_then(|tile| tile.one_way)
            .is_some_and(|heading| heading != step.leaving_heading)
    }
}

fn dual_cross_fixture() -> DualCrossFixture {
    let mut map = blank_map(20, 12);
    corridor(
        &mut map,
        &(6..=15).map(|x| point(x, 8)).collect::<Vec<_>>(),
        Some(Heading::East),
    );
    corridor(
        &mut map,
        &(6..=15).map(|x| point(x, 9)).collect::<Vec<_>>(),
        Some(Heading::West),
    );
    corridor(
        &mut map,
        &(3..=8).rev().map(|y| point(15, y)).collect::<Vec<_>>(),
        Some(Heading::North),
    );
    let center = point(15, 8);
    automatic_junction(
        &mut map,
        "dual-cross",
        vec![center],
        &[
            (center, Heading::North),
            (center, Heading::South),
            (center, Heading::West),
        ],
    );
    let topology = RoadTopology::compile(&map).unwrap();
    DualCrossFixture { map, topology }
}

#[test]
fn turns_between_dual_bidirectional_corridors_choose_the_compatible_outbound_lane() {
    let fixture = dual_cross_fixture();
    let path = fixture
        .topology
        .find_path_between_access_tiles(&fixture.map, point(6, 8), point(15, 3), None, None)
        .expect("west approach must turn north");

    assert!(path
        .road_steps()
        .iter()
        .any(|step| step.movement == MovementKind::LeftTurn));
    assert!(path
        .road_steps()
        .iter()
        .all(|step| !fixture.enters_lane_wrong_way(step)));
    assert_eq!(
        path.road_steps().last().unwrap().leaving_heading,
        Heading::North
    );
}

struct TurnPenaltyFixture {
    map: GameMap,
    topology: RoadTopology,
    from: Point,
    to: Point,
    expected_cheaper_millis: u64,
    fewer_tiles_with_uturn: Vec<Point>,
}

fn turn_penalty_fixture() -> TurnPenaltyFixture {
    let mut map = blank_map(8, 5);
    let from = point(1, 2);
    let entry = point(2, 2);
    let alternate = point(3, 2);
    let to = point(4, 2);
    let direct_exit = point(5, 2);
    corridor(&mut map, &[from, entry], Some(Heading::East));
    corridor(&mut map, &[alternate, to], Some(Heading::East));
    connect(&mut map, entry, alternate);
    connect(&mut map, direct_exit, to);
    road(&mut map, direct_exit, None);
    automatic_junction(
        &mut map,
        "weighted-junction",
        vec![entry, direct_exit],
        &[
            (entry, Heading::West),
            (entry, Heading::East),
            (direct_exit, Heading::West),
        ],
    );
    let topology = RoadTopology::compile(&map).unwrap();
    TurnPenaltyFixture {
        map,
        topology,
        from,
        to,
        expected_cheaper_millis: 3_750,
        fewer_tiles_with_uturn: vec![from, entry],
    }
}

#[test]
fn weighted_search_can_prefer_more_steps_with_a_cheaper_turn_sequence() {
    let fixture = turn_penalty_fixture();
    let path = fixture
        .topology
        .find_path_between_access_tiles(&fixture.map, fixture.from, fixture.to, None, None)
        .unwrap();

    assert_eq!(
        (path.total_travel_seconds() * 1_000.0).round() as u64,
        fixture.expected_cheaper_millis
    );
    assert_ne!(
        path.road_steps()
            .iter()
            .map(|step| step.position)
            .collect::<Vec<_>>(),
        fixture.fewer_tiles_with_uturn
    );
}

struct EqualCostFixture {
    path: TransitPath,
}

impl EqualCostFixture {
    fn path_key(&self) -> Vec<(Point, Heading, Heading, MovementKind)> {
        self.path
            .road_steps()
            .iter()
            .map(|step| {
                (
                    step.position,
                    step.entering_heading,
                    step.leaving_heading,
                    step.movement,
                )
            })
            .collect()
    }
}

fn equal_cost_fixture(
    rebuild_tiles: bool,
    from_preferred: Option<Heading>,
    to_preferred: Option<Heading>,
) -> EqualCostFixture {
    let mut map = blank_map(6, 5);
    for corridor_points in [
        vec![
            point(1, 2),
            point(1, 1),
            point(2, 1),
            point(2, 2),
            point(3, 2),
        ],
        vec![
            point(1, 2),
            point(1, 3),
            point(2, 3),
            point(3, 3),
            point(3, 2),
        ],
    ] {
        // Both routes take four transitions and cost 7,000 ms, but have
        // different first and last headings.
        corridor(&mut map, &corridor_points, None);
    }
    if rebuild_tiles {
        map.tiles.reverse();
    }
    let topology = RoadTopology::compile(&map).unwrap();
    let path = topology
        .find_path_between_access_tiles(
            &map,
            point(1, 2),
            point(3, 2),
            from_preferred,
            to_preferred,
        )
        .unwrap();
    EqualCostFixture { path }
}

#[test]
fn equal_cost_paths_use_canonical_direction_and_stable_structure_ties() {
    let first = equal_cost_fixture(false, None, None).path_key();
    let rebuilt = equal_cost_fixture(true, None, None).path_key();
    assert_eq!(first, rebuilt);
    assert_eq!(first.first().unwrap().2, Heading::North);
}

#[test]
fn equal_cost_paths_honor_preferred_start_and_goal_headings() {
    let from_preferred = equal_cost_fixture(false, Some(Heading::South), None).path_key();
    assert_eq!(
        from_preferred.first().unwrap().2,
        Heading::South,
        "an equal-cost tie should honor the preferred start heading"
    );
    assert_eq!(from_preferred.last().unwrap().2, Heading::North);

    let to_preferred = equal_cost_fixture(false, None, Some(Heading::North)).path_key();
    assert_eq!(to_preferred.first().unwrap().2, Heading::South);
    assert_eq!(
        to_preferred.last().unwrap().2,
        Heading::North,
        "an equal-cost tie should honor the preferred goal heading"
    );
}

struct PairedLaneFixture {
    map: GameMap,
    topology: RoadTopology,
    midblock_left: Point,
    midblock_right: Point,
    legal_start: Point,
    wrong_way_end: Point,
}

fn paired_lane_fixture() -> PairedLaneFixture {
    let mut map = blank_map(8, 6);
    corridor(
        &mut map,
        &(1..=5).map(|x| point(x, 2)).collect::<Vec<_>>(),
        Some(Heading::East),
    );
    corridor(
        &mut map,
        &(1..=5).map(|x| point(x, 3)).collect::<Vec<_>>(),
        Some(Heading::West),
    );
    connect(&mut map, point(5, 2), point(5, 3));
    map.tile_mut(point(5, 2)).unwrap().one_way = None;
    let topology = RoadTopology::compile(&map).unwrap();
    PairedLaneFixture {
        map,
        topology,
        midblock_left: point(3, 2),
        midblock_right: point(3, 3),
        legal_start: point(1, 2),
        wrong_way_end: point(5, 3),
    }
}

#[test]
fn rejects_mid_block_lane_change_and_wrong_way_entry() {
    let fixture = paired_lane_fixture();
    assert!(fixture
        .topology
        .find_path_between_access_tiles(
            &fixture.map,
            fixture.midblock_left,
            fixture.midblock_right,
            None,
            None,
        )
        .is_err());
    assert!(fixture
        .topology
        .find_path_between_access_tiles(
            &fixture.map,
            fixture.legal_start,
            fixture.wrong_way_end,
            None,
            None,
        )
        .is_err());
}

#[test]
fn access_tile_finder_reports_disconnected_and_missing_entry_failures() {
    let mut map = blank_map(7, 5);
    let from = point(1, 2);
    let to = point(5, 2);
    let isolated = point(1, 1);
    corridor(&mut map, &[from, point(2, 2)], None);
    corridor(&mut map, &[point(4, 2), to], None);
    road(&mut map, isolated, None);
    let topology = RoadTopology::compile(&map).unwrap();

    assert_eq!(
        topology.find_path_between_access_tiles(&map, from, to, None, None),
        Err(LegFailureReason::NetworkDisconnected)
    );
    assert_eq!(
        topology.find_path_between_access_tiles(&map, isolated, to, None, None),
        Err(LegFailureReason::NoLegalEntryHeading)
    );
}

#[test]
fn access_tile_finder_allows_a_zero_step_same_tile_service() {
    let mut map = blank_map(5, 5);
    let access = point(2, 2);
    corridor(&mut map, &[point(1, 2), access, point(3, 2)], None);
    let topology = RoadTopology::compile(&map).unwrap();

    let path = topology
        .find_path_between_access_tiles(&map, access, access, None, None)
        .unwrap();
    assert_eq!(path.step_count(), 0);
    assert_eq!(path.total_travel_seconds(), 0.0);
}

#[test]
fn access_tile_finder_never_expands_to_an_adjacent_parallel_lane() {
    let fixture = paired_lane_fixture();

    assert_eq!(
        fixture.topology.find_path_between_access_tiles(
            &fixture.map,
            fixture.midblock_left,
            fixture.midblock_right,
            None,
            None,
        ),
        Err(LegFailureReason::NetworkDisconnected)
    );
}

#[test]
fn access_tile_finder_ranks_preferences_without_excluding_alternatives() {
    let mut map = blank_map(6, 5);
    for corridor_points in [
        vec![
            point(1, 2),
            point(1, 1),
            point(2, 1),
            point(3, 1),
            point(3, 2),
        ],
        vec![
            point(1, 2),
            point(1, 3),
            point(2, 3),
            point(3, 3),
            point(3, 2),
        ],
    ] {
        corridor(&mut map, &corridor_points, None);
    }
    let topology = RoadTopology::compile(&map).unwrap();

    // The preferred lower lane is more expensive because it requires left
    // turns; a preference must not override the weighted path rank.
    let preferred = topology
        .find_path_between_access_tiles(
            &map,
            point(1, 2),
            point(3, 2),
            Some(Heading::South),
            Some(Heading::North),
        )
        .unwrap();
    assert_eq!(
        preferred.road_steps().first().unwrap().leaving_heading,
        Heading::North
    );
    assert_eq!(
        preferred.road_steps().last().unwrap().leaving_heading,
        Heading::South
    );

    let invalid_preference_still_uses_a_legal_start = topology
        .find_path_between_access_tiles(&map, point(1, 2), point(3, 2), Some(Heading::West), None)
        .unwrap();
    assert!(!invalid_preference_still_uses_a_legal_start
        .road_steps()
        .is_empty());
}

struct MovementFixture {
    map: GameMap,
    topology: RoadTopology,
    from: Point,
    to: Point,
}

fn movement_fixture(points: &[Point], from: Point, to: Point) -> MovementFixture {
    let mut map = blank_map(7, 7);
    corridor(&mut map, points, None);
    let topology = RoadTopology::compile(&map).unwrap();
    MovementFixture {
        map,
        topology,
        from,
        to,
    }
}

fn l_junction_fixture() -> MovementFixture {
    movement_fixture(
        &[point(1, 2), point(2, 2), point(2, 3)],
        point(1, 2),
        point(2, 3),
    )
}

fn t_junction_fixture() -> MovementFixture {
    let mut fixture = movement_fixture(
        &[point(1, 2), point(2, 2), point(2, 1)],
        point(1, 2),
        point(2, 1),
    );
    connect(&mut fixture.map, point(2, 2), point(3, 2));
    automatic_junction(
        &mut fixture.map,
        "tee",
        vec![point(2, 2)],
        &[
            (point(2, 2), Heading::North),
            (point(2, 2), Heading::East),
            (point(2, 2), Heading::West),
        ],
    );
    fixture.topology = RoadTopology::compile(&fixture.map).unwrap();
    fixture
}

fn cross_junction_fixture() -> MovementFixture {
    let mut map = blank_map(7, 7);
    let center = point(2, 2);
    for neighbor in [point(2, 1), point(3, 2), point(2, 3), point(1, 2)] {
        connect(&mut map, center, neighbor);
    }
    automatic_junction(
        &mut map,
        "cross-fixture",
        vec![center],
        &[
            (center, Heading::North),
            (center, Heading::East),
            (center, Heading::South),
            (center, Heading::West),
        ],
    );
    let topology = RoadTopology::compile(&map).unwrap();
    MovementFixture {
        map,
        topology,
        from: point(1, 2),
        to: point(3, 2),
    }
}

fn uturn_fixture() -> MovementFixture {
    let mut map = blank_map(6, 6);
    let entry = point(2, 3);
    let exit = point(2, 2);
    let from = point(1, 3);
    let to = point(1, 2);
    corridor(&mut map, &[from, entry], Some(Heading::East));
    corridor(&mut map, &[exit, to], Some(Heading::West));
    automatic_junction(
        &mut map,
        "uturn",
        vec![entry, exit],
        &[(entry, Heading::West), (exit, Heading::West)],
    );
    let topology = RoadTopology::compile(&map).unwrap();
    MovementFixture {
        map,
        topology,
        from,
        to,
    }
}

#[test]
fn l_t_cross_and_uturn_paths_report_their_actual_movement_steps() {
    for (fixture, expected) in [
        (l_junction_fixture(), MovementKind::RightTurn),
        (t_junction_fixture(), MovementKind::LeftTurn),
        (cross_junction_fixture(), MovementKind::Straight),
        (uturn_fixture(), MovementKind::UTurn),
    ] {
        let path = fixture
            .topology
            .find_path_between_access_tiles(&fixture.map, fixture.from, fixture.to, None, None)
            .unwrap();
        assert!(path
            .road_steps()
            .iter()
            .any(|step| step.movement == expected));
        if expected == MovementKind::UTurn {
            let step = path
                .road_steps()
                .iter()
                .find(|step| step.movement == MovementKind::UTurn)
                .unwrap();
            assert!(matches!(
                &step.geometry,
                PathGeometry::QuadraticBezier { .. }
            ));
        }
    }
}

/// CAELUM-70 D2: the U-turn curve swings to the oncoming side. On the left
/// that is the driver's right, so an eastbound U-turn bows south where the
/// right-side map bows north (control (2.5, 2.0)).
#[test]
fn left_side_road_uturn_bows_to_the_oncoming_side() {
    let mut map = blank_map(6, 6);
    map.driving_side = DrivingSide::Left;
    let entry = point(2, 3);
    let exit = point(2, 2);
    corridor(&mut map, &[point(1, 3), entry], Some(Heading::East));
    corridor(&mut map, &[exit, point(1, 2)], Some(Heading::West));
    automatic_junction(
        &mut map,
        "uturn-left",
        vec![entry, exit],
        &[(entry, Heading::West), (exit, Heading::West)],
    );
    let topology = RoadTopology::compile(&map).unwrap();

    let path = topology
        .find_path_between_access_tiles(&map, point(1, 3), point(1, 2), None, None)
        .unwrap();
    let step = path
        .road_steps()
        .iter()
        .find(|step| step.movement == MovementKind::UTurn)
        .unwrap();
    let PathGeometry::QuadraticBezier { control, .. } = &step.geometry else {
        panic!("the U-turn is a curve");
    };
    assert_eq!((control.x, control.y), (2.5, 4.0));
}

#[test]
fn right_and_left_turn_geometry_is_a_straight_line_between_tile_centres() {
    for (fixture, movement) in [
        (l_junction_fixture(), MovementKind::RightTurn),
        (t_junction_fixture(), MovementKind::LeftTurn),
    ] {
        let path = fixture
            .topology
            .find_path_between_access_tiles(&fixture.map, fixture.from, fixture.to, None, None)
            .unwrap();
        let step = path
            .road_steps()
            .iter()
            .find(|step| step.movement == movement)
            .unwrap();
        let PathGeometry::Line { from, to } = &step.geometry else {
            panic!("turn must connect adjacent tile centres with a straight line");
        };
        assert_eq!(*from, TripPosition::from(step.position));
        assert_eq!(
            *to,
            TripPosition::from(offset(step.position, step.leaving_heading))
        );
    }
}

#[test]
fn consecutive_geometry_is_continuous_through_right_and_left_turns() {
    for fixture in [l_junction_fixture(), t_junction_fixture()] {
        let path = fixture
            .topology
            .find_path_between_access_tiles(&fixture.map, fixture.from, fixture.to, None, None)
            .unwrap();
        for pair in path.road_steps().windows(2) {
            let previous_end = match &pair[0].geometry {
                PathGeometry::Line { to, .. } | PathGeometry::QuadraticBezier { to, .. } => to,
            };
            let next_start = match &pair[1].geometry {
                PathGeometry::Line { from, .. } | PathGeometry::QuadraticBezier { from, .. } => {
                    from
                }
            };
            assert!(
                (previous_end.x - next_start.x).abs() < 1e-9
                    && (previous_end.y - next_start.y).abs() < 1e-9,
                "geometry discontinuity: previous={previous_end:?}, next={next_start:?}"
            );
        }
    }
}

struct OffRoadStopFixture {
    map: GameMap,
    topology: RoadTopology,
    stop: Point,
    road_destination: Point,
    road_start: Point,
}

fn off_road_stop_fixture() -> OffRoadStopFixture {
    let mut map = blank_map(8, 6);
    corridor(
        &mut map,
        &(2..=6).map(|x| point(x, 3)).collect::<Vec<_>>(),
        None,
    );
    let topology = RoadTopology::compile(&map).unwrap();
    OffRoadStopFixture {
        map,
        topology,
        stop: point(2, 2),
        road_destination: point(6, 3),
        road_start: point(6, 3),
    }
}

#[test]
fn off_road_stop_access_is_allowed_only_as_a_path_endpoint() {
    let fixture = off_road_stop_fixture();
    assert!(fixture
        .topology
        .find_path(&fixture.map, &fixture.stop, &fixture.road_destination)
        .is_some());
    assert!(fixture
        .topology
        .find_path(&fixture.map, &fixture.road_start, &fixture.stop)
        .is_some());
    assert!(!fixture.topology.contains_ordinary_state(fixture.stop));
}

#[test]
fn off_road_endpoint_access_is_not_serialized_as_zero_duration_geometry() {
    let fixture = off_road_stop_fixture();
    for (from, to) in [
        (fixture.stop, fixture.road_destination),
        (fixture.road_start, fixture.stop),
    ] {
        let path = fixture
            .topology
            .find_path(&fixture.map, &from, &to)
            .unwrap();
        assert!(path
            .road_steps()
            .iter()
            .all(|step| step.travel_seconds > 0.0));
        let step_total: f64 = path
            .road_steps()
            .iter()
            .map(|step| step.travel_seconds)
            .sum();
        assert!((step_total - path.total_travel_seconds()).abs() < f64::EPSILON);
    }
}

#[test]
fn off_road_stops_sharing_one_access_tile_are_not_connected_by_a_zero_step_path() {
    // Two off-road stops on opposite sides of a single road tile. The seeded
    // access state is manhattan-1 from both stops, so without a transition
    // guard the dijkstra goal check fires on the first pop with empty parents
    // — producing a connected, zero-duration, zero-step service leg. The bus
    // must take at least one road transition before the off-road target is
    // accepted; otherwise the leg is NetworkDisconnected.
    let mut map = blank_map(8, 6);
    corridor(
        &mut map,
        &(2..=6).map(|x| point(x, 3)).collect::<Vec<_>>(),
        None,
    );
    let topology = RoadTopology::compile(&map).unwrap();
    let stop_north = point(3, 2);
    let stop_south = point(3, 4);
    // Sanity: both stops are off-road and share (3, 3) as their access tile.
    assert_ne!(map.tile(stop_north).unwrap().kind, "road");
    assert_ne!(map.tile(stop_south).unwrap().kind, "road");
    assert_eq!(map.tile(point(3, 3)).unwrap().kind, "road");
    // No road transition connects the two stops through the shared access
    // tile alone, so the pathfinder must not return a zero-step path.
    let path = topology.find_path(&map, &stop_north, &stop_south);
    assert!(
        path.is_none(),
        "zero-transition off-road leg must not be reported as connected: {path:?}"
    );
}

#[test]
fn off_road_stop_adjacent_to_on_road_target_requires_a_transition() {
    // Off-road `from` whose seeded access tile IS the on-road `to`. Without a
    // transition guard the on-road goal check fires on the first pop with
    // empty parents, yielding a zero-step connected path. Require a
    // transition here too — the bus must enter the road network before the
    // target tile is accepted.
    let mut map = blank_map(8, 6);
    corridor(
        &mut map,
        &(2..=6).map(|x| point(x, 3)).collect::<Vec<_>>(),
        None,
    );
    let topology = RoadTopology::compile(&map).unwrap();
    let stop = point(3, 2);
    let adjacent_road_target = point(3, 3);
    assert_ne!(map.tile(stop).unwrap().kind, "road");
    assert_eq!(map.tile(adjacent_road_target).unwrap().kind, "road");
    let path = topology.find_path(&map, &stop, &adjacent_road_target);
    assert!(
        path.is_none(),
        "zero-transition on-road target must not be reported as connected: {path:?}"
    );
}

#[test]
fn structure_transition_keys_are_stable_when_authored_order_changes() {
    let mut first = dual_cross_fixture();
    let first_path = first
        .topology
        .find_path_between_access_tiles(&first.map, point(6, 8), point(15, 3), None, None)
        .unwrap();
    first.map.road_structures.reverse();
    for structure in &mut first.map.road_structures {
        if let RoadStructure::AutomaticJunction { ports, .. } = structure {
            ports.reverse();
        }
    }
    let rebuilt = RoadTopology::compile(&first.map).unwrap();
    let rebuilt_path = rebuilt
        .find_path_between_access_tiles(&first.map, point(6, 8), point(15, 3), None, None)
        .unwrap();
    assert_eq!(first_path, rebuilt_path);
}

#[test]
fn fixed_roundabout_transitions_connect_compatible_external_lanes() {
    let mut map = blank_map(9, 9);
    let template = roundabout_template(RoundaboutSize::Compact2x2, point(3, 3), DrivingSide::Right);
    let id = roundabout_structure_id(template.size, template.origin);
    for position in &template.footprint {
        road(&mut map, *position, None);
        map.tile_mut(*position).unwrap().road_structure_id = Some(id.clone());
    }

    let west_inbound = template
        .port_slots
        .iter()
        .find(|port| port.point == point(3, 4) && port.edge == Heading::West)
        .unwrap()
        .clone();
    let east_outbound = template
        .port_slots
        .iter()
        .find(|port| port.point == point(4, 4) && port.edge == Heading::East)
        .unwrap()
        .clone();
    corridor(
        &mut map,
        &[point(1, 4), point(2, 4), west_inbound.point],
        Some(Heading::East),
    );
    corridor(
        &mut map,
        &[east_outbound.point, point(5, 4), point(6, 4)],
        Some(Heading::East),
    );
    map.tile_mut(west_inbound.point).unwrap().one_way = None;
    map.tile_mut(east_outbound.point).unwrap().one_way = None;
    map.road_structures.push(RoadStructure::Roundabout {
        id,
        origin: template.origin,
        size: template.size,
        footprint: template.footprint,
        ports: vec![west_inbound, east_outbound],
    });

    let topology = RoadTopology::compile(&map).unwrap();
    let path = topology
        .find_path_between_access_tiles(&map, point(1, 4), point(6, 4), None, None)
        .expect("roundabout should connect compatible lanes");
    assert!(path
        .road_steps()
        .iter()
        .any(|step| step.movement == MovementKind::RoundaboutEntry));
    assert!(path
        .road_steps()
        .iter()
        .any(|step| step.movement == MovementKind::RoundaboutExit));
}

#[test]
fn endpoint_access_does_not_create_an_intermediate_shortcut() {
    let mut map = blank_map(7, 6);
    corridor(&mut map, &[point(1, 3), point(2, 3)], None);
    corridor(&mut map, &[point(4, 3), point(5, 3)], None);
    let topology = RoadTopology::compile(&map).unwrap();
    let empty_bridge = point(3, 3);
    assert!(topology
        .find_path(&map, &point(1, 3), &point(5, 3))
        .is_none());
    assert!(topology
        .find_path(&map, &point(1, 3), &empty_bridge)
        .is_some());
    assert_eq!(offset(empty_bridge, Heading::West), point(2, 3));
}

#[test]
fn terminal_reversal_on_one_way_lane_returns_zero_step_path() {
    let mut map = blank_map(8, 6);
    corridor(
        &mut map,
        &[point(1, 3), point(2, 3), point(3, 3)],
        Some(Heading::East),
    );
    let topology = RoadTopology::compile(&map).unwrap();

    // On a one-way eastbound road, the vehicle arrives and departs heading
    // East (0° "reversal"). The previous code rejected this because it
    // wasn't a UTurn; the fix returns a zero-step path.
    let path = topology
        .find_terminal_reversal(point(2, 3), Heading::East, Heading::East)
        .expect("same-heading reversal should return a zero-step path");
    let steps = path.road_steps();
    assert!(steps.is_empty());
    assert_eq!(path.total_travel_seconds(), 0.0);
}

#[test]
fn terminal_reversal_on_bidirectional_road_returns_in_place_uturn() {
    let mut map = blank_map(8, 6);
    corridor(&mut map, &[point(1, 3), point(2, 3), point(3, 3)], None);
    let topology = RoadTopology::compile(&map).unwrap();

    let path = topology
        .find_terminal_reversal(point(2, 3), Heading::East, Heading::West)
        .expect("bidirectional road should support terminal reversal");
    let steps = path.road_steps();
    assert_eq!(steps.len(), 1);
    assert_eq!(steps[0].movement, MovementKind::UTurn);
    assert_eq!(steps[0].position, point(2, 3));
    assert_eq!(steps[0].leaving_heading, Heading::West);
    // Geometry stays on the terminal — ordinary U-turns would end one tile away.
    match &steps[0].geometry {
        caelum_core::model::PathGeometry::QuadraticBezier { from, to, .. } => {
            assert_eq!(from.x, 2.0);
            assert_eq!(from.y, 3.0);
            assert_eq!(to.x, 2.0);
            assert_eq!(to.y, 3.0);
        }
        other => panic!("expected in-place quadratic U-turn, got {other:?}"),
    }
}

/// CAELUM-70 D2: the in-place U-turn at a line's last stop swings to the
/// oncoming side too — on the left, south of the terminal where the right
/// side bows north (control (2.5, 2.0)).
#[test]
fn left_side_terminal_reversal_uturn_bows_to_the_oncoming_side() {
    let mut map = blank_map(8, 6);
    map.driving_side = DrivingSide::Left;
    corridor(&mut map, &[point(1, 3), point(2, 3), point(3, 3)], None);
    let topology = RoadTopology::compile(&map).unwrap();

    let path = topology
        .find_terminal_reversal(point(2, 3), Heading::East, Heading::West)
        .expect("bidirectional road should support terminal reversal");
    let steps = path.road_steps();
    assert_eq!(steps.len(), 1);
    assert_eq!(steps[0].movement, MovementKind::UTurn);
    match &steps[0].geometry {
        PathGeometry::QuadraticBezier { from, control, to } => {
            assert_eq!((from.x, from.y), (2.0, 3.0));
            assert_eq!((control.x, control.y), (2.5, 4.0));
            assert_eq!((to.x, to.y), (2.0, 3.0));
        }
        other => panic!("expected in-place quadratic U-turn, got {other:?}"),
    }
}

#[test]
fn terminal_reversal_at_one_sided_terminal_returns_in_place_uturn() {
    let mut map = blank_map(8, 6);
    let terminal = point(2, 3);
    corridor(&mut map, &[point(1, 3), terminal], None);
    let topology = RoadTopology::compile(&map).unwrap();

    let path = topology
        .find_terminal_reversal(terminal, Heading::East, Heading::West)
        .expect("a one-sided terminal should support a direct U-turn");
    let steps = path.road_steps();
    assert_eq!(steps.len(), 1);
    assert_eq!(steps[0].movement, MovementKind::UTurn);
    assert_eq!(steps[0].position, terminal);
    assert_eq!(steps[0].leaving_heading, Heading::West);
}

#[test]
fn terminal_reversal_through_roundabout_finds_multi_step_path() {
    let mut map = blank_map(9, 9);
    let template = roundabout_template(RoundaboutSize::Compact2x2, point(3, 3), DrivingSide::Right);
    let id = roundabout_structure_id(template.size, template.origin);
    for position in &template.footprint {
        road(&mut map, *position, None);
        map.tile_mut(*position).unwrap().road_structure_id = Some(id.clone());
    }

    // Two-way west port at (3,3) — allows both entry and exit.
    let west_port = template
        .port_slots
        .iter()
        .find(|port| port.point == point(3, 3) && port.edge == Heading::West)
        .unwrap()
        .clone();
    corridor(&mut map, &[point(1, 3), point(2, 3), west_port.point], None);
    map.tile_mut(west_port.point).unwrap().one_way = None;
    map.road_structures.push(RoadStructure::Roundabout {
        id,
        origin: template.origin,
        size: template.size,
        footprint: template.footprint,
        ports: vec![west_port],
    });

    let topology = RoadTopology::compile(&map).unwrap();

    // Bidirectional approach supports a direct in-place U-turn at the terminal.
    let path = topology
        .find_terminal_reversal(point(2, 3), Heading::East, Heading::West)
        .expect("reversal should be found");
    let steps = path.road_steps();
    assert!(!steps.is_empty());
    assert!(steps
        .iter()
        .any(|step| step.movement == MovementKind::UTurn));
}

#[test]
fn terminal_reversal_returns_no_legal_entry_heading_when_no_path_exists() {
    let mut map = blank_map(8, 6);
    corridor(
        &mut map,
        &[point(1, 3), point(2, 3), point(3, 3)],
        Some(Heading::East),
    );
    let topology = RoadTopology::compile(&map).unwrap();

    // One-way eastbound road: can't reverse from East to West.
    assert_eq!(
        topology.find_terminal_reversal(point(2, 3), Heading::East, Heading::West),
        Err(LegFailureReason::NoLegalEntryHeading)
    );
}

#[test]
fn terminal_reversal_reports_no_legal_exit_heading_without_outgoing_transitions() {
    let mut map = blank_map(8, 6);
    let terminal = point(2, 3);
    road(&mut map, terminal, None);
    let topology = RoadTopology::compile(&map).unwrap();

    assert_eq!(
        topology.find_terminal_reversal(terminal, Heading::East, Heading::West),
        Err(LegFailureReason::NoLegalExitHeading)
    );
}

#[test]
fn terminal_reversal_reports_no_legal_entry_heading_when_required_heading_is_unreachable() {
    let mut map = blank_map(8, 6);
    corridor(
        &mut map,
        &[point(1, 3), point(2, 3), point(3, 3)],
        Some(Heading::East),
    );
    let topology = RoadTopology::compile(&map).unwrap();

    assert_eq!(
        topology.find_terminal_reversal(point(2, 3), Heading::East, Heading::West),
        Err(LegFailureReason::NoLegalEntryHeading)
    );
}

#[test]
fn terminal_reversal_reports_no_legal_turnaround_when_both_headings_exist_but_do_not_connect() {
    let mut map = blank_map(8, 8);
    let terminal = point(3, 3);
    let east = point(4, 3);
    let west = point(2, 3);
    let north = point(3, 2);
    road(&mut map, terminal, None);
    road(&mut map, east, Some(Heading::West));
    road(&mut map, west, Some(Heading::East));
    road(&mut map, north, Some(Heading::North));
    connect(&mut map, terminal, east);
    connect(&mut map, terminal, west);
    connect(&mut map, terminal, north);
    let topology = RoadTopology::compile(&map).unwrap();

    assert_eq!(
        topology.find_terminal_reversal(terminal, Heading::East, Heading::West),
        Err(LegFailureReason::NoLegalTurnaround)
    );
}

#[test]
fn terminal_reversal_dijkstra_finds_multi_step_roundabout_path() {
    let mut map = blank_map(9, 9);
    let template = roundabout_template(RoundaboutSize::Compact2x2, point(3, 3), DrivingSide::Right);
    let id = roundabout_structure_id(template.size, template.origin);
    for position in &template.footprint {
        road(&mut map, *position, None);
        map.tile_mut(*position).unwrap().road_structure_id = Some(id.clone());
    }

    // Bidirectional corridor from (1,3) through the west port at (3,3).
    // The approach at (1,3) is narrowed to one-way eastbound so no direct
    // U-turn fast path exists at the terminal (2,3) — its west neighbor
    // (1,3) rejects westbound traffic, blocking the U-turn transition while
    // leaving (2,3) two-way so the roundabout's :twoWay port stays valid
    // against the live map. This forces the bounded Dijkstra to find the
    // multi-step reversal through the roundabout.
    let mut west_port = template
        .port_slots
        .iter()
        .find(|port| port.point == point(3, 3) && port.edge == Heading::West)
        .unwrap()
        .clone();
    west_port.direction = Some(caelum_core::model::PortDirection::TwoWay);
    corridor(&mut map, &[point(1, 3), point(2, 3), west_port.point], None);
    map.tile_mut(point(1, 3)).unwrap().one_way = Some(Heading::East);

    map.road_structures.push(RoadStructure::Roundabout {
        id,
        origin: template.origin,
        size: template.size,
        footprint: template.footprint,
        ports: vec![west_port],
    });

    let topology = RoadTopology::compile(&map).unwrap();

    // The terminal at (2,3) has no U-turn fast path (its west neighbor is
    // one-way eastbound). The only reversal route is: ordinary straight →
    // roundabout entry → circulation → circulation → circulation →
    // roundabout exit, arriving back at (2,3) heading West. This exercises
    // the bounded-Dijkstra success path in `find_reversal_path`.
    let path = topology
        .find_terminal_reversal(point(2, 3), Heading::East, Heading::West)
        .expect("Dijkstra should find multi-step reversal through roundabout");
    let steps = path.road_steps();
    assert!(
        steps.len() > 1,
        "reversal should be multi-step, not a fast-path U-turn"
    );
    assert!(
        steps
            .iter()
            .all(|step| step.movement != MovementKind::UTurn),
        "reversal should not use U-turn fast path"
    );
    assert!(
        steps
            .iter()
            .any(|step| step.movement == MovementKind::RoundaboutEntry),
        "reversal should enter the roundabout"
    );
    assert!(
        steps
            .iter()
            .any(|step| step.movement == MovementKind::RoundaboutCirculation),
        "reversal should circulate within the roundabout"
    );
    assert!(
        steps
            .iter()
            .any(|step| step.movement == MovementKind::RoundaboutExit),
        "reversal should exit the roundabout"
    );
    // The path should start at the terminal and end heading West.
    assert_eq!(steps.first().unwrap().position, point(2, 3));
    assert_eq!(steps.last().unwrap().leaving_heading, Heading::West);
}

#[test]
fn terminal_reversal_finds_paths_longer_than_former_step_cap() {
    // One-way racetrack: arrive at the NW corner heading East, leave only after
    // circulating and re-entering heading North. That forces >20 transitions;
    // the old step cap would false-negative. Finite tile×heading state space
    // still terminates the search. Corner tiles stay two-way so each approach
    // leg can enter the next one-way side.
    let mut map = blank_map(24, 8);
    let terminal = point(2, 2);
    let se = point(20, 2);
    let sw = point(20, 5);
    let nw_south = point(2, 5);
    let east: Vec<_> = (2..=20).map(|x| point(x, 2)).collect();
    let south: Vec<_> = (2..=5).map(|y| point(20, y)).collect();
    let west: Vec<_> = (2..=20).rev().map(|x| point(x, 5)).collect();
    let north: Vec<_> = (2..=5).rev().map(|y| point(2, y)).collect();
    corridor(&mut map, &east, Some(Heading::East));
    corridor(&mut map, &south, Some(Heading::South));
    corridor(&mut map, &west, Some(Heading::West));
    corridor(&mut map, &north, Some(Heading::North));
    for corner in [terminal, se, sw, nw_south] {
        map.tile_mut(corner).unwrap().one_way = None;
    }

    let topology = RoadTopology::compile(&map).unwrap();
    let path = topology
        .find_terminal_reversal(terminal, Heading::East, Heading::North)
        .expect("long one-way loop must still yield a terminal reversal");
    let steps = path.road_steps();
    assert!(
        steps.len() > 20,
        "fixture must require more than 20 steps, got {}",
        steps.len()
    );
    assert_eq!(steps.first().unwrap().position, terminal);
    assert_eq!(steps.last().unwrap().leaving_heading, Heading::North);
}

/// When both a direct U-turn at the terminal and a multi-step roundabout
/// reversal exist, the U-turn shortcut in `find_terminal_reversal` must pick
/// the cheaper path. With current constants, an ordinary U-turn costs
/// `BUS_TILE_MILLIS + U_TURN_MILLIS = 3250ms`, while a compact roundabout
/// reversal (entry + 2× circulation + exit) costs ≥5750ms — so the shortcut
/// is optimal. This test verifies that property explicitly.
///
/// Known edge case: a multi-tile automatic-junction U-turn (where
/// `structure_tiles > 3`) can cost more than a nearby roundabout reversal.
/// The shortcut does not compare both paths in that case — it returns the
/// U-turn immediately for its in-place geometry correctness (no backward
/// jump when the next service leg resumes). This trade-off is accepted
/// because such junctions are rare and the geometry correctness outweighs
/// the small optimality gap.
#[test]
fn terminal_reversal_uturn_shortcut_is_cheaper_than_roundabout_reversal() {
    let mut map = blank_map(9, 9);
    let template = roundabout_template(RoundaboutSize::Compact2x2, point(3, 3), DrivingSide::Right);
    let id = roundabout_structure_id(template.size, template.origin);
    for position in &template.footprint {
        road(&mut map, *position, None);
        map.tile_mut(*position).unwrap().road_structure_id = Some(id.clone());
    }

    // Bidirectional west port — allows both entry and exit through the
    // roundabout, providing a multi-step reversal path.
    let west_port = template
        .port_slots
        .iter()
        .find(|port| port.point == point(3, 3) && port.edge == Heading::West)
        .unwrap()
        .clone();
    // Bidirectional approach corridor: (1,3) — (2,3) — (3,3). The terminal
    // at (2,3) supports a direct U-turn (bidirectional neighbor at (1,3)).
    corridor(&mut map, &[point(1, 3), point(2, 3), west_port.point], None);
    map.tile_mut(west_port.point).unwrap().one_way = None;
    map.road_structures.push(RoadStructure::Roundabout {
        id,
        origin: template.origin,
        size: template.size,
        footprint: template.footprint,
        ports: vec![west_port],
    });

    let topology = RoadTopology::compile(&map).unwrap();

    // Both paths are available: the direct U-turn shortcut and the
    // multi-step roundabout reversal (via Dijkstra). The shortcut must win.
    let path = topology
        .find_terminal_reversal(point(2, 3), Heading::East, Heading::West)
        .expect("reversal should be found");

    let steps = path.road_steps();
    assert_eq!(
        steps.len(),
        1,
        "shortcut should pick the 1-step U-turn, not the multi-step roundabout path"
    );
    assert_eq!(steps[0].movement, MovementKind::UTurn);
    assert_eq!(steps[0].position, point(2, 3));

    // U-turn cost: BUS_TILE_MILLIS (1250) + U_TURN_MILLIS (2000) = 3250ms.
    // Roundabout reversal would cost ≥5750ms (entry 2000 + 2× circulation
    // 1250 + exit 1250). Verify the shortcut cost is strictly cheaper.
    let uturn_cost_ms = (path.total_travel_seconds() * 1_000.0).round() as u64;
    assert_eq!(
        uturn_cost_ms, 3_250,
        "U-turn shortcut cost should be 3250ms"
    );
    assert!(
        uturn_cost_ms < 5_750,
        "U-turn shortcut must be cheaper than roundabout reversal (≥5750ms)"
    );

    // Verify geometry stays in-place on the terminal (the correctness
    // reason for the shortcut — no backward jump to the neighbor tile).
    match &steps[0].geometry {
        caelum_core::model::PathGeometry::QuadraticBezier { from, to, .. } => {
            assert_eq!(from.x, 2.0);
            assert_eq!(from.y, 3.0);
            assert_eq!(to.x, 2.0);
            assert_eq!(to.y, 3.0);
        }
        other => panic!("expected in-place quadratic U-turn, got {other:?}"),
    }
}

/// Verify that geometry is continuous (each step's end matches the next
/// step's start) through a 2×2 multi-tile automatic junction. Single-tile
/// junctions are already covered by `consecutive_geometry_is_continuous_*`;
/// this exercises the multi-tile case where `structure_tiles > 1` and the
/// junction transition spans two footprint tiles.
#[test]
fn multi_tile_automatic_junction_geometry_is_continuous() {
    let mut map = blank_map(8, 8);
    // 2×2 junction footprint: (2,2), (3,2), (2,3), (3,3)
    let footprint = vec![point(2, 2), point(2, 3), point(3, 2), point(3, 3)];
    // Internal connections (form a 2×2 grid)
    connect(&mut map, point(2, 2), point(3, 2));
    connect(&mut map, point(2, 2), point(2, 3));
    connect(&mut map, point(3, 2), point(3, 3));
    connect(&mut map, point(2, 3), point(3, 3));
    // External approach roads (west, north, east — 3 ports with both axes)
    connect(&mut map, point(1, 2), point(2, 2));
    connect(&mut map, point(2, 1), point(2, 2));
    connect(&mut map, point(3, 2), point(4, 2));
    // Extend the east approach so the path has an ordinary step after the junction
    connect(&mut map, point(4, 2), point(5, 2));

    automatic_junction(
        &mut map,
        "junction-2x2",
        footprint,
        &[
            (point(2, 2), Heading::West),
            (point(2, 2), Heading::North),
            (point(3, 2), Heading::East),
        ],
    );

    let topology = RoadTopology::compile(&map).unwrap();
    let path = topology
        .find_path_between_access_tiles(&map, point(1, 2), point(5, 2), None, None)
        .expect("west-to-east path through 2×2 junction should exist");

    let steps = path.road_steps();
    assert!(
        steps.len() >= 2,
        "path should have at least 2 steps, got {}",
        steps.len()
    );

    // Verify geometry continuity: each step's end matches the next step's start.
    for pair in steps.windows(2) {
        let previous_end = match &pair[0].geometry {
            PathGeometry::Line { to, .. } | PathGeometry::QuadraticBezier { to, .. } => to,
        };
        let next_start = match &pair[1].geometry {
            PathGeometry::Line { from, .. } | PathGeometry::QuadraticBezier { from, .. } => from,
        };
        assert!(
            (previous_end.x - next_start.x).abs() < 1e-9
                && (previous_end.y - next_start.y).abs() < 1e-9,
            "geometry discontinuity through 2×2 junction: previous end={previous_end:?}, next start={next_start:?}"
        );
    }

    // Verify the path actually traverses the junction (at least one step
    // spans from a junction entry port to an exit outside tile).
    assert!(
        steps.iter().any(|step| {
            (step.position == point(2, 2) || step.position == point(3, 2))
                && step.leaving_heading == Heading::East
        }),
        "path should traverse the 2×2 junction eastward, steps={steps:?}"
    );
}

/// A hand-authored 2-Lane cross: eastbound lane on row 3, westbound lane on
/// row 2, southbound lane in column 6, northbound lane in column 7, with a
/// 2×2 automatic junction at (6..7, 2..3). Mirrors the lane layout of the
/// Crossroads template and of the dual-cross fixtures in
/// tests/dual_road_routing.rs.
struct CurveCrossFixture {
    map: GameMap,
    topology: RoadTopology,
}

fn curve_cross_fixture() -> CurveCrossFixture {
    let mut map = blank_map(11, 7);
    corridor(
        &mut map,
        &(1..=9).map(|x| point(x, 3)).collect::<Vec<_>>(),
        Some(Heading::East),
    );
    corridor(
        &mut map,
        &(1..=9).map(|x| point(x, 2)).collect::<Vec<_>>(),
        Some(Heading::West),
    );
    corridor(
        &mut map,
        &(1..=4).map(|y| point(6, y)).collect::<Vec<_>>(),
        Some(Heading::South),
    );
    corridor(
        &mut map,
        &(1..=4).map(|y| point(7, y)).collect::<Vec<_>>(),
        Some(Heading::North),
    );
    automatic_junction(
        &mut map,
        "curve-cross",
        vec![point(6, 2), point(7, 2), point(6, 3), point(7, 3)],
        &[
            (point(6, 2), Heading::North),
            (point(6, 2), Heading::West),
            (point(6, 3), Heading::South),
            (point(6, 3), Heading::West),
            (point(7, 2), Heading::North),
            (point(7, 2), Heading::East),
            (point(7, 3), Heading::East),
            (point(7, 3), Heading::South),
        ],
    );
    let topology = RoadTopology::compile(&map).unwrap();
    CurveCrossFixture { map, topology }
}

/// D3: each of the four left turns through the 2×2 junction is one
/// quadratic curve from the entry port tile to the exit lane tile, with the
/// tile where the entry and exit lanes meet as the control point. The
/// asserted points cover junction tiles and adjoining lane tiles only. The
/// per-step duration is pinned: the curve changes the step's shape, never
/// its travel time (three junction tiles at BUS_TILE_MILLIS plus
/// CROSS_TURN_MILLIS).
#[test]
fn all_four_left_turns_curve_through_the_junction_meeting_tile() {
    let fixture = curve_cross_fixture();
    let cases = [
        (
            RoadState {
                position: point(6, 3),
                incoming_heading: Heading::East,
            },
            Heading::North,
            point(6, 3),
            point(7, 3),
            point(7, 1),
        ),
        (
            RoadState {
                position: point(7, 2),
                incoming_heading: Heading::West,
            },
            Heading::South,
            point(7, 2),
            point(6, 2),
            point(6, 4),
        ),
        (
            RoadState {
                position: point(6, 2),
                incoming_heading: Heading::South,
            },
            Heading::East,
            point(6, 2),
            point(6, 3),
            point(8, 3),
        ),
        (
            RoadState {
                position: point(7, 3),
                incoming_heading: Heading::North,
            },
            Heading::West,
            point(7, 3),
            point(7, 2),
            point(5, 2),
        ),
    ];
    for (state, outgoing, entry, meeting, exit) in cases {
        let transition = fixture
            .topology
            .transition_for(state, outgoing)
            .expect("junction left turn must exist");
        assert_eq!(transition.movement, MovementKind::LeftTurn);
        assert_eq!(
            transition.travel_millis, 4_750,
            "the curve must not change the left turn's travel time"
        );
        let PathGeometry::QuadraticBezier { from, control, to } = &transition.geometry else {
            panic!(
                "left turn through the junction must curve, got {:?}",
                transition.geometry
            );
        };
        assert_eq!(*from, TripPosition::from(entry));
        assert_eq!(*control, TripPosition::from(meeting));
        assert_eq!(*to, TripPosition::from(exit));
        for curve_point in [entry, meeting, exit] {
            let tile = fixture
                .map
                .tile(curve_point)
                .expect("curve point within bounds");
            assert_eq!(
                tile.kind, "road",
                "curve point {curve_point:?} stays on junction or lane asphalt"
            );
        }
    }
}

/// The route path keeps consecutive geometry joined across the new curve:
/// the approach line ends where the curve starts, and the curve ends where
/// the exit line starts.
#[test]
fn path_steps_meet_across_the_junction_curve() {
    let fixture = curve_cross_fixture();
    let path = fixture
        .topology
        .find_path_between_access_tiles(&fixture.map, point(2, 3), point(7, 1), None, None)
        .expect("eastbound approach must reach the northbound lane");
    let steps = path.road_steps();
    let curve = steps
        .iter()
        .find(|step| step.movement == MovementKind::LeftTurn)
        .expect("eastbound to northbound path turns left through the junction");
    assert_eq!(curve.position, point(6, 3));
    assert_eq!(curve.entering_heading, Heading::East);
    assert_eq!(curve.leaving_heading, Heading::North);
    for pair in steps.windows(2) {
        let previous_end = match &pair[0].geometry {
            PathGeometry::Line { to, .. } | PathGeometry::QuadraticBezier { to, .. } => to,
        };
        let next_start = match &pair[1].geometry {
            PathGeometry::Line { from, .. } | PathGeometry::QuadraticBezier { from, .. } => from,
        };
        assert!(
            (previous_end.x - next_start.x).abs() < 1e-9
                && (previous_end.y - next_start.y).abs() < 1e-9,
            "geometry discontinuity across the curve: {previous_end:?} -> {next_start:?}"
        );
    }
}

/// Right turns on the 2-Lane cross turn at their own corner port, so the
/// meeting tile is the entry tile itself and D3's guard keeps today's
/// straight line.
#[test]
fn right_turn_through_the_cross_keeps_a_straight_line() {
    let fixture = curve_cross_fixture();
    let transition = fixture
        .topology
        .transition_for(
            RoadState {
                position: point(6, 3),
                incoming_heading: Heading::East,
            },
            Heading::South,
        )
        .expect("junction right turn must exist");
    assert_eq!(transition.movement, MovementKind::RightTurn);
    let PathGeometry::Line { from, to } = &transition.geometry else {
        panic!(
            "right turn must stay a straight line, got {:?}",
            transition.geometry
        );
    };
    assert_eq!(*from, TripPosition::from(point(6, 3)));
    assert_eq!(*to, TripPosition::from(point(6, 4)));
}

/// D3's guard on an uneven junction: the L-shaped footprint leaves the tile
/// where the eastbound row and the northbound column would meet off the
/// junction asphalt, so the left turn keeps today's straight line.
#[test]
fn uneven_junction_whose_lanes_meet_off_the_asphalt_keeps_a_straight_line() {
    let mut map = blank_map(9, 8);
    corridor(
        &mut map,
        &(1..=6).map(|x| point(x, 3)).collect::<Vec<_>>(),
        Some(Heading::East),
    );
    corridor(
        &mut map,
        &(1..=6).map(|x| point(x, 2)).collect::<Vec<_>>(),
        Some(Heading::West),
    );
    corridor(
        &mut map,
        &(1..=2).map(|y| point(7, y)).collect::<Vec<_>>(),
        Some(Heading::North),
    );
    automatic_junction(
        &mut map,
        "uneven-junction",
        vec![point(6, 2), point(7, 2), point(6, 3)],
        &[(point(6, 3), Heading::West), (point(7, 2), Heading::North)],
    );
    let topology = RoadTopology::compile(&map).unwrap();

    let transition = topology
        .transition_for(
            RoadState {
                position: point(6, 3),
                incoming_heading: Heading::East,
            },
            Heading::North,
        )
        .expect("uneven junction left turn must exist");
    assert_eq!(transition.movement, MovementKind::LeftTurn);
    assert!(
        matches!(&transition.geometry, PathGeometry::Line { .. }),
        "off-asphalt meeting tile must keep the straight line, got {:?}",
        transition.geometry
    );
}

/// The D3 curve is for quarter turns only. A U-turn through a multi-tile
/// junction satisfies the meeting-tile guard, yet swinging across the whole
/// junction would be wrong: it keeps today's ordinary U-turn bow, whose
/// control bows to the left of the incoming heading.
#[test]
fn junction_uturn_keeps_the_usual_uturn_bow() {
    let mut map = blank_map(6, 6);
    corridor(&mut map, &[point(1, 3), point(2, 3), point(3, 3)], None);
    corridor(
        &mut map,
        &[point(2, 1), point(2, 2), point(2, 3), point(2, 4)],
        None,
    );
    automatic_junction(
        &mut map,
        "uturn-junction",
        vec![point(2, 2), point(3, 2), point(2, 3), point(3, 3)],
        &[
            (point(2, 2), Heading::North),
            (point(2, 3), Heading::West),
            (point(3, 2), Heading::East),
            (point(3, 3), Heading::South),
        ],
    );
    let topology = RoadTopology::compile(&map).unwrap();

    let transition = topology
        .transition_for(
            RoadState {
                position: point(2, 3),
                incoming_heading: Heading::East,
            },
            Heading::West,
        )
        .expect("junction U-turn must exist");
    assert_eq!(transition.movement, MovementKind::UTurn);
    let PathGeometry::QuadraticBezier { from, control, to } = &transition.geometry else {
        panic!(
            "junction U-turn keeps the usual bow, got {:?}",
            transition.geometry
        );
    };
    assert_eq!(*from, TripPosition::from(point(2, 3)));
    assert_eq!(*control, TripPosition { x: 2.5, y: 2.0 });
    assert_eq!(*to, TripPosition::from(point(1, 3)));
}

/// A hand-authored 3-wide × 2-tall automatic junction (the reviewer's wider
/// example shifted to stay in bounds): eastbound lane on row 2, northbound
/// lane in column 4. The eastbound entry port and the northbound exit port
/// are two tiles apart, so the tile where the entry and exit lanes meet —
/// the junction's bottom-right corner (4,2) — is neither the tile directly
/// ahead of the entry nor the tile directly before the exit.
struct WideJunctionFixture {
    map: GameMap,
    topology: RoadTopology,
}

fn wide_junction_fixture() -> WideJunctionFixture {
    let mut map = blank_map(7, 5);
    corridor(
        &mut map,
        &(0..=5).map(|x| point(x, 2)).collect::<Vec<_>>(),
        Some(Heading::East),
    );
    corridor(
        &mut map,
        &(0..=3).map(|y| point(4, y)).collect::<Vec<_>>(),
        Some(Heading::North),
    );
    automatic_junction(
        &mut map,
        "wide-junction",
        vec![
            point(2, 1),
            point(3, 1),
            point(4, 1),
            point(2, 2),
            point(3, 2),
            point(4, 2),
        ],
        &[(point(2, 2), Heading::West), (point(4, 1), Heading::North)],
    );
    let topology = RoadTopology::compile(&map).unwrap();
    WideJunctionFixture { map, topology }
}

/// D3's guard is positional, not adjacency-based: on a junction wider than
/// the corner between its ports, the left turn still curves through the
/// tile where the entry lane (row 2) and the exit lane (column 4) meet —
/// junction tile (4,2) — as one quadratic curve. Travel time is pinned:
/// four junction tiles at BUS_TILE_MILLIS plus CROSS_TURN_MILLIS.
#[test]
fn wider_junction_left_turn_curves_through_the_lane_intersection() {
    let fixture = wide_junction_fixture();
    let transition = fixture
        .topology
        .transition_for(
            RoadState {
                position: point(2, 2),
                incoming_heading: Heading::East,
            },
            Heading::North,
        )
        .expect("wide junction left turn must exist");
    assert_eq!(transition.movement, MovementKind::LeftTurn);
    assert_eq!(
        transition.travel_millis, 6_000,
        "the curve must not change the left turn's travel time"
    );
    let PathGeometry::QuadraticBezier { from, control, to } = &transition.geometry else {
        panic!(
            "left turn through the wide junction must curve, got {:?}",
            transition.geometry
        );
    };
    assert_eq!(*from, TripPosition::from(point(2, 2)));
    assert_eq!(*control, TripPosition::from(point(4, 2)));
    assert_eq!(*to, TripPosition::from(point(4, 0)));
    for t in [0.25f64, 0.5, 0.75] {
        let x = (1.0 - t) * (1.0 - t) * 2.0 + 2.0 * t * (1.0 - t) * 4.0 + t * t * 4.0;
        let y = (1.0 - t) * (1.0 - t) * 2.0 + 2.0 * t * (1.0 - t) * 2.0 + t * t * 0.0;
        let nearest = point(x.round() as i32, y.round() as i32);
        let tile = fixture
            .map
            .tile(nearest)
            .expect("sampled curve point within bounds");
        assert_eq!(
            tile.kind, "road",
            "sample at t={t} ({x}, {y}) stays on junction or lane asphalt"
        );
    }
}

/// On a 2-wide × 1-tall junction the tile where the entry lane and exit
/// lane meet is the exit port tile itself. D3's "before the exit" clause is
/// measured against the exit lane tile the curve ends at — not the exit
/// port — so the quarter turn still curves: one quadratic from the entry
/// port around the meeting tile to the exit lane tile. Travel time is
/// pinned: two junction tiles at BUS_TILE_MILLIS plus CROSS_TURN_MILLIS.
#[test]
fn left_turn_curves_when_the_lanes_meet_at_the_exit_port() {
    let mut map = blank_map(5, 3);
    corridor(
        &mut map,
        &(0..=3).map(|x| point(x, 1)).collect::<Vec<_>>(),
        Some(Heading::East),
    );
    corridor(&mut map, &[point(2, 0), point(2, 1)], Some(Heading::North));
    automatic_junction(
        &mut map,
        "exit-port-junction",
        vec![point(1, 1), point(2, 1)],
        &[(point(1, 1), Heading::West), (point(2, 1), Heading::North)],
    );
    let topology = RoadTopology::compile(&map).unwrap();

    let transition = topology
        .transition_for(
            RoadState {
                position: point(1, 1),
                incoming_heading: Heading::East,
            },
            Heading::North,
        )
        .expect("junction left turn must exist");
    assert_eq!(transition.movement, MovementKind::LeftTurn);
    assert_eq!(
        transition.travel_millis, 3_500,
        "the curve must not change the left turn's travel time"
    );
    let PathGeometry::QuadraticBezier { from, control, to } = &transition.geometry else {
        panic!(
            "left turn meeting at the exit port must curve, got {:?}",
            transition.geometry
        );
    };
    assert_eq!(*from, TripPosition::from(point(1, 1)));
    assert_eq!(*control, TripPosition::from(point(2, 1)));
    assert_eq!(*to, TripPosition::from(point(2, 0)));
    for t in [0.25f64, 0.5, 0.75] {
        let x = (1.0 - t) * (1.0 - t) * 1.0 + 2.0 * t * (1.0 - t) * 2.0 + t * t * 2.0;
        let y = (1.0 - t) * (1.0 - t) * 1.0 + 2.0 * t * (1.0 - t) * 1.0 + t * t * 0.0;
        let nearest = point(x.round() as i32, y.round() as i32);
        let tile = map
            .tile(nearest)
            .expect("sampled curve point within bounds");
        assert_eq!(
            tile.kind, "road",
            "sample at t={t} ({x}, {y}) stays on junction or lane asphalt"
        );
    }
}

/// D3's "before the exit" clause, measured against the exit lane tile: on
/// this L-shaped junction the entry row sits above the tile the northbound
/// path leaves through, so the lanes' intersection (2,0) lies strictly
/// past the exit lane tile (2,1) along the northbound heading — the left
/// turn keeps the straight line. (The exit port necessarily points at the
/// junction tile between them: a meeting tile past the exit yet on the
/// footprint only exists inside a non-convex junction.)
#[test]
fn left_turn_whose_lanes_meet_past_the_exit_keeps_a_straight_line() {
    let mut map = blank_map(5, 5);
    corridor(
        &mut map,
        &(0..=2).map(|x| point(x, 0)).collect::<Vec<_>>(),
        Some(Heading::East),
    );
    connect(&mut map, point(2, 0), point(2, 1));
    connect(&mut map, point(2, 1), point(2, 2));
    automatic_junction(
        &mut map,
        "past-exit-junction",
        vec![point(1, 0), point(2, 0), point(2, 1), point(2, 2)],
        &[(point(1, 0), Heading::West), (point(2, 2), Heading::North)],
    );
    let topology = RoadTopology::compile(&map).unwrap();

    let transition = topology
        .transition_for(
            RoadState {
                position: point(1, 0),
                incoming_heading: Heading::East,
            },
            Heading::North,
        )
        .expect("junction left turn must exist");
    assert_eq!(transition.movement, MovementKind::LeftTurn);
    assert!(
        matches!(&transition.geometry, PathGeometry::Line { .. }),
        "meeting tile past the exit lane tile must keep the straight line, got {:?}",
        transition.geometry
    );
}
