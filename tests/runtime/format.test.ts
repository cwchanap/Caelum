import { describe, expect, it } from "vitest";
import {
  formatClockDuration,
  pad2,
  simSecondsToClockMinutes,
} from "../../src/format";

describe("format.pad2", () => {
  it("left-pads single digits to two digits", () => {
    expect(pad2(0)).toBe("00");
    expect(pad2(1)).toBe("01");
    expect(pad2(9)).toBe("09");
  });

  it("does not pad multi-digit values", () => {
    expect(pad2(10)).toBe("10");
    expect(pad2(99)).toBe("99");
  });

  it("passes through values wider than two digits unchanged", () => {
    expect(pad2(100)).toBe("100");
  });
});

describe("format.simSecondsToClockMinutes", () => {
  it("converts simulation seconds to game-clock minutes with one rounding step", () => {
    expect(simSecondsToClockMinutes(0)).toBe(0);
    expect(simSecondsToClockMinutes(50)).toBe(60);
    expect(simSecondsToClockMinutes(37.5)).toBe(45);
    expect(simSecondsToClockMinutes(600)).toBe(720);
  });
});

describe("format.formatClockDuration", () => {
  it("renders game-clock durations without a speed factor", () => {
    expect(formatClockDuration(0)).toBe("0 min");
    expect(formatClockDuration(37.5)).toBe("45 min");
    expect(formatClockDuration(50)).toBe("1 h");
    expect(formatClockDuration(60)).toBe("1 h 12 min");
    expect(formatClockDuration(100)).toBe("2 h");
    expect(formatClockDuration(600)).toBe("12 h");
  });

  it("rounds fractional simulation seconds once to the nearest clock minute", () => {
    expect(formatClockDuration(3)).toBe("4 min");
    expect(formatClockDuration(19.2)).toBe("23 min");
  });

  it("keeps counting hours past one game day instead of wrapping", () => {
    expect(formatClockDuration(1_250)).toBe("25 h");
    expect(formatClockDuration(1_255)).toBe("25 h 6 min");
  });

  it("renders an em dash when there is no current wait", () => {
    expect(formatClockDuration(null)).toBe("—");
  });
});
