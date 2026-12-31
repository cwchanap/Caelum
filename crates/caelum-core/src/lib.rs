// `GameplayResult<T>` is an intentionally unboxed public contract: both hosts
// serialize `GameplayRejection` directly, so boxing it only to reduce the Rust
// enum's stack size would make the authoritative mutation API less direct.
#![allow(clippy::result_large_err)]

//! Authoritative simulation core for Caelum.
//!
//! This crate owns the tick pipeline, transit routing, the trip/commute lifecycle,
//! and metrics. It is independent of Svelte and Tauri and is intended to
//! become the live runtime once the WASM/Tauri adapters wire [`engine::GameEngine`]
//! into the frontend, at which point it also serves as the parity oracle for the
//! legacy TypeScript simulation under `src/simulation/`.
//!
//! The engine runs one tick as a fixed pipeline over an immutable shell
//! [`model::GameSnapshot`] plus the live ECS population world
//! ([`population`]): due scheduler wakes emit trip demands, the demand bridge
//! spawns + advances trips through [`trips`] (tick vehicles), then
//! updates the trip metrics. Terminal trip resolutions feed back into the ECS
//! world; the engine publishes a new snapshot whenever shell or population state
//! changed (see [`engine::GameEngine::tick`]).
//!
//! Determinism is a contract: no RNG, no wall-clock time, a fixed N-E-S-W BFS tiebreak,
//! and stable id/jitter derivation (see [`commute`] and [`ids`]).

pub mod areas;
pub(crate) mod avenues;
pub(crate) mod build_undo;
pub mod building_catalog;
pub mod buildings;
pub(crate) mod bus_lanes;
pub mod chapters;
pub mod clock;
pub mod commute;
pub(crate) mod cost_policy;
pub mod engine;
pub(crate) mod growth;
pub mod heading;
pub mod ids;
pub mod intent;
pub(crate) mod junctions;
pub mod model;
pub mod network;
pub(crate) mod operating_cost;
pub(crate) mod persistence;
pub mod platforms;
pub mod population;
pub mod presentation;
pub mod preview;
pub mod rejection;
pub mod road;
pub mod road_topology;
pub mod roundabouts;
pub(crate) mod route_choice;
pub mod route_editor;
pub mod route_lifecycle;
pub mod router;
pub(crate) mod sandbox;
pub(crate) mod service_control;
pub mod service_itinerary;
pub mod state;
pub(crate) mod stop_access;
pub mod traffic;
pub mod transit;
pub(crate) mod transit_income;
pub mod transit_nodes;
pub mod trips;
pub(crate) mod turnarounds;
pub(crate) mod west_end;

pub use engine::{GameEngine, RoutingContext};
pub use intent::{GameIntent, GameplayUpdateResult, RoadPreset};
pub use model::{
    ChapterId, ChapterProgress, GameSnapshot, LegFailureReason, SandboxMapSize,
    SnapshotSchemaProbe, StartingCapital, StopRoadAccess, SNAPSHOT_SCHEMA_VERSION,
};
pub use persistence::{check_schema_version, check_snapshot_schema, SnapshotLoadError};
pub use presentation::{PresentationFrame, PresentationScene, PresentationUpdate};
pub use preview::{
    AuthoredRoadTilePreview, GameplayWarning, RoadMutationPreviewRequest,
    RoadMutationPreviewResponse, RouteImpact, RouteImpactKind, RoutePreviewRequest,
    RoutePreviewResponse, TurnSummary, WarningCode,
};
pub use rejection::{
    BlockedTileReason, GameplayRejection, GameplayResult, RejectionCode, RejectionContext,
};
/// Hidden evidence type for the release scale-harness seam; not gameplay
/// contract.
#[doc(hidden)]
pub use route_choice::RouteChoiceBatchStats;
pub use route_lifecycle::{project_position_onto_path, PathProjection};
pub use sandbox::{
    canonical_default_request, canonical_default_settings, create_sandbox_snapshot,
    validate_request, SandboxCreationError, SandboxCreationErrorCode, SandboxCreationErrorContext,
    SandboxCreationRequest, SandboxResetError, SandboxResetErrorCode, SandboxResetErrorContext,
    ValidatedSandboxCreationRequest, DEFAULT_STARTING_CAPITAL,
};
pub use service_control::{DEFAULT_TARGET_HEADWAY_SECONDS, MIN_HEADWAY_SECONDS};
pub use west_end::{MapName, MapNameKind};
