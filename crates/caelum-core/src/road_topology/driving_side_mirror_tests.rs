use std::collections::BTreeSet;

use super::{RoadState, RoadTopology};
use crate::heading::{canonical_headings, heading_rank};
use crate::model::{
    Heading, MovementKind, PathGeometry, Point, RoadStructure, RoundaboutSize, TripPosition,
};
use crate::{GameEngine, GameIntent, RoadPreset, SandboxCreationRequest};

/// The Blank Grid Small mirror rig: 28 tiles across.
const WIDTH: i32 = 28;
const FIXED_CITY_TRIPS: usize = 48;
const RANDOM_CITY_TRIPS: usize = 12;
const RANDOM_CITIES: u64 = 10;

fn mirror_point(point: Point) -> Point {
    Point {
        x: WIDTH - 1 - point.x,
        y: point.y,
    }
}

fn mirror_heading(heading: Heading) -> Heading {
    match heading {
        Heading::East => Heading::West,
        Heading::West => Heading::East,
        other => other,
    }
}

/// A compass right turn mirrors into a compass left turn; straight,
/// U-turns and the roundabout kinds keep their names.
fn mirror_movement(movement: MovementKind) -> MovementKind {
    match movement {
        MovementKind::RightTurn => MovementKind::LeftTurn,
        MovementKind::LeftTurn => MovementKind::RightTurn,
        other => other,
    }
}

fn mirror_trip(position: &TripPosition) -> TripPosition {
    TripPosition {
        x: f64::from(WIDTH - 1) - position.x,
        y: position.y,
    }
}

fn mirror_geometry(geometry: &PathGeometry) -> PathGeometry {
    match geometry {
        PathGeometry::Line { from, to } => PathGeometry::Line {
            from: mirror_trip(from),
            to: mirror_trip(to),
        },
        PathGeometry::QuadraticBezier { from, control, to } => PathGeometry::QuadraticBezier {
            from: mirror_trip(from),
            control: mirror_trip(control),
            to: mirror_trip(to),
        },
    }
}

fn roundabout_width(size: RoundaboutSize) -> i32 {
    match size {
        RoundaboutSize::Compact2x2 => 2,
        RoundaboutSize::Standard3x3 => 3,
    }
}

/// The mirrored stroke list. A dual north-south drag always lays its
/// second row one column east (D3), so its mirrored drag starts one
/// column over; every other straight stroke just reflects its points
/// (a one-way's arrow mirrors because the point order reverses with it).
fn mirror_stroke(points: &[Point], preset: RoadPreset) -> Vec<Point> {
    let dual = matches!(preset, RoadPreset::DualBidirectional | RoadPreset::DualBus);
    let north_south = points.first().map(|point| point.x) == points.last().map(|point| point.x);
    if dual && north_south {
        let column = WIDTH - 2 - points[0].x;
        points
            .iter()
            .map(|point| Point {
                x: column,
                y: point.y,
            })
            .collect()
    } else {
        points.iter().map(|point| mirror_point(*point)).collect()
    }
}

fn mirror_intent(intent: &GameIntent) -> GameIntent {
    match intent {
        GameIntent::LayRoadLine { points, preset } => GameIntent::LayRoadLine {
            points: mirror_stroke(points, *preset),
            preset: *preset,
        },
        GameIntent::RemoveAtTiles { points } => GameIntent::RemoveAtTiles {
            points: points.iter().map(|point| mirror_point(*point)).collect(),
        },
        GameIntent::PlaceRoundabout { origin, size } => GameIntent::PlaceRoundabout {
            origin: Point {
                x: WIDTH - roundabout_width(*size) - origin.x,
                y: origin.y,
            },
            size: *size,
        },
        GameIntent::PaintAreaRectangle { area, start, end } => GameIntent::PaintAreaRectangle {
            area: area.clone(),
            start: Point {
                x: WIDTH - 1 - end.x,
                y: start.y,
            },
            end: Point {
                x: WIDTH - 1 - start.x,
                y: end.y,
            },
        },
        other => panic!("mirror rig got an unexpected intent: {other:?}"),
    }
}

