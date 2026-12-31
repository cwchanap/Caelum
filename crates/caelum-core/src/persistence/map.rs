use std::collections::{BTreeMap, BTreeSet};

use crate::clock::{self, GAME_DAY_SECONDS};
use crate::heading::{heading_rank, offset, opposite};
use crate::model::{track_conflicts_with_structure, GameSnapshot, Heading, Point, RoadStructure};
use crate::road_topology::RoadTopology;

use super::{
    ChapterError, MapSize, ModeError, NumericError, PersistenceError, PersistenceResult,
    RoadStructureError, SnapshotField, TileError,
};

pub(super) fn validate_shell_rules_map_and_compile(
    snapshot: &mut GameSnapshot,
) -> PersistenceResult<RoadTopology> {
    if snapshot.schema_version != crate::model::SNAPSHOT_SCHEMA_VERSION {
        return Err(PersistenceError::UnsupportedSchema {
            expected: crate::model::SNAPSHOT_SCHEMA_VERSION,
            actual: snapshot.schema_version,
        });
    }
    validate_scalar_state(snapshot)?;
    validate_rules(snapshot)?;
    validate_map(snapshot)?;
    refresh_derived_map_fields(snapshot);
    RoadTopology::compile(&snapshot.map).map_err(PersistenceError::from)
}

/// Normalize direct scalar and ordering derivations before any validator reads
/// them. Callers may pass unchecked `time` values, including invalid ones that
/// `validate_scalar_state` rejects immediately after this returns; this only
/// rewrites `paused`, the clock derivations, and connection ordering.
pub(super) fn normalize_shell(snapshot: &mut GameSnapshot) {
    snapshot.paused = true;
    snapshot.day = clock::day_index(snapshot.time);
    snapshot.clock_minutes = clock::clock_minutes(snapshot.time);
    for tile in &mut snapshot.map.tiles {
        tile.road_connections
            .sort_by_key(|heading| heading_rank(*heading));
    }
}

/// Re-derive the map fields computed from the finished lanes (CAELUM-72 D1:
/// `avenue_side`, and each junction's `control` from it; a wrong, missing, or invalid value in a file is replaced
/// by the one the lanes give, so it needs no validation error). Runs only
/// after `validate_map` has proven row-major in-bounds coordinates — the
/// pair walk would otherwise pay the linear `GameMap::tile` fallback on
/// every lookup of a malformed grid — and before topology compilation,
/// which reads the field for driving time.
pub(super) fn refresh_derived_map_fields(snapshot: &mut GameSnapshot) {
    crate::avenues::refresh_avenue_sides(&mut snapshot.map);
    crate::junctions::refresh_junction_controls(&mut snapshot.map);
}

fn validate_scalar_state(snapshot: &GameSnapshot) -> PersistenceResult<()> {
    super::finite_non_negative(None, SnapshotField::Time, snapshot.time)?;
    let maximum_time = (f64::from(u32::MAX) + 1.0) * GAME_DAY_SECONDS;
    if snapshot.time >= maximum_time {
        return Err(PersistenceError::InvalidNumericValue {
            entity: None,
            field: SnapshotField::Time,
            reason: NumericError::OutOfRange {
                minimum: 0.0,
                maximum: maximum_time,
                actual: snapshot.time,
            },
        });
    }
    if !matches!(snapshot.speed, 0 | 1 | 2 | 4) {
        return Err(PersistenceError::InvalidModeSettings {
            field: SnapshotField::Speed,
            reason: ModeError::UnsupportedSpeed,
        });
    }
    // `normalize_shell` already derived the authoritative day from time, so a
    // present summary must close a strictly earlier day (day zero has none).
    if let Some(closed) = &snapshot.last_closed_day {
        if closed.day >= snapshot.day {
            return Err(PersistenceError::InvalidNumericValue {
                entity: None,
                field: SnapshotField::LastClosedDay,
                reason: NumericError::OutOfRange {
                    minimum: 0.0,
                    maximum: f64::from(snapshot.day) - 1.0,
                    actual: f64::from(closed.day),
                },
            });
        }
    }
    Ok(())
}

fn validate_rules(snapshot: &GameSnapshot) -> PersistenceResult<()> {
    let demand = snapshot.rules.sandbox.demand_multiplier.value();
    if !demand.is_finite() {
        return Err(PersistenceError::InvalidNumericValue {
            entity: None,
            field: SnapshotField::DemandMultiplier,
            reason: NumericError::NotFinite,
        });
    }
    if demand <= 0.0 {
        return Err(PersistenceError::InvalidNumericValue {
            entity: None,
            field: SnapshotField::DemandMultiplier,
            reason: NumericError::OutOfRange {
                minimum: f64::MIN_POSITIVE,
                maximum: f64::MAX,
                actual: demand,
            },
        });
    }
    validate_trip_counts(snapshot)?;
    validate_chapter(snapshot)?;

    Ok(())
}

