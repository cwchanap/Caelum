import { describe, expect, it } from "vitest";
import { saveStatus } from "../../src/runtime/saveStatus";
import type { RuntimePersistenceView } from "../../src/runtime/workingSaveRuntime";

const view: RuntimePersistenceView = {
  activeCity: {
    id: "1",
    name: "City",
    createdAt: "2026-01-01T00:00:00.000Z",
    templateId: "crossroads",
    savedAt: "2026-01-01T00:00:00.000Z",
  },
  busy: false,
  dirty: false,
  save: "idle",
  error: null,
};
const start = Date.parse("2026-01-01T00:00:00.000Z");

describe("saveStatus", () => {
  it("shows Saving… above dirty, busy, and failure", () => {
    expect(saveStatus({ ...view, save: "saving" }, start)).toEqual({
      state: "saving",
      label: "Saving…",
      canRetry: false,
    });
    expect(
      saveStatus({ ...view, save: "saving", busy: true, dirty: true }, start),
    ).toEqual({ state: "saving", label: "Saving…", canRetry: false });
  });
  it("shows the retryable failed state above dirty, below the no-active fallback", () => {
    expect(saveStatus({ ...view, save: "failed", dirty: true }, start)).toEqual(
      {
        state: "failed",
        label: "Couldn't save",
        canRetry: true,
      },
    );
    // The no-active fallback outranks a stale failure: saving > no city >
    // failed, and busy keeps the fallback's Working… label.
    expect(
      saveStatus({ ...view, activeCity: null, save: "failed" }, start),
    ).toEqual({ state: "none", label: "Not saved", canRetry: false });
    expect(
      saveStatus(
        { ...view, activeCity: null, save: "failed", busy: true },
        start,
      ),
    ).toEqual({ state: "none", label: "Working…", canRetry: false });
  });
  it("reports Unsaved changes for a dirty city even while unrelated work is busy", () => {
    expect(saveStatus({ ...view, dirty: true }, start)).toEqual({
      state: "dirty",
      label: "Unsaved changes",
      canRetry: false,
    });
    expect(saveStatus({ ...view, dirty: true, busy: true }, start)).toEqual({
      state: "dirty",
      label: "Unsaved changes",
      canRetry: false,
    });
  });
  it("formats seconds, minutes, hours, and days since the last save", () => {
    expect(saveStatus(view, start + 12_000)).toEqual({
      state: "saved",
      label: "Saved 12 s ago",
      canRetry: false,
    });
    expect(saveStatus(view, start + 120_000)).toEqual({
      state: "saved",
      label: "Saved 2 min ago",
      canRetry: false,
    });
    expect(saveStatus(view, start + 3 * 3_600_000)).toEqual({
      state: "saved",
      label: "Saved 3 h ago",
      canRetry: false,
    });
    expect(saveStatus(view, start + 2 * 86_400_000)).toEqual({
      state: "saved",
      label: "Saved 2 d ago",
      canRetry: false,
    });
    // Busy work never relabels a clean active city.
    expect(saveStatus({ ...view, busy: true }, start + 5_000)).toEqual({
      state: "saved",
      label: "Saved 5 s ago",
      canRetry: false,
    });
  });
  it("keeps the no-active fallback: Working… while busy, Not saved otherwise", () => {
    expect(saveStatus({ ...view, activeCity: null }, start)).toEqual({
      state: "none",
      label: "Not saved",
      canRetry: false,
    });
    expect(
      saveStatus({ ...view, activeCity: null, busy: true }, start),
    ).toEqual({ state: "none", label: "Working…", canRetry: false });
  });
  it("reports Not saved when savedAt cannot be parsed", () => {
    expect(
      saveStatus(
        {
          ...view,
          activeCity: { ...view.activeCity!, savedAt: "not-a-date" },
        },
        start,
      ),
    ).toEqual({ state: "none", label: "Not saved", canRetry: false });
  });
});
