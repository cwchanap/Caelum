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
    chapter: null,
  },
  busy: false,
  dirty: false,
  playerDirty: false,
  save: "idle",
  error: null,
};
const start = Date.parse("2026-01-01T00:00:00.000Z");

describe("saveStatus", () => {
  it("shows Saving… above dirty, busy, and failure", () => {
    expect(saveStatus({ ...view, save: "saving" }, start, false)).toEqual({
      state: "saving",
      label: "Saving…",
      canRetry: false,
    });
    expect(
      saveStatus(
        { ...view, save: "saving", busy: true, dirty: true, playerDirty: true },
        start,
        false,
      ),
    ).toEqual({ state: "saving", label: "Saving…", canRetry: false });
  });
  it("shows the retryable failed state above dirty, below the no-active fallback", () => {
    expect(
      saveStatus(
        { ...view, save: "failed", dirty: true, playerDirty: true },
        start,
        false,
      ),
    ).toEqual({
      state: "failed",
      label: "Couldn't save",
      canRetry: true,
    });
    // The no-active fallback outranks a stale failure: saving > no city >
    // failed, and busy keeps the fallback's Working… label.
    expect(
      saveStatus({ ...view, activeCity: null, save: "failed" }, start, false),
    ).toEqual({ state: "none", label: "Not saved", canRetry: false });
    expect(
      saveStatus(
        { ...view, activeCity: null, save: "failed", busy: true },
        start,
        false,
      ),
    ).toEqual({ state: "none", label: "Working…", canRetry: false });
  });
  it("reports Unsaved changes for a player-dirty city even while unrelated work is busy", () => {
    expect(
      saveStatus({ ...view, dirty: true, playerDirty: true }, start, false),
    ).toEqual({
      state: "dirty",
      label: "Unsaved changes",
      canRetry: false,
    });
    expect(
      saveStatus(
        { ...view, dirty: true, playerDirty: true, busy: true },
        start,
        false,
      ),
    ).toEqual({
      state: "dirty",
      label: "Unsaved changes",
      canRetry: false,
    });
  });
  it("keeps the calm saved state for simulation-only dirty progress", () => {
    // Ticks and pause/speed set `dirty` for autosave but never `playerDirty`:
    // the chip stays green whether the clock runs or the game is paused.
    const ticking = { ...view, dirty: true, playerDirty: false };
    expect(saveStatus(ticking, start + 12_000, true)).toEqual({
      state: "saved",
      label: "Autosaved 12 s ago",
      canRetry: false,
    });
    expect(saveStatus(ticking, start + 12_000, false)).toEqual({
      state: "saved",
      label: "Saved 12 s ago",
      canRetry: false,
    });
  });
  it("formats seconds, minutes, hours, and days since the last save", () => {
    expect(saveStatus(view, start + 12_000, false)).toEqual({
      state: "saved",
      label: "Saved 12 s ago",
      canRetry: false,
    });
    expect(saveStatus(view, start + 120_000, true)).toEqual({
      state: "saved",
      label: "Autosaved 2 min ago",
      canRetry: false,
    });
    expect(saveStatus(view, start + 3 * 3_600_000, true)).toEqual({
      state: "saved",
      label: "Autosaved 3 h ago",
      canRetry: false,
    });
    expect(saveStatus(view, start + 2 * 86_400_000, false)).toEqual({
      state: "saved",
      label: "Saved 2 d ago",
      canRetry: false,
    });
    // Busy work never relabels a clean active city.
    expect(saveStatus({ ...view, busy: true }, start + 5_000, true)).toEqual({
      state: "saved",
      label: "Autosaved 5 s ago",
      canRetry: false,
    });
  });
  it("keeps the no-active fallback: Working… while busy, Not saved otherwise", () => {
    expect(saveStatus({ ...view, activeCity: null }, start, false)).toEqual({
      state: "none",
      label: "Not saved",
      canRetry: false,
    });
    expect(
      saveStatus({ ...view, activeCity: null, busy: true }, start, true),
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
        false,
      ),
    ).toEqual({ state: "none", label: "Not saved", canRetry: false });
  });
});
