use serde::{Deserialize, Serialize};

use crate::model::{GameMap, Point};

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

/// Why a tile blocks a build, when the cause is known (CAELUM-72 D3).
/// Closed set: CAELUM-62 adds its own values later.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlockedTileReason {
    BusStop,
    Water,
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

    /// Names water as the cause when a build was refused at a water tile. One
    /// rule for every build tool: the placement checks refuse water like any
    /// other tile that is not land.
    pub(crate) fn naming_water(mut self, map: &GameMap) -> Self {
        let refused_for_its_tiles = matches!(
            self.code,
            RejectionCode::BlockedTile
                | RejectionCode::BlockedFootprint
                | RejectionCode::InvalidRoadStroke
                | RejectionCode::InvalidTrackStroke
                | RejectionCode::RoadRequired
                | RejectionCode::TrackRequired
        );
        let mut refused_at = self.context.point.iter().chain(&self.context.footprint);
        if refused_for_its_tiles && refused_at.any(|point| map.is_water(*point)) {
            self.context.blocked_reason = Some(BlockedTileReason::Water);
        }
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
