use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::commute::WALK_SECONDS_PER_TILE;
use crate::heading::{offset, opposite};
use crate::model::{
    GameMap, GameSnapshot, Heading, JunctionWait, Point, RoadPathStep, StopRoadAccess, TransitPath,
    TripStatus,
};
use crate::road_topology::{RoadState, RoadTopology};
use crate::stop_access::derive_stop_access_for_footprint;

pub const CAR_ACCESS_SECONDS: f64 = 120.0;
/// The load a tile carries before it slows down: four cars, or two beside a bus
/// lane.
pub const ROAD_FLOW_CAPACITY: u16 = 4;
/// The load past which a tile gets no slower: three times its empty-road time.
pub const MAX_ROAD_LOAD: u16 = 12;
/// What one car adds to the load of a tile with a bus lane, where cars have half
/// the room.
const CAR_LOAD_BESIDE_BUS_LANE: u16 = 2;

/// The cars on every road tile, and the tiles where buses have their own lane.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RoadFlow {
    cars: BTreeMap<Point, u16>,
    bus_lanes: BTreeSet<Point>,
}

impl RoadFlow {
    /// No cars and no bus lanes.
    pub fn new() -> Self {
        Self::default()
    }

    /// The empty roads of `map`.
    pub fn empty_roads(map: &GameMap) -> Self {
        Self {
            cars: BTreeMap::new(),
            bus_lanes: map
                .tiles
                .iter()
                .filter(|tile| tile.has_bus_lane())
                .map(|tile| Point {
                    x: tile.x,
                    y: tile.y,
                })
                .collect(),
        }
    }

    /// Put exactly `cars` cars on a tile.
    pub fn insert(&mut self, position: Point, cars: u16) {
        self.cars.insert(position, cars);
    }

    pub fn cars(&self, position: Point) -> u16 {
        self.cars.get(&position).copied().unwrap_or(0)
    }

    /// Every tile with cars and how full it is for its own room: 1.0 is a tile
    /// that gets no slower.
    pub fn fullness(&self) -> impl Iterator<Item = (Point, f64)> + '_ {
        self.cars.keys().map(|&position| {
            let load = self.load(position, 0).min(MAX_ROAD_LOAD);
            (position, f64::from(load) / f64::from(MAX_ROAD_LOAD))
        })
    }

    /// The load of the cars on a tile and `more_cars` on top of them.
    fn load(&self, position: Point, more_cars: u16) -> u16 {
        let cars = self.cars(position).saturating_add(more_cars);
        if self.has_bus_lane(position) {
            cars.saturating_mul(CAR_LOAD_BESIDE_BUS_LANE)
        } else {
            cars
        }
    }

    fn has_bus_lane(&self, position: Point) -> bool {
        self.bus_lanes.contains(&position)
    }
}

