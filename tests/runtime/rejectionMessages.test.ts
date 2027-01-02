import { describe, expect, it } from "vitest";
import {
  cityLoadFailureCopy,
  placementFailureReason,
  rejectionMessage,
  routeFailureGuidance,
  workingSaveErrorMessage,
  warningMessage,
} from "../../src/runtime/rejectionMessages";
import type { GameplayRejection } from "../../src/domain/types";
import type { GameplayWarning } from "../../src/runtime/backend/types";

describe("rejectionMessage", () => {
  it("maps vehiclesOccupied with mode-neutral copy", () => {
    const rejection = {
      code: "vehiclesOccupied",
      context: gameplayRejectionContext(),
    } satisfies GameplayRejection;

    expect(rejectionMessage(rejection)).toBe(
      "Every removable vehicle on this line has riders.",
    );
  });

  it("maps oneWayParallelTooClose", () => {
    const rejection = {
      code: "oneWayParallelTooClose",
      context: gameplayRejectionContext(),
    } satisfies GameplayRejection;

    expect(rejectionMessage(rejection)).toBe(
      "Keep parallel one-way streets at least 3 tiles apart.",
    );
  });

  it("maps roadDirectionNeedsStraightRoad", () => {
    const rejection = {
      code: "roadDirectionNeedsStraightRoad",
      context: gameplayRejectionContext(),
    } satisfies GameplayRejection;

    expect(rejectionMessage(rejection)).toBe(
      "Only straight roads can be one-way.",
    );
  });

  it("maps a zone mismatch to the zoning guidance", () => {
    const rejection = {
      code: "buildingRequiresMatchingZone",
      context: gameplayRejectionContext(),
    } satisfies GameplayRejection;

    expect(rejectionMessage(rejection)).toBe(
      "Buildings need zoned land. Paint a matching zone here first.",
    );
  });

  it("names the needed and found zones on a wrong-zone rejection", () => {
    const rejection = {
      code: "buildingRequiresMatchingZone",
      context: {
        ...gameplayRejectionContext(),
        buildingType: "factory",
        requiredArea: "industrial",
        foundArea: "residential",
      },
    } satisfies GameplayRejection;

    expect(rejectionMessage(rejection)).toBe(
      "A factory needs Industrial land. Paint an Industrial zone here first, or pick a home for Residential land.",
    );
  });

  it("uses an before vowel-initial building and zone names", () => {
    const rejection = {
      code: "buildingRequiresMatchingZone",
      context: {
        ...gameplayRejectionContext(),
        buildingType: "officeTower",
        requiredArea: "office",
        foundArea: "civic",
      },
    } satisfies GameplayRejection;

    expect(rejectionMessage(rejection)).toBe(
      "An office tower needs Office land. Paint an Office zone here first, or pick a clinic or school for Civic land.",
    );
  });

  it.each([
    ["residential", "a home", "Residential"],
    ["commercial", "a shop or cinema", "Commercial"],
    ["industrial", "a factory or warehouse", "Industrial"],
    ["office", "an office", "Office"],
    ["civic", "a clinic or school", "Civic"],
    ["park", "a park plaza", "Park"],
  ] as const)(
    "suggests %s land with its matching building",
    (foundArea, suggestion, label) => {
      const rejection = {
        code: "buildingRequiresMatchingZone",
        context: {
          ...gameplayRejectionContext(),
          buildingType: "factory",
          requiredArea: "industrial",
          foundArea,
        },
      } satisfies GameplayRejection;

      expect(rejectionMessage(rejection)).toBe(
        `A factory needs Industrial land. Paint an Industrial zone here first, or pick ${suggestion} for ${label} land.`,
      );
    },
  );

  it("keeps the generic zoning guidance when the footprint is unzoned", () => {
    const rejection = {
      code: "buildingRequiresMatchingZone",
      context: {
        ...gameplayRejectionContext(),
        buildingType: "factory",
        requiredArea: "industrial",
      },
    } satisfies GameplayRejection;

    expect(rejectionMessage(rejection)).toBe(
      "Buildings need zoned land. Paint a matching zone here first.",
    );
  });

  it("maps stopMustBeBesideRoad to the on-road stop guidance", () => {
    const rejection = {
      code: "stopMustBeBesideRoad",
      context: gameplayRejectionContext(),
    } satisfies GameplayRejection;

    expect(rejectionMessage(rejection)).toBe(
      "Place stops beside a road, not on it.",
    );
  });

  it.each([
    ["nothingToUndo", "There is nothing to undo."],
    ["undoExpired", "Too much time has passed to undo that build."],
    ["undoConflict", "That build can't be undone."],
  ] as const)("maps undo rejection %s to player copy", (code, expected) => {
    const rejection = {
      code,
      context: gameplayRejectionContext(),
    } satisfies GameplayRejection;

    expect(rejectionMessage(rejection)).toBe(expected);
  });

  it("names the dependent route in an undoConflict", () => {
    const rejection = {
      code: "undoConflict",
      context: { ...gameplayRejectionContext(), routeId: "route-001" },
    } satisfies GameplayRejection;

    expect(rejectionMessage(rejection)).toBe(
      "route-001 would lose its connection, so that build can't be undone.",
    );
  });

  it("names the blocking tile in an undoConflict", () => {
    const rejection = {
      code: "undoConflict",
      context: { ...gameplayRejectionContext(), point: { x: 0, y: 3 } },
    } satisfies GameplayRejection;

    expect(rejectionMessage(rejection)).toBe(
      "Newer construction blocks that build's site at (0, 3), so it can't be undone.",
    );
  });

  it.each([
    ["busStop", "A stop is in the way.", "Stop in the way"],
    ["building", "A building is in the way.", "Building in the way"],
    ["roundabout", "A roundabout is in the way.", "Roundabout in the way"],
    [
      "differentRoad",
      "A different road is already here. Demolish it first.",
      "Different road here",
    ],
    ["water", "You can't build on water.", "Can't build on water"],
    [
      "station",
      "Demolish the station before removing its track.",
      "Demolish station first",
    ],
  ] as const)(
    "names %s as what blocked a build, whatever the rejection code",
    (blockedReason, message, hoverReason) => {
      for (const code of [
        "blockedTile",
        "blockedFootprint",
        "invalidRoadStroke",
        "invalidTrackStroke",
      ] as const) {
        const rejection = {
          code,
          context: { ...gameplayRejectionContext(), blockedReason },
        } satisfies GameplayRejection;
        expect(rejectionMessage(rejection)).toBe(message);
        expect(placementFailureReason(rejection)).toBe(hoverReason);
      }
    },
  );

  it("keeps the generic tile copy for other blocks", () => {
    for (const code of ["blockedTile", "blockedFootprint"] as const) {
      const rejection = {
        code,
        context: gameplayRejectionContext(),
      } satisfies GameplayRejection;

      expect(rejectionMessage(rejection)).toBe("That tile is blocked.");
    }
  });

  it("maps noRoomToNarrow to the widening guidance", () => {
    const rejection = {
      code: "noRoomToNarrow",
      context: gameplayRejectionContext(),
    } satisfies GameplayRejection;

    expect(rejectionMessage(rejection)).toBe(
      "The avenue doesn't fit the road here. Widen at least 3 tiles in a row.",
    );
  });
});

