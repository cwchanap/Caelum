import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { areaColors, colors } from "../../src/render/colors";
import { parseColor } from "../../src/render/webgpu/primitives";

function readSource(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

const styles = readSource("../../src/styles.css");
const main = readSource("../../src/main.ts");
const indexHtml = readSource("../../index.html");
const shelfSource = readSource("../../src/components/hud/CommandShelf.svelte");
const panelSource = readSource("../../src/components/hud/CommandPanel.svelte");
const plateGridSource = readSource(
  "../../src/components/hud/CommandPlateGrid.svelte",
);
const buildSource = readSource(
  "../../src/components/hud/panels/BuildPanel.svelte",
);

const hudSources = [
  shelfSource,
  panelSource,
  plateGridSource,
  buildSource,
].join("\n");

function rgbOf(value: string): [number, number, number] {
  const [r, g, b] = parseColor(value);
  return [r, g, b];
}

function hueOf(value: string): number {
  const [r, g, b] = rgbOf(value);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta === 0) return 0;
  let hue: number;
  if (max === r) hue = ((g - b) / delta) % 6;
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return (hue * 60 + 360) % 360;
}

function lightnessOf(value: string): number {
  const [r, g, b] = rgbOf(value);
  return (Math.max(r, g, b) + Math.min(r, g, b)) / 2;
}

function hueDistance(a: number, b: number): number {
  const distance = Math.abs(a - b) % 360;
  return distance > 180 ? 360 - distance : distance;
}

function wcagContrast(foreground: string, background: string): number {
  const channelLum = (channel: number): number =>
    channel <= 0.03928
      ? channel / 12.92
      : Math.pow((channel + 0.055) / 1.055, 2.4);
  const lum = (css: string): number => {
    const [r, g, b] = parseColor(css);
    return (
      0.2126 * channelLum(r) + 0.7152 * channelLum(g) + 0.0722 * channelLum(b)
    );
  };
  const a = lum(foreground);
  const b = lum(background);
  const [light, dark] = a > b ? [a, b] : [b, a];
  return (light + 0.05) / (dark + 0.05);
}

/** Blends `alpha` of a color over a backdrop (any parseColor-supported
 *  strings) and returns a parseable rgb() string; the armed-row surfaces
 *  are translucent color-mix tints composited over the panel surfaces. */
function blendOver(
  foreground: string,
  alpha: number,
  backdrop: string,
): string {
  const fg = parseColor(foreground);
  const bg = parseColor(backdrop);
  const mixed = [0, 1, 2].map((channel) =>
    Math.round(255 * (alpha * fg[channel] + (1 - alpha) * bg[channel])),
  );
  return `rgb(${mixed.join(", ")})`;
}

function blockFor(selector: string): string {
  const match = styles.match(
    new RegExp(
      `${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*{([^}]*)}`,
    ),
  );
  return match?.[1] ?? "";
}

