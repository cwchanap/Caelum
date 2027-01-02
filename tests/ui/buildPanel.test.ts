import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { tick } from "svelte";
import { describe, expect, it, vi } from "vitest";
import BuildPanel from "../../src/components/hud/panels/BuildPanel.svelte";
import { BUILDING_CATALOG } from "../../src/domain/catalog/buildings";
import {
  BUILD_GROUPS,
  type BuildGroup,
  type BuildItemAction,
  type BuildMenuGroup,
} from "../../src/domain/catalog/buildGroups";
import type {
  AreaKind,
  BuildingRotation,
  BuildingType,
  EconomyPreset,
  Tool,
} from "../../src/domain/types";

type Overrides = Partial<{
  activeBuildGroup: BuildGroup | null;
  activeTool: Tool;
  selectedArea: AreaKind | null;
  selectedBuilding: BuildingType | null;
  roadPreset: "twoWay" | "oneWay" | "dualBidirectional";
  roundaboutSize: "compact2x2" | "standard3x3";
  buildingRotation: BuildingRotation;
  budget: number;
  economyPreset: EconomyPreset;
}>;

function panelProps(overrides: Overrides = {}) {
  return {
    activeBuildGroup: null as BuildGroup | null,
    activeTool: "inspect" as Tool,
    selectedArea: null,
    selectedBuilding: null as BuildingType | null,
    roadPreset: "twoWay" as const,
    roundaboutSize: "compact2x2" as const,
    buildingRotation: 0 as const,
    budget: 120_000,
    economyPreset: "standard" as const,
    onSetBuildGroup: vi.fn(),
    onSelectItem: vi.fn<(action: BuildItemAction) => void>(),
    onRotateBuilding: vi.fn(),
    ...overrides,
  };
}

function renderView(overrides: Overrides = {}) {
  const props = panelProps(overrides);
  return { props, ...render(BuildPanel, { props }) };
}

function renderPanel(overrides: Overrides = {}) {
  return renderView(overrides).props;
}

function groupItems(group: BuildMenuGroup) {
  return group.sections.flatMap((section) => section.items);
}

describe("BuildPanel root view", () => {
  it("renders exactly four command plates in the approved order", () => {
    renderPanel();
    const grid = screen.getByTestId("command-plate-grid");
    const plates = within(grid).getAllByRole("button");
    expect(plates).toHaveLength(4);
    expect(plates.map((plate) => plate.textContent?.trim())).toEqual([
      "Roads",
      "Transit",
      "Zones",
      "Buildings",
    ]);
    for (const group of ["roads", "transit", "zones", "buildings"] as const) {
      const plate = screen.getByTestId(`command-plate-${group}`);
      expect(plate).toBeVisible();
      const image = within(plate).getByRole("presentation", {
        hidden: true,
      });
      expect(image.getAttribute("src")).toContain(
        `/build-categories/${group}.webp`,
      );
    }
  });

  it("selects a root plate and reveals the corresponding leaf inventory", async () => {
    const props = renderPanel();
    await fireEvent.click(screen.getByTestId("command-plate-roads"));
    expect(props.onSetBuildGroup).toHaveBeenCalledWith("roads");

    renderPanel({ activeBuildGroup: "transit" });
    expect(screen.getByRole("button", { name: "Track" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Bus Stop" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Metro Station" })).toBeVisible();
  });

  it("returns to the four-plate root from a detail group", async () => {
    const props = renderPanel({ activeBuildGroup: "roads" });
    await fireEvent.click(
      screen.getByRole("button", { name: /back to build/i }),
    );
    expect(props.onSetBuildGroup).toHaveBeenCalledWith(null);
  });
});

describe("BuildPanel category focus", () => {
  it("focuses Back when a group opens and returns to its plate on Back", async () => {
    const view = renderView();
    await fireEvent.click(screen.getByTestId("command-plate-roads"));
    expect(view.props.onSetBuildGroup).toHaveBeenCalledWith("roads");

    await view.rerender({ ...view.props, activeBuildGroup: "roads" });
    await tick();
    expect(screen.getByTestId("build-back")).toHaveFocus();

    await fireEvent.click(screen.getByTestId("build-back"));
    expect(view.props.onSetBuildGroup).toHaveBeenLastCalledWith(null);

    await view.rerender({ ...view.props, activeBuildGroup: null });
    await tick();
    expect(screen.getByTestId("command-plate-roads")).toHaveFocus();
  });
});

