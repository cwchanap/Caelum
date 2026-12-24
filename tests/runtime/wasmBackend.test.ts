import { describe, expect, it } from "vitest";

import { simSecondsToClockMinutes } from "../../src/format";
import { createWasmBackend } from "../../src/runtime/backend/wasmBackend";

const request = {
  templateId: "blankGrid",
  mapSize: "small",
  economyPreset: "standard",
  startingCapital: 120_000,
  demandMultiplier: 1,
} as const;

describe("WASM backend", () => {
  it("uses the final contract for pure build, save, and restore", async () => {
    const backend = await createWasmBackend();
    const before = await backend.presentation();
    const built = await backend.buildSandboxSnapshot(request);

    expect(built.ok).toBe(true);
    expect(await backend.presentation()).toEqual(before);

    const saved = await backend.snapshotForSave();
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const restored = await backend.restoreSnapshot(saved.snapshot);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.update.scene).not.toBeNull();
    expect(restored.update.frame.budget).toBe(saved.snapshot.budget);
  });

  it("reports ticks as frame-only updates", async () => {
    const backend = await createWasmBackend();
    await backend.dispatch({ type: "setPaused", paused: false });

    const result = await backend.tick(0.5);

    expect(result.applied).toBe(true);
    expect(result.update.scene).toBeNull();
  });

  it("advances the projected clock by the shared conversion at speed 1", async () => {
    const backend = await createWasmBackend();
    const built = await backend.buildSandboxSnapshot(request);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const restored = await backend.restoreSnapshot(built.snapshot);
    expect(restored.ok).toBe(true);

    // Restores force a paused engine; run at speed 1 from the exact midnight
    // instant so floor rounding cannot hide a rate mismatch.
    await backend.dispatch({ type: "setSpeed", speed: 1 });
    await backend.dispatch({ type: "setPaused", paused: false });
    const before = (await backend.presentation()).frame;
    expect(before.time).toBe(0);

    const result = await backend.tick(50);
    expect(result.applied).toBe(true);
    const after = (await backend.presentation()).frame;

    // Measure the applied delta from PresentationFrame.time, not the
    // requested one.
    const appliedSeconds = after.time - before.time;
    expect(appliedSeconds).toBe(50);
    const projectedClockMinutes =
      (after.day - before.day) * 1440 +
      after.clockMinutes -
      before.clockMinutes;
    // The TS conversion mirrors crates/caelum-core/src/clock.rs, so a Rust
    // clock-rate change fails here.
    expect(projectedClockMinutes).toBe(
      simSecondsToClockMinutes(appliedSeconds),
    );
    expect(projectedClockMinutes).toBe(60);
  });

  it("forwards the fieldless undoLastBuild intent to the engine", async () => {
    const backend = await createWasmBackend();
    const built = await backend.buildSandboxSnapshot(request);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const restored = await backend.restoreSnapshot(built.snapshot);
    expect(restored.ok).toBe(true);

    const laid = await backend.dispatch({
      type: "layRoadLine",
      points: [
        { x: 2, y: 5 },
        { x: 3, y: 5 },
        { x: 4, y: 5 },
      ],
      preset: "twoWay",
    });
    expect(laid.applied).toBe(true);
    expect(laid.update.frame.budget).toBeLessThan(request.startingCapital);

    const undone = await backend.dispatch({ type: "undoLastBuild" });
    expect(undone.applied).toBe(true);
    expect(undone.rejection).toBeNull();
    expect(undone.update.frame.budget).toBe(request.startingCapital);

    const second = await backend.dispatch({ type: "undoLastBuild" });
    expect(second.applied).toBe(false);
    expect(second.rejection?.code).toBe("nothingToUndo");
  });

  it("ignores a deeply nested invalid avenueSide instead of overflowing", async () => {
    const backend = await createWasmBackend();
    const saved = await backend.snapshotForSave();
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    // A 100,000-level nested array in the derived field: it must be consumed
    // without materializing — recursive buffering overflowed the WASM stack
    // and surfaced as a RangeError, not a typed snapshot rejection.
    let nested: unknown = null;
    for (let depth = 0; depth < 100_000; depth += 1) {
      nested = [nested];
    }
    for (const tile of saved.snapshot.map.tiles as unknown as Array<
      Record<string, unknown>
    >) {
      tile.avenueSide = nested;
    }

    const restored = await backend.restoreSnapshot(saved.snapshot);
    expect(restored.ok).toBe(true);

    // The field is derived: a resave carries canonical heading strings (or
    // omits the key), never the stored garbage.
    const resaved = await backend.snapshotForSave();
    expect(resaved.ok).toBe(true);
    if (!resaved.ok) return;
    for (const tile of resaved.snapshot.map.tiles) {
      expect(
        tile.avenueSide === undefined ||
          ["north", "east", "south", "west"].includes(tile.avenueSide),
      ).toBe(true);
    }
  });
});