fn point(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn line(points: Vec<Point>, preset: RoadPreset) -> GameIntent {
    GameIntent::LayRoadLine { points, preset }
}

fn mirror_engine(side: &str) -> GameEngine {
    // Standard economy is load-bearing: creative charges nothing, which
    // would make the equal-budget mirror comparison vacuous.
    let request = SandboxCreationRequest::Sandbox {
        template_id: "blankGrid".to_string(),
        map_size: "small".to_string(),
        economy_preset: "standard".to_string(),
        starting_capital: Some(0.0),
        demand_multiplier: Some(1.0),
        driving_side: side.to_string(),
    };
    let mut engine =
        GameEngine::from_sandbox_request(request).expect("mirror rig request should build");
    engine.set_budget_for_test(500_000);
    engine
}

/// One fixed city with every kind of road: streets and their junction, an
/// avenue pair crossing (traffic lights) and avenue-street crossings
/// (give-way), a bus-lane avenue, a one-way street (three rows under the
/// avenue, the one-way spacing rule), turnarounds at the open avenue
/// ends, a compact and a standard roundabout, a demolition that severs a
/// street, and a zone on open land.
fn fixed_city_intents() -> Vec<GameIntent> {
    vec![
        line((2..=24).map(|x| point(x, 3)).collect(), RoadPreset::TwoWay),
        line((3..=15).map(|y| point(4, y)).collect(), RoadPreset::TwoWay),
        line(
            (2..=15).map(|y| point(9, y)).collect(),
            RoadPreset::DualBidirectional,
        ),
        line((2..=24).map(|x| point(x, 8)).collect(), RoadPreset::TwoWay),
        line(
            (2..=25).map(|x| point(x, 13)).collect(),
            RoadPreset::DualBidirectional,
        ),
        line(
            (13..=26).map(|x| point(x, 6)).collect(),
            RoadPreset::DualBus,
        ),
        line(
            (16..=26).map(|x| point(x, 16)).collect(),
            RoadPreset::OneWay,
        ),
        GameIntent::PlaceRoundabout {
            origin: point(4, 5),
            size: RoundaboutSize::Compact2x2,
        },
        GameIntent::PlaceRoundabout {
            origin: point(14, 8),
            size: RoundaboutSize::Standard3x3,
        },
        GameIntent::RemoveAtTiles {
            points: vec![point(20, 3), point(21, 3)],
        },
        GameIntent::PaintAreaRectangle {
            area: "residential".to_string(),
            start: point(11, 16),
            end: point(13, 17),
        },
    ]
}

/// Hand-written xorshift*: a fixed seed replays the same city every run
/// (no RNG dependency).
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn below(&mut self, bound: u64) -> u64 {
        self.next() % bound
    }
}

/// A random city from the same intent vocabulary, kept off the far sides
/// of other avenues so no drag slides (D3), and kept one tile inside the
/// map edges so both mirrors fit.
fn random_city_intents(seed: u64) -> Vec<GameIntent> {
    let mut rng = Rng(seed);
    let mut intents = Vec::new();
    let mut avenue_rows: Vec<i32> = Vec::new();
    let mut avenue_columns: Vec<i32> = Vec::new();
    for step in 0..30u64 {
        match rng.below(8) {
            0..=3 => {
                let presets = [
                    RoadPreset::TwoWay,
                    RoadPreset::OneWay,
                    RoadPreset::DualBidirectional,
                    RoadPreset::DualBus,
                ];
                let preset = presets[rng.below(4) as usize];
                let avenue = matches!(preset, RoadPreset::DualBidirectional | RoadPreset::DualBus);
                let length = 3 + rng.below(6) as i32;
                if rng.below(2) == 0 {
                    let mut y = 1 + rng.below(16) as i32;
                    for _ in 0..20 {
                        let free = !avenue || avenue_rows.iter().all(|row| i32::abs(row - y) >= 3);
                        if free {
                            break;
                        }
                        y = 1 + rng.below(16) as i32;
                    }
                    if avenue {
                        avenue_rows.push(y);
                    }
                    let start = 1 + rng.below((26 - length) as u64) as i32;
                    intents.push(line(
                        (start..=(start + length)).map(|x| point(x, y)).collect(),
                        preset,
                    ));
                } else {
                    let mut x = 1 + rng.below(25) as i32;
                    for _ in 0..20 {
                        let free = !avenue
                            || avenue_columns.iter().all(|column| {
                                i32::abs(column - x) >= 3 && i32::abs(column - (x + 1)) >= 3
                            });
                        if free {
                            break;
                        }
                        x = 1 + rng.below(25) as i32;
                    }
                    if avenue {
                        avenue_columns.push(x);
                    }
                    let start = 1 + rng.below((16 - length) as u64) as i32;
                    intents.push(line(
                        (start..=(start + length)).map(|y| point(x, y)).collect(),
                        preset,
                    ));
                }
            }
            4..=5 => {
                let size = if step % 2 == 0 {
                    RoundaboutSize::Compact2x2
                } else {
                    RoundaboutSize::Standard3x3
                };
                let width = roundabout_width(size);
                intents.push(GameIntent::PlaceRoundabout {
                    origin: point(
                        1 + rng.below((26 - width) as u64) as i32,
                        1 + rng.below((16 - width) as u64) as i32,
                    ),
                    size,
                });
            }
            6 => {
                let y = 2 + rng.below(15) as i32;
                let start = 2 + rng.below(20) as i32;
                intents.push(GameIntent::RemoveAtTiles {
                    points: vec![point(start, y), point(start + 1, y)],
                });
            }
            _ => {
                let start = point(1 + rng.below(22) as i32, 1 + rng.below(14) as i32);
                intents.push(GameIntent::PaintAreaRectangle {
                    area: crate::areas::AREAS[(step % crate::areas::AREAS.len() as u64) as usize]
                        .to_string(),
                    start,
                    end: Point {
                        x: start.x + 1 + rng.below(3) as i32,
                        y: start.y + 1 + rng.below(2) as i32,
                    },
                });
            }
        }
    }
    intents
}

