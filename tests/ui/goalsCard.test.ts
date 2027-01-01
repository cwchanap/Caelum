import { fireEvent, render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import GoalsCard from "../../src/components/GoalsCard.svelte";
import { WEST_END_CHAPTER } from "../../src/domain/catalog/chapters";
import type { ChapterState } from "../../src/domain/types";

// jsdom ships no ResizeObserver; Svelte's bind:offsetHeight only needs a
// mountable one to track the measured card height.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

const CHAPTER: ChapterState = {
  id: "westEnd",
  goals: [
    { kind: "streets", met: false, value: 2, target: 3 },
    { kind: "residents", met: true, value: 80, target: 80 },
    { kind: "transitShare", met: true, value: 55, target: 50 },
  ],
  finished: false,
  growthWaitingForJobs: false,
};

function renderCard(
  options: {
    chapter?: ChapterState | null;
    folded?: boolean | null;
    mapWidth?: number;
  } = {},
  onSetFolded = vi.fn(),
) {
  return {
    onSetFolded,
    ...render(GoalsCard, {
      props: {
        chapter: options.chapter === undefined ? CHAPTER : options.chapter,
        folded: options.folded === undefined ? false : options.folded,
        mapWidth: options.mapWidth ?? 1200,
        onSetFolded,
      },
    }),
  };
}

describe("GoalsCard", () => {
  it("renders goals, ticks, and progress from the frame values", () => {
    renderCard();
    const card = screen.getByTestId("goals-card");
    expect(card).toBeVisible();
    expect(card.style.width).toBe("300px");
    expect(card.style.left).toBe("16px");
    expect(screen.getByTestId("goals-card-count").textContent).toBe(
      "2 of 3 goals",
    );
    expect(screen.getByText(WEST_END_CHAPTER.chapterTitle)).toBeVisible();

    for (const copy of WEST_END_CHAPTER.goals) {
      expect(screen.getByText(copy.title)).toBeVisible();
      if (copy.kind !== "transitShare") {
        expect(screen.getByText(copy.description)).toBeVisible();
      }
    }
    expect(
      screen.getByText("55% of yesterday's trips by transit. Goal: 50%"),
    ).toBeVisible();

    const streets = screen.getByTestId("goals-card-goal-streets");
    expect(streets).toHaveAttribute("data-met", "false");
    expect(streets.textContent).toContain("2 / 3");
    const streetsBar = screen.getByRole("progressbar", {
      name: `${WEST_END_CHAPTER.goals[0]!.title} progress`,
    });
    expect(streetsBar).toHaveAttribute("aria-valuenow", "2");
    expect(streetsBar).toHaveAttribute("aria-valuemax", "3");
    const streetsFill = streetsBar.querySelector(
      ".goals-card-bar-fill",
    ) as HTMLElement;
    expect(parseFloat(streetsFill.style.width)).toBeCloseTo((2 / 3) * 100, 6);

    const residents = screen.getByTestId("goals-card-goal-residents");
    expect(residents).toHaveAttribute("data-met", "true");
    expect(residents.textContent).toContain("80 / 80");
    const transit = screen.getByTestId("goals-card-goal-transitShare");
    expect(transit).toHaveAttribute("data-met", "true");
    expect(transit.textContent).toContain("55% / 50%");
    // Over-target frame values keep the actual visible value but clamp the
    // accessible progress value to the target.
    const transitBar = screen.getByRole("progressbar", {
      name: `${WEST_END_CHAPTER.goals[2]!.title} progress`,
    });
    expect(transitBar).toHaveAttribute("aria-valuemax", "50");
    expect(transitBar).toHaveAttribute("aria-valuenow", "50");
    expect(transitBar).toHaveAttribute("aria-valuetext", "55% / 50%");
    // Over-target frame values clamp the bar fill.
    const transitFill = transit.querySelector(
      ".goals-card-bar-fill",
    ) as HTMLElement;
    expect(parseFloat(transitFill.style.width)).toBe(100);

    expect(document.querySelectorAll(".goals-card-check--met")).toHaveLength(2);
    expect(screen.queryByTestId("goals-card-hint")).toBeNull();
  });

  it("shows the growth hint only while growth waits for jobs", async () => {
    const { rerender } = renderCard({
      chapter: { ...CHAPTER, growthWaitingForJobs: true },
    });
    const hint = screen.getByTestId("goals-card-hint");
    expect(hint).toHaveTextContent(WEST_END_CHAPTER.growthHint);
    expect(hint).toHaveTextContent(WEST_END_CHAPTER.growthHintLine);

    await rerender({
      chapter: { ...CHAPTER, growthWaitingForJobs: false },
      folded: false,
      mapWidth: 1200,
      onSetFolded: vi.fn(),
    });
    expect(screen.queryByTestId("goals-card-hint")).toBeNull();
  });

  it("folds and unfolds through the runtime action", async () => {
    const { onSetFolded, rerender } = renderCard({ folded: false });
    await fireEvent.click(screen.getByRole("button", { name: "Fold goals" }));
    expect(onSetFolded).toHaveBeenCalledWith(true);

    await rerender({
      chapter: CHAPTER,
      folded: true,
      mapWidth: 1200,
      onSetFolded,
    });
    expect(screen.queryByTestId("goals-card-goal-streets")).toBeNull();
    expect(screen.getByTestId("goals-card-count").textContent).toBe(
      "2 of 3 goals",
    );
    await fireEvent.click(screen.getByRole("button", { name: "Open goals" }));
    expect(onSetFolded).toHaveBeenLastCalledWith(false);
  });

  it("auto-folds under 959 px until the player chooses, and keeps their choice", async () => {
    const { rerender } = renderCard({ folded: null, mapWidth: 958 });
    const card = screen.getByTestId("goals-card");
    expect(card).toHaveAttribute("data-folded", "true");
    expect(card).toHaveAttribute("data-reserves-map", "false");
    expect(screen.queryByTestId("goals-card-goal-streets")).toBeNull();

    await rerender({
      chapter: CHAPTER,
      folded: null,
      mapWidth: 959,
      onSetFolded: vi.fn(),
    });
    expect(screen.getByTestId("goals-card")).toHaveAttribute(
      "data-folded",
      "false",
    );
    expect(screen.getByTestId("goals-card")).toHaveAttribute(
      "data-reserves-map",
      "true",
    );

    await rerender({
      chapter: CHAPTER,
      folded: false,
      mapWidth: 800,
      onSetFolded: vi.fn(),
    });
    expect(screen.getByTestId("goals-card")).toHaveAttribute(
      "data-folded",
      "false",
    );
    expect(screen.getByTestId("goals-card")).toHaveAttribute(
      "data-reserves-map",
      "false",
    );

    await rerender({
      chapter: CHAPTER,
      folded: true,
      mapWidth: 1200,
      onSetFolded: vi.fn(),
    });
    expect(screen.getByTestId("goals-card")).toHaveAttribute(
      "data-folded",
      "true",
    );
    expect(screen.getByTestId("goals-card")).toHaveAttribute(
      "data-reserves-map",
      "false",
    );
  });

  it("renders nothing for a non-chapter city", () => {
    renderCard({ chapter: null });
    expect(screen.queryByTestId("goals-card")).toBeNull();
  });
});