describe("placementFailureReason", () => {
  function rejection(
    code: GameplayRejection["code"],
    context: GameplayRejection["context"] = gameplayRejectionContext(),
  ): GameplayRejection {
    return { code, context };
  }

  it.each([
    ["insufficientBudget", {}, "Not enough money"],
    ["outOfBounds", {}, "Outside the map"],
    ["blockedFootprint", {}, "Tile is blocked"],
    ["blockedTile", {}, "Tile is blocked"],
    ["stopMustBeBesideRoad", {}, "Place beside a road, not on it"],
    ["trackRequired", {}, "Needs metro track"],
    ["stationNeedsEmptyLand", {}, "Not on a road"],
    ["nodeAlreadyExists", {}, "Station already here"],
    ["noRoadAccess", {}, "Needs a connected road nearby"],
  ] as const)("maps %s to its hover reason", (code, context, expected) => {
    expect(placementFailureReason(rejection(code, context))).toBe(expected);
  });

  it("maps stationNeedsEmptyLand to its full sentence", () => {
    expect(rejectionMessage(rejection("stationNeedsEmptyLand"))).toBe(
      "Place the station on empty land, not on a road.",
    );
  });

  it("names the required zone on a zone mismatch", () => {
    expect(
      placementFailureReason(
        rejection("buildingRequiresMatchingZone", {
          ...gameplayRejectionContext(),
          requiredArea: "industrial",
        }),
      ),
    ).toBe("Needs Industrial zone");
  });

  it("falls back to a generic zone reason without context", () => {
    expect(
      placementFailureReason(rejection("buildingRequiresMatchingZone")),
    ).toBe("Needs matching zone");
  });
});

