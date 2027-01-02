import type { GameState, Heading, Point } from "../../domain/types";
import type { UiState } from "../../ui/uiState";
import { tileCenter, tileSize } from "../boardTransform";
import { parseColor, type SolidGeometry } from "./primitives";

/** Very faint strength applied to bus lines, buses, stop faces, stop rings,
 *  and cues while the underground view is active (even when selected). */
export const UNDERGROUND_BUS_OPACITY = 0.25;

/** Light cream wash over the playable board in the underground view. */
export const UNDERGROUND_VEIL_COLOR = "rgba(248, 244, 232, 0.60)";
export const UNDERGROUND_TUNNEL_CASING_COLOR = "#ffffff";
export const UNDERGROUND_TUNNEL_COLOR = "#6a51c6";

const UNDERGROUND_VEIL = parseColor(UNDERGROUND_VEIL_COLOR);
const UNDERGROUND_TUNNEL_CASING = parseColor(UNDERGROUND_TUNNEL_CASING_COLOR);
const UNDERGROUND_TUNNEL = parseColor(UNDERGROUND_TUNNEL_COLOR);

// World-pixel tunnel dimensions: 14 px white casing wrapping an 8 px purple
// dashed core. Each half-tile (16 px) runs 5 px from center, a 6 px gap, and
// 5 px to the tile edge, so adjacent tiles merge into 10 px dashes / 6 px gaps.
const TUNNEL_CASING_WIDTH = 14;
const TUNNEL_DASH_WIDTH = 8;
const TUNNEL_CENTER_STUB = 5;
const TUNNEL_EDGE_DASH = 5;

const CARDINAL_OFFSETS: ReadonlyArray<{ heading: Heading; offset: Point }> = [
  { heading: "north", offset: { x: 0, y: -1 } },
  { heading: "east", offset: { x: 1, y: 0 } },
  { heading: "south", offset: { x: 0, y: 1 } },
  { heading: "west", offset: { x: -1, y: 0 } },
];

/** Single source of truth for the underground view: active only while laying
 *  or removing track, placing a metro station, or drawing/editing a metro line. */
export function isUndergroundView(ui: UiState): boolean {
  return (
    ui.activeTool === "track" ||
    ui.activeTool === "removeTrack" ||
    ui.activeTool === "metroStation" ||
    ui.routeDraft?.mode === "metro"
  );
}

/** Draws the surface veil and white-cased dashed purple tunnels as plain solid
 *  geometry so WebGPU and Canvas2D paint the exact same batch below previews
 *  and transit lines. */
export function drawUndergroundView(
  g: SolidGeometry,
  state: GameState,
  ui: UiState,
): void {
  if (!isUndergroundView(ui)) return;

  g.rect(
    0,
    0,
    state.map.width * tileSize,
    state.map.height * tileSize,
    UNDERGROUND_VEIL,
  );

  const trackTiles = state.map.tiles.filter((tile) => tile.hasTrack === true);
  if (trackTiles.length === 0) return;

  const trackKeys = new Set(trackTiles.map((tile) => `${tile.x},${tile.y}`));
  const entries = trackTiles.map((tile) => ({
    center: tileCenter(tile),
    arms: CARDINAL_OFFSETS.filter(({ offset }) =>
      trackKeys.has(`${tile.x + offset.x},${tile.y + offset.y}`),
    ).map(({ heading }) => heading),
  }));

  const halfTile = tileSize / 2;
  const casingHalf = TUNNEL_CASING_WIDTH / 2;
  const casingArmLength = halfTile - casingHalf;

  // Emit all white casing rects consecutively so Canvas2D merges them into one
  // fill run, then all purple dash rects consecutively into a second run.
  for (const { center, arms } of entries) {
    g.rect(
      center.x - casingHalf,
      center.y - casingHalf,
      TUNNEL_CASING_WIDTH,
      TUNNEL_CASING_WIDTH,
      UNDERGROUND_TUNNEL_CASING,
    );
    for (const heading of arms) {
      if (heading === "north") {
        g.rect(
          center.x - casingHalf,
          center.y - halfTile,
          TUNNEL_CASING_WIDTH,
          casingArmLength,
          UNDERGROUND_TUNNEL_CASING,
        );
      } else if (heading === "east") {
        g.rect(
          center.x + casingHalf,
          center.y - casingHalf,
          casingArmLength,
          TUNNEL_CASING_WIDTH,
          UNDERGROUND_TUNNEL_CASING,
        );
      } else if (heading === "south") {
        g.rect(
          center.x - casingHalf,
          center.y + casingHalf,
          TUNNEL_CASING_WIDTH,
          casingArmLength,
          UNDERGROUND_TUNNEL_CASING,
        );
      } else {
        g.rect(
          center.x - halfTile,
          center.y - casingHalf,
          casingArmLength,
          TUNNEL_CASING_WIDTH,
          UNDERGROUND_TUNNEL_CASING,
        );
      }
    }
  }

  const dashHalf = TUNNEL_DASH_WIDTH / 2;
  const stubExtension = TUNNEL_CENTER_STUB - dashHalf;
  const edgeStart = halfTile - TUNNEL_EDGE_DASH;

  for (const { center, arms } of entries) {
    g.rect(
      center.x - dashHalf,
      center.y - dashHalf,
      TUNNEL_DASH_WIDTH,
      TUNNEL_DASH_WIDTH,
      UNDERGROUND_TUNNEL,
    );
    for (const heading of arms) {
      if (heading === "north") {
        if (stubExtension > 0) {
          g.rect(
            center.x - dashHalf,
            center.y - TUNNEL_CENTER_STUB,
            TUNNEL_DASH_WIDTH,
            stubExtension,
            UNDERGROUND_TUNNEL,
          );
        }
        g.rect(
          center.x - dashHalf,
          center.y - halfTile,
          TUNNEL_DASH_WIDTH,
          TUNNEL_EDGE_DASH,
          UNDERGROUND_TUNNEL,
        );
      } else if (heading === "east") {
        if (stubExtension > 0) {
          g.rect(
            center.x + dashHalf,
            center.y - dashHalf,
            stubExtension,
            TUNNEL_DASH_WIDTH,
            UNDERGROUND_TUNNEL,
          );
        }
        g.rect(
          center.x + edgeStart,
          center.y - dashHalf,
          TUNNEL_EDGE_DASH,
          TUNNEL_DASH_WIDTH,
          UNDERGROUND_TUNNEL,
        );
      } else if (heading === "south") {
        if (stubExtension > 0) {
          g.rect(
            center.x - dashHalf,
            center.y + dashHalf,
            TUNNEL_DASH_WIDTH,
            stubExtension,
            UNDERGROUND_TUNNEL,
          );
        }
        g.rect(
          center.x - dashHalf,
          center.y + edgeStart,
          TUNNEL_DASH_WIDTH,
          TUNNEL_EDGE_DASH,
          UNDERGROUND_TUNNEL,
        );
      } else {
        if (stubExtension > 0) {
          g.rect(
            center.x - TUNNEL_CENTER_STUB,
            center.y - dashHalf,
            stubExtension,
            TUNNEL_DASH_WIDTH,
            UNDERGROUND_TUNNEL,
          );
        }
        g.rect(
          center.x - halfTile,
          center.y - dashHalf,
          TUNNEL_EDGE_DASH,
          TUNNEL_DASH_WIDTH,
          UNDERGROUND_TUNNEL,
        );
      }
    }
  }
}