describe("sunny diorama visual foundation", () => {
  it("retires the colour-specific console tokens for role names", () => {
    const callers = `${styles}\n${hudSources}`;
    for (const legacy of [
      "--cyan",
      "--amber",
      "--magenta",
      "--lime",
      "--bg-deep",
      "--font-mono",
    ]) {
      expect(callers).not.toContain(`${legacy}:`);
      expect(callers).not.toContain(`var(${legacy}`);
    }
    for (const role of [
      "--accent:",
      "--accent-warm:",
      "--warning:",
      "--danger:",
      "--surface:",
      "--ink:",
      "--bg:",
      "--font-body:",
      "--font-display:",
    ]) {
      expect(styles).toContain(role);
    }
    expect(styles).toContain('"Inter"');
    expect(styles).not.toContain("TRANSIT OPERATIONS CONSOLE");
    expect(styles).not.toContain("Dark mode only");
  });

  it("keeps essential labels on readable ink", () => {
    for (const selector of [
      ".readout-label",
      ".brief-id",
      ".dispatch-key",
      ".platform-empty",
    ]) {
      const block = blockFor(selector);
      expect(block).not.toContain("--ink-faint");
      expect(block).toContain("--ink-mid");
    }
  });

  it("keeps small warning and armed delete text at AA contrast and neutral notes muted", () => {
    const token = (name: string): string =>
      styles.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`))?.[1] ?? "";
    expect(blockFor(".route-deploy-shortfall")).toContain(
      "color: var(--ink-mid)",
    );
    expect(blockFor(".route-deploy-shortfall--warning")).toContain(
      "color: var(--warning-ink)",
    );
    // Warning notes render inside .route-service (--surface) on the route
    // card (--surface-raised), the build tile's train-price line sits on
    // the sunk tile (--surface-sunk), and the save-status dirty text is
    // small type on the raised card; the shared --warning token fails AA
    // at these sizes on all of them.
    const ink = token("--warning-ink");
    expect(ink).not.toBe("");
    expect(blockFor('.city-save-status[data-state="dirty"]')).toContain(
      "color: var(--warning-ink)",
    );
    for (const surface of [
      token("--surface-raised"),
      token("--surface"),
      token("--surface-sunk"),
    ]) {
      expect(surface).not.toBe("");
      expect(wcagContrast(ink, surface)).toBeGreaterThanOrEqual(4.5);
    }

    // The shared shortfall card is a 10% --warning tint over whichever card
    // surface hosts it (.card's --surface-raised in the route editor,
    // .route-service's --surface on the line card); --warning-ink must hold
    // AA on both composited surfaces.
    expect(blockFor(".shortfall-card")).toContain("color: var(--warning-ink)");
    const warning = token("--warning");
    expect(warning).not.toBe("");
    for (const surface of [token("--surface-raised"), token("--surface")]) {
      const tint = blendOver(warning, 0.1, surface);
      expect(wcagContrast(ink, tint)).toBeGreaterThanOrEqual(4.5);
    }

    // The metro badge's second line and the build tile's train-price meta
    // line are the same small amber text; both must take the AA-safe ink,
    // never the shared --warning token that fails at 13px.
    expect(blockFor(".map-text-note")).toContain("color: var(--warning-ink)");
    expect(buildSource).toMatch(
      /\.build-item__vehicles\s*{[^}]*color:\s*var\(--warning-ink\)/,
    );

    // The no-fleet status pill is the same small amber text on the line
    // card's --surface-raised: ink and 14% tint both take --warning-ink,
    // never a hardcoded literal.
    const noFleetPill = blockFor(".route-status--pill.route-status--noFleet");
    expect(noFleetPill).toContain("color: var(--warning-ink)");
    expect(noFleetPill).toContain(
      "background: color-mix(in srgb, var(--warning-ink) 14%, transparent)",
    );
    expect(
      wcagContrast(ink, blendOver(ink, 0.14, token("--surface-raised"))),
    ).toBeGreaterThanOrEqual(4.5);

    // Armed delete text shares the AA floor: the armed row stays a
    // translucent 12% --danger tint over the panel surface and the
    // "Delete for good?" warning reads on that tint. The armed Delete
    // button itself is the solid destructive fill from the menus mockup:
    // --surface-raised text on --danger, deepening to --danger-ink on
    // hover — both button states clear AA 4.5:1.
    const armedWarning = styles.match(
      /\.city-section \.city-list-meta > span\.city-delete-warning,\s*\.city-library-screen \.city-list-meta > span\.city-delete-warning\s*{([^}]*)}/,
    )?.[1];
    expect(armedWarning).toBeDefined();
    expect(armedWarning).toContain("color: var(--danger-ink)");
    const dangerInk = token("--danger-ink");
    const danger = token("--danger");
    expect(dangerInk).not.toBe("");
    for (const surface of [token("--surface-raised"), token("--surface")]) {
      const rowTint = blendOver(danger, 0.12, surface);
      expect(wcagContrast(dangerInk, rowTint)).toBeGreaterThanOrEqual(4.5);
    }
    const armedDelete = blockFor(".city-delete--armed");
    expect(armedDelete).toContain("background: var(--danger)");
    expect(armedDelete).toContain("color: var(--surface-raised)");
    expect(blockFor(".city-delete--armed:hover:not(:disabled)")).toContain(
      "background: var(--danger-ink)",
    );
    for (const fill of [danger, dangerInk]) {
      expect(
        wcagContrast(token("--surface-raised"), fill),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps the failed-city badge, tint and card on AA-safe danger tokens", () => {
    const token = (name: string): string =>
      styles.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`))?.[1] ?? "";
    const danger = token("--danger");
    const dangerInk = token("--danger-ink");
    expect(danger).not.toBe("");
    expect(dangerInk).not.toBe("");

    // The failed row reuses the armed row's 12% danger tint so the badge
    // and card text keep the same measured contrast as the armed warning.
    const failedRow = styles.match(
      /\.city-section \.city-list-row--failed,\s*\.city-library-screen \.city-list-row--failed\s*{([^}]*)}/,
    )?.[1];
    expect(failedRow).toBeDefined();
    expect(failedRow).toContain(
      "background: color-mix(in srgb, var(--danger) 12%, transparent)",
    );
    const badge = styles.match(
      /\.city-section \.city-list-meta > span\.city-load-badge,\s*\.city-library-screen \.city-list-meta > span\.city-load-badge\s*{([^}]*)}/,
    )?.[1];
    expect(badge).toBeDefined();
    expect(badge).toContain("color: var(--danger-ink)");
    expect(badge).toContain("border: 1px solid");
    const card = blockFor(".city-load-failure");
    expect(card).toContain("color: var(--danger-ink)");
    for (const surface of [token("--surface-raised"), token("--surface")]) {
      // Badge pill and card body sit one tint step deeper than the row;
      // measure the ink against the worst-case composite.
      const badgeBackground = blendOver(
        danger,
        0.12,
        blendOver(danger, 0.12, surface),
      );
      const cardBackground = blendOver(danger, 0.08, surface);
      expect(wcagContrast(dangerInk, badgeBackground)).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(wcagContrast(dangerInk, cardBackground)).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it("lets the load-failure card text wrap unbroken city names", () => {
    // The card echoes the failed city's name; a long single-token name
    // must wrap inside the card at narrow dock widths instead of
    // overflowing it. `anywhere` — not break-word — keeps the grid items'
    // min-content shrinkable; the property inherits to the title and
    // detail, so the compact dock variant needs no separate rule.
    const body = blockFor(".city-load-failure-body");
    expect(body).toContain("min-width: 0");
    expect(body).toContain("overflow-wrap: anywhere");
    // No card rule — including the compact dock variant — may clamp the
    // text back to a single unbreakable line. The dedicated name span is
    // the one exception: it ellipsizes only the city name so the "couldn't
    // be opened" suffix and the Delete guidance stay inside the visible
    // region for pathological names.
    expect(styles).not.toMatch(
      /\.city-load-failure(?!-name)[^{]*\{[^}]*white-space:\s*nowrap/,
    );
    const nameClamp = blockFor(".city-load-failure-name");
    expect(nameClamp).toContain("display: inline-block");
    expect(nameClamp).toContain("overflow: hidden");
    expect(nameClamp).toContain("text-overflow: ellipsis");
    expect(nameClamp).toContain("white-space: nowrap");
    // A definite length, not a percentage: grid items size against
    // min-content where a percentage max-width is indefinite and the
    // unbroken name would overflow the card horizontally.
    expect(nameClamp).toMatch(/max-width:\s*\d+ch/);
  });

  it("bounds the load-failure card so the city list keeps usable space", () => {
    // Names are length-unrestricted: a pathological name wraps into a very
    // tall card that used to grow until .city-library-screen .city-list
    // collapsed to zero height, hiding every row's Delete — the very
    // recovery the card prescribes. The shared body caps its height and
    // scrolls instead (icon stays pinned), which covers the compact dock
    // variant through the same class; the real-browser layout proof lives
    // in tests/e2e/cityLibrary.spec.ts.
    const body = blockFor(".city-load-failure-body");
    expect(body).toMatch(/max-height:\s*10rem/);
    expect(body).toContain("overflow-y: auto");
    // Short viewports: the clamped alert alone cannot always leave a usable
    // list, so the card scrolls and the list keeps a floor — the recovery
    // rows' Delete buttons stay reachable instead of collapsing to zero.
    expect(blockFor(".city-library-card")).toContain("overflow-y: auto");
    expect(blockFor(".city-library-screen .city-list")).toMatch(
      /min-height:\s*\d+rem/,
    );
  });

  it("keeps the gated New City CTA and its duplicate hint at AA contrast", () => {
    const token = (name: string): string =>
      styles.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`))?.[1] ?? "";
    // The disabled Create button must not inherit the global 0.5 dimming:
    // it swaps the accent fill for a pale accent tint with dark accent ink,
    // so the primary action's inactive state stays distinct from the
    // neutral Cancel beside it, and the measured ratios must clear AA.
    const disabled = blockFor(".new-city-actions .btn:first-child:disabled");
    expect(disabled).toContain("opacity: 1");
    const tint = disabled.match(
      /background:\s*color-mix\(in srgb, var\(--accent\) (\d+)%, var\(--surface-raised\)\)/,
    );
    expect(tint).not.toBeNull();
    // Enough accent to read as the tinted primary, not the card surface.
    expect(Number(tint![1])).toBeGreaterThanOrEqual(10);
    const ink = disabled.match(
      /color:\s*color-mix\(in srgb, var\(--accent-deep\) (\d+)%, #000\)/,
    );
    expect(ink).not.toBeNull();
    const raised = token("--surface-raised");
    const accent = token("--accent");
    const accentDeep = token("--accent-deep");
    for (const value of [raised, accent, accentDeep]) {
      expect(value).not.toBe("");
    }
    const disabledBackground = blendOver(
      accent,
      Number(tint![1]) / 100,
      raised,
    );
    const disabledInk = blendOver(accentDeep, Number(ink![1]) / 100, "#000000");
    // The 12px helper small inherits the same ink (no override rule), so
    // one ratio covers both texts on the disabled button.
    expect(styles).not.toContain(
      ".new-city-actions .btn:first-child:disabled small",
    );
    expect(
      wcagContrast(disabledInk, disabledBackground),
    ).toBeGreaterThanOrEqual(4.5);
    // The enabled label reads on the darkened accent fill: the plain
    // --accent/--surface-raised pair measured just under AA.
    const enabled = blockFor(".new-city-actions .btn:first-child");
    expect(enabled).toContain("background: var(--accent-deep)");
    expect(enabled).toContain("color: var(--surface-raised)");
    expect(wcagContrast(raised, accentDeep)).toBeGreaterThanOrEqual(4.5);
    // The duplicate hint reads on the raised card surface.
    expect(blockFor(".new-city-hint--duplicate")).toContain(
      "color: var(--danger-ink)",
    );
    expect(
      wcagContrast(token("--danger-ink"), token("--surface-raised")),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the deferred-save warning stripe on a property the chrome shorthand cannot reset", () => {
    // The footer button chrome declares the `border` shorthand and
    // outranks .route-save--deferred, so border-left stripes silently
    // disappear; the stripe must be a property that shorthand does not
    // reset, and the chrome rule must not declare that property.
    const stripe = blockFor(".route-save--deferred");
    expect(stripe).toMatch(/box-shadow:\s*inset[^;]*var\(--warning\)/);
    const chrome = styles.match(
      /\.route-editor button,\s*\.command-panel__footer \.route-editor-actions button\s*{([^}]*)}/,
    );
    expect(chrome?.[1]).toBeDefined();
    expect(chrome?.[1]).not.toContain("box-shadow");
  });

  it("keeps the pinned Save button dimensions stable in both enabled and disabled states", () => {
    const save = blockFor(
      ".command-panel__footer .route-editor-actions button.route-save",
    );
    expect(save).toMatch(/min-height:\s*44px/);
    expect(save).toMatch(/padding:\s*8px 12px/);
    expect(save).toMatch(/font-size:\s*14px/);
  });

  it("keeps the draft placeholder dot above the waypoint rail", () => {
    const dot = blockFor(".route-waypoint-placeholder-dot");
    expect(dot).toContain("position: relative");
    expect(dot).toContain("z-index: 1");
    expect(dot).toContain("background: var(--surface)");
  });

  it("keeps draft failure labels at the 13px floor and toolbar labels unshrinkable", () => {
    // Failed-leg labels, repair guidance and the Focus control share the
    // .route-failure block with the editor's other draft-state labels; they
    // must meet the same 13px floor.
    for (const selector of [".route-failure", ".route-failure-focus"]) {
      expect(blockFor(selector)).toMatch(/font-size:\s*13px/);
    }
    // No toolbar rule may clip: a shrinkable nowrap label would spill
    // outside its button instead of wrapping, so every tool keeps its full
    // label width (text tools cannot shrink and never wrap it; icon tools
    // cannot shrink) behind a ≥26px width floor. Whether the six controls
    // actually share one row inside the 1440×900 dock is asserted in the
    // real browser (routes.spec.ts composition test).
    expect(styles).not.toMatch(
      /\.route-draft-toolbar[^{]*{[^}]*overflow:\s*hidden/,
    );
    const textTools = blockFor(
      ".route-editor .route-draft-toolbar button:not(.route-tool-icon)",
    );
    expect(textTools).toMatch(/min-width:\s*2[6-9]px/);
    expect(textTools).toMatch(/flex-shrink:\s*0/);
    expect(textTools).toMatch(/white-space:\s*nowrap/);
    expect(blockFor(".route-editor .route-tool-icon")).toMatch(
      /flex-shrink:\s*0/,
    );
  });

  it("keeps inspector coverage-hint colors at AA contrast on the card", () => {
    const token = (name: string): string =>
      styles.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`))?.[1] ?? "";
    const surface = token("--surface-raised");
    expect(blockFor(".card")).toContain("background: var(--surface-raised)");
    for (const [selector, signal] of [
      [".inspect-hint--uncovered", "--warning"],
      [".inspect-hint--guidance", "--accent"],
    ]) {
      const color = blockFor(selector).match(
        /color:\s*color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, var\(--ink\)\)/,
      );
      expect(color?.[1]).toBe(signal);
      const weight = Number(color?.[2]) / 100;
      const signalRgb = rgbOf(token(signal));
      const inkRgb = rgbOf(token("--ink"));
      const mixed = signalRgb.map((channel, i) =>
        Math.round((channel * weight + inkRgb[i] * (1 - weight)) * 255),
      );
      const hex = `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
      expect(wcagContrast(hex, surface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("fills the inspector arrow with the card surface on every side", () => {
    const surface = blockFor(".card").match(
      /background:\s*(var\(--[\w-]+\))/,
    )?.[1];
    expect(surface).toBe("var(--surface-raised)");
    const borderFor = { left: "right", right: "left", bottom: "top" };
    for (const [side, edge] of Object.entries(borderFor)) {
      const block = blockFor(`.inspection-card[data-side="${side}"]::after`);
      expect(block).toContain(`border-${edge}-color: ${surface}`);
    }
  });

  it("applies the display face to existing headings", () => {
    for (const selector of [
      ".new-city-card h1",
      ".city-library-card h1",
      ".build-nav h3",
    ]) {
      const block = blockFor(selector);
      expect(block).toContain("font-family: var(--font-display)");
      expect(block).toContain("font-weight: 600");
    }
  });

  it("sweeps the dark-console colour literals", () => {
    for (const literal of [
      "#050a0c",
      "#0a1013",
      "#0d171b",
      "#111d22",
      "#071013",
      "#e8eef0",
      "#e6f1f4",
      "#9aaeb6",
      "rgba(63, 224, 197",
      "rgba(255, 182, 39",
      "rgba(255, 77, 138",
      "rgba(255, 91, 91",
      "rgba(17, 24, 32",
      "rgba(5, 10, 12",
      "rgba(154, 174, 182",
    ]) {
      expect(styles).not.toContain(literal);
    }
    for (const literal of [
      "#111d22",
      "#0d161a",
      "#e6f1f4",
      "#9aaeb6",
      "#3fe0c5",
      "#ff5b5b",
      "rgba(63, 224, 197",
      "rgba(255, 255, 255, 0.",
    ]) {
      expect(hudSources).not.toContain(literal);
    }
  });

  it("bundles only the required static font weights offline", () => {
    const fontImports = (main.match(/@fontsource\/[^"']+/g) ?? []).sort();
    expect(fontImports).toEqual([
      "@fontsource/bricolage-grotesque/600.css",
      "@fontsource/inter/400.css",
      "@fontsource/inter/600.css",
    ]);
    expect(indexHtml).toContain("<title>Caelum</title>");
    expect(indexHtml).not.toContain("fonts.googleapis");
    expect(indexHtml).not.toContain("fonts.gstatic");
  });

  it("defines the four css primitives", () => {
    for (const primitive of [".btn", ".card", ".chip", ".segmented"]) {
      expect(styles).toMatch(new RegExp(`\\${primitive}[\\s,{]`));
    }
    expect(styles).not.toMatch(/\.(field|input)(?=[\s,{])/);
  });

  it("points the gpu palette at the sunny diorama direction", () => {
    const grass = hueOf(colors.empty);
    const residential = hueOf(areaColors.residential);
    const park = hueOf(areaColors.park);

    // Warm light grass keeps the map bright.
    expect(lightnessOf(colors.empty)).toBeGreaterThan(0.6);

    // Residential lots lean terracotta, never grass hues.
    expect(hueDistance(residential, grass)).toBeGreaterThan(50);

    // Park lots read as a distinct green beside the grass hue.
    expect(hueDistance(park, grass)).toBeGreaterThan(15);

    // Office, commercial, industrial and civic zones stay distinguishable.
    const zoneHues = [
      areaColors.office,
      areaColors.commercial,
      areaColors.industrial,
      areaColors.civic,
    ].map(hueOf);
    for (let a = 0; a < zoneHues.length; a += 1) {
      for (let b = a + 1; b < zoneHues.length; b += 1) {
        expect(hueDistance(zoneHues[a], zoneHues[b])).toBeGreaterThan(30);
      }
    }
  });

  it("lifts the transient cursor badge above the legend layer only", () => {
    const raised = styles.match(
      /\.map-text-overlay:has\(\[data-kind="cursorBadge"\]\)\s*{([^}]*)}/,
    );
    const legendZ = Number(
      blockFor(".overlay-legend").match(/z-index:\s*(\d+)/)?.[1],
    );
    const zoomZ = Number(
      blockFor(".board-zoom").match(/z-index:\s*(\d+)/)?.[1],
    );
    const badgeZ = Number(raised?.[1]?.match(/z-index:\s*(\d+)/)?.[1]);
    expect(badgeZ).toBeGreaterThan(legendZ);
    expect(badgeZ).toBeLessThan(zoomZ);
  });

  it("scopes HUD text nonselection to the game workspace with editable opt-out", () => {
    expect(blockFor(".game-workspace")).toContain("-webkit-user-select: none");
    expect(blockFor(".game-workspace")).toContain("user-select: none");
    // The fatal shell error lives on .shell outside .game-workspace and
    // must stay copyable: neither block may opt into nonselection.
    expect(blockFor(".shell")).not.toContain("user-select");
    expect(blockFor(".shell-error")).not.toContain("user-select");
    // Editable fields inside the workspace opt back in, both prefixed
    // and unprefixed (WKWebView needs the explicit text value).
    const editable = styles.match(
      /\.game-workspace input,[^{]*{\s*([^}]*)}/,
    )?.[1];
    expect(editable).toContain("-webkit-user-select: text");
    expect(editable).toContain("user-select: text");
  });

  it("centres the topbar clock cluster on symmetric grid tracks", () => {
    const topbar = blockFor(".topbar");
    expect(topbar).toContain("display: grid");
    expect(topbar).toContain(
      "grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr)",
    );
    expect(blockFor(".topbar-cluster--city")).toContain("justify-self: start");
    expect(blockFor(".topbar-cluster--stats")).toContain("justify-self: end");
  });

  it("spaces the save-status check, label and Retry with a real flex gap", () => {
    // .chip is inline-flex and trims whitespace at flex boundaries, so the
    // middle dot lives in its own aria-hidden span and the visible
    // separation comes from the gap, not text spaces.
    expect(blockFor(".topbar-save-status")).toContain("gap: 4px");
    expect(blockFor(".topbar-save-check")).toMatch(/width:\s*12px/);
  });

  it("keeps the pause control a fixed circular icon button", () => {
    const block = blockFor(".ctrl-pause");
    expect(block).toMatch(/border-radius:\s*(50%|999px)/);
    expect(block).toMatch(/width:\s*\d+px/);
    expect(block).toMatch(/height:\s*\d+px/);
  });

  it("keeps the selected speed a white pill with readable ink", () => {
    const block = blockFor(".speed-group button.active");
    expect(block).toContain("background: var(--surface-raised)");
    expect(block).toContain("color: var(--ink-strong)");
  });

  it("keeps checked choice tiles visible under forced colors", () => {
    const rule = styles.match(
      /@media \(forced-colors:\s*active\)\s*{\s*\.new-city-card \.choice-tile:has\(input:checked\)\s*{([^}]*)}/,
    );
    expect(rule?.[1] ?? "").toContain("outline: 2px solid Highlight");
  });

  it("keeps keyboard focus distinct from selection under forced colors", () => {
    const block =
      styles.match(
        /@media \(forced-colors:\s*active\)\s*{([\s\S]*?)\n}/,
      )?.[1] ?? "";
    const checkedAt = block.indexOf(
      ".new-city-card .choice-tile:has(input:checked)",
    );
    const focusAt = block.indexOf(
      ".new-city-card .choice-tile:has(input:focus-visible)",
    );
    expect(checkedAt).toBeGreaterThanOrEqual(0);
    // Equal specificity: the focus rule must come after the selection rule
    // or the solid ring hides the dashed one on a focused checked tile.
    expect(focusAt).toBeGreaterThan(checkedAt);
    expect(block).toContain("outline: 3px dashed Highlight");
    expect(block).toContain("outline-offset: 2px");
  });

  it("retires the shell crosshair pseudo-element", () => {
    expect(styles).not.toContain(".shell::before");
  });

  it("ships a favicon resolved from the existing app icon", () => {
    expect(indexHtml).toContain('rel="icon"');
    expect(indexHtml).toContain("app-icon.png");
    expect(indexHtml).not.toContain("vite.svg");
  });

  it("lets the overlay badge ellipsize instead of clipping mid-word", () => {
    // .chip is inline-flex, where text-overflow never engages; the overlay
    // badge must be a block container for its capped widths to ellipsize.
    const block =
      shelfSource.match(/\.command-shelf__badge--overlay\s*{([^}]*)}/)?.[1] ??
      "";
    expect(block).toContain("display: block");
    expect(block).toContain("text-overflow: ellipsis");
  });

  it("keeps the selected segmented option styled while hovered", () => {
    const hover = styles.match(
      /\.segmented button:hover:not\(:disabled, \.active\)\s*{([^}]*)}/,
    );
    const active = blockFor(".segmented button.active");
    expect(hover?.[1]).toContain("--surface");
    expect(active).toContain("--accent-warm");
  });
});
