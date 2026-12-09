import { describe, expect, it } from "vitest";
import { findDuplicateCityName } from "../../src/domain/cityName";

describe("city names", () => {
  it("treats canonically equivalent Unicode spellings as duplicates", () => {
    const existing = { id: "city-1", name: "Café" };

    expect(findDuplicateCityName("Cafe\u0301", [existing])).toBe(existing);
  });
});
