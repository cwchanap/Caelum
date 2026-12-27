//! The West End of Vancouver (CAELUM-65): an authored Medium map read from
//! `west_end_map.txt`, which is the source of truth for its streets, zones,
//! water, starting buildings and names.

use serde::{Deserialize, Serialize};

use crate::intent::RoadPreset;
use crate::model::{GameMap, Point};
use crate::road::author_scenario_road_line;

const MAP_TEXT: &str = include_str!("west_end_map.txt");

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MapNameKind {
    Street,
    Park,
    Water,
}

/// A name that belongs to the map itself, never to a save. A street covers
/// the straight run of tiles from `from` to `to`; a park or water covers the
/// rectangle between them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapName {
    pub name: String,
    pub kind: MapNameKind,
    pub from: Point,
    pub to: Point,
}

/// `keyword value value …` lines with that keyword, split into their values.
fn entries(keyword: &'static str) -> impl Iterator<Item = Vec<&'static str>> {
    MAP_TEXT.lines().filter_map(move |line| {
        let mut words = line.split_whitespace();
        (words.next() == Some(keyword)).then(|| words.collect())
    })
}

fn point(x: &str, y: &str) -> Option<Point> {
    Some(Point {
        x: x.parse().ok()?,
        y: y.parse().ok()?,
    })
}

pub(crate) fn map_names() -> Vec<MapName> {
    [
        ("street", MapNameKind::Street),
        ("park", MapNameKind::Park),
        ("water", MapNameKind::Water),
    ]
    .into_iter()
    .flat_map(|(keyword, kind)| {
        entries(keyword).filter_map(move |words| {
            let [from_x, from_y, to_x, to_y, name @ ..] = words.as_slice() else {
                return None;
            };
            Some(MapName {
                name: name.join(" "),
                kind,
                from: point(from_x, from_y)?,
                to: point(to_x, to_y)?,
            })
        })
    })
    .collect()
}

/// Starting buildings as `(building type, origin)`, all at rotation 0.
pub(crate) fn starting_buildings() -> Vec<(&'static str, Point)> {
    entries("building")
        .filter_map(|words| match words.as_slice() {
            [x, y, building_type] => Some((*building_type, point(x, y)?)),
            _ => None,
        })
        .collect()
}

/// Paints zones and water onto a blank Medium map and lays its streets. The
/// caller still runs the shared road finish step, as for every template.
pub(crate) fn author_map(map: &mut GameMap) {
    let rows: Vec<&[u8]> = entries("row")
        .filter_map(|words| words.get(1).map(|tiles| tiles.as_bytes()))
        .collect();
    let symbol = |point: Point| -> Option<u8> {
        let row = rows.get(usize::try_from(point.y).ok()?)?;
        row.get(usize::try_from(point.x).ok()?).copied()
    };

    for tile in &mut map.tiles {
        let area = match symbol(Point {
            x: tile.x,
            y: tile.y,
        }) {
            Some(b'r') => "residential",
            Some(b'c') => "commercial",
            Some(b'o') => "office",
            Some(b'v') => "civic",
            Some(b'p') => "park",
            Some(b'~') => {
                tile.kind = "water".to_string();
                continue;
            }
            _ => continue,
        };
        tile.area = Some(area.to_string());
    }

    let (width, height) = (i32::from(map.width), i32::from(map.height));
    let across = (0..height).map(|y| (0..width).map(|x| Point { x, y }).collect::<Vec<_>>());
    let down = (0..width).map(|x| (0..height).map(|y| Point { x, y }).collect::<Vec<_>>());
    for line in across.chain(down) {
        // A lone street tile in this direction belongs to a street that runs
        // the other way.
        for run in line
            .split(|point| symbol(*point) != Some(b'#'))
            .filter(|run| run.len() > 1)
        {
            author_scenario_road_line(map, run, RoadPreset::TwoWay);
        }
    }
}
