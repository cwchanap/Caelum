import { test } from "@playwright/test";
import {
  expectRoadJoinPixels,
  expectTrackContinuousWhileRepairHeld,
  hideWebGpu,
} from "./roadJoins";

// The WebGPU and Canvas2D hosts consume the same projected road silhouette.
// One shared pixel oracle runs on both real startup paths at the default
// ordinary (fit) zoom and asserts the actual renderer kind.
test("road joins and closed caps render continuously on WebGPU", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await expectRoadJoinPixels(page, "webgpu");
});

test("road joins and closed caps render continuously on Canvas2D", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await hideWebGpu(page);
  await expectRoadJoinPixels(page, "canvas2d");
});

test("held repair preview keeps the crossing track rail continuous on WebGPU", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await expectTrackContinuousWhileRepairHeld(page, "webgpu");
});

test("held repair preview keeps the crossing track rail continuous on Canvas2D", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await hideWebGpu(page);
  await expectTrackContinuousWhileRepairHeld(page, "canvas2d");
});
