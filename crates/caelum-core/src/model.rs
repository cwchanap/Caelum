use serde::{Deserialize, Deserializer, Serialize};

pub const SNAPSHOT_SCHEMA_VERSION: u16 = 22;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EconomyPreset {
    Standard,
    Creative,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SandboxTemplateId {
    BlankGrid,
    Crossroads,
    SmallTown,
    /// Medium only: its streets are traced from the real neighbourhood.
    WestEnd,
}

impl SandboxTemplateId {
    /// The id used on the wire and in saves.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::BlankGrid => "blankGrid",
            Self::Crossroads => "crossroads",
            Self::SmallTown => "smallTown",
            Self::WestEnd => "westEnd",
        }
    }
}

/// A playable campaign chapter. Closed like [`SandboxTemplateId`]: an unknown
/// id is refused when data is read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChapterId {
    WestEnd,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterProgress {
    pub id: ChapterId,
    /// One flag per goal of the chapter, in its declared order. A goal stays
    /// met once met; targets and live values are worked out from the chapter.
    pub met_goals: Vec<bool>,
}

/// Player-chosen sandbox map size. West End comes in Medium only; every other
/// template supports every size, and the authored Crossroads and Small Town
/// layouts are centered on larger maps.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SandboxMapSize {
    Small,
    Medium,
    Large,
}

impl SandboxMapSize {
    /// `(width, height)` in tiles. Each size is an integer multiple of Small,
    /// so centered authored layouts land on whole-tile offsets.
    pub const fn dimensions(self) -> (u8, u8) {
        match self {
            Self::Small => (28, 18),
            Self::Medium => (56, 36),
            Self::Large => (84, 54),
        }
    }
}

/// Side of the road traffic keeps. Saved on the map (CAELUM-70 D1): the road
/// rules read it from there, and reset rebuilds the city with the side the
/// current map already carries.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DrivingSide {
    Right,
    Left,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "f64", into = "f64")]
pub struct DemandMultiplier(f64);

impl DemandMultiplier {
    pub fn new(value: f64) -> Result<Self, &'static str> {
        Self::try_from(value)
    }

    pub fn value(self) -> f64 {
        self.0
    }
}

impl Default for DemandMultiplier {
    fn default() -> Self {
        Self(1.0)
    }
}

impl TryFrom<f64> for DemandMultiplier {
    type Error = &'static str;

    fn try_from(value: f64) -> Result<Self, Self::Error> {
        if value.is_finite() && value > 0.0 {
            Ok(Self(value))
        } else {
            Err("demand multiplier must be finite and greater than zero")
        }
    }
}

impl From<DemandMultiplier> for f64 {
    fn from(value: DemandMultiplier) -> Self {
        value.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "i32", into = "i32")]
pub struct StartingCapital(i32);

impl StartingCapital {
    pub fn new(value: i32) -> Result<Self, &'static str> {
        Self::try_from(value)
    }

    pub fn value(self) -> i32 {
        self.0
    }
}

impl TryFrom<i32> for StartingCapital {
    type Error = &'static str;

    fn try_from(value: i32) -> Result<Self, Self::Error> {
        if value >= 0 {
            Ok(Self(value))
        } else {
            Err("starting capital must be non-negative")
        }
    }
}

