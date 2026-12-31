mod entities;
mod error;
mod map;
mod trips;

pub use error::SnapshotLoadError;
pub(crate) use error::{
    AssignmentError, ChapterError, DerivedStateError, EntityError, EntityKind, EntityRef, MapSize,
    ModeError, NumericError, OwnershipError, PersistenceError, PersistenceResult,
    RoadStructureError, SnapshotField, TileError,
};

use crate::model::{GameSnapshot, SnapshotSchemaProbe, SNAPSHOT_SCHEMA_VERSION};
use crate::road_topology::RoadTopology;
use serde::de::IntoDeserializer;
use serde::Deserialize;

/// Shared finite-and-non-negative validation for `f64` snapshot fields.
/// `entity` is `None` for shell/rules fields and `Some(_)` for
/// entity-scoped fields.
pub(super) fn finite_non_negative(
    entity: Option<EntityRef>,
    field: SnapshotField,
    value: f64,
) -> PersistenceResult<()> {
    if !value.is_finite() {
        return Err(PersistenceError::InvalidNumericValue {
            entity,
            field,
            reason: NumericError::NotFinite,
        });
    }
    if value < 0.0 {
        return Err(PersistenceError::InvalidNumericValue {
            entity,
            field,
            reason: NumericError::Negative,
        });
    }
    Ok(())
}

fn validate_and_compile(mut snapshot: GameSnapshot) -> PersistenceResult<PreparedSnapshot> {
    if snapshot.schema_version != SNAPSHOT_SCHEMA_VERSION {
        return Err(PersistenceError::UnsupportedSchema {
            expected: SNAPSHOT_SCHEMA_VERSION,
            actual: snapshot.schema_version,
        });
    }
    map::normalize_shell(&mut snapshot);
    let topology = map::validate_shell_rules_map_and_compile(&mut snapshot)?;
    // Validate only the references and ownership that normalization traverses.
    // The complete entity/trip checks run again below, after derived fields have
    // been rebuilt, so stale serialized caches do not decide loadability.
    entities::validate_entities_for_normalization(&snapshot, &topology)?;
    normalize_derived_fields(&mut snapshot, &topology);
    let indexes = entities::validate_entities(&snapshot, &topology)?;
    trips::validate_trips(&snapshot, &indexes)?;
    Ok(PreparedSnapshot {
        snapshot,
        road_topology: topology,
    })
}

pub(crate) struct PreparedSnapshot {
    pub(crate) snapshot: GameSnapshot,
    pub(crate) road_topology: RoadTopology,
}

pub(crate) fn prepare_snapshot(snapshot: GameSnapshot) -> PersistenceResult<PreparedSnapshot> {
    validate_and_compile(snapshot)
}

pub(crate) fn normalize_snapshot_for_save(snapshot: &mut GameSnapshot, topology: &RoadTopology) {
    map::normalize_shell(snapshot);
    // Engine maps are shape-valid by construction, so the derived-side pass
    // stays linear; it re-asserts the field the same way load does.
    map::refresh_derived_map_fields(snapshot);
    normalize_derived_fields(snapshot, topology);
}

/// Rebuild the derived fields that both the save and load/compile paths share,
/// in one fixed order (trips before entities) so a save→load round trip is
/// deterministic regardless of which path produced the snapshot.
fn normalize_derived_fields(snapshot: &mut GameSnapshot, topology: &RoadTopology) {
    trips::normalize_direct_fields(snapshot);
    entities::normalize_direct_fields(snapshot, topology);
}

/// Check a probed schema version against the current
/// [`SNAPSHOT_SCHEMA_VERSION`]. Returns `Ok(())` when it matches, or
/// [`SnapshotLoadError::UnsupportedSchema`] with `actual` set to the probed
/// version (or `0` when the probe could not read one). This is the single
/// source of truth for the version-comparison step shared by the WASM and
/// Tauri host bridges; each host performs its own backend-specific probe
/// deserialization and then delegates the comparison here.
pub fn check_schema_version(actual: u16) -> Result<(), SnapshotLoadError> {
    if actual != SNAPSHOT_SCHEMA_VERSION {
        return Err(SnapshotLoadError::UnsupportedSchema {
            expected: SNAPSHOT_SCHEMA_VERSION,
            actual,
        });
    }
    Ok(())
}