struct MirrorCounts {
    applied: usize,
    zones: usize,
    junction_controls: Vec<crate::model::JunctionControl>,
    roundabouts: usize,
    states: usize,
    transitions: usize,
    trips: usize,
    trips_with_way: usize,
}

/// The right structure's ports, mirrored, must equal the left structure's
/// own ports: same mirrored points, edges and one-way directions.
fn assert_ports_mirrored(
    context: &str,
    ports: &[crate::model::RoadPort],
    mirrored_ports: &[crate::model::RoadPort],
) {
    let mut mirrored_port_keys: Vec<_> = ports
        .iter()
        .map(|port| {
            (
                mirror_point(port.point),
                mirror_heading(port.edge),
                port.direction,
            )
        })
        .collect();
    mirrored_port_keys.sort_by_key(|(point, edge, _)| (*point, heading_rank(*edge)));
    let mut port_keys: Vec<_> = mirrored_ports
        .iter()
        .map(|port| (port.point, port.edge, port.direction))
        .collect();
    port_keys.sort_by_key(|(point, edge, _)| (*point, heading_rank(*edge)));
    assert_eq!(mirrored_port_keys, port_keys, "{context}");
}

/// Build the same intent list once on the right and mirrored on the left,
/// and require the answers, prices, tiles, structures, full driving-step
/// set and sampled road-to-road trips to match.
fn assert_city_mirrors(label: &str, intents: &[GameIntent], trip_count: usize) -> MirrorCounts {
    let mut right = mirror_engine("right");
    let mut left = mirror_engine("left");
    let budget_override = right.snapshot().budget;
    let mut applied = 0usize;
    let mut zones = 0usize;
    for intent in intents {
        let right_answer = right.dispatch(intent.clone());
        let left_answer = left.dispatch(mirror_intent(intent));
        assert_eq!(
            right_answer.applied,
            left_answer.applied,
            "{label}: intent {intent:?} must get the mirrored answer, got right {:?} left {:?}",
            (right_answer.applied, right_answer.rejection),
            (left_answer.applied, left_answer.rejection)
        );
        if right_answer.applied {
            applied += 1;
            if matches!(intent, GameIntent::PaintAreaRectangle { .. }) {
                zones += 1;
            }
        }
    }
    let right_budget = right.snapshot().budget;
    assert_eq!(
        right_budget,
        left.snapshot().budget,
        "{label}: the mirrored city must cost the same"
    );
    assert_ne!(
        right_budget, budget_override,
        "{label}: the standard economy must deduct something; the budget must \
         not still be the {budget_override} test override"
    );

    let right_snapshot = right.snapshot();
    let left_snapshot = left.snapshot();
    assert_eq!(i32::from(right_snapshot.map.width), WIDTH);
    assert_eq!(
        right_snapshot.map.driving_side,
        crate::model::DrivingSide::Right
    );
    assert_eq!(
        left_snapshot.map.driving_side,
        crate::model::DrivingSide::Left
    );

    // Every tile: kind, arrows, connections, structure presence, avenue
    // side, bus-lane mark, zoning and track mirror. Structure ids are
    // coordinate hashes, so only their presence is compared per tile.
    for tile in &right_snapshot.map.tiles {
        let mirrored_position = mirror_point(point(tile.x, tile.y));
        let mirrored = left_snapshot
            .map
            .tile(mirrored_position)
            .unwrap_or_else(|| panic!("{label}: missing mirrored tile {mirrored_position:?}"));
        let context = |what: &str| format!("{label}: tile {:?} vs {:?}: {what}", tile, mirrored);
        assert_eq!(tile.kind, mirrored.kind, "{}", context("kind"));
        assert_eq!(
            tile.one_way.map(mirror_heading),
            mirrored.one_way,
            "{}",
            context("one_way")
        );
        let right_connections: BTreeSet<u8> = tile
            .road_connections
            .iter()
            .map(|heading| heading_rank(mirror_heading(*heading)))
            .collect();
        let left_connections: BTreeSet<u8> = mirrored
            .road_connections
            .iter()
            .map(|heading| heading_rank(*heading))
            .collect();
        assert_eq!(
            right_connections,
            left_connections,
            "{}",
            context("connections")
        );
        assert_eq!(
            tile.road_structure_id.is_some(),
            mirrored.road_structure_id.is_some(),
            "{}",
            context("structure presence")
        );
        assert_eq!(
            tile.avenue_side.map(mirror_heading),
            mirrored.avenue_side,
            "{}",
            context("avenue_side")
        );
        assert_eq!(tile.bus_lane, mirrored.bus_lane, "{}", context("bus_lane"));
        assert_eq!(tile.area, mirrored.area, "{}", context("zoning"));
        assert_eq!(tile.has_track, mirrored.has_track, "{}", context("track"));
    }

    // Structures: mirrored footprints, mirrored ports, the same control.
    assert_eq!(
        right_snapshot.map.road_structures.len(),
        left_snapshot.map.road_structures.len(),
        "{label}: structure count"
    );
    let mut junction_controls: Vec<crate::model::JunctionControl> = Vec::new();
    let mut roundabouts = 0usize;
    for structure in &right_snapshot.map.road_structures {
        if let RoadStructure::AutomaticJunction { control, .. } = structure {
            if !junction_controls.contains(control) {
                junction_controls.push(*control);
            }
        }
        if matches!(structure, RoadStructure::Roundabout { .. }) {
            roundabouts += 1;
        }
        let mut mirrored_footprint: Vec<Point> = structure
            .footprint()
            .iter()
            .map(|point| mirror_point(*point))
            .collect();
        mirrored_footprint.sort();
        let mirrored_structure = left_snapshot
            .map
            .road_structures
            .iter()
            .find(|other| {
                let mut footprint: Vec<Point> = other.footprint().to_vec();
                footprint.sort();
                footprint == mirrored_footprint
            })
            .unwrap_or_else(|| panic!("{label}: no mirrored structure at {mirrored_footprint:?}"));
        let context = |what: &str| {
            format!(
                "{label}: structure {:?} vs {:?}: {what}",
                structure.id(),
                mirrored_structure.id()
            )
        };
        match (structure, mirrored_structure) {
            (
                RoadStructure::AutomaticJunction {
                    control,
                    waiting_port_ids,
                    ports,
                    ..
                },
                RoadStructure::AutomaticJunction {
                    control: mirrored_control,
                    waiting_port_ids: mirrored_waiting,
                    ports: mirrored_ports,
                    ..
                },
            ) => {
                assert_eq!(control, mirrored_control, "{}", context("junction control"));
                assert_ports_mirrored(&context("junction ports"), ports, mirrored_ports);
                let waiting_of = |ids: &[String], port_list: &[crate::model::RoadPort]| {
                    ids.iter()
                        .map(|id| {
                            let port = port_list
                                .iter()
                                .find(|port| &port.id == id)
                                .unwrap_or_else(|| panic!("{}", context("waiting port id")));
                            (port.point, port.edge)
                        })
                        .collect::<BTreeSet<_>>()
                };
                let right_waiting: BTreeSet<(Point, Heading)> = waiting_of(waiting_port_ids, ports)
                    .into_iter()
                    .map(|(waiting_point, waiting_edge)| {
                        (mirror_point(waiting_point), mirror_heading(waiting_edge))
                    })
                    .collect();
                let left_waiting = waiting_of(mirrored_waiting, mirrored_ports);
                assert_eq!(right_waiting, left_waiting, "{}", context("waiting ports"));
            }
            (
                RoadStructure::Roundabout { size, ports, .. },
                RoadStructure::Roundabout {
                    size: mirrored_size,
                    ports: mirrored_ports,
                    ..
                },
            ) => {
                assert_eq!(size, mirrored_size, "{}", context("roundabout size"));
                assert_ports_mirrored(&context("roundabout ports"), ports, mirrored_ports);
            }
            _ => panic!("{}", context("structure kinds must match")),
        }
    }

    // The full set of driving steps, both ways: every mirrored state must
    // exist with mirrored steps — same times, waits, curves — and no key
    // may be left unmatched on either side.
    let right_topology =
        RoadTopology::compile(&right_snapshot.map).expect("right mirror city must compile");
    let left_topology =
        RoadTopology::compile(&left_snapshot.map).expect("left mirror city must compile");
    assert_eq!(
        right_topology.driving_side,
        crate::model::DrivingSide::Right
    );
    assert_eq!(left_topology.driving_side, crate::model::DrivingSide::Left);
    let mut states_compared = 0usize;
    let mut transitions_compared = 0usize;
    for (state, transitions) in &right_topology.transitions {
        let mirrored_state = RoadState {
            position: mirror_point(state.position),
            incoming_heading: mirror_heading(state.incoming_heading),
        };
        let mirrored_transitions = left_topology
            .transitions
            .get(&mirrored_state)
            .unwrap_or_else(|| {
                panic!("{label}: left topology has no state {mirrored_state:?} for {state:?}")
            });
        assert_eq!(
            transitions.len(),
            mirrored_transitions.len(),
            "{label}: state {mirrored_state:?} step count"
        );
        // Sorted by the mirrored destination, so the mirrored list lines
        // up with the left list's own order (the mirror flips x).
        let mut right_sorted: Vec<_> = transitions.iter().collect();
        right_sorted.sort_by_key(|transition| {
            (
                transition.to.position.y,
                WIDTH - 1 - transition.to.position.x,
                heading_rank(mirror_heading(transition.to.incoming_heading)),
            )
        });
        let mut left_sorted: Vec<_> = mirrored_transitions.iter().collect();
        left_sorted.sort_by_key(|transition| {
            (
                transition.to.position.y,
                transition.to.position.x,
                heading_rank(transition.to.incoming_heading),
            )
        });
        for (right_step, left_step) in right_sorted.iter().zip(left_sorted.iter()) {
            assert_eq!(
                mirror_point(right_step.to.position),
                left_step.to.position,
                "{label}: state {mirrored_state:?} step destination"
            );
            assert_eq!(
                mirror_heading(right_step.to.incoming_heading),
                left_step.to.incoming_heading,
                "{label}: state {mirrored_state:?} step arrival heading"
            );
            assert_eq!(
                mirror_movement(right_step.movement),
                left_step.movement,
                "{label}: state {mirrored_state:?} step movement"
            );
            assert_eq!(
                right_step.travel_millis, left_step.travel_millis,
                "{label}: state {mirrored_state:?} step time"
            );
            match (&right_step.junction_wait, &left_step.junction_wait) {
                (None, None) => {}
                (Some(right_wait), Some(left_wait)) => {
                    assert_eq!(
                        right_wait.millis, left_wait.millis,
                        "{label}: state {mirrored_state:?} wait millis"
                    );
                    let mut right_lanes: Vec<Point> = right_wait
                        .lanes
                        .iter()
                        .map(|point| mirror_point(*point))
                        .collect();
                    right_lanes.sort();
                    let mut left_lanes: Vec<Point> = left_wait.lanes.clone();
                    left_lanes.sort();
                    assert_eq!(
                        right_lanes, left_lanes,
                        "{label}: state {mirrored_state:?} wait lanes"
                    );
                }
                _ => panic!("{label}: state {mirrored_state:?} wait presence"),
            }
            assert_eq!(
                mirror_geometry(&right_step.geometry),
                left_step.geometry,
                "{label}: state {mirrored_state:?} step geometry"
            );
            transitions_compared += 1;
        }
        states_compared += 1;
    }
    for state in left_topology.transitions.keys() {
        let mirrored_state = RoadState {
            position: mirror_point(state.position),
            incoming_heading: mirror_heading(state.incoming_heading),
        };
        assert!(
            right_topology.transitions.contains_key(&mirrored_state),
            "{label}: right topology has no state {mirrored_state:?} for left {state:?}"
        );
    }

    // Sampled trips between road tiles, with the points and preferred
    // headings mirrored: the same ways through and the same times.
    let mut road_positions: Vec<Point> = right_topology
        .transitions
        .keys()
        .map(|state| state.position)
        .collect();
    road_positions.sort();
    road_positions.dedup();
    assert!(road_positions.len() > 1, "{label}: no road net to sample");
    let headings = canonical_headings();
    let mut trips = 0usize;
    let mut trips_with_way = 0usize;
    let mut rng = Rng(0xCAE7_05EED);
    for index in 0..trip_count {
        let from_index = rng.below(road_positions.len() as u64) as usize;
        let mut to_index = rng.below(road_positions.len() as u64) as usize;
        if to_index == from_index {
            to_index = (to_index + 1) % road_positions.len();
        }
        let from = road_positions[from_index];
        let to = road_positions[to_index];
        let from_preferred = (index % 2 == 0).then(|| headings[rng.below(4) as usize]);
        let to_preferred = (index % 4 < 2).then(|| headings[rng.below(4) as usize]);
        let right_path = right_topology.find_path_between_access_tiles(
            &right_snapshot.map,
            from,
            to,
            from_preferred,
            to_preferred,
        );
        let left_path = left_topology.find_path_between_access_tiles(
            &left_snapshot.map,
            mirror_point(from),
            mirror_point(to),
            from_preferred.map(mirror_heading),
            to_preferred.map(mirror_heading),
        );
        assert_eq!(
            right_path.is_ok(),
            left_path.is_ok(),
            "{label}: trip {from:?}->{to:?} must find the same way (mirrored \
             {:?}->{:?}), right {:?} left {:?}",
            mirror_point(from),
            mirror_point(to),
            right_path.err(),
            left_path.err()
        );
        if let (Ok(right_path), Ok(left_path)) = (&right_path, &left_path) {
            assert!(
                (right_path.total_travel_seconds() - left_path.total_travel_seconds()).abs() < 1e-9,
                "{}: trip {:?}->{:?} must take the mirrored time: \
                 {} vs {}",
                label,
                from,
                to,
                right_path.total_travel_seconds(),
                left_path.total_travel_seconds()
            );
            trips_with_way += 1;
        }
        trips += 1;
    }

    eprintln!(
        "{label}: {applied} intents applied ({zones} zones painted), junction controls \
         {junction_controls:?}, {roundabouts} roundabouts, {states_compared} states, \
         {transitions_compared} driving steps, {trips} trips \
         ({trips_with_way} with a way) mirrored"
    );
    MirrorCounts {
        applied,
        zones,
        junction_controls,
        roundabouts,
        states: states_compared,
        transitions: transitions_compared,
        trips,
        trips_with_way,
    }
}

