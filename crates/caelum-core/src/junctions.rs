//! Who waits at an automatic junction (CAELUM-73).
//!
//! The roads that meet decide; the player sets nothing. A side of the junction
//! with an avenue lane is an avenue arm. Avenue arms on both axes mean traffic
//! lights for every lane, avenue arms on one axis mean the other lanes give
//! way, and without an avenue arm nobody waits. A junction with only two sides
//! is a bend: the corner of an avenue is one, because four lanes meet there.
//!
//! The wait is part of the time to cross ([`crate::road_topology`]) and grows
//! with the traffic it waits for ([`crate::traffic`]). It is a time, not a
//! light cycle: vehicles slow down through the junction and never queue.

use std::collections::BTreeSet;

use crate::heading::{offset, opposite};
use crate::model::{
    GameMap, Heading, JunctionControl, JunctionWait, Point, RoadPort, RoadStructure, Tile,
};
use crate::road_topology::{lane_accepts, GIVE_WAY_MILLIS, LIGHTS_MILLIS};

/// Work out who waits at every junction. Reads the stored avenue sides, so it
/// runs after [`crate::avenues::refresh_avenue_sides`].
pub(crate) fn refresh_junction_controls(map: &mut GameMap) {
    let worked_out: Vec<_> = map
        .road_structures
        .iter()
        .map(|structure| {
            let control = junction_control(map, structure);
            let waits = JunctionWaits::with_control(map, structure, control);
            let waiting_port_ids = structure
                .ports()
                .iter()
                .filter(|port| {
                    incoming_lane(map, port).is_some_and(|lane| waits.for_lane(lane).is_some())
                })
                .map(|port| port.id.clone())
                .collect::<Vec<_>>();
            (control, waiting_port_ids)
        })
        .collect();
    for (structure, worked_out) in map.road_structures.iter_mut().zip(worked_out) {
        if let RoadStructure::AutomaticJunction {
            control,
            waiting_port_ids,
            ..
        } = structure
        {
            (*control, *waiting_port_ids) = worked_out;
        }
    }
}

fn junction_control(map: &GameMap, structure: &RoadStructure) -> JunctionControl {
    let sides: BTreeSet<Heading> = structure.ports().iter().map(|port| port.edge).collect();
    if sides.len() < 3 {
        return JunctionControl::None;
    }
    let has_avenue = |horizontal: bool| {
        structure.ports().iter().any(|port| {
            matches!(port.edge, Heading::East | Heading::West) == horizontal
                && map
                    .tile(offset(port.point, port.edge))
                    .is_some_and(is_avenue)
        })
    };
    match (has_avenue(true), has_avenue(false)) {
        (true, true) => JunctionControl::Lights,
        (false, false) => JunctionControl::None,
        _ => JunctionControl::GiveWay,
    }
}

fn is_avenue(tile: &Tile) -> bool {
    tile.avenue_side.is_some()
}

/// Streets give way to every other lane. A lane that comes straight out of a
/// roundabout is no street: it may well be the avenue going on.
fn is_street(tile: &Tile) -> bool {
    !is_avenue(tile) && tile.road_structure_id.is_none()
}

/// The last tile before the junction at `port`, when vehicles come in there.
pub(crate) fn incoming_lane<'a>(map: &'a GameMap, port: &RoadPort) -> Option<&'a Tile> {
    let inside = map.tile(port.point)?;
    let outside = map.tile(offset(port.point, port.edge))?;
    let into_junction = opposite(port.edge);
    let open = inside.kind == "road"
        && inside.road_connections.contains(&port.edge)
        && outside.kind == "road"
        && outside.road_connections.contains(&into_junction)
        && lane_accepts(outside.one_way, into_junction);
    open.then_some(outside)
}

/// The waits of one junction, by the lane a vehicle comes in on.
pub(crate) struct JunctionWaits {
    control: JunctionControl,
    /// The lanes a waiting vehicle waits for.
    lanes: Vec<Point>,
}

impl JunctionWaits {
    pub(crate) fn new(map: &GameMap, structure: &RoadStructure) -> Self {
        let control = match structure {
            RoadStructure::AutomaticJunction { control, .. } => *control,
            RoadStructure::Roundabout { .. } => JunctionControl::None,
        };
        Self::with_control(map, structure, control)
    }

    fn with_control(map: &GameMap, structure: &RoadStructure, control: JunctionControl) -> Self {
        let mut lanes: Vec<_> = structure
            .ports()
            .iter()
            .filter_map(|port| incoming_lane(map, port))
            .filter(|lane| match control {
                JunctionControl::None => false,
                JunctionControl::GiveWay => !is_street(lane),
                JunctionControl::Lights => true,
            })
            .map(|lane| Point {
                x: lane.x,
                y: lane.y,
            })
            .collect();
        // In a fixed order, whatever the order of the ports.
        lanes.sort();
        Self { control, lanes }
    }

    pub(crate) fn for_lane(&self, lane: &Tile) -> Option<JunctionWait> {
        let millis = match self.control {
            JunctionControl::GiveWay if is_street(lane) => GIVE_WAY_MILLIS,
            // Lights stop every side, also vehicles straight out of a roundabout.
            JunctionControl::Lights => LIGHTS_MILLIS,
            _ => return None,
        };
        Some(JunctionWait {
            millis,
            lanes: self.lanes.clone(),
        })
    }
}