/// Probe `schemaVersion` from a JSON value via [`SnapshotSchemaProbe`] and
/// check it with [`check_schema_version`]. If the probe cannot deserialize
/// (missing `schemaVersion`, wrong type, or truly malformed payload), `actual`
/// is `0` and the snapshot is rejected as unsupported. Hosts that use
/// `serde_json` (Tauri, core tests) call this directly; the WASM host probes
/// via `serde_wasm_bindgen` and calls [`check_schema_version`] with the
/// resulting version.
pub fn check_snapshot_schema(value: &serde_json::Value) -> Result<(), SnapshotLoadError> {
    let actual = SnapshotSchemaProbe::deserialize(value.into_deserializer())
        .map(|probe| probe.schema_version)
        .unwrap_or(0);
    check_schema_version(actual)
}

#[cfg(test)]
mod tests {
    use super::{
        validate_and_compile, AssignmentError, EntityKind, EntityRef, NumericError,
        PersistenceError, SnapshotField, TileError,
    };
    use crate::engine::GameEngine;
    use crate::model::{
        CitizenRoutine, Point, RouteLeg, RoutePlan, ScheduledActivity, ScheduledActivityKind, Sim,
        TransitMode, TripStatus,
    };

    fn paused_snapshot() -> crate::model::GameSnapshot {
        let mut snapshot = GameEngine::new().snapshot();
        snapshot.paused = true;
        snapshot
    }

    fn worker_routine(workplace: Option<Point>) -> CitizenRoutine {
        CitizenRoutine::Worker {
            shift_template: "standard".to_string(),
            workplace,
        }
    }

    fn scheduled(due_time: f64) -> Option<ScheduledActivity> {
        Some(ScheduledActivity {
            kind: ScheduledActivityKind::DailyRoutine,
            due_time,
        })
    }

    fn idle_sim(id: &str, next_activity: Option<ScheduledActivity>) -> Sim {
        Sim {
            id: id.to_string(),
            home: Point { x: 2, y: 3 },
            position: Point { x: 2, y: 3 },
            routine: worker_routine(None),
            next_activity,
        }
    }

    fn walking_trip(sim_id: &str) -> crate::model::ActiveTrip {
        crate::model::ActiveTrip {
            used_transit: false,
            id: "trip-day-0-trip-001".to_string(),
            sim_id: sim_id.to_string(),
            purpose: crate::model::TripPurpose::CommuteOutbound,
            origin: Point { x: 2, y: 3 },
            destination: Point { x: 8, y: 3 },
            position: crate::model::TripPosition { x: 4.0, y: 3.0 },
            status: TripStatus::Walking,
            deadline: 900.0,
            route_plan: Some(RoutePlan {
                legs: vec![RouteLeg {
                    mode: TransitMode::Walk,
                    from: Point { x: 2, y: 3 },
                    to: Point { x: 8, y: 3 },
                    line_id: None,
                    service_direction: None,
                    board_itinerary_index: None,
                    alight_itinerary_index: None,
                }],
                estimated_seconds: 120.0,
            }),
            current_leg_index: 0,
            patience_remaining: 240.0,
            current_leg_wait_seconds: 0.0,
            private_car_trip: None,
        }
    }

    fn sim_entity(id: &str) -> EntityRef {
        EntityRef {
            kind: EntityKind::Sim,
            id: id.to_string(),
        }
    }

    #[test]
    fn non_canonical_shift_template_is_rejected() {
        let mut snapshot = paused_snapshot();
        snapshot.sims = vec![idle_sim("sim-001", scheduled(350.0))];
        snapshot.sims[0].routine = CitizenRoutine::Worker {
            shift_template: "swing".to_string(),
            workplace: None,
        };

        assert_eq!(
            validate_and_compile(snapshot).err(),
            Some(PersistenceError::InvalidAssignment {
                entity: sim_entity("sim-001"),
                reason: AssignmentError::NonCanonicalShiftTemplate,
            })
        );
    }