describe("workingSaveErrorMessage", () => {
  it.each([
    [{ kind: "busy" } as const, "Another city action is already in progress."],
    [{ kind: "unavailable" } as const, "City storage is unavailable."],
    [{ kind: "noActiveCity" } as const, "No city is active."],
    [
      { kind: "switchSaveFailed" } as const,
      "Couldn't save the current city, so nothing was switched.",
    ],
    [{ kind: "emptyName" } as const, "Name your city."],
    [
      { kind: "duplicateName", name: "Active City" } as const,
      "You already have a city called Active City. Pick another name.",
    ],
    [
      {
        kind: "sandbox",
        error: { code: "unknownTemplateId", context: {} },
      } as const,
      "Could not create that city setup.",
    ],
    [
      { kind: "backend", error: { code: "hostFailure" } } as const,
      "Could not apply the city state.",
    ],
    [
      {
        kind: "loadFailed",
        error: { operation: "readCity", code: "failed" },
      } as const,
      "Could not load that city.",
    ],
    [
      { kind: "loadFailed", error: { code: "hostFailure" } } as const,
      "Could not apply the city state.",
    ],
  ])("maps working-save error %o to player copy", (error, message) => {
    expect(workingSaveErrorMessage(error)).toBe(message);
  });

  it("maps create-store failure without exposing diagnostics", () => {
    const message = workingSaveErrorMessage({
      kind: "store",
      error: {
        operation: "createCity",
        code: "failed",
        diagnostic: "QuotaExceededError: private browser detail",
      },
    });

    expect(message).toBe("Could not save the new city.");
    expect(message).not.toContain("QuotaExceededError");
  });

  it.each([
    ["listCities", "Could not load the city list."],
    ["readCity", "Could not load that city."],
    ["createCity", "Could not save the new city."],
    ["updateCity", "Could not save the city."],
    ["renameCity", "Could not rename the city."],
    ["deleteCity", "Could not delete the city."],
  ] as const)("maps %s store errors", (operation, expected) => {
    expect(
      workingSaveErrorMessage({
        kind: "store",
        error: { operation, code: "failed" },
      }),
    ).toBe(expected);
  });
});

describe("cityLoadFailureCopy", () => {
  const damagedDetail =
    "This save was made by an older version of Caelum, or it is damaged. Your other cities are still available. Delete Harbour or open another city.";

  it.each(["unsupportedSchema", "invalidSnapshot"] as const)(
    "explains a %s save as older or damaged without exposing diagnostics",
    (code) => {
      const copy = cityLoadFailureCopy("Harbour", {
        code,
        diagnostic: "private host detail",
      });

      expect(copy).toEqual({
        title: "Harbour couldn't be opened",
        detail: damagedDetail,
      });
      expect(copy.detail).not.toContain("private host detail");
    },
  );

  it("keeps a store read failure neutral", () => {
    expect(
      cityLoadFailureCopy("Harbour", {
        operation: "readCity",
        code: "notFound",
        cityId: "city-harbour",
        diagnostic: "private store detail",
      }),
    ).toEqual({
      title: "Harbour couldn't be opened",
      detail: "The save couldn't be read. Delete Harbour or open another city.",
    });
  });

  it("keeps a host open failure neutral", () => {
    expect(
      cityLoadFailureCopy("Harbour", {
        code: "hostFailure",
        diagnostic: "private host detail",
      }),
    ).toEqual({
      title: "Harbour couldn't be opened",
      detail:
        "The save couldn't be opened. Delete Harbour or open another city.",
    });
  });
});

