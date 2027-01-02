import type {
  AreaKind,
  BuildingType,
  RoadPreset,
  RoundaboutSize,
  Tool,
} from "../types";
import { AREA_KINDS, AREA_LABELS } from "./areas";
import { BUILDING_CATALOG } from "./buildings";
import { METRO_TRAIN_COST, METRO_TRAIN_DAILY_COST } from "./transit";

export type BuildGroup = "roads" | "transit" | "zones" | "buildings";

export type BuildItemAction =
  | { kind: "road"; roadPreset: RoadPreset }
  | { kind: "roundabout"; size: RoundaboutSize }
  | { kind: "track" }
  | { kind: "removeTrack" }
  | { kind: "tool"; tool: Extract<Tool, "busStop" | "metroStation"> }
  | { kind: "area"; area: AreaKind }
  | { kind: "building"; building: BuildingType };

export interface BuildMenuItem {
  id: string;
  label: string;
  description: string;
  /** Creative wording for descriptions that quote a price in Standard;
   *  absent when the description is already nonfinancial. */
  creativeDescription?: string;
  /** Display-only nominal hint; Rust and the cursor preview stay authoritative. */
  cost: BuildItemCost;
  /** Display-only vehicle quote (purchase price plus daily running cost)
   *  for items whose rolling stock costs money; the caller formats it with
   *  `formatQuote` and Rust stays authoritative on every charge. */
  vehicleCost?: { purchase: number; daily: number };
  action: BuildItemAction;
}

export type BuildItemCost =
  | { amount: number; unit: "each" | "perTile" }
  | "free";

export interface BuildMenuSection {
  id: string;
  label: string | null;
  items: BuildMenuItem[];
}

export interface BuildMenuGroup {
  id: BuildGroup;
  label: string;
  sections: BuildMenuSection[];
  hint?: string;
}

const buildingDescriptions: Record<BuildingType, string> = {
  busStop: "Buses pick up and drop off passengers here.",
  busTerminal: "Bus interchange with room for several routes.",
  metroStation: "Metro platform served by running track lines.",
  smallHouse: "Compact starter home.",
  largeHouse: "Family home with room to grow.",
  supermarket: "Neighbourhood shop.",
  cinema: "Entertainment venue.",
  factory: "Industrial workplace with early and late shifts.",
  warehouse: "Freight depot.",
  officeTower: "Downtown office tower.",
  businessPark: "Low-rise office park.",
  clinic: "Civic health centre.",
  school: "Civic school.",
  parkPlaza: "Green public plaza.",
};

const buildingCost = (building: BuildingType): BuildItemCost => ({
  amount: BUILDING_CATALOG[building].cost,
  unit: "each",
});

/** Per-tile price of a street. The Street item's cost and the Avenue copy's
 *  widening quote ("Drag along a street to widen it for $100/tile") both read
 *  this one constant so the two can never drift apart. */
export const STREET_TILE_COST = 100;

/** Per-tile price of adding bus lanes to an avenue that is there already. */
export const BUS_LANES_TILE_COST = 100;

/** Road type names shared by the Build items and the cursor chip, which says
 *  what a stroke will build rather than which preset is armed. */
export const ROAD_TYPE_NAMES: Record<RoadPreset, string> = {
  twoWay: "Street",
  oneWay: "One-way street",
  dualBidirectional: "Avenue",
  dualBus: "Avenue + bus lanes",
};

/** How many tiles a stroke of each road type covers side by side. */
export const ROAD_WIDTH_TILES: Record<RoadPreset, number> = {
  twoWay: 1,
  oneWay: 1,
  dualBidirectional: 2,
  dualBus: 2,
};

const buildingItem = (building: BuildingType): BuildMenuItem => ({
  id: building,
  label: BUILDING_CATALOG[building].label,
  description: buildingDescriptions[building],
  cost: buildingCost(building),
  action: { kind: "building", building },
});

const transitBuildingItem = (
  tool: Extract<Tool, "busStop" | "metroStation">,
): BuildMenuItem => ({
  id: tool,
  label: BUILDING_CATALOG[tool].label,
  description:
    tool === "metroStation"
      ? `${buildingDescriptions.metroStation} Trains {vehiclePrice} each, plus {vehicleDailyCost} a day. Deploy the full fleet to start service.`
      : buildingDescriptions[tool],
  // Creative keeps the price-free station wording; the Standard text above
  // carries the vehicle placeholders itemDescription fills from caller
  // quotes, the same way {price} works.
  ...(tool === "metroStation"
    ? {
        creativeDescription: buildingDescriptions.metroStation,
        vehicleCost: {
          purchase: METRO_TRAIN_COST,
          daily: METRO_TRAIN_DAILY_COST,
        },
      }
    : {}),
  cost: buildingCost(tool),
  action: { kind: "tool", tool },
});

const areaSections: BuildMenuSection[] = AREA_KINDS.map((area) => ({
  id: area,
  label: AREA_LABELS[area],
  items: Object.values(BUILDING_CATALOG)
    .filter((definition) => definition.allowedArea === area)
    .map((definition) => buildingItem(definition.type)),
}));

const zoneDescriptions: Record<AreaKind, string> = {
  residential: "Homes grow here once a running line serves the land.",
  commercial: "Shops and supermarkets grow on served land.",
  industrial:
    "Factories grow on served land; warehouses can be placed by hand.",
  office: "Offices grow on served land.",
  civic: "Clinics and schools can be placed here by hand.",
  park: "Park land; park plazas build here.",
};