describe("BuildPanel item cards", () => {
  it("renders a building card with art, description, footprint and price", () => {
    renderPanel({ activeBuildGroup: "buildings" });
    const card = screen.getByTestId("build-item-smallHouse");
    expect(card).toHaveAccessibleName("Small House");
    expect(
      within(card)
        .getByRole("presentation", { hidden: true })
        .getAttribute("src"),
    ).toContain("/build-items/smallHouse.webp");
    expect(card).toHaveTextContent("Compact starter home.");
    expect(card).toHaveTextContent("2×1 · $4,000");
  });

  it("exposes price, footprint and description as the card description", () => {
    renderPanel({ activeBuildGroup: "buildings" });
    const card = screen.getByTestId("build-item-smallHouse");
    expect(card).toHaveAccessibleName("Small House");
    expect(card).toHaveAccessibleDescription(/2×1 · \$4,000/);
    expect(card).toHaveAccessibleDescription(/Compact starter home\./);
  });

  it("shows the rotated footprint only for the armed building", async () => {
    const view = renderView({
      activeBuildGroup: "buildings",
      selectedBuilding: "officeTower",
      buildingRotation: 90,
    });
    expect(screen.getByTestId("build-item-smallHouse")).toHaveTextContent(
      "2×1 · $4,000",
    );

    await view.rerender({
      ...view.props,
      selectedBuilding: "smallHouse",
      buildingRotation: 90,
    });
    expect(screen.getByTestId("build-item-smallHouse")).toHaveTextContent(
      "1×2 · $4,000",
    );
  });

  it("shows nominal road, track, roundabout, stop and zone hints", () => {
    renderPanel({ activeBuildGroup: "roads" });
    // Roads are sold by length, so their tiles say how wide the strip is.
    expect(screen.getByTestId("build-item-road-twoWay")).toHaveTextContent(
      "1 wide · $100/tile",
    );
    expect(screen.getByTestId("build-item-road-oneWay")).toHaveTextContent(
      "1 wide · $100/tile",
    );
    expect(screen.getByTestId("build-item-road-dual")).toHaveTextContent(
      "2 wide · $200/tile",
    );
    expect(screen.getByTestId("build-item-road-dualBus")).toHaveTextContent(
      "Avenue + bus lanes 2 wide · $300/tile",
    );
    expect(
      screen.getByTestId("build-item-compactRoundabout"),
    ).toHaveTextContent("2×2 · $1,000");
    expect(
      screen.getByTestId("build-item-standardRoundabout"),
    ).toHaveTextContent("3×3 · $2,000");

    renderPanel({ activeBuildGroup: "transit" });
    expect(screen.getByTestId("build-item-track")).toHaveTextContent(
      "1×1 · $500/tile",
    );
    expect(screen.getByTestId("build-item-removeTrack")).toHaveTextContent(
      "1×1 · Free",
    );
    expect(screen.getByTestId("build-item-busStop")).toHaveTextContent(
      "1×1 · $2,000",
    );
    expect(screen.getByTestId("build-item-metroStation")).toHaveTextContent(
      "1×1 · $25,000",
    );

    renderPanel({ activeBuildGroup: "zones" });
    expect(screen.getByTestId("build-item-residential")).toHaveTextContent(
      "Paint · Free",
    );
  });

  it("renders each item card with its catalogue thumbnail", () => {
    for (const group of BUILD_GROUPS) {
      const view = renderView({ activeBuildGroup: group.id });
      for (const item of groupItems(group)) {
        const card = screen.getByTestId(`build-item-${item.id}`);
        const expectedArtId = item.id === "removeTrack" ? "track" : item.id;
        expect(
          within(card)
            .getByRole("presentation", { hidden: true })
            .getAttribute("src"),
        ).toContain(`/build-items/${expectedArtId}.webp`);
        const removeBadge = card.querySelector(
          '[data-testid="build-item-remove-badge"]',
        );
        if (item.id === "removeTrack") {
          expect(removeBadge).not.toBeNull();
        } else {
          expect(removeBadge).toBeNull();
        }
      }
      view.unmount();
    }
  });

  it("has art for every catalogue item and no orphaned item art", () => {
    const art = import.meta.glob<string>(
      "../../src/assets/sunny-diorama/build-items/*.webp",
      { eager: true, import: "default" },
    );
    const artIds = Object.keys(art)
      .map((path) => path.slice(path.lastIndexOf("/") + 1, -".webp".length))
      .sort();
    // Remove track intentionally reuses the Track thumbnail with a red cross badge.
    const itemIds = BUILD_GROUPS.flatMap((group) => groupItems(group))
      .filter((item) => item.id !== "removeTrack")
      .map((item) => item.id)
      .sort();
    expect(artIds).toEqual(itemIds);
  });

  it("keeps footprint, middot and price together on one meta line", () => {
    renderPanel({ activeBuildGroup: "buildings" });
    const card = screen.getByTestId("build-item-smallHouse");
    const metaLine = card.querySelector(".build-item__meta-line");
    expect(metaLine).not.toBeNull();
    expect(metaLine).toHaveTextContent("2×1 · $4,000");
    expect(metaLine?.querySelector(".build-item__footprint")).toHaveTextContent(
      "2×1",
    );
    expect(metaLine?.querySelector(".build-item__price")).toHaveTextContent(
      "$4,000",
    );
  });

  it("keeps the unaffordable shortfall pill outside the meta line", () => {
    renderPanel({ activeBuildGroup: "buildings", budget: 3_000 });
    const card = screen.getByTestId("build-item-smallHouse");
    expect(
      card.querySelector(".build-item__meta-line .build-item__shortfall"),
    ).toBeNull();
    expect(
      card.querySelector(".build-item__meta > .build-item__shortfall"),
    ).toHaveTextContent("$1,000 short");
  });

  it("quotes the metro train purchase price on the tile and in Standard copy", () => {
    renderPanel({
      activeBuildGroup: "transit",
      activeTool: "metroStation",
    });
    const card = screen.getByTestId("build-item-metroStation");
    const vehicles = card.querySelector(".build-item__vehicles");
    expect(vehicles).toHaveTextContent("Trains $50,000");
    // Its own row inside the described meta content — never inside the
    // footprint · price line the single-line e2e check measures.
    expect(
      card.querySelector(".build-item__meta-line .build-item__vehicles"),
    ).toBeNull();
    expect(card.querySelector(".build-item__description")?.textContent).toBe(
      "Metro platform served by running track lines. Trains $50,000 each, plus $2,500 a day. Deploy the full fleet to start service.",
    );
    expect(card).toHaveAccessibleDescription(
      /1×1 · \$25,000\s+Trains \$50,000\s+Metro platform served by running track lines\. Trains \$50,000 each, plus \$2,500 a day\. Deploy the full fleet to start service\./,
    );
    expect(
      screen.getByTestId("active-item-description").textContent?.trim(),
    ).toBe(
      "Metro platform served by running track lines. Trains $50,000 each, plus $2,500 a day. Deploy the full fleet to start service.",
    );
  });

  it("shows no metro train price or daily cost anywhere in Creative", () => {
    renderPanel({
      activeBuildGroup: "transit",
      activeTool: "metroStation",
      economyPreset: "creative",
    });
    const card = screen.getByTestId("build-item-metroStation");
    expect(card.querySelector(".build-item__vehicles")).toBeNull();
    expect(card.querySelector(".build-item__description")?.textContent).toBe(
      "Metro platform served by running track lines.",
    );
    expect(
      screen.getByTestId("active-item-description").textContent?.trim(),
    ).toBe("Metro platform served by running track lines.");
    expect(screen.getByTestId("panel-build").textContent).not.toContain(
      "Trains",
    );
    expect(screen.getByTestId("panel-build").textContent).not.toContain("$");
  });
});