impl From<StartingCapital> for i32 {
    fn from(value: StartingCapital) -> Self {
        value.0
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxSettings {
    pub template_id: SandboxTemplateId,
    pub map_size: SandboxMapSize,
    pub starting_capital: StartingCapital,
    pub demand_multiplier: DemandMultiplier,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRules {
    pub economy_preset: EconomyPreset,
    pub sandbox: SandboxSettings,
}

/// How a transit leg is travelled. Serialized as the lowercase TS-parity strings
/// `walk` / `bus` / `metro` (see `tests/model_wire_format.rs`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransitMode {
    Walk,
    Bus,
    Metro,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ServicePattern {
    #[default]
    Loop,
    Shuttle,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ServiceDirection {
    Loop,
    Outbound,
    Return,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RouteLegKind {
    Service,
    TerminalReversal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RouteLegStatus {
    Connected,
    NetworkDisconnected,
    MissingNode,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LegFailureReason {
    NoRoadAccess,
    NetworkDisconnected,
    NoLegalEntryHeading,
    NoLegalExitHeading,
    NoLegalTurnaround,
    OneWayNoReturn,
    RoadCut,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TransitNodeStatus {
    #[default]
    Present,
    Missing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BusStopKind {
    BusStop,
    BusTerminal,
}

/// Lifecycle state of an active trip. Serialized as the lowercase TS-parity strings
/// `idle` / `walking` / `waiting` / `riding` / `driving` / `arrived` / `late` /
/// `unserved`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TripStatus {
    Idle,
    Walking,
    Waiting,
    Riding,
    Driving,
    Arrived,
    Late,
    Unserved,
}

/// Why a trip exists. Serialized as the camelCase TS-parity strings
/// `commuteOutbound` / `commuteReturn` / `optionalOutbound` / `optionalReturn`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TripPurpose {
    CommuteOutbound,
    CommuteReturn,
    OptionalOutbound,
    OptionalReturn,
}

/// A citizen's durable daily routine. Serialized as the externally tagged
/// camelCase object `{ "worker": { shiftTemplate, workplace? } }` or the bare
/// string `"student"` (see `tests/model_wire_format.rs`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum CitizenRoutine {
    Worker {
        shift_template: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        workplace: Option<Point>,
    },
    Student,
}

/// Scheduled-activity kinds owned by the exact-time population scheduler.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScheduledActivityKind {
    DailyRoutine,
    PrimaryReturn,
    OptionalReturn,
    /// A day-off wake deferred to the citizen's optional-outing departure —
    /// not a shift-derived primary wake, so workplace reassignment must not
    /// reschedule it.
    OptionalOuting,
}

/// One scheduled citizen activity with its exact validated due timestamp.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledActivity {
    pub kind: ScheduledActivityKind,
    pub due_time: f64,
}

/// One closed game day's posted money flow: the day index (zero-based) plus
/// the fare total credited and the operational-fleet debit charged at its
/// midnight boundary. Amounts are isolated posted budget deltas, so they stay
/// nonnegative and exclude construction, purchases, and debug adjustments.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedDayEconomy {
    pub day: u32,
    pub fares: u32,
    pub running_costs: u32,
    /// Finished trips of the closed day, including transit trips.
    pub trips: u32,
    /// Finished trips of the closed day that used transit.
    pub transit_trips: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSnapshot {
    pub schema_version: u16,
    pub time: f64,
    pub day: u32,
    pub clock_minutes: u16,
    pub speed: u8,
    pub paused: bool,
    pub budget: i32,
    /// Current day's posted fare total (saturating; reset at each boundary).
    pub day_fares: u32,
    /// Current day's finished trips (Arrived or Late; unserved excluded).
    pub day_trips: u32,
    /// Current day's finished trips that used transit.
    pub day_transit_trips: u32,
    /// Summary of the most recently closed day; `None` until the first
    /// midnight boundary (day zero has no prior day to close).
    pub last_closed_day: Option<ClosedDayEconomy>,
    /// Optional campaign progress. Ordinary cities, including ordinary West
    /// End sandboxes, carry none.
    pub chapter: Option<ChapterProgress>,
    pub rules: GameRules,
    pub map: GameMap,
    pub buildings: Vec<PlacedBuilding>,
    pub transit: TransitNetwork,
    pub sims: Vec<Sim>,
    pub active_trips: Vec<ActiveTrip>,
    #[serde(default)]
    pub trip_sequence_day: u32,
    #[serde(default)]
    pub next_trip_sequence: u32,
    /// Monotonic citizen-ID high-water mark: the next ordinal `apply_move_in`
    /// mints as `sim-{ordinal:03}`. Persisted so a save/restore after the
    /// highest-ID resident was despawned does not rewind the allocator and mint
    /// a reused id (which would diverge Worker/Student classification, shift
    /// jitter, days off, and daily seeds from uninterrupted play). `0` means
    /// "not yet allocated"; `build_world` falls back to `max(sim id suffix)+1`
    /// so fixtures that never set it keep the pre-v11 derive-from-sims behavior.
    pub next_citizen_ordinal: usize,
    pub metrics: Metrics,
}

/// Minimal view of a snapshot used to probe `schemaVersion` BEFORE attempting a
/// full `GameSnapshot` deserialization. Hosts deserialize into this first
/// (serde ignores the unknown remaining fields), compare against
/// [`SNAPSHOT_SCHEMA_VERSION`], and reject with
/// [`crate::persistence::PersistenceError::UnsupportedSchema`] on mismatch —
/// so a snapshot from any non-v8 schema gets a typed persistence error instead
/// of a generic missing-field serde error from the full deserialize.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotSchemaProbe {
    pub schema_version: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Heading {
    North,
    East,
    South,
    West,
}

impl Heading {
    /// Lowercase canonical name used in wire/preview keys and assertions.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::North => "north",
            Self::East => "east",
            Self::South => "south",
            Self::West => "west",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RoundaboutSize {
    Compact2x2,
    Standard3x3,
}

impl RoundaboutSize {
    pub(crate) fn stable_id_key(self) -> &'static str {
        match self {
            Self::Compact2x2 => "compact2x2",
            Self::Standard3x3 => "standard3x3",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PortDirection {
    TwoWay,
    Inbound,
    Outbound,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadPort {
    pub id: String,
    pub point: Point,
    pub edge: Heading,
    /// One-way direction of the external neighbor at capture time. `None` for
    /// template slots and ports that have not been validated against an
    /// external tile; consumers fall back to geometry-based acceptance.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub direction: Option<PortDirection>,
}

/// Who waits at a junction (CAELUM-73).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum JunctionControl {
    /// Nobody: only streets meet, or it is a bend.
    None,
    /// Every lane that is not an avenue.
    GiveWay,
    /// Every lane.
    Lights,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RoadStructure {
    AutomaticJunction {
        id: String,
        footprint: Vec<Point>,
        ports: Vec<RoadPort>,
        /// Worked out from the roads that meet after every road change and
        /// again on load, like [`Tile::avenue_side`]; never set by hand.
        control: JunctionControl,
        /// The ports where vehicles come in and wait, for the renderers.
        /// Worked out together with `control`.
        #[serde(rename = "waitingPortIds")]
        waiting_port_ids: Vec<String>,
    },
    Roundabout {
        id: String,
        origin: Point,
        size: RoundaboutSize,
        footprint: Vec<Point>,
        ports: Vec<RoadPort>,
    },
}

impl RoadStructure {
    pub fn id(&self) -> &str {
        match self {
            Self::AutomaticJunction { id, .. } | Self::Roundabout { id, .. } => id,
        }
    }

    pub fn footprint(&self) -> &[Point] {
        match self {
            Self::AutomaticJunction { footprint, .. } | Self::Roundabout { footprint, .. } => {
                footprint
            }
        }
    }

    pub fn ports(&self) -> &[RoadPort] {
        match self {
            Self::AutomaticJunction { ports, .. } | Self::Roundabout { ports, .. } => ports,
        }
    }

    pub fn is_automatic_junction(&self) -> bool {
        matches!(self, Self::AutomaticJunction { .. })
    }

    pub fn port_keys(&self) -> Vec<(Point, Heading)> {
        let mut keys: Vec<_> = self
            .ports()
            .iter()
            .map(|port| (port.point, port.edge))
            .collect();
        keys.sort();
        keys
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameMap {
    pub width: u8,
    pub height: u8,
    pub driving_side: DrivingSide,
    pub tiles: Vec<Tile>,
    pub road_structures: Vec<RoadStructure>,
}

impl GameMap {
    fn tile_index(&self, point: Point) -> Option<usize> {
        if point.x < 0
            || point.x >= i32::from(self.width)
            || point.y < 0
            || point.y >= i32::from(self.height)
        {
            return None;
        }
        Some(point.y as usize * usize::from(self.width) + point.x as usize)
    }

    pub fn is_water(&self, point: Point) -> bool {
        self.tile(point).is_some_and(|tile| tile.kind == "water")
    }

    pub fn tile(&self, point: Point) -> Option<&Tile> {
        let index = self.tile_index(point)?;
        if let Some(tile) = self.tiles.get(index) {
            if tile.x == point.x && tile.y == point.y {
                return Some(tile);
            }
        }
        self.tiles
            .iter()
            .find(|tile| tile.x == point.x && tile.y == point.y)
    }

    pub fn tile_mut(&mut self, point: Point) -> Option<&mut Tile> {
        let index = self.tile_index(point)?;
        let indexed_matches = self
            .tiles
            .get(index)
            .is_some_and(|tile| tile.x == point.x && tile.y == point.y);
        if indexed_matches {
            self.tiles.get_mut(index)
        } else {
            self.tiles
                .iter_mut()
                .find(|tile| tile.x == point.x && tile.y == point.y)
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tile {
    pub id: String,
    pub x: i32,
    pub y: i32,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub area: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub has_track: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub one_way: Option<Heading>,
    #[serde(default)]
    pub road_connections: Vec<Heading>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub road_structure_id: Option<String>,
    /// Which side this tile's other half of the avenue is on (CAELUM-72 D1).
    /// Worked out from the lanes after every road change and again on load;
    /// never set by hand. `None` means the tile is not an avenue. A stored
    /// value that is itself a valid heading but wrong for the lanes is
    /// replaced on load; malformed values use serde's ordinary validation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avenue_side: Option<Heading>,
    /// The player paid for bus lanes here (CAELUM-75). Set and cleared by
    /// avenue strokes, and dropped where the tile stops being an avenue. An
    /// avenue's end piece keeps it, so that a longer avenue has its lanes there
    /// too; [`Tile::has_bus_lane`] says whether there is one now.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub bus_lane: bool,
}

impl Tile {
    /// Whether the outer lane is for buses. An avenue's two-way end pieces have
    /// no bus lane.
    pub fn has_bus_lane(&self) -> bool {
        self.bus_lane && self.one_way.is_some()
    }
}

/// Track may cross an ordinary unowned road tile, but never a tile owned by a
/// road structure (junction or roundabout): structure footprints are
/// exclusive, so `has_track` plus an owner is an illegal coexistence.
pub(crate) fn track_conflicts_with_structure(tile: &Tile) -> bool {
    tile.has_track && tile.road_structure_id.is_some()
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacedBuilding {
    pub id: String,
    #[serde(rename = "type")]
    pub building_type: String,
    pub origin: Point,
    pub rotation: u16,
    pub occupied_tiles: Vec<Point>,
    pub placed_at: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transit_node_id: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl From<(i32, i32)> for Point {
    fn from(value: (i32, i32)) -> Self {
        Self {
            x: value.0,
            y: value.1,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TripPosition {
    pub x: f64,
    pub y: f64,
}

impl From<(i32, i32)> for TripPosition {
    fn from(value: (i32, i32)) -> Self {
        Self {
            x: f64::from(value.0),
            y: f64::from(value.1),
        }
    }
}

impl From<Point> for TripPosition {
    fn from(value: Point) -> Self {
        Self {
            x: f64::from(value.x),
            y: f64::from(value.y),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MovementKind {
    Straight,
    RightTurn,
    LeftTurn,
    UTurn,
    RoundaboutEntry,
    RoundaboutCirculation,
    RoundaboutExit,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PathGeometry {
    Line {
        from: TripPosition,
        to: TripPosition,
    },
    QuadraticBezier {
        from: TripPosition,
        control: TripPosition,
        to: TripPosition,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadPathStep {
    pub position: Point,
    pub entering_heading: Heading,
    pub leaving_heading: Heading,
    pub movement: MovementKind,
    pub geometry: PathGeometry,
    /// Time on empty roads, `junction_wait` included.
    pub travel_seconds: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub junction_wait: Option<JunctionWait>,
}

/// The part of a junction crossing that is waiting (CAELUM-73).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JunctionWait {
    /// The wait while `lanes` have room. It grows with the fullest of them.
    pub millis: u32,
    /// The last tile before the junction of each lane the vehicle waits for.
    pub lanes: Vec<Point>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackPathStep {
    pub position: Point,
    pub heading: Heading,
    pub geometry: PathGeometry,
    pub travel_seconds: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TransitPath {
    Road {
        steps: Vec<RoadPathStep>,
        total_travel_seconds: f64,
    },
    Track {
        steps: Vec<TrackPathStep>,
        total_travel_seconds: f64,
    },
}

pub enum TransitPathStepRef<'a> {
    Road(&'a RoadPathStep),
    Track(&'a TrackPathStep),
}

impl TransitPathStepRef<'_> {
    pub fn travel_seconds(&self) -> f64 {
        match self {
            Self::Road(step) => step.travel_seconds,
            Self::Track(step) => step.travel_seconds,
        }
    }

    pub fn accepts_heading(&self, heading: Heading) -> bool {
        match self {
            Self::Road(step) => step.entering_heading == heading || step.leaving_heading == heading,
            Self::Track(step) => step.heading == heading,
        }
    }
}

impl TransitPath {
    /// Whether both paths take the same way. How long it takes may differ: a
    /// road change elsewhere can change a speed or a wait at a junction.
    pub(crate) fn takes_same_way(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Road { steps, .. }, Self::Road { steps: others, .. }) => {
                let way = |step: &RoadPathStep| RoadPathStep {
                    travel_seconds: 0.0,
                    junction_wait: None,
                    ..step.clone()
                };
                steps.iter().map(way).eq(others.iter().map(way))
            }
            _ => self == other,
        }
    }

    pub fn total_travel_seconds(&self) -> f64 {
        match self {
            Self::Road {
                total_travel_seconds,
                ..
            }
            | Self::Track {
                total_travel_seconds,
                ..
            } => *total_travel_seconds,
        }
    }

    pub fn step_count(&self) -> usize {
        match self {
            Self::Road { steps, .. } => steps.len(),
            Self::Track { steps, .. } => steps.len(),
        }
    }

    pub fn step(&self, index: usize) -> Option<TransitPathStepRef<'_>> {
        match self {
            Self::Road { steps, .. } => steps.get(index).map(TransitPathStepRef::Road),
            Self::Track { steps, .. } => steps.get(index).map(TransitPathStepRef::Track),
        }
    }

    pub fn step_refs(&self) -> Vec<TransitPathStepRef<'_>> {
        (0..self.step_count())
            .filter_map(|index| self.step(index))
            .collect()
    }

    pub fn road_steps(&self) -> &[RoadPathStep] {
        match self {
            Self::Road { steps, .. } => steps,
            Self::Track { .. } => &[],
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteLegPath {
    pub from_waypoint_id: String,
    pub to_waypoint_id: String,
    pub direction: ServiceDirection,
    pub kind: RouteLegKind,
    pub status: RouteLegStatus,
    pub current_path: Option<TransitPath>,
    pub last_valid_path: Option<TransitPath>,
    pub estimated_seconds: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_reason: Option<LegFailureReason>,
}

impl RouteLegPath {
    pub fn key(&self) -> (&str, &str, ServiceDirection, RouteLegKind) {
        (
            &self.from_waypoint_id,
            &self.to_waypoint_id,
            self.direction,
            self.kind,
        )
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitNetwork {
    pub stops: Vec<Stop>,
    pub stations: Vec<Station>,
    pub routes: Vec<Route>,
    pub metro_lines: Vec<MetroLine>,
    pub vehicles: Vec<Vehicle>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stop {
    pub id: String,
    pub kind: BusStopKind,
    #[serde(default)]
    pub status: TransitNodeStatus,
    pub position: Point,
    pub platforms: Vec<Platform>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub road_access: Option<StopRoadAccess>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StopRoadAccess {
    pub road_point: Point,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_heading: Option<Heading>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Station {
    pub id: String,
    #[serde(default)]
    pub status: TransitNodeStatus,
    pub position: Point,
    pub platforms: Vec<Platform>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Platform {
    pub id: String,
    pub label: String,
    pub capacity: u16,
    pub route_ids: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceMetrics {
    pub round_trip_seconds: f64,
    pub assigned_fleet: usize,
    pub required_fleet: Option<usize>,
    pub estimated_deployment_cost: Option<i32>,
    pub daily_operating_cost: i32,
    pub estimated_daily_operating_cost: Option<i32>,
    pub next_vehicle_cost: Option<i32>,
    pub nominal_headway_seconds: Option<f64>,
    /// Half the line's interval — the wait riders count for this line, the
    /// same number the trip planner scores with. `None` without vehicles:
    /// there is no interval to wait for.
    pub rider_wait_seconds: Option<f64>,
    pub waiting_at_risk_count: usize,
    pub longest_wait_seconds: Option<f64>,
    pub can_retire_vehicle: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Route {
    pub id: String,
    pub name: String,
    pub color: String,
    pub stop_ids: Vec<String>,
    pub vehicle_ids: Vec<String>,
    pub active: bool,
    #[serde(default)]
    pub pattern: ServicePattern,
    #[serde(default)]
    pub revision: u32,
    #[serde(default)]
    pub legs: Vec<RouteLegPath>,
    #[serde(default)]
    pub path_broken: bool,
    /// Persisted headway authority. Required-nullable on the wire: the key
    /// must be present (no serde default), `null` while unset.
    #[serde(deserialize_with = "deserialize_required_option")]
    pub target_headway_seconds: Option<u32>,
    /// Runtime-derived, non-authoritative service output. Serialize-only:
    /// serde never deserializes it (incoming JSON cannot become authority)
    /// and omits it while `None`.
    #[serde(skip_deserializing, default, skip_serializing_if = "Option::is_none")]
    pub service_metrics: Option<ServiceMetrics>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetroLine {
    pub id: String,
    pub name: String,
    pub color: String,
    pub station_ids: Vec<String>,
    pub vehicle_ids: Vec<String>,
    pub active: bool,
    #[serde(default)]
    pub pattern: ServicePattern,
    #[serde(default)]
    pub revision: u32,
    #[serde(default)]
    pub legs: Vec<RouteLegPath>,
    #[serde(default)]
    pub path_broken: bool,
    /// Persisted headway authority. Required-nullable on the wire: the key
    /// must be present (no serde default), `null` while unset.
    #[serde(deserialize_with = "deserialize_required_option")]
    pub target_headway_seconds: Option<u32>,
    /// Runtime-derived, non-authoritative service output. Serialize-only:
    /// serde never deserializes it (incoming JSON cannot become authority)
    /// and omits it while `None`.
    #[serde(skip_deserializing, default, skip_serializing_if = "Option::is_none")]
    pub service_metrics: Option<ServiceMetrics>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Vehicle {
    pub id: String,
    pub mode: TransitMode,
    pub line_id: String,
    pub capacity: u16,
    pub passenger_ids: Vec<String>,
    pub itinerary_index: usize,
    pub path_step_index: usize,
    pub step_progress: f64,
    /// How long the vehicle has stood at its current leg's first stop. Zero on
    /// every new leg and wherever an edit or repair puts the vehicle back at
    /// the start of a leg; always within the leg's own stand (zero on a turn
    /// leg), and exactly the full stand once the vehicle has moved off — a
    /// vehicle whose stand is complete has already taken its riders. A bus
    /// stands 2 s and a train 3 s; boarding happens when the stand ends.
    pub stood_seconds: f64,
    pub parked_position: Option<TripPosition>,
}

/// One durable citizen: identity, anchors, routine, and the authoritative next
/// scheduled activity. `next_activity` is `None` exactly while an active
/// (non-terminal) trip owns the citizen; the persistence boundary rejects the
/// impossible combinations (see `persistence::validate_sims`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sim {
    pub id: String,
    pub home: Point,
    pub position: Point,
    pub routine: CitizenRoutine,
    #[serde(deserialize_with = "deserialize_required_option")]
    pub next_activity: Option<ScheduledActivity>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveTrip {
    pub id: String,
    pub sim_id: String,
    pub purpose: TripPurpose,
    pub origin: Point,
    pub destination: Point,
    pub position: TripPosition,
    pub status: TripStatus,
    pub deadline: f64,
    pub route_plan: Option<RoutePlan>,
    pub current_leg_index: usize,
    pub patience_remaining: f64,
    /// Wait accumulated on the current transit leg's waiting stint. Reset to
    /// zero whenever `current_leg_index` advances, so a rider who waited on a
    /// previous line does not carry that wait into the current line's route
    /// health. Distinct from the trip-wide `patience_remaining` budget, which
    /// drives abandonment and is never reset on transfer.
    pub current_leg_wait_seconds: f64,
    /// Durable fact that the rider actually boarded a transit vehicle during
    /// this trip. Preserved when a line edit clears and replans the route so
    /// a trip that used transit still counts as a transit trip at arrival.
    pub used_transit: bool,
    pub private_car_trip: Option<PrivateCarTrip>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivateCarTrip {
    pub path: TransitPath,
    pub arrival_time: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutePlan {
    pub legs: Vec<RouteLeg>,
    pub estimated_seconds: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteLeg {
    pub mode: TransitMode,
    pub from: Point,
    pub to: Point,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_id: Option<String>,
    #[serde(deserialize_with = "deserialize_required_option")]
    pub service_direction: Option<ServiceDirection>,
    #[serde(deserialize_with = "deserialize_required_option")]
    pub board_itinerary_index: Option<usize>,
    #[serde(deserialize_with = "deserialize_required_option")]
    pub alight_itinerary_index: Option<usize>,
}

fn deserialize_required_option<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub late_trips: u32,
    pub completed_trips: u32,
    pub unserved_trips: u32,
    pub total_wait_seconds: f64,
    pub waiting_trip_count: u32,
    pub average_wait_seconds: f64,
}
