//! Campaign chapters: their data, goal checks, and the growth hint (CAELUM-66).
//!
//! A chapter is data (map, money, economy and goals). Progress in the snapshot
//! stores only which goals have been met; live values, targets and the hint are
//! worked out again from the chapter data and the city.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::growth;
use crate::heading::offset;
use crate::model::{
    ChapterId, ChapterProgress, DrivingSide, EconomyPreset, GameSnapshot, Point, SandboxMapSize,
    SandboxTemplateId, TransitMode,
};
use crate::router;
use crate::sandbox::map_names;
use crate::stop_access;
use crate::west_end::MapNameKind;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChapterGoalKind {
    Streets,
    Residents,
    TransitShare,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChapterGoal {
    /// One active bus line serves every named street.
    BusLineServesStreets(&'static [&'static str]),
    Residents {
        target: u32,
    },
    TransitShare {
        target_percent: u32,
    },
}

impl ChapterGoal {
    pub fn kind(&self) -> ChapterGoalKind {
        match self {
            Self::BusLineServesStreets(_) => ChapterGoalKind::Streets,
            Self::Residents { .. } => ChapterGoalKind::Residents,
            Self::TransitShare { .. } => ChapterGoalKind::TransitShare,
        }
    }

    pub fn target(&self) -> u32 {
        match self {
            Self::BusLineServesStreets(streets) => streets.len() as u32,
            Self::Residents { target } => *target,
            Self::TransitShare { target_percent } => *target_percent,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Chapter {
    pub id: ChapterId,
    pub template_id: SandboxTemplateId,
    pub map_size: SandboxMapSize,
    pub driving_side: DrivingSide,
    pub economy_preset: EconomyPreset,
    pub starting_capital: i32,
    pub goals: &'static [ChapterGoal],
}

const WEST_END_GOALS: &[ChapterGoal] = &[
    ChapterGoal::BusLineServesStreets(&["Denman Street", "Davie Street", "Robson Street"]),
    ChapterGoal::Residents { target: 80 },
    ChapterGoal::TransitShare { target_percent: 50 },
];

static WEST_END: Chapter = Chapter {
    id: ChapterId::WestEnd,
    template_id: SandboxTemplateId::WestEnd,
    map_size: SandboxMapSize::Medium,
    driving_side: DrivingSide::Right,
    economy_preset: EconomyPreset::Standard,
    starting_capital: 90_000,
    goals: WEST_END_GOALS,
};

pub fn chapter(id: ChapterId) -> &'static Chapter {
    match id {
        ChapterId::WestEnd => &WEST_END,
    }
}

/// A fresh progress record with every goal open.
pub(crate) fn new_progress(id: ChapterId) -> ChapterProgress {
    ChapterProgress {
        id,
        met_goals: vec![false; chapter(id).goals.len()],
    }
}

pub(crate) struct ChapterGoalRow {
    pub kind: ChapterGoalKind,
    pub met: bool,
    pub value: u32,
    pub target: u32,
}

pub(crate) struct ChapterStatus {
    pub id: ChapterId,
    pub goals: Vec<ChapterGoalRow>,
    pub finished: bool,
    pub growth_waiting_for_jobs: bool,
}

struct GoalReading {
    kind: ChapterGoalKind,
    value: u32,
    target: u32,
    met: bool,
}

struct StreetIndex {
    owner_by_tile: HashMap<Point, String>,
}

impl StreetIndex {
    fn from_snapshot(snapshot: &GameSnapshot) -> Self {
        let mut owner_by_tile = HashMap::new();
        for name in map_names(snapshot.rules.sandbox.template_id) {
            if name.kind != MapNameKind::Street {
                continue;
            }
            for point in line_points(name.from, name.to) {
                owner_by_tile
                    .entry(point)
                    .or_insert_with(|| name.name.clone());
            }
        }
        Self { owner_by_tile }
    }

    fn street_at<'a>(&'a self, snapshot: &GameSnapshot, point: Point) -> Option<&'a str> {
        if let Some(name) = self.owner_by_tile.get(&point) {
            return Some(name.as_str());
        }
        let side = snapshot.map.tile(point)?.avenue_side?;
        let other_half = offset(point, side);
        self.owner_by_tile.get(&other_half).map(String::as_str)
    }
}

fn line_points(from: Point, to: Point) -> Vec<Point> {
    if from.y == to.y {
        let (start, end) = if from.x <= to.x {
            (from.x, to.x)
        } else {
            (to.x, from.x)
        };
        (start..=end).map(|x| Point { x, y: from.y }).collect()
    } else if from.x == to.x {
        let (start, end) = if from.y <= to.y {
            (from.y, to.y)
        } else {
            (to.y, from.y)
        };
        (start..=end).map(|y| Point { x: from.x, y }).collect()
    } else {
        Vec::new()
    }
}

