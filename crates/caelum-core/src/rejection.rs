use serde::{Deserialize, Serialize};

use crate::model::{GameSnapshot, Point};
use crate::roundabouts::is_roundabout_owned;
use crate::transit_nodes::is_present_node;

pub type GameplayResult<T> = Result<T, GameplayRejection>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RejectionCode {
    InsufficientBudget,
    InvalidHeadway,
    HeadwayNotSet,
    FleetAlreadyAssigned,
    InvalidSpeed,
    BlockedTile,
    OutOfBounds,
    RoadRequired,
    NoRoadAccess,
    StopMustBeBesideRoad,
    TrackRequired,
    StationNeedsEmptyLand,
    InvalidRoadStroke,
    InvalidTrackStroke,
    OneWayParallelTooClose,
    RoadDirectionNeedsStraightRoad,
    NodeAlreadyExists,
    AmbiguousTransitNode,
    MissingRouteNode,
    IncompatibleRouteNode,
    TooFewRouteNodes,
    DuplicateRouteNodes,
    DisconnectedLeg,
    RouteChangedWhileEditing,
    RouteRevisionExhausted,
    RouteNotFound,
    InactiveRoute,
    VehiclesOccupied,
    StructureNotFound,
    InvalidPlatform,
    InvalidBuildingPlacement,
    BuildingRequiresMatchingZone,
    BlockedFootprint,
    UnsafeRoundaboutPortMapping,
    NothingToUndo,
    UndoExpired,
    UndoConflict,
    NoRoomToNarrow,
}

/// What blocks a build, when the cause has a name of its own. A closed set;
/// a refusal without one is a plain "blocked".
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlockedTileReason {
    BusStop,
    Building,
    Roundabout,
    /// A road that does not match the one being drawn.
    DifferentRoad,
    Water,
    /// A present metro station blocks removing the track beneath it. Only
    /// `remove_track` sets this, never `occupant()`.
    Station,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RejectionContext {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub structure_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_waypoint_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_waypoint_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub point: Option<Point>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub footprint: Vec<Point>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_revision: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_revision: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub required_budget: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub available_budget: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub building_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub required_area: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub found_area: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub affected_route_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked_reason: Option<BlockedTileReason>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameplayRejection {
    pub code: RejectionCode,
    pub context: RejectionContext,
}

impl GameplayRejection {
    pub fn new(code: RejectionCode) -> Self {
        Self {
            code,
            context: RejectionContext::default(),
        }
    }

    pub fn at(code: RejectionCode, point: Point) -> Self {
        Self {
            code,
            context: RejectionContext {
                point: Some(point),
                ..RejectionContext::default()
            },
        }
    }

    /// A road stroke refused because of the road or roundabout at `point`.
    pub(crate) fn blocked_by(reason: BlockedTileReason, point: Point) -> Self {
        let mut rejection = Self::at(RejectionCode::BlockedTile, point);
        rejection.context.blocked_reason = Some(reason);
        rejection
    }

    /// Names what blocked a refused build, in one place for every build tool.
    /// A road stroke refused by road contact comes in through `blocked_by`,
    /// already naming a roundabout or a road that does not match; it keeps
    /// that cause and skips the water rule, because it was refused at a road
    /// tile. For the rest, water anywhere under the build wins, then the
    /// first tile with a cause.
    pub(crate) fn naming_cause(mut self, state: &GameSnapshot) -> Self {
        let blocked = matches!(
            self.code,
            RejectionCode::BlockedTile
                | RejectionCode::BlockedFootprint
                | RejectionCode::InvalidRoadStroke
                | RejectionCode::InvalidTrackStroke
        );
        // On water, "build a road here first" would be advice nobody can follow.
        let needs_other_ground = matches!(
            self.code,
            RejectionCode::RoadRequired | RejectionCode::TrackRequired
        );
        if self.context.blocked_reason.is_some() || !(blocked || needs_other_ground) {
            return self;
        }
        let mut refused_at = self.context.point.iter().chain(&self.context.footprint);
        self.context.blocked_reason = if refused_at.clone().any(|point| state.map.is_water(*point))
        {
            Some(BlockedTileReason::Water)
        } else if blocked {
            refused_at.find_map(|point| occupant(state, *point))
        } else {
            None
        };
        self
    }

    /// The tile a stroke that built nothing is refused at: the first one money
    /// stopped, else the first blocked one, else where it began.
    pub(crate) fn empty_stroke(
        code: RejectionCode,
        points: &[Point],
        blocked: &[Point],
        unaffordable: &[Point],
    ) -> Self {
        let point = unaffordable.first().or(blocked.first());
        Self::at(code, *point.unwrap_or(&points[0]))
    }

    pub fn budget(required: i32, available: i32) -> Self {
        Self {
            code: RejectionCode::InsufficientBudget,
            context: RejectionContext {
                required_budget: Some(required),
                available_budget: Some(available),
                ..RejectionContext::default()
            },
        }
    }

    pub fn route_revision_exhausted(route_id: &str, actual_revision: u32) -> Self {
        Self {
            code: RejectionCode::RouteRevisionExhausted,
            context: RejectionContext {
                route_id: Some(route_id.to_string()),
                actual_revision: Some(actual_revision),
                ..RejectionContext::default()
            },
        }
    }
}

/// What stands on a tile, when it has a name of its own. A bus terminal is a
/// stop on every tile it covers, although its stop is stored at only one.
fn occupant(state: &GameSnapshot, point: Point) -> Option<BlockedTileReason> {
    let building = state
        .buildings
        .iter()
        .find(|building| building.occupied_tiles.contains(&point));
    let anchor = building.map_or(point, |building| building.origin);
    let stop = state
        .transit
        .stops
        .iter()
        .any(|stop| is_present_node(stop.status) && stop.position == anchor);
    if stop {
        Some(BlockedTileReason::BusStop)
    } else if building.is_some() {
        Some(BlockedTileReason::Building)
    } else if is_roundabout_owned(&state.map, point) {
        Some(BlockedTileReason::Roundabout)
    } else {
        None
    }
}
