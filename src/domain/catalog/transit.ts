import type { Stop } from "../types";

export const METRO_STATION_COVERAGE_RADIUS = 4;

/** Display-only mirrors of Rust `transit.rs::METRO_COST` and
 *  `operating_cost.rs::METRO_DAILY_OPERATING_COST`; Rust stays
 *  authoritative on every charge. */
export const METRO_TRAIN_COST = 50_000;
export const METRO_TRAIN_DAILY_COST = 2_500;

export function stopCoverageRadius(stop: Pick<Stop, "kind">): number {
  return stop.kind === "busTerminal" ? 4 : 2;
}
