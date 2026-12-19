// TypeScript resolves "./MapTextOverlay.svelte" here because the ambient
// "*.svelte" wildcard in svelte/types only declares a default export; the
// module script's named exports need a real declaration for `tsc`.
// svelte-check reads this file too, so the default export keeps the
// component's real prop types — keep `Props` in sync with the instance
// script's `interface Props`.
import type { Component } from "svelte";
import type { GameState } from "../domain/types";
import type { UiState } from "../ui/uiState";
import type { Camera } from "../render/boardTransform";

interface Props {
  state: GameState;
  ui: UiState;
  camera: Camera | null;
}

declare const MapTextOverlay: Component<Props>;
export default MapTextOverlay;

export declare const CHAR_PX: number;
export declare const PAD_PX: number;
export declare const EDGE_PX: number;
