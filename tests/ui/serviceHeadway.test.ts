import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_TARGET_HEADWAY_SECONDS,
  HEADWAY_LADDER_SECONDS,
  nextHeadwaySeconds,
  previousHeadwaySeconds,
} from "../../src/ui/serviceHeadway";

function readSource(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

const serviceControlSource = readSource(
  "../../crates/caelum-core/src/service_control.rs",
);

function coreU32Constant(name: string): number {
  const match = serviceControlSource.match(
    new RegExp(`pub const ${name}: u32 = ([\\d_]+);`),
  );
  if (match === null) throw new Error(`missing ${name} in service_control.rs`);
  return Number(match[1].replaceAll("_", ""));
}

describe("serviceHeadway ladder", () => {
  it("converts the eight clock-minute steps to exact sim seconds", () => {
    // 30/60/90/120/180/240/360/720 game minutes at 5/6 sim s per game min.
    expect([...HEADWAY_LADDER_SECONDS]).toEqual([
      25, 50, 75, 100, 150, 200, 300, 600,
    ]);
  });

  it("keeps the TypeScript floor and default in sync with Rust", () => {
    expect(HEADWAY_LADDER_SECONDS[0]).toBe(
      coreU32Constant("MIN_HEADWAY_SECONDS"),
    );
    expect(DEFAULT_TARGET_HEADWAY_SECONDS).toBe(
      coreU32Constant("DEFAULT_TARGET_HEADWAY_SECONDS"),
    );
  });
});

describe("serviceHeadway.nextHeadwaySeconds", () => {
  it("steps to the next strictly higher ladder entry", () => {
    expect(nextHeadwaySeconds(25)).toBe(50);
    expect(nextHeadwaySeconds(100)).toBe(150);
    expect(nextHeadwaySeconds(300)).toBe(600);
  });

  it("snaps off-ladder values to the nearest strictly higher preset", () => {
    expect(nextHeadwaySeconds(40)).toBe(50);
    expect(nextHeadwaySeconds(70)).toBe(75);
    // Above the top preset no higher step exists.
    expect(nextHeadwaySeconds(601)).toBe(null);
  });

  it("is unavailable at the 12-hour top boundary", () => {
    expect(nextHeadwaySeconds(600)).toBe(null);
  });

  it("steps up from the default target when the current target is null", () => {
    expect(nextHeadwaySeconds(null)).toBe(150);
  });
});

describe("serviceHeadway.previousHeadwaySeconds", () => {
  it("steps to the next strictly lower ladder entry", () => {
    expect(previousHeadwaySeconds(50)).toBe(25);
    expect(previousHeadwaySeconds(150)).toBe(100);
    expect(previousHeadwaySeconds(600)).toBe(300);
  });

  it("snaps off-ladder values to the nearest strictly lower preset", () => {
    expect(previousHeadwaySeconds(40)).toBe(25);
    expect(previousHeadwaySeconds(70)).toBe(50);
    expect(previousHeadwaySeconds(650)).toBe(600);
  });

  it("is unavailable at the 30-minute floor boundary", () => {
    expect(previousHeadwaySeconds(25)).toBe(null);
  });

  it("steps down from the default target when the current target is null", () => {
    expect(previousHeadwaySeconds(null)).toBe(75);
  });
});
