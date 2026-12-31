import { describe, expect, it } from "vitest";
import { continueCity } from "../../src/ui/lastPlayedCity";
import type { CitySummary } from "../../src/persistence/citySaveStore";

function city(id: string, savedAt: string, name = id): CitySummary {
  return {
    id,
    name,
    createdAt: "2026-08-01T00:00:00.000Z",
    templateId: "crossroads",
    savedAt,
    chapter: null,
  };
}

// Deliberately unsorted: newest savedAt first in the array would hide a
// helper that relies on input order instead of sortCitySummaries.
const CITIES = [
  city("city-mid", "2026-08-10T10:00:00.000Z", "Midtown"),
  city("city-new", "2026-08-12T10:00:00.000Z", "Newtown"),
  city("city-old", "2026-08-08T10:00:00.000Z", "Oldtown"),
];

describe("continueCity", () => {
  it("prefers the last-played city when it is still eligible", () => {
    expect(continueCity(CITIES, "city-mid", new Set())).toMatchObject({
      id: "city-mid",
    });
  });

  it("skips a failed last-played city for the newest eligible city", () => {
    expect(
      continueCity(CITIES, "city-new", new Set(["city-new"])),
    ).toMatchObject({ id: "city-mid" });
  });

  it("uses the newest eligible city when the preference is absent or stale", () => {
    expect(continueCity(CITIES, null, new Set())).toMatchObject({
      id: "city-new",
    });
    expect(continueCity(CITIES, "city-gone", new Set())).toMatchObject({
      id: "city-new",
    });
  });

  it("excludes every failed city before sorting", () => {
    expect(
      continueCity(CITIES, null, new Set(["city-new", "city-mid"])),
    ).toMatchObject({ id: "city-old" });
  });

  it("returns null when every listed city failed to open", () => {
    expect(
      continueCity(
        CITIES,
        "city-new",
        new Set(["city-new", "city-mid", "city-old"]),
      ),
    ).toBeNull();
  });

  it("returns null for an empty city list", () => {
    expect(continueCity([], "city-new", new Set())).toBeNull();
  });
});