describe("BuildPanel active item badge", () => {
  it("badges the armed zone tile Painting and no other tile", () => {
    renderPanel({
      activeBuildGroup: "zones",
      activeTool: "area",
      selectedArea: "residential",
    });
    const armed = screen.getByTestId("build-item-residential");
    const badge = within(armed).getByTestId("build-item-active-badge");
    expect(badge).toHaveTextContent("Painting");
    expect(badge.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    for (const id of ["commercial", "industrial", "office", "civic", "park"]) {
      expect(
        within(screen.getByTestId(`build-item-${id}`)).queryByTestId(
          "build-item-active-badge",
        ),
      ).toBeNull();
    }
  });

  it("badges an armed building Placing in Buildings", () => {
    renderPanel({
      activeBuildGroup: "buildings",
      selectedBuilding: "factory",
    });
    const card = screen.getByTestId("build-item-factory");
    expect(card).toHaveClass("active");
    expect(
      within(card).getByTestId("build-item-active-badge"),
    ).toHaveTextContent("Placing");
    expect(
      within(screen.getByTestId("build-item-smallHouse")).queryByTestId(
        "build-item-active-badge",
      ),
    ).toBeNull();
  });

  it("badges armed road and track tiles Placing outside Zones", () => {
    const roads = renderView({
      activeBuildGroup: "roads",
      activeTool: "road",
      roadPreset: "oneWay",
    });
    expect(
      within(screen.getByTestId("build-item-road-oneWay")).getByTestId(
        "build-item-active-badge",
      ),
    ).toHaveTextContent("Placing");
    roads.unmount();

    renderPanel({ activeBuildGroup: "transit", activeTool: "track" });
    expect(
      within(screen.getByTestId("build-item-track")).getByTestId(
        "build-item-active-badge",
      ),
    ).toHaveTextContent("Placing");
  });
});

describe("BuildPanel affordability", () => {
  it("marks a fixed-cost tile below budget and clears it at equality and above", () => {
    const below = renderView({ activeBuildGroup: "buildings", budget: 3_000 });
    const belowCard = screen.getByTestId("build-item-smallHouse");
    expect(belowCard).toHaveClass("unaffordable");
    expect(belowCard).toHaveTextContent("$4,000");
    expect(belowCard).toHaveTextContent("$1,000 short");
    expect(belowCard.querySelector(".build-item__price")).toHaveTextContent(
      "$4,000",
    );
    expect(belowCard).toHaveAccessibleDescription(
      /Needs \$4,000; only \$3,000 is available\./,
    );
    // The visible shortfall pill is decorative for AT: its amount is already
    // stated by the affordability description, so it must not announce twice.
    expect(belowCard.querySelector(".build-item__shortfall")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(belowCard).not.toHaveAccessibleDescription(/\$1,000 short/);
    below.unmount();

    for (const budget of [4_000, 4_001]) {
      const view = renderView({ activeBuildGroup: "buildings", budget });
      const card = screen.getByTestId("build-item-smallHouse");
      expect(card).not.toHaveClass("unaffordable");
      expect(card).not.toHaveTextContent("short");
      expect(card.getAttribute("aria-describedby")).not.toContain(
        "affordability",
      );
      view.unmount();
    }
  });

  it("reports one nominal per-tile unit, not a stroke total", () => {
    renderPanel({ activeBuildGroup: "roads", budget: 150 });
    const dual = screen.getByTestId("build-item-road-dual");
    expect(dual).toHaveClass("unaffordable");
    expect(dual).toHaveTextContent("$200/tile");
    expect(dual).toHaveTextContent("$50 short");
    expect(dual).toHaveAccessibleDescription(
      /Needs \$200 for one tile; only \$150 is available\./,
    );
    expect(screen.getByTestId("build-item-road-twoWay")).not.toHaveClass(
      "unaffordable",
    );
  });

  it("keeps literal free items unmarked even at a negative balance", async () => {
    const props = renderPanel({ activeBuildGroup: "zones", budget: -1_000 });
    const card = screen.getByTestId("build-item-residential");
    expect(card).toHaveTextContent("Paint · Free");
    expect(card).not.toHaveClass("unaffordable");
    expect(card).not.toHaveTextContent("short");
    expect(card.getAttribute("aria-describedby")).not.toContain(
      "affordability",
    );
    await fireEvent.click(card);
    expect(props.onSelectItem).toHaveBeenCalledTimes(1);
    expect(props.onSelectItem).toHaveBeenCalledWith({
      kind: "area",
      area: "residential",
    });
  });

  it("states $0 available, not a negative balance, for a paid tile at a negative budget", () => {
    const view = renderView({ activeBuildGroup: "buildings", budget: -1_000 });
    const card = screen.getByTestId("build-item-smallHouse");
    expect(card).toHaveClass("unaffordable");
    expect(card).toHaveTextContent("$5,000 short");
    expect(card).toHaveAccessibleDescription(
      /Needs \$4,000; only \$0 is available \(\$5,000 short\)\./,
    );
    expect(card).not.toHaveAccessibleDescription(/only \$-/);
    view.unmount();
  });

  it("never marks Creative tiles at a low budget", () => {
    renderPanel({
      activeBuildGroup: "buildings",
      budget: 0,
      economyPreset: "creative",
    });
    const card = screen.getByTestId("build-item-smallHouse");
    expect(card).not.toHaveClass("unaffordable");
    expect(card.getAttribute("aria-describedby")).not.toContain(
      "affordability",
    );
    // Paid tiles read as free to place; no price text survives.
    expect(card).toHaveTextContent("Free");
    expect(card.textContent).not.toContain("$");
  });

  it("describes the dual-lane road nonfinancially in Creative across card and footer", () => {
    renderView({
      activeBuildGroup: "roads",
      activeTool: "road",
      economyPreset: "creative",
      roadPreset: "dualBidirectional",
    });
    const dual = screen.getByTestId("build-item-road-dual");
    expect(dual).not.toHaveClass("unaffordable");
    expect(dual).toHaveAccessibleDescription(
      "2 wide · Free Main road with two lanes each way. Traffic moves about 1.6 times as fast as on a street. Drag along a street to widen it.",
    );
    expect(screen.getByTestId("active-item-description")).toHaveTextContent(
      "Main road with two lanes each way. Traffic moves about 1.6 times as fast as on a street. Drag along a street to widen it.",
    );
    expect(screen.getByTestId("panel-build").textContent).not.toContain("$");
  });

  it("describes the dual-lane road with its catalog quote in Standard across card and footer", () => {
    renderView({
      activeBuildGroup: "roads",
      activeTool: "road",
      roadPreset: "dualBidirectional",
    });
    const dual = screen.getByTestId("build-item-road-dual");
    // The widening quote's $100 is literal text from the shared street
    // constant, not the item's own $200/tile price.
    expect(dual).toHaveAccessibleDescription(
      "2 wide · $200/tile Main road with two lanes each way. Traffic moves about 1.6 times as fast as on a street. Drag along a street to widen it for $100/tile.",
    );
    expect(screen.getByTestId("active-item-description")).toHaveTextContent(
      "Main road with two lanes each way. Traffic moves about 1.6 times as fast as on a street. Drag along a street to widen it for $100/tile.",
    );
  });

  it("recomputes marking live when the budget changes", async () => {
    const view = renderView({ activeBuildGroup: "buildings", budget: 3_000 });
    expect(screen.getByTestId("build-item-smallHouse")).toHaveClass(
      "unaffordable",
    );

    await view.rerender({ ...view.props, budget: 4_000 });
    expect(screen.getByTestId("build-item-smallHouse")).not.toHaveClass(
      "unaffordable",
    );
    expect(screen.getByTestId("build-item-smallHouse")).not.toHaveTextContent(
      "short",
    );
  });

  it("still arms a marked tile exactly once", async () => {
    const props = renderPanel({ activeBuildGroup: "buildings", budget: 3_000 });
    const card = screen.getByTestId("build-item-smallHouse");
    expect(card).toHaveClass("unaffordable");
    expect(card).not.toBeDisabled();
    await fireEvent.click(card);
    expect(props.onSelectItem).toHaveBeenCalledTimes(1);
    expect(props.onSelectItem).toHaveBeenCalledWith({
      kind: "building",
      building: "smallHouse",
    });
  });
});

describe("BuildPanel shortcuts", () => {
  it("badges the first nine visible items with 1–9", () => {
    renderPanel({ activeBuildGroup: "transit" });
    for (const [id, keyShortcuts, chip] of [
      ["track", "1 t", "1 / T"],
      ["removeTrack", "2", "2"],
      ["busStop", "3", "3"],
      ["busTerminal", "4", "4"],
      ["metroStation", "5", "5"],
    ]) {
      const card = screen.getByTestId(`build-item-${id}`);
      expect(card).toHaveAttribute("aria-keyshortcuts", keyShortcuts);
      expect(card.querySelector(".build-item__key")).toHaveTextContent(chip);
    }

    renderPanel({ activeBuildGroup: "zones" });
    for (const [id, key] of [
      ["residential", "1"],
      ["commercial", "2"],
      ["industrial", "3"],
      ["office", "4"],
      ["civic", "5"],
      ["park", "6"],
    ]) {
      expect(screen.getByTestId(`build-item-${id}`)).toHaveAttribute(
        "aria-keyshortcuts",
        key,
      );
    }
  });

  it("leaves items past the ninth without a badge", () => {
    renderPanel({ activeBuildGroup: "buildings" });
    expect(screen.getByTestId("build-item-clinic")).toHaveAttribute(
      "aria-keyshortcuts",
      "9",
    );
    for (const id of ["school", "parkPlaza"]) {
      const card = screen.getByTestId(`build-item-${id}`);
      expect(card).not.toHaveAttribute("aria-keyshortcuts");
      expect(card.querySelector(".build-item__key")).toBeNull();
      expect(card).not.toHaveAttribute("title");
    }
  });

  it("keeps Roads 1-6 aligned with the group's item order", () => {
    renderPanel({ activeBuildGroup: "roads" });
    for (const [id, key] of [
      ["road-twoWay", "1"],
      ["road-oneWay", "2"],
      ["road-dual", "3"],
      ["road-dualBus", "4"],
      ["compactRoundabout", "5"],
      ["standardRoundabout", "6"],
    ]) {
      expect(screen.getByTestId(`build-item-${id}`)).toHaveAttribute(
        "aria-keyshortcuts",
        key,
      );
    }
  });

  it("labels a shortcut in the card title without changing its name", () => {
    renderPanel({ activeBuildGroup: "transit" });
    const track = screen.getByRole("button", { name: "Track" });
    expect(track).toHaveAttribute("title", "Track (1 / T)");
    const removeTrack = screen.getByRole("button", { name: "Remove track" });
    expect(removeTrack).toHaveAttribute("aria-keyshortcuts", "2");
    const busStop = screen.getByRole("button", { name: "Bus Stop" });
    expect(busStop).toHaveAttribute("aria-keyshortcuts", "3");
  });

  it("shows Removing badge and copy for Remove track and underground copy for Track", () => {
    const view = renderView({
      activeBuildGroup: "transit",
      activeTool: "removeTrack",
    });
    expect(screen.getByTestId("build-item-active-badge")).toHaveTextContent(
      "Removing",
    );
    expect(screen.getByTestId("active-item-description")).toHaveTextContent(
      "Drag over metro track to take it out. Nothing on the surface changes.",
    );
    view.unmount();

    renderPanel({ activeBuildGroup: "transit", activeTool: "track" });
    expect(screen.getByTestId("active-item-description")).toHaveTextContent(
      "Underground metro track below any tile; trains follow the drawn path.",
    );
    expect(screen.getByTestId("active-item-description")).not.toHaveTextContent(
      /avoid buildings|junctions/i,
    );
  });
});

describe("BuildPanel detail view", () => {
  it("selects a leaf action exactly once", async () => {
    const props = renderPanel({ activeBuildGroup: "roads" });
    await fireEvent.click(screen.getByRole("button", { name: "Avenue" }));
    expect(props.onSelectItem).toHaveBeenCalledTimes(1);
    expect(props.onSelectItem).toHaveBeenCalledWith({
      kind: "road",
      roadPreset: "dualBidirectional",
    });
  });

  it("includes all six area actions in Zones", () => {
    renderPanel({ activeBuildGroup: "zones" });
    for (const label of [
      "Residential",
      "Commercial",
      "Industrial",
      "Office",
      "Civic",
      "Park",
    ]) {
      expect(screen.getByRole("button", { name: label })).toBeVisible();
    }
  });

  it("explains in Zones that served land builds up on its own", () => {
    const zones = renderView({ activeBuildGroup: "zones" });
    expect(screen.getByTestId("build-hint")).toHaveTextContent(
      /near a stop or station on a running line builds up on its own/,
    );
    zones.unmount();

    renderPanel({ activeBuildGroup: "roads" });
    expect(screen.queryByTestId("build-hint")).toBeNull();
  });

  it("lists all eleven Buildings flat in zone order without per-zone headings", () => {
    renderPanel({ activeBuildGroup: "buildings" });
    for (const label of [
      "Residential",
      "Commercial",
      "Industrial",
      "Office",
      "Civic",
      "Park",
    ]) {
      expect(screen.queryByRole("heading", { name: label })).toBeNull();
    }
    expect(screen.getByRole("heading", { name: "Buildings" })).toBeVisible();

    const grid = screen.getByRole("group", { name: "Buildings items" });
    const cards = within(grid).getAllByRole("button");
    expect(cards).toHaveLength(11);
    const order = [
      "smallHouse",
      "largeHouse",
      "supermarket",
      "cinema",
      "factory",
      "warehouse",
      "officeTower",
      "businessPark",
      "clinic",
      "school",
      "parkPlaza",
    ];
    expect(cards.map((card) => card.getAttribute("data-build-item"))).toEqual(
      order,
    );
    // Flattening keeps the zone order, so the first nine tiles keep 1–9.
    cards.slice(0, 9).forEach((card, index) => {
      expect(card).toHaveAttribute("aria-keyshortcuts", String(index + 1));
    });
    for (const card of cards.slice(9)) {
      expect(card).not.toHaveAttribute("aria-keyshortcuts");
      expect(card.querySelector(".build-item__key")).toBeNull();
    }
  });
});

describe("BuildPanel footer", () => {
  it("moves Rotate and the active-item explanation into the Buildings footer", () => {
    renderPanel({
      activeBuildGroup: "buildings",
      selectedBuilding: "smallHouse",
    });
    const footer = screen.getByTestId("build-footer");
    expect(footer).toContainElement(
      screen.getByRole("button", { name: /rotate building/i }),
    );
    expect(screen.queryByTestId("build-group-tip")).toBeNull();
    expect(screen.getByTestId("active-item-description")).toHaveTextContent(
      "Compact starter home.",
    );
  });

  it("shows the group placement tip instead of Rotate on Roads, Transit and Zones", () => {
    const tips = [
      [
        "roads",
        "Build on the map. Pick another road here or press 1–6. Esc stops placing.",
        ["1–6", "Esc"],
      ],
      [
        "transit",
        "Build on the map. Pick another item here or press 1–5. Esc stops placing.",
        ["1–5", "Esc"],
      ],
      [
        "zones",
        "Paint on the map. Pick another zone here or press 1–6. Esc stops painting.",
        ["1–6", "Esc"],
      ],
    ] as const;
    for (const [group, text, emphasized] of tips) {
      const view = renderView({ activeBuildGroup: group });
      const tip = screen.getByTestId("build-group-tip");
      expect(tip).toHaveTextContent(text);
      const strong = [...tip.querySelectorAll("strong")].map((node) =>
        node.textContent?.trim(),
      );
      expect(strong).toEqual(emphasized);
      expect(
        screen.queryByRole("button", { name: /rotate building/i }),
      ).toBeNull();
      view.unmount();
    }
  });

  it("shows Rotate in Transit when the armed building came from Transit", () => {
    renderPanel({
      activeBuildGroup: "transit",
      selectedBuilding: "busTerminal",
    });

    expect(
      screen.getByRole("button", { name: /rotate building/i }),
    ).toBeEnabled();
    expect(screen.queryByTestId("build-group-tip")).toBeNull();
  });

  it.each(["roads", "transit", "zones"] as const)(
    "keeps the %s placement tip when the armed building is outside the open group",
    (activeBuildGroup) => {
      renderPanel({ activeBuildGroup, selectedBuilding: "factory" });

      expect(
        screen.queryByRole("button", { name: /rotate building/i }),
      ).toBeNull();
      expect(screen.getByTestId("build-group-tip")).toBeVisible();
    },
  );

  it("explains the armed building and the group hint in the footer", () => {
    const building = renderView({
      activeBuildGroup: "buildings",
      selectedBuilding: "smallHouse",
    });
    expect(screen.getByTestId("active-item-description")).toHaveTextContent(
      "Compact starter home.",
    );
    building.unmount();

    renderPanel({ activeBuildGroup: "zones" });
    expect(screen.getByTestId("build-footer")).toContainElement(
      screen.getByTestId("build-hint"),
    );
  });

  it("exposes Rotate R only when a building is armed", () => {
    renderPanel({ activeBuildGroup: "buildings" });
    const disabledRotate = screen.getByRole("button", {
      name: /rotate building/i,
    });
    expect(disabledRotate).toBeDisabled();
    expect(disabledRotate).not.toHaveAttribute("aria-keyshortcuts");
    expect(disabledRotate).not.toHaveAttribute("title");
    expect(disabledRotate.querySelector(".shortcut-chip")).toBeNull();
    renderPanel({
      activeBuildGroup: "buildings",
      selectedBuilding: "smallHouse",
    });
    const enabledRotate = screen
      .getAllByRole("button", { name: /rotate building/i })
      .at(-1)!;
    expect(enabledRotate).toBeEnabled();
    expect(enabledRotate).toHaveAccessibleName(
      "Rotate building, current rotation 0 degrees",
    );
    expect(enabledRotate.querySelector(".rotate-value")).toHaveTextContent(
      "0°",
    );
    expect(enabledRotate).toHaveAttribute("aria-keyshortcuts", "r");
    expect(enabledRotate).toHaveAttribute("title", "Rotate (R)");
    expect(enabledRotate.querySelector(".shortcut-chip")).toHaveTextContent(
      "R",
    );
  });
});

describe("BuildPanel armed-building facts", () => {
  it("summarizes an armed residential building outside the leaf grid", () => {
    renderPanel({
      activeBuildGroup: "buildings",
      selectedBuilding: "smallHouse",
    });
    expect(screen.getByTestId("armed-building-facts")).toHaveTextContent(
      "2 × 1 · $4,000 · 4 residents · Residential zone",
    );
  });

  it("shows the current rotated footprint", () => {
    renderPanel({
      activeBuildGroup: "buildings",
      selectedBuilding: "smallHouse",
      buildingRotation: 90,
    });
    expect(screen.getByTestId("armed-building-facts")).toHaveTextContent(
      "1 × 2 · $4,000 · 4 residents · Residential zone",
    );
  });

  it("hides the price of an armed paid building in Creative", () => {
    renderPanel({
      activeBuildGroup: "buildings",
      selectedBuilding: "smallHouse",
      economyPreset: "creative",
    });
    const facts = screen.getByTestId("armed-building-facts");
    expect(facts).toHaveTextContent("2 × 1 · Free · 4 residents");
    expect(facts).toHaveTextContent("Residential zone");
    expect(facts.textContent).not.toContain("$");
  });

  it("summarizes office jobs, the standard shift pattern and the zone", () => {
    renderPanel({
      activeBuildGroup: "buildings",
      selectedBuilding: "officeTower",
    });
    const facts = screen.getByTestId("armed-building-facts");
    expect(facts).toHaveTextContent("2 × 2 · $18,000 · 4 jobs · Office zone");
    expect(facts).toHaveTextContent(BUILDING_CATALOG.officeTower.workPattern!);
  });

  it("summarizes factory jobs, the early/late shift pattern and the zone", () => {
    renderPanel({
      activeBuildGroup: "buildings",
      selectedBuilding: "factory",
    });
    const facts = screen.getByTestId("armed-building-facts");
    expect(facts).toHaveTextContent(
      "3 × 2 · $16,000 · 6 jobs · Industrial zone",
    );
    expect(facts).toHaveTextContent(BUILDING_CATALOG.factory.workPattern!);
  });

  it("omits the capacity segment and zone cue for a transit building", () => {
    renderPanel({
      activeBuildGroup: "transit",
      selectedBuilding: "busTerminal",
    });
    const facts = screen.getByTestId("armed-building-facts");
    expect(facts).toHaveTextContent("3 × 2 · $12,000");
    expect(facts).not.toHaveTextContent("jobs");
    expect(facts).not.toHaveTextContent("residents");
    expect(facts).not.toHaveTextContent("zone");
  });

  it("keeps the long schedule prose out of the leaf buttons", () => {
    renderPanel({
      activeBuildGroup: "buildings",
      selectedBuilding: "factory",
    });
    const leafButton = screen.getByTestId("build-item-factory");
    expect(leafButton).not.toHaveTextContent("05:30");
    expect(leafButton).not.toHaveTextContent("19:30");
  });
});
