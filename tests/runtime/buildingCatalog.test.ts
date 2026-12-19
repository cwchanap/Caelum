import { describe, expect, it } from "vitest";

import { BUILDING_CATALOG } from "../../src/domain/catalog/buildings";
import {
  METRO_TRAIN_COST,
  METRO_TRAIN_DAILY_COST,
} from "../../src/domain/catalog/transit";

describe("building capacity catalog", () => {
  it("pins resident and job capacities for every catalog entry", () => {
    const expected: Record<
      string,
      { residentCapacity: number; jobCapacity: number }
    > = {
      busStop: { residentCapacity: 0, jobCapacity: 0 },
      busTerminal: { residentCapacity: 0, jobCapacity: 0 },
      metroStation: { residentCapacity: 0, jobCapacity: 0 },
      smallHouse: { residentCapacity: 4, jobCapacity: 0 },
      largeHouse: { residentCapacity: 10, jobCapacity: 0 },
      supermarket: { residentCapacity: 0, jobCapacity: 4 },
      cinema: { residentCapacity: 0, jobCapacity: 6 },
      factory: { residentCapacity: 0, jobCapacity: 6 },
      warehouse: { residentCapacity: 0, jobCapacity: 6 },
      officeTower: { residentCapacity: 0, jobCapacity: 4 },
      businessPark: { residentCapacity: 0, jobCapacity: 6 },
      clinic: { residentCapacity: 0, jobCapacity: 4 },
      school: { residentCapacity: 0, jobCapacity: 6 },
      parkPlaza: { residentCapacity: 0, jobCapacity: 4 },
    };

    expect(Object.keys(BUILDING_CATALOG).sort()).toEqual(
      Object.keys(expected).sort(),
    );

    for (const [type, capacities] of Object.entries(expected)) {
      expect(
        BUILDING_CATALOG[type as keyof typeof BUILDING_CATALOG],
      ).toMatchObject(capacities);
    }
  });

  it("pins the stop and station prices displayed beside the cursor", () => {
    expect(BUILDING_CATALOG.busStop.cost).toBe(2_000);
    expect(BUILDING_CATALOG.metroStation.cost).toBe(25_000);
    // Display-only mirrors of Rust transit.rs::METRO_COST and
    // operating_cost.rs::METRO_DAILY_OPERATING_COST; Rust stays
    // authoritative on every charge.
    expect(METRO_TRAIN_COST).toBe(50_000);
    expect(METRO_TRAIN_DAILY_COST).toBe(2_500);
  });

  it("pins exact player-facing pattern copy for featured workplaces", () => {
    expect(BUILDING_CATALOG.officeTower.workPattern).toBe(
      "Standard · 07:00–09:00 starts, 17:00–19:00 returns",
    );
    expect(BUILDING_CATALOG.factory.workPattern).toBe(
      "Early / late · 05:30–07:00 or 10:00–11:30 starts; 15:00–16:30 or 19:30–21:00 returns",
    );
    expect(BUILDING_CATALOG.warehouse.workPattern).toBeUndefined();
  });
});
