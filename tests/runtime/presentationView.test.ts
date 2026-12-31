import { describe, expect, it } from "vitest";
import type { WaitingLocationView } from "../../src/domain/types";
import { applyPresentationUpdate } from "../../src/runtime/presentationView";
import {
  createPresentationUpdate,
  createRustSnapshot,
} from "../fixtures/rustSnapshot";

function location(lineId: string, platformId: string): WaitingLocationView {
  return {
    lineId,
    platformId,
    waitingCount: 3,
    atRiskCount: 1,
    longestWaitSeconds: 90,
  };
}

describe("applyPresentationUpdate", () => {
  it("forwards a closed-day summary and normalizes an omitted one to null", () => {
    const summary = {
      day: 3,
      fares: 800,
      runningCosts: 1_200,
      trips: 40,
      transitTrips: 18,
    };
    const initialUpdate = createPresentationUpdate(createRustSnapshot(), true);

    const withSummary = applyPresentationUpdate(null, {
      ...initialUpdate,
      frame: { ...initialUpdate.frame, lastClosedDay: summary },
    });
    expect(withSummary.lastClosedDay).toEqual(summary);

    const afterRollover = applyPresentationUpdate(withSummary, {
      scene: null,
      frame: {
        ...initialUpdate.frame,
        // serde-wasm-bindgen omits a Rust `None` at runtime.
        lastClosedDay: undefined,
      },
    });
    expect(afterRollover.lastClosedDay).toBeNull();
  });

  it("folds the chapter frame and normalizes an omitted chapter to null", () => {
    const chapter = {
      id: "westEnd" as const,
      goals: [
        { kind: "streets" as const, met: true, value: 3, target: 3 },
        { kind: "residents" as const, met: false, value: 12, target: 80 },
        { kind: "transitShare" as const, met: false, value: 0, target: 50 },
      ],
      finished: false,
      growthWaitingForJobs: true,
    };
    const initialUpdate = createPresentationUpdate(createRustSnapshot(), true);

    const withChapter = applyPresentationUpdate(null, {
      ...initialUpdate,
      frame: { ...initialUpdate.frame, chapter },
    });
    expect(withChapter.chapter).toEqual(chapter);

    const afterLeave = applyPresentationUpdate(withChapter, {
      scene: null,
      frame: {
        ...initialUpdate.frame,
        // serde-wasm-bindgen omits a Rust `None` at runtime.
        chapter: undefined,
      },
    });
    expect(afterLeave.chapter).toBeNull();
  });

  it("replaces waiting locations on frame-only updates instead of accumulating", () => {
    const initialUpdate = createPresentationUpdate(createRustSnapshot(), true);
    const initial = applyPresentationUpdate(null, {
      ...initialUpdate,
      frame: {
        ...initialUpdate.frame,
        waitingLocations: [location("route-001", "stop-001-p0")],
      },
    });
    expect(initial.waitingLocations).toEqual([
      location("route-001", "stop-001-p0"),
    ]);

    const next = applyPresentationUpdate(initial, {
      scene: null,
      frame: {
        ...initialUpdate.frame,
        waitingLocations: [
          location("route-002", "stop-002-p0"),
          location("route-003", "stop-003-p0"),
        ],
      },
    });

    expect(next.waitingLocations).toEqual([
      location("route-002", "stop-002-p0"),
      location("route-003", "stop-003-p0"),
    ]);
  });
});
