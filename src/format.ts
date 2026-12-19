/** Shared formatting helpers used by runtime selectors and HUD panels. */

import type { TransitMode } from "./domain/types";

/** Clock constants mirroring `crates/caelum-core/src/clock.rs`: a game day
 *  lasts 1,200 simulation seconds and reads as 1,440 clock minutes. Rust is
 *  authoritative — a clock-rate change there must fail the real-WASM drift
 *  assertion in tests/runtime/wasmBackend.test.ts. */
export const GAME_DAY_SECONDS = 1_200;
export const MINUTES_PER_DAY = 1_440;

/** Convert a duration in simulation seconds to whole game-clock minutes,
 *  rounding once to the nearest minute. No simulation-speed factor: callers
 *  pass already-scaled engine durations. */
export function simSecondsToClockMinutes(seconds: number): number {
  return Math.round((seconds * MINUTES_PER_DAY) / GAME_DAY_SECONDS);
}

/** Format a duration in simulation seconds on the game clock — "45 min",
 *  "1 h 12 min", "2 h", "0 min" — or an em dash when there is no current
 *  wait. Hours keep counting past midnight. Shared by the Lines cards, the
 *  route-editor target/fleet summary, Inspect platform waits, and the
 *  topbar/Data average-wait readout so no panel can contradict the clock. */
export function formatClockDuration(seconds: number | null): string {
  if (seconds === null) return "—";
  const clockMinutes = simSecondsToClockMinutes(seconds);
  const hours = Math.floor(clockMinutes / 60);
  const minutes = clockMinutes % 60;
  if (hours === 0) return `${minutes} min`;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

/** Pad an integer to a fixed-width 2-digit string (e.g. 1 -> "01"). */
export function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

/** Mode- and count-aware fleet noun — "train"/"trains" for metro,
 *  "bus"/"buses" for every other mode. Shared by the Lines fleet stepper,
 *  the route editor's after-save fleet, and the selectors' shortfall view
 *  so the wording cannot drift between panels. */
export function fleetNoun(
  mode: TransitMode,
  count: number,
): "train" | "trains" | "bus" | "buses" {
  if (mode === "metro") return count === 1 ? "train" : "trains";
  return count === 1 ? "bus" : "buses";
}