export const BUILD_GROUPS: BuildMenuGroup[] = [
  {
    id: "roads",
    label: "Roads",
    sections: [
      {
        id: "roads",
        label: null,
        items: [
          {
            id: "road-twoWay",
            label: ROAD_TYPE_NAMES.twoWay,
            description: "Two-way street with one lane each way.",
            cost: { amount: STREET_TILE_COST, unit: "perTile" },
            action: { kind: "road", roadPreset: "twoWay" },
          },
          {
            id: "road-oneWay",
            label: ROAD_TYPE_NAMES.oneWay,
            description:
              "Two lanes in one direction. Traffic follows the drag.",
            cost: { amount: STREET_TILE_COST, unit: "perTile" },
            action: { kind: "road", roadPreset: "oneWay" },
          },
          {
            id: "road-dual",
            label: ROAD_TYPE_NAMES.dualBidirectional,
            description: `Main road with two lanes each way. Traffic moves about 1.6 times as fast as on a street. Drag along a street to widen it for $${STREET_TILE_COST}/tile.`,
            creativeDescription:
              "Main road with two lanes each way. Traffic moves about 1.6 times as fast as on a street. Drag along a street to widen it.",
            cost: { amount: 200, unit: "perTile" },
            action: { kind: "road", roadPreset: "dualBidirectional" },
          },
          {
            id: "road-dualBus",
            label: ROAD_TYPE_NAMES.dualBus,
            description: `Avenue with a bus lane each way. Buses skip the traffic; cars have half the room. Drag along an avenue to add the lanes for $${BUS_LANES_TILE_COST}/tile.`,
            creativeDescription:
              "Avenue with a bus lane each way. Buses skip the traffic; cars have half the room. Drag along an avenue to add the lanes.",
            cost: { amount: 300, unit: "perTile" },
            action: { kind: "road", roadPreset: "dualBus" },
          },
          {
            id: "compactRoundabout",
            label: "Compact Roundabout",
            description: "Compact 2 × 2 roundabout for tight junctions.",
            cost: { amount: 1_000, unit: "each" },
            action: { kind: "roundabout", size: "compact2x2" },
          },
          {
            id: "standardRoundabout",
            label: "Standard Roundabout",
            description: "Standard 3 × 3 roundabout for busier crossings.",
            cost: { amount: 2_000, unit: "each" },
            action: { kind: "roundabout", size: "standard3x3" },
          },
        ],
      },
    ],
  },
  {
    id: "transit",
    label: "Transit",
    sections: [
      {
        id: "transit",
        label: null,
        items: [
          {
            id: "track",
            label: "Track",
            description:
              "Underground metro track below any tile; trains follow the drawn path.",
            cost: { amount: 500, unit: "perTile" },
            action: { kind: "track" },
          },
          {
            id: "removeTrack",
            label: "Remove track",
            description:
              "Drag over metro track to take it out. Nothing on the surface changes.",
            cost: "free",
            action: { kind: "removeTrack" },
          },
          transitBuildingItem("busStop"),
          buildingItem("busTerminal"),
          transitBuildingItem("metroStation"),
        ],
      },
    ],
  },
  {
    id: "zones",
    label: "Zones",
    sections: [
      {
        id: "zones",
        label: null,
        items: AREA_KINDS.map((area) => ({
          id: area,
          label: AREA_LABELS[area],
          description: zoneDescriptions[area],
          cost: "free" as const,
          action: { kind: "area" as const, area },
        })),
      },
    ],
    hint: "Residential, commercial, office and industrial land near a stop or station on a running line builds up on its own every six hours. Homes grow while there are spare jobs, and workplaces while there are spare workers.",
  },
  {
    id: "buildings",
    label: "Buildings",
    sections: [
      {
        id: "buildings",
        label: null,
        items: areaSections.flatMap((section) => section.items),
      },
    ],
  },
];

export function findBuildGroup(id: BuildGroup | null): BuildMenuGroup | null {
  return id === null
    ? null
    : (BUILD_GROUPS.find((group) => group.id === id) ?? null);
}

export function buildGroupItems(group: BuildMenuGroup): BuildMenuItem[] {
  return group.sections.flatMap((section) => section.items);
}

/** Mode-aware item description shared by the selected footer and the card's
 *  aria description, so the priced dual-lane quote never leaks into Creative
 *  and the two surfaces never diverge. `price` is the item's own
 *  `formatQuote` text passed by the caller (`null` in Creative); Standard
 *  descriptions embed it as `{price}` so the wording can never drift from the
 *  catalog cost or the central formatting policy. `vehicle` carries the
 *  item's `vehicleCost` quotes the same way for the `{vehiclePrice}` and
 *  `{vehicleDailyCost}` slots. */
export function itemDescription(
  item: BuildMenuItem,
  price: string | null,
  vehicle: { price: string; dailyCost: string } | null = null,
): string {
  const text =
    price === null
      ? (item.creativeDescription ?? item.description)
      : vehicle === null
        ? item.description.replace("{price}", price)
        : item.description
            .replace("{price}", price)
            .replace("{vehiclePrice}", vehicle.price)
            .replace("{vehicleDailyCost}", vehicle.dailyCost);
  // Dev/test guard: a `{placeholder}` that survives substitution means a
  // caller skipped a quote the description needs; production keeps the
  // literal passthrough, matching assertNever's dev-throw precedent.
  if (import.meta.env.DEV && /\{[a-zA-Z]\w*\}/.test(text)) {
    throw new Error(`itemDescription: unfilled placeholder in ${item.id}`);
  }
  return text;
}