fn validate_trip_counts(snapshot: &GameSnapshot) -> PersistenceResult<()> {
    if snapshot.day_transit_trips > snapshot.day_trips {
        return Err(PersistenceError::InvalidTripCounts {
            field: SnapshotField::DayTrips,
            trips: snapshot.day_trips,
            transit_trips: snapshot.day_transit_trips,
        });
    }
    if let Some(closed) = &snapshot.last_closed_day {
        if closed.transit_trips > closed.trips {
            return Err(PersistenceError::InvalidTripCounts {
                field: SnapshotField::LastClosedDay,
                trips: closed.trips,
                transit_trips: closed.transit_trips,
            });
        }
    }
    Ok(())
}

fn validate_chapter(snapshot: &GameSnapshot) -> PersistenceResult<()> {
    let Some(progress) = &snapshot.chapter else {
        return Ok(());
    };
    let chapter = crate::chapters::chapter(progress.id);
    if snapshot.rules.sandbox.template_id != chapter.template_id {
        return Err(PersistenceError::InvalidChapter {
            reason: ChapterError::TemplateId,
        });
    }
    if snapshot.rules.sandbox.map_size != chapter.map_size {
        return Err(PersistenceError::InvalidChapter {
            reason: ChapterError::MapSize,
        });
    }
    if snapshot.map.driving_side != chapter.driving_side {
        return Err(PersistenceError::InvalidChapter {
            reason: ChapterError::DrivingSide,
        });
    }
    if snapshot.rules.economy_preset != chapter.economy_preset {
        return Err(PersistenceError::InvalidChapter {
            reason: ChapterError::EconomyPreset,
        });
    }
    if progress.met_goals.len() != chapter.goals.len() {
        return Err(PersistenceError::InvalidChapter {
            reason: ChapterError::GoalCount,
        });
    }
    Ok(())
}

fn validate_map(snapshot: &GameSnapshot) -> PersistenceResult<()> {
    let map = &snapshot.map;
    let (expected_width, expected_height) = snapshot.rules.sandbox.map_size.dimensions();
    if map.width != expected_width || map.height != expected_height {
        return Err(PersistenceError::InvalidMapDimensions {
            expected: MapSize {
                width: expected_width,
                height: expected_height,
            },
            actual: MapSize {
                width: map.width,
                height: map.height,
            },
        });
    }
    let expected_count = usize::from(expected_width) * usize::from(expected_height);
    if map.tiles.len() != expected_count {
        return Err(PersistenceError::InvalidTile {
            tile_id: String::new(),
            reason: TileError::CountMismatch {
                expected: expected_count,
                actual: map.tiles.len(),
            },
        });
    }

    for (index, tile) in map.tiles.iter().enumerate() {
        let expected = Point {
            x: i32::try_from(index % usize::from(map.width)).unwrap_or(i32::MAX),
            y: i32::try_from(index / usize::from(map.width)).unwrap_or(i32::MAX),
        };
        let actual = Point {
            x: tile.x,
            y: tile.y,
        };
        if actual != expected {
            return Err(invalid_tile(
                tile,
                TileError::WrongRowMajorCoordinate { expected, actual },
            ));
        }
        if !matches!(tile.kind.as_str(), "empty" | "road" | "water") {
            return Err(invalid_tile(tile, TileError::UnsupportedKind));
        }
        if tile.area.as_deref().is_some_and(|area| {
            !matches!(
                area,
                "residential" | "commercial" | "industrial" | "office" | "civic" | "park"
            )
        }) {
            return Err(invalid_tile(tile, TileError::UnsupportedArea));
        }
        if tile.kind != "road" && (tile.one_way.is_some() || !tile.road_connections.is_empty()) {
            return Err(invalid_tile(tile, TileError::NonRoadHasRoadState));
        }
        if tile.kind == "water" && (tile.area.is_some() || tile.has_track) {
            return Err(invalid_tile(
                tile,
                TileError::InvalidInfrastructureCoexistence,
            ));
        }
        if track_conflicts_with_structure(tile) {
            return Err(invalid_tile(
                tile,
                TileError::InvalidInfrastructureCoexistence,
            ));
        }
        if let Some(one_way) = tile.one_way {
            if tile
                .road_connections
                .iter()
                .any(|heading| *heading != one_way && *heading != opposite(one_way))
            {
                return Err(invalid_tile(tile, TileError::InvalidOneWayAxis));
            }
        }
        let mut seen = BTreeSet::new();
        for heading in &tile.road_connections {
            if !seen.insert(*heading) {
                return Err(invalid_tile(tile, TileError::DuplicateRoadConnection));
            }
            let neighbor_point = offset(actual, *heading);
            let Some(neighbor) = map.tile(neighbor_point) else {
                return Err(invalid_tile(
                    tile,
                    TileError::ConnectionOutOfBounds { heading: *heading },
                ));
            };
            if neighbor.kind != "road" {
                return Err(invalid_tile(
                    tile,
                    TileError::ConnectionToNonRoad {
                        neighbor: neighbor_point,
                    },
                ));
            }
            if !neighbor.road_connections.contains(&opposite(*heading)) {
                return Err(invalid_tile(
                    tile,
                    TileError::NonReciprocalConnection {
                        neighbor: neighbor_point,
                    },
                ));
            }
        }
    }
    validate_structures(snapshot)
}

