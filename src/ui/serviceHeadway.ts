/** UI planning-target ladder for transit service intervals. One shared
 *  source for the Lines card stepper: eight game-clock minute steps whose
 *  simulation-second conversions are exact integers (1 game min = 5/6 sim
 *  s). Rust floors targets at `MIN_HEADWAY_SECONDS` (25) and authorizes
 *  every set; this ladder only caps what the stepper can request (12 game
 *  hours). Off-ladder persisted or fixture values step to the nearest
 *  strictly lower/higher preset and are never rewritten until a click. */

/** The ladder in simulation seconds: 30/60/90/120/180/240/360/720 game
 *  minutes converted exactly. */
export const HEADWAY_LADDER_SECONDS = [
  25, 50, 75, 100, 150, 200, 300, 600,
] as const;

/** Rust `DEFAULT_TARGET_HEADWAY_SECONDS`: 120 game minutes (2 game hours). */
export const DEFAULT_TARGET_HEADWAY_SECONDS = 100;

/** Next higher ladder target in sim seconds, or null at/above the top
 *  preset. A null current target uses the default as its baseline, so the
 *  first click still steps in the requested direction. */
export function nextHeadwaySeconds(current: number | null): number | null {
  const baseline = current ?? DEFAULT_TARGET_HEADWAY_SECONDS;
  return HEADWAY_LADDER_SECONDS.find((step) => step > baseline) ?? null;
}

/** Previous lower ladder target in sim seconds, or null at/below the floor
 *  preset. A null current target uses the default as its baseline, so the
 *  first click still steps in the requested direction. */
export function previousHeadwaySeconds(current: number | null): number | null {
  const baseline = current ?? DEFAULT_TARGET_HEADWAY_SECONDS;
  return (
    [...HEADWAY_LADDER_SECONDS].reverse().find((step) => step < baseline) ??
    null
  );
}