impl FromIterator<(Point, u16)> for RoadFlow {
    fn from_iter<T: IntoIterator<Item = (Point, u16)>>(cars: T) -> Self {
        Self {
            cars: cars.into_iter().collect(),
            bus_lanes: BTreeSet::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct PrivateCarCandidate {
    pub path: TransitPath,
    pub estimated_seconds: f64,
}

/// The one congestion rule: the number by which the load of a tile slows it down,
/// from [`ROAD_FLOW_CAPACITY`] (there is room) up to [`MAX_ROAD_LOAD`]. A tile takes
/// its empty-road time times this number over the capacity.
fn road_load(load: u16) -> u16 {
    load.clamp(ROAD_FLOW_CAPACITY, MAX_ROAD_LOAD)
}

/// The number of cars a junction wait grows with: those on the fullest of its
/// lanes. Junctions work as on any avenue, so a bus lane makes nobody wait longer.
fn cars_waited_for(flow: &RoadFlow, wait: &JunctionWait) -> u16 {
    fullest_lane(wait, |lane| flow.cars(lane))
}

/// [`cars_waited_for`] for a choosing car that enters the junction at `from`. At
/// lights its own lane is one of those it waits for, and there it counts itself.
fn cars_waited_for_with_self(flow: &RoadFlow, from: RoadState, wait: &JunctionWait) -> u16 {
    let own_lane = offset(from.position, opposite(from.incoming_heading));
    fullest_lane(wait, |lane| {
        flow.cars(lane).saturating_add(u16::from(lane == own_lane))
    })
}

fn fullest_lane(wait: &JunctionWait, cars: impl Fn(Point) -> u16) -> u16 {
    wait.lanes.iter().copied().map(cars).max().unwrap_or(0)
}

/// Where a stored step starts, as the search sees it.
fn step_start(step: &RoadPathStep) -> RoadState {
    RoadState {
        position: step.position,
        incoming_heading: step.entering_heading,
    }
}

/// A choosing car's time over one step, counting itself on the tiles it drives
/// over: the empty-road milliseconds times the [`road_load`], which is the time
/// in quarter milliseconds. Whole numbers keep two equally quick roads exactly
/// equal.
fn car_step_cost(
    flow: &RoadFlow,
    from: RoadState,
    empty_millis: u32,
    wait: Option<&JunctionWait>,
) -> u64 {
    let load = road_load(flow.load(from.position, 1));
    let wait_millis = wait.map_or(0, |wait| wait.millis);
    let wait_cost = wait.map_or(0, |wait| {
        u64::from(wait.millis) * u64::from(road_load(cars_waited_for_with_self(flow, from, wait)))
    });
    u64::from(empty_millis.saturating_sub(wait_millis)) * u64::from(load) + wait_cost
}

/// [`car_step_cost`] over a stored path, which keeps empty-road seconds.
fn car_road_cost(flow: &RoadFlow, path: &TransitPath) -> u64 {
    path.road_steps()
        .iter()
        .map(|step| {
            let empty_millis = (step.travel_seconds * 1_000.0).round() as u32;
            car_step_cost(
                flow,
                step_start(step),
                empty_millis,
                step.junction_wait.as_ref(),
            )
        })
        .sum()
}

pub fn congestion_multiplier(load: u16) -> f64 {
    f64::from(road_load(load)) / f64::from(ROAD_FLOW_CAPACITY)
}

pub fn derive_road_flow(state: &GameSnapshot) -> RoadFlow {
    let mut flow = RoadFlow::empty_roads(&state.map);
    for trip in &state.active_trips {
        if trip.status != TripStatus::Driving {
            continue;
        }
        let Some(private_car_trip) = trip.private_car_trip.as_ref() else {
            continue;
        };
        add_car_path_to_flow(&mut flow, &private_car_trip.path);
    }
    flow
}

pub fn add_car_path_to_flow(flow: &mut RoadFlow, path: &TransitPath) {
    for point in road_path_points(path) {
        let count = flow.cars.entry(point).or_insert(0u16);
        *count = (*count).saturating_add(1);
    }
}

fn road_path_points(path: &TransitPath) -> BTreeSet<Point> {
    match path {
        TransitPath::Road { steps, .. } => steps.iter().map(|step| step.position).collect(),
        TransitPath::Track { .. } => BTreeSet::new(),
    }
}

/// One trip on the road: the access tile and preferred heading at its start and
/// at its end.
type CarPathKey = (Point, Option<Heading>, Point, Option<Heading>);

/// A trip searches the traffic again after this many cars have set off on it.
const CARS_PER_SEARCH: u16 = ROAD_FLOW_CAPACITY;

/// Another road for a trip whose usual road has a full tile.
struct OtherRoad {
    /// The last road a search in traffic found that was not the usual one.
    path: Option<TransitPath>,
    /// Cars that set off on the trip since that search.
    cars_since_search: u16,
}

/// Batch-oriented private-car planner: hoists per-building road-access
/// derivation and access-pair Dijkstra out of the per-candidate path, while
/// exact-tile walks and current-flow scoring stay per-call. It lives for one
/// batch, so nothing it learns about traffic outlives the batch.
pub(crate) struct PrivateCarPlanner {
    pub(crate) access_by_tile: HashMap<Point, Option<StopRoadAccess>>,
    /// The usual road of each trip: the fastest one when empty.
    pub(crate) prepared_paths: HashMap<CarPathKey, Option<TransitPath>>,
    other_roads: HashMap<CarPathKey, OtherRoad>,
    traffic_searches: usize,
}

impl PrivateCarPlanner {
    pub(crate) fn new(state: &GameSnapshot) -> Self {
        let mut access_by_tile: HashMap<Point, Option<StopRoadAccess>> = HashMap::new();
        for building in &state.buildings {
            let access = derive_stop_access_for_footprint(&state.map, &building.occupied_tiles);
            for tile in &building.occupied_tiles {
                // First building wins so a malformed overlap keeps the same
                // access the sequential `buildings.iter().find` lookup chose.
                access_by_tile.entry(*tile).or_insert(access);
            }
        }
        Self {
            access_by_tile,
            prepared_paths: HashMap::new(),
            other_roads: HashMap::new(),
            traffic_searches: 0,
        }
    }

    pub(crate) fn candidate(
        &mut self,
        state: &GameSnapshot,
        road_topology: &RoadTopology,
        flow: &RoadFlow,
        origin: Point,
        destination: Point,
    ) -> Option<PrivateCarCandidate> {
        let trip = self.trip(origin, destination)?;
        let (from_tile, from_preferred, to_tile, to_preferred) = trip;
        let usual = self
            .prepared_paths
            .entry(trip)
            .or_insert_with(|| {
                road_topology.find_car_path(
                    &state.map,
                    from_tile,
                    to_tile,
                    from_preferred,
                    to_preferred,
                    |_, transition| u64::from(transition.travel_millis),
                )
            })
            .clone()?;
        if usual.road_steps().is_empty() {
            return None;
        }
        let (path, road_cost) = self.quicker_road(&state.map, road_topology, flow, trip, usual);

        let road_seconds = road_cost as f64 / (1_000.0 * f64::from(ROAD_FLOW_CAPACITY));
        let estimated_seconds = f64::from(manhattan_distance(&origin, &from_tile))
            * WALK_SECONDS_PER_TILE
            + CAR_ACCESS_SECONDS
            + road_seconds
            + f64::from(manhattan_distance(&to_tile, &destination)) * WALK_SECONDS_PER_TILE;

        Some(PrivateCarCandidate {
            path,
            estimated_seconds,
        })
    }

    fn trip(&self, origin: Point, destination: Point) -> Option<CarPathKey> {
        let origin_access = self.access_by_tile.get(&origin).copied()??;
        let destination_access = self.access_by_tile.get(&destination).copied()??;
        Some((
            origin_access.road_point,
            origin_access.preferred_heading,
            destination_access.road_point,
            destination_access.preferred_heading,
        ))
    }

    /// The road a car takes now, with its [`car_road_cost`]. That is the usual
    /// road while it has room everywhere, because nothing can beat it then.
    /// Otherwise it is the quicker of the usual road and the trip's other road,
    /// and the usual road on a tie.
    fn quicker_road(
        &mut self,
        map: &GameMap,
        road_topology: &RoadTopology,
        flow: &RoadFlow,
        trip: CarPathKey,
        usual: TransitPath,
    ) -> (TransitPath, u64) {
        let usual_cost = car_road_cost(flow, &usual);
        let has_room = usual.road_steps().iter().all(|step| {
            flow.load(step.position, 1) <= ROAD_FLOW_CAPACITY
                && step.junction_wait.as_ref().is_none_or(|wait| {
                    cars_waited_for_with_self(flow, step_start(step), wait) <= ROAD_FLOW_CAPACITY
                })
        });
        if has_room {
            return (usual, usual_cost);
        }

        let other = self.other_roads.entry(trip).or_insert(OtherRoad {
            path: None,
            // Nothing is known yet, so the first car searches at once.
            cars_since_search: CARS_PER_SEARCH,
        });
        if other.cars_since_search >= CARS_PER_SEARCH {
            other.cars_since_search = 0;
            self.traffic_searches += 1;
            let (from_tile, from_preferred, to_tile, to_preferred) = trip;
            let found = road_topology.find_car_path(
                map,
                from_tile,
                to_tile,
                from_preferred,
                to_preferred,
                |from, transition| {
                    car_step_cost(
                        flow,
                        from,
                        transition.travel_millis,
                        transition.junction_wait.as_ref(),
                    )
                },
            );
            // The two roads are often about equally quick just now, so a search
            // that only finds the usual one keeps the other one.
            if let Some(found) = found.filter(|found| *found != usual) {
                other.path = Some(found);
            }
        }
        if let Some(path) = &other.path {
            let cost = car_road_cost(flow, path);
            if cost < usual_cost {
                return (path.clone(), cost);
            }
        }
        (usual, usual_cost)
    }

    /// A car set off from `origin` to `destination`; see [`CARS_PER_SEARCH`].
    pub(crate) fn count_car(&mut self, origin: Point, destination: Point) {
        let Some(trip) = self.trip(origin, destination) else {
            return;
        };
        if let Some(other) = self.other_roads.get_mut(&trip) {
            other.cars_since_search = other.cars_since_search.saturating_add(1);
        }
    }

    /// Prepared (origin access, destination access) road-path count. Evidence
    /// for the release scale harness, read by `DemandBatchPlanner::stats`.
    pub(crate) fn prepared_access_path_count(&self) -> usize {
        self.prepared_paths.len()
    }

    /// How many searches in traffic this batch ran. Evidence, like
    /// [`Self::prepared_access_path_count`].
    pub(crate) fn traffic_search_count(&self) -> usize {
        self.traffic_searches
    }
}

pub fn private_car_candidate(
    state: &GameSnapshot,
    road_topology: &RoadTopology,
    flow: &RoadFlow,
    origin: Point,
    destination: Point,
) -> Option<PrivateCarCandidate> {
    PrivateCarPlanner::new(state).candidate(state, road_topology, flow, origin, destination)
}

/// A car's time over one step in traffic.
pub fn effective_road_step_seconds(flow: &RoadFlow, step: &RoadPathStep) -> f64 {
    let driving = congestion_multiplier(flow.load(step.position, 0));
    road_step_seconds(flow, step, driving)
}

/// A bus's time over one step in traffic. A bus lane takes it past the cars, but
/// at a junction it waits like everyone else.
pub fn bus_road_step_seconds(flow: &RoadFlow, step: &RoadPathStep) -> f64 {
    if flow.has_bus_lane(step.position) {
        road_step_seconds(flow, step, 1.0)
    } else {
        effective_road_step_seconds(flow, step)
    }
}

fn road_step_seconds(flow: &RoadFlow, step: &RoadPathStep, driving: f64) -> f64 {
    let Some(wait) = &step.junction_wait else {
        return step.travel_seconds * driving;
    };
    let wait_seconds = f64::from(wait.millis) / 1_000.0;
    (step.travel_seconds - wait_seconds) * driving
        + wait_seconds * congestion_multiplier(cars_waited_for(flow, wait))
}

/// [`effective_road_step_seconds`] over a whole path.
pub fn effective_road_path_seconds(flow: &RoadFlow, path: &TransitPath) -> f64 {
    road_path_seconds(path, |step| effective_road_step_seconds(flow, step))
}

/// [`bus_road_step_seconds`] over a whole path.
pub fn bus_road_path_seconds(flow: &RoadFlow, path: &TransitPath) -> f64 {
    road_path_seconds(path, |step| bus_road_step_seconds(flow, step))
}

fn road_path_seconds(path: &TransitPath, step_seconds: impl Fn(&RoadPathStep) -> f64) -> f64 {
    match path {
        // An empty road path is a synthetic terminal/reversal path: it keeps
        // its stored total duration instead of collapsing to a free 0.0.
        TransitPath::Road {
            steps,
            total_travel_seconds,
        } => {
            if steps.is_empty() {
                *total_travel_seconds
            } else {
                steps.iter().map(step_seconds).sum()
            }
        }
        TransitPath::Track {
            total_travel_seconds,
            ..
        } => *total_travel_seconds,
    }
}

fn manhattan_distance(from: &Point, to: &Point) -> i32 {
    (from.x - to.x).abs() + (from.y - to.y).abs()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::intent::RoadPreset;
    use crate::model::{MovementKind, PathGeometry, PlacedBuilding};
    use crate::road::{apply_road_mutation, RoadMutation};
    use crate::state::create_initial_snapshot;

    fn building(id: &str, tiles: &[Point]) -> PlacedBuilding {
        PlacedBuilding {
            id: id.to_string(),
            building_type: "smallHouse".to_string(),
            origin: tiles[0],
            rotation: 0,
            occupied_tiles: tiles.to_vec(),
            placed_at: 0.0,
            transit_node_id: None,
        }
    }

    /// Blank-grid snapshot with a two-way road at y=5 and buildings on y=4:
    /// "home" occupies (1,4)-(2,4), "work" (7,4)-(8,4), "annex" (11,4)-(12,4).
    fn road_y5_fixture() -> GameSnapshot {
        let snapshot = create_initial_snapshot();
        let mut state = apply_road_mutation(
            &snapshot,
            &RoadMutation::LayRoadLine {
                points: (1..=12).map(|x| Point { x, y: 5 }).collect(),
                preset: RoadPreset::TwoWay,
            },
        )
        .expect("fixture road should apply")
        .snapshot;
        state.buildings = vec![
            building("home", &[Point { x: 1, y: 4 }, Point { x: 2, y: 4 }]),
            building("work", &[Point { x: 7, y: 4 }, Point { x: 8, y: 4 }]),
            building("annex", &[Point { x: 11, y: 4 }, Point { x: 12, y: 4 }]),
        ];
        state
    }

    fn fixture_topology(state: &GameSnapshot) -> RoadTopology {
        RoadTopology::compile(&state.map).expect("fixture topology compiles")
    }

    #[test]
    fn first_exact_od_prepares_one_road_path() {
        let state = road_y5_fixture();
        let topology = fixture_topology(&state);
        let mut planner = PrivateCarPlanner::new(&state);

        let candidate = planner
            .candidate(
                &state,
                &topology,
                &RoadFlow::new(),
                Point { x: 1, y: 4 },
                Point { x: 7, y: 4 },
            )
            .expect("exact OD inside road-adjacent buildings has a candidate");

        assert_eq!(planner.prepared_paths.len(), 1);
        assert!(!candidate.path.road_steps().is_empty());
    }

    #[test]
    fn second_exact_od_sharing_the_access_pair_reuses_the_prepared_path() {
        let state = road_y5_fixture();
        let topology = fixture_topology(&state);
        let mut planner = PrivateCarPlanner::new(&state);

        let first = planner
            .candidate(
                &state,
                &topology,
                &RoadFlow::new(),
                Point { x: 1, y: 4 },
                Point { x: 7, y: 4 },
            )
            .expect("first OD has a candidate");
        let second = planner
            .candidate(
                &state,
                &topology,
                &RoadFlow::new(),
                Point { x: 2, y: 4 },
                Point { x: 7, y: 4 },
            )
            .expect("second OD in the same buildings has a candidate");

        assert_eq!(planner.prepared_paths.len(), 1);
        assert_eq!(second.path, first.path);
    }

    #[test]
    fn exact_tile_walk_distances_change_eta_with_the_same_prepared_path() {
        let state = road_y5_fixture();
        let topology = fixture_topology(&state);
        let mut planner = PrivateCarPlanner::new(&state);

        let near = planner
            .candidate(
                &state,
                &topology,
                &RoadFlow::new(),
                Point { x: 1, y: 4 },
                Point { x: 7, y: 4 },
            )
            .expect("near-origin OD has a candidate");
        let far = planner
            .candidate(
                &state,
                &topology,
                &RoadFlow::new(),
                Point { x: 2, y: 4 },
                Point { x: 7, y: 4 },
            )
            .expect("far-origin OD has a candidate");

        assert_eq!(far.path, near.path);
        let walk_delta = far.estimated_seconds - near.estimated_seconds;
        assert!((walk_delta - WALK_SECONDS_PER_TILE).abs() < 1e-9);
    }

    #[test]
    fn repeated_flow_scoring_raises_eta_on_the_same_prepared_path() {
        let state = road_y5_fixture();
        let topology = fixture_topology(&state);
        let mut planner = PrivateCarPlanner::new(&state);
        let origin = Point { x: 1, y: 4 };
        let destination = Point { x: 8, y: 4 };

        let free = planner
            .candidate(&state, &topology, &RoadFlow::new(), origin, destination)
            .expect("free-flow candidate exists");

        let mut flow = RoadFlow::new();
        for step in free.path.road_steps() {
            flow.insert(step.position, 12);
        }
        let congested = planner
            .candidate(&state, &topology, &flow, origin, destination)
            .expect("congested candidate exists");

        assert!(congested.estimated_seconds > free.estimated_seconds);
        assert_eq!(congested.path, free.path);
        assert_eq!(planner.prepared_paths.len(), 1);
    }

    #[test]
    fn another_access_pair_prepares_a_second_entry() {
        let state = road_y5_fixture();
        let topology = fixture_topology(&state);
        let mut planner = PrivateCarPlanner::new(&state);

        planner
            .candidate(
                &state,
                &topology,
                &RoadFlow::new(),
                Point { x: 1, y: 4 },
                Point { x: 7, y: 4 },
            )
            .expect("home → work has a candidate");
        assert_eq!(planner.prepared_paths.len(), 1);

        planner
            .candidate(
                &state,
                &topology,
                &RoadFlow::new(),
                Point { x: 1, y: 4 },
                Point { x: 11, y: 4 },
            )
            .expect("home → annex has a candidate");

        assert_eq!(planner.prepared_paths.len(), 2);
    }

    #[test]
    fn overlapping_buildings_keep_first_building_access_lookup() {
        let mut state = road_y5_fixture();
        state.buildings = vec![
            building("front", &[Point { x: 3, y: 4 }, Point { x: 4, y: 4 }]),
            building("rear", &[Point { x: 4, y: 4 }, Point { x: 5, y: 4 }]),
            building("work", &[Point { x: 7, y: 4 }, Point { x: 8, y: 4 }]),
        ];
        let topology = fixture_topology(&state);
        let mut planner = PrivateCarPlanner::new(&state);

        let front_access = derive_stop_access_for_footprint(
            &state.map,
            &[Point { x: 3, y: 4 }, Point { x: 4, y: 4 }],
        )
        .expect("front building has roadside access");
        let rear_access = derive_stop_access_for_footprint(
            &state.map,
            &[Point { x: 4, y: 4 }, Point { x: 5, y: 4 }],
        )
        .expect("rear building has roadside access");
        assert_ne!(front_access, rear_access);

        let shared = Point { x: 4, y: 4 };
        assert_eq!(
            planner.access_by_tile.get(&shared).copied().flatten(),
            Some(front_access)
        );

        let work = Point { x: 7, y: 4 };
        let work_access = derive_stop_access_for_footprint(
            &state.map,
            &[Point { x: 7, y: 4 }, Point { x: 8, y: 4 }],
        )
        .expect("work building has roadside access");
        let candidate = planner
            .candidate(&state, &topology, &RoadFlow::new(), shared, work)
            .expect("overlapping tile still routes from the first building");
        let road_seconds: f64 = candidate
            .path
            .road_steps()
            .iter()
            .map(|step| step.travel_seconds)
            .sum();
        let expected = f64::from(manhattan_distance(&shared, &front_access.road_point))
            * WALK_SECONDS_PER_TILE
            + CAR_ACCESS_SECONDS
            + road_seconds
            + f64::from(manhattan_distance(&work_access.road_point, &work)) * WALK_SECONDS_PER_TILE;
        assert_eq!(candidate.estimated_seconds, expected);
    }

    #[test]
    fn no_road_access_returns_none() {
        let mut state = road_y5_fixture();
        state.buildings = vec![
            building("orphan", &[Point { x: 6, y: 10 }]),
            building("work", &[Point { x: 7, y: 4 }]),
        ];
        let topology = fixture_topology(&state);
        let mut planner = PrivateCarPlanner::new(&state);

        assert!(planner
            .candidate(
                &state,
                &topology,
                &RoadFlow::new(),
                Point { x: 6, y: 10 },
                Point { x: 7, y: 4 },
            )
            .is_none());
        assert!(planner
            .candidate(
                &state,
                &topology,
                &RoadFlow::new(),
                Point { x: 0, y: 0 },
                Point { x: 7, y: 4 },
            )
            .is_none());
    }

    /// A street from x=1 and an avenue from x=7, joined end to end along y=3.
    fn street_then_avenue() -> GameSnapshot {
        let mut state = create_initial_snapshot();
        for (xs, preset) in [
            (1..=7, RoadPreset::TwoWay),
            (7..=14, RoadPreset::DualBidirectional),
        ] {
            state = apply_road_mutation(
                &state,
                &RoadMutation::LayRoadLine {
                    points: xs.map(|x| Point { x, y: 3 }).collect(),
                    preset,
                },
            )
            .expect("fixture road should apply")
            .snapshot;
        }
        state
    }

    /// Checks that the search, the stored path and the time in traffic agree for
    /// a car that is the fifth on every tile from `from` to `to`.
    fn assert_a_search_counts_the_time_in_traffic(
        state: &GameSnapshot,
        from: Point,
        to: Point,
    ) -> TransitPath {
        let topology = fixture_topology(state);
        let path = topology
            .find_car_path(&state.map, from, to, None, None, |_, transition| {
                u64::from(transition.travel_millis)
            })
            .expect("the roads connect");

        let flow: RoadFlow = path
            .road_steps()
            .iter()
            .map(|step| (step.position, 4))
            .collect();
        let searched: u64 = path
            .road_steps()
            .iter()
            .map(|step| {
                let from = step_start(step);
                let transition = topology
                    .transition_for(from, step.leaving_heading)
                    .expect("the path is on the road");
                car_step_cost(
                    &flow,
                    from,
                    transition.travel_millis,
                    transition.junction_wait.as_ref(),
                )
            })
            .sum();

        assert_eq!(searched, car_road_cost(&flow, &path));
        let mut with_car = flow.clone();
        add_car_path_to_flow(&mut with_car, &path);
        let seconds = effective_road_path_seconds(&with_car, &path);
        assert!((searched as f64 / 4_000.0 - seconds).abs() < 1e-9);
        path
    }

    #[test]
    fn a_search_counts_a_path_as_its_time_in_traffic() {
        let path = assert_a_search_counts_the_time_in_traffic(
            &street_then_avenue(),
            Point { x: 2, y: 3 },
            Point { x: 13, y: 3 },
        );
        for seconds in [0.8, 1.25] {
            assert!(path
                .road_steps()
                .iter()
                .any(|step| step.travel_seconds == seconds));
        }
    }

    /// At lights the car also waits behind the cars on its own side, so it
    /// counts itself there.
    #[test]
    fn a_search_counts_a_path_over_lights_as_its_time_in_traffic() {
        // The starting map: two avenues that cross.
        let path = assert_a_search_counts_the_time_in_traffic(
            &create_initial_snapshot(),
            Point { x: 8, y: 9 },
            Point { x: 20, y: 9 },
        );
        assert!(path
            .road_steps()
            .iter()
            .any(|step| step.junction_wait.is_some()));
    }

    fn stored_path(y: i32, seconds: &[f64]) -> TransitPath {
        let steps: Vec<RoadPathStep> = seconds
            .iter()
            .zip(1..)
            .map(|(&travel_seconds, x)| RoadPathStep {
                position: Point { x, y },
                entering_heading: Heading::East,
                leaving_heading: Heading::East,
                movement: MovementKind::Straight,
                geometry: PathGeometry::Line {
                    from: Point { x, y }.into(),
                    to: Point { x: x + 1, y }.into(),
                },
                travel_seconds,
                junction_wait: None,
            })
            .collect();
        TransitPath::Road {
            total_travel_seconds: seconds.iter().sum(),
            steps,
        }
    }

    /// The two roads have the same avenue and street tiles in the other order.
    /// Added up in decimal seconds with eight cars, the second one comes out a
    /// hair shorter.
    #[test]
    fn equally_quick_roads_keep_the_car_on_the_usual_one() {
        let state = road_y5_fixture();
        let topology = fixture_topology(&state);
        let mut planner = PrivateCarPlanner::new(&state);
        let (home, work) = (Point { x: 1, y: 4 }, Point { x: 7, y: 4 });
        let trip = planner.trip(home, work).expect("both ends have a road");
        let usual = stored_path(5, &[0.8, 0.8, 0.8, 1.25, 1.25, 1.25]);
        let other = stored_path(10, &[1.25, 1.25, 1.25, 0.8, 0.8, 0.8]);
        planner.prepared_paths.insert(trip, Some(usual.clone()));
        planner.other_roads.insert(
            trip,
            OtherRoad {
                path: Some(other.clone()),
                cars_since_search: 0,
            },
        );
        // Seven cars on every tile, so the one choosing is the eighth.
        let mut flow: RoadFlow = [&usual, &other]
            .iter()
            .flat_map(|path| path.road_steps())
            .map(|step| (step.position, 7))
            .collect();

        let tied = planner
            .candidate(&state, &topology, &flow, home, work)
            .expect("the trip has a car candidate");
        assert_eq!(tied.path, usual);

        flow.insert(Point { x: 1, y: 5 }, 8);
        let quicker = planner
            .candidate(&state, &topology, &flow, home, work)
            .expect("the trip has a car candidate");
        assert_eq!(quicker.path, other);
    }

    /// A give-way in the middle of the usual road, whose own tiles stay empty.
    #[test]
    fn a_long_wait_sends_the_car_over_the_other_road() {
        let state = road_y5_fixture();
        let topology = fixture_topology(&state);
        let mut planner = PrivateCarPlanner::new(&state);
        let (home, work) = (Point { x: 1, y: 4 }, Point { x: 7, y: 4 });
        let trip = planner.trip(home, work).expect("both ends have a road");
        let crossed_lane = Point { x: 3, y: 1 };
        let mut usual = stored_path(5, &[1.25, 2.25, 1.25]);
        if let TransitPath::Road { steps, .. } = &mut usual {
            steps[1].junction_wait = Some(JunctionWait {
                millis: 1_000,
                lanes: vec![crossed_lane],
            });
        }
        let other = stored_path(10, &[1.25, 1.25, 1.25, 1.25]);
        planner.prepared_paths.insert(trip, Some(usual.clone()));
        planner.other_roads.insert(
            trip,
            OtherRoad {
                path: Some(other.clone()),
                cars_since_search: 0,
            },
        );
        let mut flow = RoadFlow::new();
        let mut choose = |cars: u16| {
            flow.insert(crossed_lane, cars);
            planner
                .candidate(&state, &topology, &flow, home, work)
                .expect("the trip has a car candidate")
                .path
        };

        assert_eq!(choose(4), usual, "the crossed lane has room");
        // The wait grows from 1 s to 1.5 s, and the other road costs 0.25 s more.
        assert_eq!(choose(6), other);
    }
}