fn stop_street_name<'a>(
    snapshot: &GameSnapshot,
    streets: &'a StreetIndex,
    stop_id: &str,
) -> Option<&'a str> {
    let access = stop_access::resolve_stop_access(snapshot, stop_id)?;
    streets.street_at(snapshot, access.road_point)
}

/// How many of `required` streets one active bus line serves. A stop serves
/// the street of the road tile riders board from (including an avenue's other
/// half); a tile where two streets meet belongs only to the first listed.
fn served_streets_by_best_bus_line(
    snapshot: &GameSnapshot,
    streets: &StreetIndex,
    required: &[&str],
) -> usize {
    router::active_services(snapshot)
        .iter()
        .filter(|service| service.mode() == TransitMode::Bus)
        .map(|service| {
            let mut served = HashSet::new();
            for stop_id in service.node_ids() {
                let Some(name) = stop_street_name(snapshot, streets, stop_id) else {
                    continue;
                };
                if required.contains(&name) {
                    served.insert(name);
                }
            }
            served.len()
        })
        .max()
        .unwrap_or(0)
}

fn closed_day_counts(snapshot: &GameSnapshot) -> (u32, u32) {
    snapshot
        .last_closed_day
        .as_ref()
        .map_or((0, 0), |day| (day.trips, day.transit_trips))
}

fn read_goal(
    snapshot: &GameSnapshot,
    streets: &StreetIndex,
    goal: &ChapterGoal,
    population_count: u32,
) -> GoalReading {
    let kind = goal.kind();
    let target = goal.target();
    let (value, met) = match goal {
        ChapterGoal::BusLineServesStreets(required) => {
            let served = served_streets_by_best_bus_line(snapshot, streets, required);
            (served as u32, served == required.len())
        }
        ChapterGoal::Residents { target } => (population_count, population_count >= *target),
        ChapterGoal::TransitShare { target_percent } => {
            let (trips, transit_trips) = closed_day_counts(snapshot);
            let percent = if trips == 0 {
                0
            } else {
                ((u64::from(transit_trips) * 100) / u64::from(trips)) as u32
            };
            let met = trips > 0
                && u64::from(transit_trips) * 100 >= u64::from(*target_percent) * u64::from(trips);
            (percent, met)
        }
    };
    GoalReading {
        kind,
        value,
        target,
        met,
    }
}

fn readings(
    snapshot: &GameSnapshot,
    chapter: &'static Chapter,
    population_count: u32,
) -> Vec<GoalReading> {
    let streets = StreetIndex::from_snapshot(snapshot);
    chapter
        .goals
        .iter()
        .map(|goal| read_goal(snapshot, &streets, goal, population_count))
        .collect()
}

/// The chapter check at a six-hour growth time. Stores newly met goals, and
/// when the last goal becomes met pauses the game and returns `true`.
pub(crate) fn check_chapter_progress(snapshot: &mut GameSnapshot, population_count: u32) -> bool {
    let Some(progress) = snapshot.chapter.clone() else {
        return false;
    };
    let chapter = chapter(progress.id);
    if progress.met_goals.len() != chapter.goals.len() || progress.met_goals.iter().all(|met| *met)
    {
        return false;
    }
    let live = readings(snapshot, chapter, population_count);
    let mut met_goals = progress.met_goals;
    for (index, reading) in live.iter().enumerate() {
        if reading.met {
            met_goals[index] = true;
        }
    }
    let finished = met_goals.iter().all(|met| *met);
    if let Some(progress) = snapshot.chapter.as_mut() {
        progress.met_goals = met_goals;
    }
    if finished {
        snapshot.paused = true;
    }
    finished
}

/// Presentation data for the running chapter, if the city has one.
pub(crate) fn chapter_status(
    snapshot: &GameSnapshot,
    population_count: u32,
) -> Option<ChapterStatus> {
    let progress = snapshot.chapter.as_ref()?;
    let chapter = chapter(progress.id);
    let live = readings(snapshot, chapter, population_count);
    let goals = chapter
        .goals
        .iter()
        .zip(live)
        .enumerate()
        .map(|(index, (_, reading))| ChapterGoalRow {
            kind: reading.kind,
            met: progress.met_goals.get(index).copied().unwrap_or(false),
            value: reading.value,
            target: reading.target,
        })
        .collect();
    let finished = progress.met_goals.len() == chapter.goals.len()
        && progress.met_goals.iter().all(|met| *met);
    let residents_open = chapter.goals.iter().enumerate().any(|(index, goal)| {
        goal.kind() == ChapterGoalKind::Residents
            && !progress.met_goals.get(index).copied().unwrap_or(false)
    });
    Some(ChapterStatus {
        id: progress.id,
        goals,
        finished,
        growth_waiting_for_jobs: residents_open && growth::waiting_for_jobs(snapshot),
    })
}
