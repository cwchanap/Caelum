import { vi, type Mock } from "vitest";
import type {
  CreateGameHost,
  GameHost,
  GameHostContext,
} from "../../src/runtime/createGameHost";
import { createGameHostWithRenderer } from "../../src/runtime/createGameHost";
import type { GameplayRenderer } from "../../src/render/gameplayRenderer";

/**
 * Async fake host injected through `CreateGameRuntimeOptions.createHost` so
 * Node/jsdom runtime tests never construct WebGPU devices. Each runtime
 * construction records its host; tests reach it via `lastFakeHost()`.
 */
export interface FakeGameHost extends GameHost {
  context: GameHostContext;
  mount: Mock;
  render: Mock;
  start: Mock;
  stop: Mock;
  syncAnimationLoop: Mock;
  isRunning: Mock;
  cameraForAction: Mock;
  adjustCamera: Mock;
  isInspectorAnchorVisible: Mock;
  captureFrame: Mock;
  destroy: Mock;
}

const created: FakeGameHost[] = [];

export const createFakeGameHost: CreateGameHost = async (context) => {
  let running = false;
  const host: FakeGameHost = {
    context,
    mount: vi.fn(() => () => {}),
    render: vi.fn(),
    start: vi.fn(() => {
      running = true;
    }),
    stop: vi.fn(() => {
      running = false;
    }),
    syncAnimationLoop: vi.fn(),
    isRunning: vi.fn(() => running),
    cameraForAction: vi.fn(() => undefined),
    adjustCamera: vi.fn(),
    isInspectorAnchorVisible: vi.fn(() => true),
    captureFrame: vi.fn(async () => null),
    destroy: vi.fn(),
  };
  created.push(host);
  return host;
};

/** The most recently created fake host, or undefined before any construction. */
export function lastFakeHost(): FakeGameHost | undefined {
  return created.at(-1);
}

/** No-op renderer so the real host logic runs in Node/jsdom without
 *  navigator.gpu: `configure` never touches the canvas, nothing reaches GPU. */
export function createNoopWebGpuRenderer(): GameplayRenderer {
  return {
    kind: "webgpu",
    lost: new Promise(() => {}),
    configure: () => {},
    unconfigure: () => {},
    resize: () => {},
    render: () => ({
      solidBatches: 0,
      solidVertices: 0,
      spriteInstances: 0,
      spriteDraws: 0,
      vehicleInstances: 0,
      vehicleDraws: 0,
    }),
    captureFrame: async () => null,
    destroy: () => {},
  };
}

/** Real host factory (rAF cadence, 10 Hz tick admission, pointer wiring) over
 *  a no-op renderer. The `createHost` seam for tests that exercise the
 *  production host behavior in Node/jsdom; never touches navigator.gpu. */
export const createJsdomGameHost: CreateGameHost = async (context) =>
  createGameHostWithRenderer(context, createNoopWebGpuRenderer());