#[test]
fn the_fixed_city_drives_the_same_way_mirrored() {
    let intents = fixed_city_intents();
    let counts = assert_city_mirrors("fixed city", &intents, FIXED_CITY_TRIPS);
    assert_eq!(
        counts.applied,
        intents.len(),
        "every fixed-city intent must apply"
    );
    assert!(
        counts
            .junction_controls
            .contains(&crate::model::JunctionControl::Lights),
        "fixed city must hold a traffic-light junction"
    );
    assert!(
        counts
            .junction_controls
            .contains(&crate::model::JunctionControl::GiveWay),
        "fixed city must hold a give-way junction"
    );
    assert_eq!(counts.roundabouts, 2, "compact and standard roundabouts");
    assert!(counts.states > 20, "fixed city rig compared too few states");
    assert!(
        counts.transitions > 200,
        "fixed city rig compared too few steps"
    );
    assert_eq!(counts.trips, FIXED_CITY_TRIPS);
    assert!(counts.trips_with_way > 0, "fixed city rig found no trips");
}

#[test]
fn ten_random_cities_drive_the_same_way_mirrored() {
    let mut states = 0usize;
    let mut transitions = 0usize;
    let mut trips = 0usize;
    let mut trips_with_way = 0usize;
    let mut zones = 0usize;
    for seed in 1..=RANDOM_CITIES {
        let counts = assert_city_mirrors(
            &format!("random city {seed}"),
            &random_city_intents(seed),
            RANDOM_CITY_TRIPS,
        );
        states += counts.states;
        transitions += counts.transitions;
        trips += counts.trips;
        trips_with_way += counts.trips_with_way;
        zones += counts.zones;
    }
    assert!(transitions > 1_000, "random rig compared too few steps");
    eprintln!(
        "random cities total: {states} states, {transitions} driving steps, \
         {trips} trips ({trips_with_way} with a way), {zones} zones painted"
    );
}