    #[test]
    fn travelling_sim_with_a_next_activity_is_rejected() {
        let mut snapshot = paused_snapshot();
        snapshot.sims = vec![idle_sim("sim-001", scheduled(350.0))];
        snapshot.active_trips = vec![walking_trip("sim-001")];

        match validate_and_compile(snapshot) {
            Err(PersistenceError::InvalidAssignment { entity, reason }) => {
                assert_eq!(entity, sim_entity("sim-001"));
                assert_eq!(reason, AssignmentError::ScheduledWhileTraveling);
            }
            Err(error) => panic!("unexpected rejection: {error:?}"),
            Ok(_) => panic!("travelling sim with a schedule should be rejected"),
        }
    }

    #[test]
    fn idle_sim_without_a_next_activity_is_rejected() {
        let mut snapshot = paused_snapshot();
        snapshot.sims = vec![idle_sim("sim-001", None)];

        match validate_and_compile(snapshot) {
            Err(PersistenceError::InvalidAssignment { entity, reason }) => {
                assert_eq!(entity, sim_entity("sim-001"));
                assert_eq!(reason, AssignmentError::MissingNextActivity);
            }
            Err(error) => panic!("unexpected rejection: {error:?}"),
            Ok(_) => panic!("idle sim without a schedule should be rejected"),
        }
    }

    #[test]
    fn nonfinite_next_activity_due_time_is_rejected() {
        let mut snapshot = paused_snapshot();
        snapshot.sims = vec![idle_sim("sim-001", scheduled(f64::NAN))];

        assert_eq!(
            validate_and_compile(snapshot).err(),
            Some(PersistenceError::InvalidNumericValue {
                entity: Some(sim_entity("sim-001")),
                field: SnapshotField::SimNextActivityDueTime,
                reason: NumericError::NotFinite,
            })
        );
    }

    #[test]
    fn travelling_sim_without_a_next_activity_and_idle_with_one_both_load() {
        let mut travelling = paused_snapshot();
        travelling.sims = vec![idle_sim("sim-001", None)];
        travelling.active_trips = vec![walking_trip("sim-001")];
        assert!(validate_and_compile(travelling).is_ok());

        let mut idle = paused_snapshot();
        idle.sims = vec![idle_sim("sim-001", scheduled(350.0))];
        assert!(validate_and_compile(idle).is_ok());
    }

    #[test]
    fn nonfinite_time_is_rejected_without_copying_it_into_context() {
        let mut snapshot = paused_snapshot();
        snapshot.time = f64::NAN;
        match validate_and_compile(snapshot) {
            Err(error) => assert_eq!(
                error,
                PersistenceError::InvalidNumericValue {
                    entity: None,
                    field: SnapshotField::Time,
                    reason: NumericError::NotFinite,
                }
            ),
            Ok(_) => panic!("nonfinite time should be rejected"),
        }
    }

    #[test]
    fn row_major_tile_drift_has_a_deterministic_first_error() {
        let mut snapshot = paused_snapshot();
        snapshot.map.tiles[0].x = 1;
        match validate_and_compile(snapshot) {
            Err(error) => assert_eq!(
                error,
                PersistenceError::InvalidTile {
                    tile_id: "tile-0-0".to_string(),
                    reason: TileError::WrongRowMajorCoordinate {
                        expected: Point { x: 0, y: 0 },
                        actual: Point { x: 1, y: 0 },
                    },
                }
            ),
            Ok(_) => panic!("row-major tile drift should be rejected"),
        }
    }

    #[test]
    fn hostile_tile_coordinates_reject_with_a_typed_tile_error() {
        // Duplicate and extreme coordinates must be rejected by map-shape
        // validation before the derived `avenue_side` pass runs: that pass
        // would otherwise pay the linear `GameMap::tile` fallback per lookup
        // on a malformed grid.
        let mut snapshot = paused_snapshot();
        for (index, tile) in snapshot.map.tiles.iter_mut().enumerate() {
            if index % 2 == 0 {
                tile.x = 0;
                tile.y = 0;
            } else if index % 7 == 0 {
                tile.x = i32::MAX;
                tile.y = i32::MIN;
            }
        }
        match validate_and_compile(snapshot) {
            Err(PersistenceError::InvalidTile { reason, .. }) => assert!(matches!(
                reason,
                TileError::WrongRowMajorCoordinate { .. } | TileError::CountMismatch { .. }
            )),
            Err(error) => panic!("unexpected rejection: {error:?}"),
            Ok(_) => panic!("hostile coordinates should be rejected"),
        }
    }
}