fn validate_structures(snapshot: &GameSnapshot) -> PersistenceResult<()> {
    let map = &snapshot.map;
    let mut structures = BTreeMap::new();
    let mut owned_points = BTreeSet::new();
    for structure in &map.road_structures {
        let id = structure.id();
        if id.is_empty() || structures.insert(id, structure).is_some() {
            return Err(PersistenceError::InvalidRoadStructure {
                structure_id: id.to_string(),
                reason: RoadStructureError::NonCanonicalId,
            });
        }
        if structure.footprint().is_empty() {
            return Err(PersistenceError::InvalidRoadStructure {
                structure_id: id.to_string(),
                reason: RoadStructureError::EmptyFootprint,
            });
        }
        let mut local = BTreeSet::new();
        for point in structure.footprint() {
            if !local.insert(*point) {
                return Err(PersistenceError::InvalidRoadStructure {
                    structure_id: id.to_string(),
                    reason: RoadStructureError::DuplicateFootprintPoint,
                });
            }
            if !owned_points.insert(*point) {
                return Err(PersistenceError::InvalidRoadStructure {
                    structure_id: id.to_string(),
                    reason: RoadStructureError::OverlappingFootprint,
                });
            }
            let Some(tile) = map.tile(*point) else {
                return Err(PersistenceError::InvalidRoadStructure {
                    structure_id: id.to_string(),
                    reason: RoadStructureError::NonRoadFootprintTile,
                });
            };
            let kind_ok = match structure {
                RoadStructure::Roundabout { .. } => tile.kind == "road" || tile.kind == "empty",
                RoadStructure::AutomaticJunction { .. } => tile.kind == "road",
            };
            if !kind_ok {
                return Err(PersistenceError::InvalidRoadStructure {
                    structure_id: id.to_string(),
                    reason: RoadStructureError::NonRoadFootprintTile,
                });
            }
            if tile.road_structure_id.as_deref() != Some(id) {
                return Err(PersistenceError::InvalidRoadStructure {
                    structure_id: id.to_string(),
                    reason: RoadStructureError::TileOwnerMismatch,
                });
            }
        }
        let mut port_ids = BTreeSet::new();
        let mut port_point_edges: BTreeSet<(Point, Heading)> = BTreeSet::new();
        for port in structure.ports() {
            if !port_ids.insert(port.id.as_str()) {
                return Err(PersistenceError::InvalidRoadStructure {
                    structure_id: id.to_string(),
                    reason: RoadStructureError::DuplicatePortId,
                });
            }
            if !port_point_edges.insert((port.point, port.edge)) {
                return Err(PersistenceError::InvalidRoadStructure {
                    structure_id: id.to_string(),
                    reason: RoadStructureError::DuplicatePortPointEdge,
                });
            }
            if !local.contains(&port.point) {
                return Err(PersistenceError::InvalidRoadStructure {
                    structure_id: id.to_string(),
                    reason: RoadStructureError::InvalidBoundaryPort,
                });
            }
        }
    }
    for tile in &map.tiles {
        if let Some(owner) = &tile.road_structure_id {
            let Some(structure) = structures.get(owner.as_str()) else {
                return Err(PersistenceError::InvalidRoadStructure {
                    structure_id: owner.clone(),
                    reason: RoadStructureError::DanglingTileOwner,
                });
            };
            let tile_point = Point {
                x: tile.x,
                y: tile.y,
            };
            if !structure.footprint().contains(&tile_point) {
                return Err(PersistenceError::InvalidRoadStructure {
                    structure_id: owner.clone(),
                    reason: RoadStructureError::TileOwnerMismatch,
                });
            }
        }
    }
    Ok(())
}

fn invalid_tile(tile: &crate::model::Tile, reason: TileError) -> PersistenceError {
    PersistenceError::InvalidTile {
        tile_id: tile.id.clone(),
        reason,
    }
}
