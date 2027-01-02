use serde::{Deserialize, Serialize};

use crate::model::{Point, RoundaboutSize, ServicePattern, TransitMode};
use crate::presentation::PresentationUpdate;
use crate::rejection::GameplayRejection;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RoadPreset {
    TwoWay,
    OneWay,
    DualBidirectional,
    /// An avenue whose outer lanes are for buses (CAELUM-75).
    DualBus,
}

impl RoadPreset {
    /// Whether a stroke lays both halves of an avenue.
    pub(crate) fn is_avenue(self) -> bool {
        matches!(self, Self::DualBidirectional | Self::DualBus)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum GameIntent {
    SetPaused {
        paused: bool,
    },
    SetSpeed {
        speed: u8,
    },
    AssignVehicle {
        mode: String,
        line_id: String,
    },
    SetServiceTargetHeadway {
        line_id: String,
        target_headway_seconds: u32,
    },
    DeployInitialFleet {
        line_id: String,
    },
    AddServiceVehicle {
        line_id: String,
    },
    RetireServiceVehicle {
        line_id: String,
    },
    LayRoad {
        point: Point,
    },
    LayRoadLine {
        points: Vec<Point>,
        preset: RoadPreset,
    },
    CycleRoadDirection {
        point: Point,
    },
    PlaceRoundabout {
        origin: Point,
        size: RoundaboutSize,
    },
    LayTrackLine {
        points: Vec<Point>,
    },
    RemoveTrack {
        points: Vec<Point>,
    },
    RemoveAtTile {
        point: Point,
    },
    RemoveAtTiles {
        points: Vec<Point>,
    },
    AddBusStop {
        point: Point,
    },
    AddMetroStation {
        point: Point,
    },
    CreateRoute {
        mode: TransitMode,
        pattern: ServicePattern,
        waypoint_ids: Vec<String>,
    },
    UpdateRoute {
        route_id: String,
        expected_revision: u32,
        pattern: ServicePattern,
        waypoint_ids: Vec<String>,
    },
    SetRouteActive {
        route_id: String,
        active: bool,
    },
    RenameRoute {
        route_id: String,
        name: String,
    },
    RecolorRoute {
        route_id: String,
        color: String,
    },
    DeleteRoute {
        route_id: String,
    },
    AssignRouteToPlatform {
        node_id: String,
        route_id: String,
        platform_id: String,
    },
    PaintAreaRectangle {
        area: String,
        start: Point,
        end: Point,
    },
    PlaceBuilding {
        building_type: String,
        origin: Point,
        rotation: u16,
    },
    UndoLastBuild,
    /// Debug/e2e helper to set the budget directly. Deserialized on the wire
    /// for dev WASM/e2e, but `GameEngine::dispatch` only applies it under
    /// `debug_assertions` — release builds leave the snapshot unchanged.
    /// Prefer `GameEngine::set_budget_for_test` in unit tests.
    SetBudget {
        budget: i32,
    },
}

/// Public engine-facade result: presentation only. Applied dispatches include
/// the full scene; tick results and rejected/no-op dispatches are frame-only.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameplayUpdateResult {
    pub update: PresentationUpdate,
    pub applied: bool,
    pub rejection: Option<GameplayRejection>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct DispatchContext {
    pub(crate) changed_tiles: Vec<Point>,
    pub(crate) skipped_tiles: Vec<Point>,
    pub(crate) cost: i32,
}

impl GameplayUpdateResult {
    /// Result of an applied dispatch: full presentation with scene.
    pub fn present(update: PresentationUpdate) -> Self {
        Self {
            update,
            applied: true,
            rejection: None,
        }
    }

    /// Frame-only result (ticks, rejected/no-op dispatches).
    pub fn frame_only(update: PresentationUpdate, applied: bool) -> Self {
        Self {
            update,
            applied,
            rejection: None,
        }
    }

    pub fn rejected(update: PresentationUpdate, rejection: GameplayRejection) -> Self {
        Self {
            update,
            applied: false,
            rejection: Some(rejection),
        }
    }
}