describe("routeFailureGuidance", () => {
  it("guides roadCut with the drag-across-the-gap copy", () => {
    expect(
      routeFailureGuidance("roadCut", {
        isLoopClosing: true,
        legKind: "service",
      }),
    ).toBe(
      "The road is cut. A road tile is missing on this leg. Drag a road across the gap to reconnect it.",
    );
  });

  it("guides oneWayNoReturn ahead of the loop-close fallback", () => {
    expect(
      routeFailureGuidance("oneWayNoReturn", {
        isLoopClosing: true,
        legKind: "service",
      }),
    ).toBe(
      "One-way streets block this leg. Add a turnaround, a roundabout or a two-way road.",
    );
  });

  it("guides noLegalTurnaround", () => {
    expect(
      routeFailureGuidance("noLegalTurnaround", {
        isLoopClosing: false,
        legKind: "service",
      }),
    ).toBe("No legal U-turn here; add a junction or roundabout.");
  });

  it("guides networkDisconnected for a loop-closing leg", () => {
    expect(
      routeFailureGuidance("networkDisconnected", {
        isLoopClosing: true,
        legKind: "service",
      }),
    ).toBe("Loop can't close here; remove a stop or switch to Shuttle.");
  });

  it("guides networkDisconnected for a terminal reversal leg", () => {
    expect(
      routeFailureGuidance("networkDisconnected", {
        isLoopClosing: false,
        legKind: "terminalReversal",
      }),
    ).toBe("No turnaround path here; add a junction or roundabout nearby.");
  });

  it("guides networkDisconnected fallback for a non-loop service leg", () => {
    expect(
      routeFailureGuidance("networkDisconnected", {
        isLoopClosing: false,
        legKind: "service",
      }),
    ).toBe("Roads not connected between these stops.");
  });

  it("guides noRoadAccess", () => {
    expect(
      routeFailureGuidance("noRoadAccess", {
        isLoopClosing: false,
        legKind: "service",
      }),
    ).toBe("Stop has no adjacent road.");
  });

  it("guides noLegalEntryHeading", () => {
    expect(
      routeFailureGuidance("noLegalEntryHeading", {
        isLoopClosing: false,
        legKind: "service",
      }),
    ).toBe("Road direction doesn't allow serving this stop here.");
  });

  it("guides noLegalExitHeading", () => {
    expect(
      routeFailureGuidance("noLegalExitHeading", {
        isLoopClosing: false,
        legKind: "service",
      }),
    ).toBe("Road direction doesn't allow serving this stop here.");
  });

  it("guides missingNode", () => {
    expect(
      routeFailureGuidance("missingNode", {
        isLoopClosing: false,
        legKind: "service",
      }),
    ).toBe("Restore the missing node at its former location.");
  });
});

describe("warningMessage", () => {
  const baseContext = gameplayRejectionContext();

  it("formats existingBrokenLeg", () => {
    const warning: GameplayWarning = {
      code: "existingBrokenLeg",
      context: baseContext,
    };
    expect(warningMessage(warning)).toBe(
      "This leg was already disconnected in the saved route.",
    );
  });

  it("formats tilesBlocked with the footprint count", () => {
    const warning: GameplayWarning = {
      code: "tilesBlocked",
      context: {
        ...baseContext,
        footprint: [
          { x: 3, y: 2 },
          { x: 4, y: 2 },
        ],
      },
    };
    expect(warningMessage(warning)).toBe("2 tiles blocked");
  });

  it("says water when it is what blocked the tiles", () => {
    const warning: GameplayWarning = {
      code: "tilesBlocked",
      context: {
        ...baseContext,
        blockedReason: "water",
        footprint: [
          { x: 1, y: 30 },
          { x: 0, y: 30 },
        ],
      },
    };
    expect(warningMessage(warning)).toBe(
      "Can't build on water, 2 tiles skipped",
    );
  });

  it("formats a single blocked tile without plural", () => {
    const warning: GameplayWarning = {
      code: "tilesBlocked",
      context: { ...baseContext, footprint: [{ x: 3, y: 2 }] },
    };
    expect(warningMessage(warning)).toBe("1 tile blocked");
  });

  it("formats tilesUnaffordable with the footprint count", () => {
    const warning: GameplayWarning = {
      code: "tilesUnaffordable",
      context: {
        ...baseContext,
        footprint: Array.from({ length: 11 }, (_, index) => ({
          x: index + 1,
          y: 0,
        })),
      },
    };
    expect(warningMessage(warning)).toBe("Not enough money, 11 tiles skipped");
  });

  it("formats routeWillReroute", () => {
    const warning: GameplayWarning = {
      code: "routeWillReroute",
      context: baseContext,
    };
    expect(warningMessage(warning)).toBe("This will reroute the saved path.");
  });

  it("formats routeWillBreak", () => {
    const warning: GameplayWarning = {
      code: "routeWillBreak",
      context: baseContext,
    };
    expect(warningMessage(warning)).toBe("This will break the saved route.");
  });
});

function gameplayRejectionContext(): GameplayRejection["context"] {
  return { affectedRouteIds: [] };
}

describe("assertNever fallbacks", () => {
  // In DEV (vitest), assertNever throws so unrecognized codes surface
  // immediately as Rust/TS enum drift rather than silently degrading.
  it("rejectionMessage throws on an unrecognized rejection code in DEV", () => {
    expect(() =>
      rejectionMessage({
        code: "unknownCode" as unknown as GameplayRejection["code"],
        context: gameplayRejectionContext(),
      }),
    ).toThrow("Unhandled rejection code");
  });

  it("warningMessage throws on an unrecognized warning code in DEV", () => {
    expect(() =>
      warningMessage({
        code: "unknownCode" as unknown as GameplayWarning["code"],
        context: gameplayRejectionContext(),
      }),
    ).toThrow("Unhandled warning code");
  });
});
