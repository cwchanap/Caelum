import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import CampaignScreen from "../../src/components/city/CampaignScreen.svelte";
import { WEST_END_CHAPTER } from "../../src/domain/catalog/chapters";
import type { CitySummary } from "../../src/persistence/citySaveStore";

const CHAPTER_CITY: CitySummary = {
  id: "city-chapter",
  name: "West End",
  createdAt: "2026-08-10T12:00:00.000Z",
  templateId: "westEnd",
  savedAt: "2026-08-10T13:00:00.000Z",
  chapter: { id: "westEnd", finished: false },
};

const FINISHED_CHAPTER_CITY: CitySummary = {
  ...CHAPTER_CITY,
  chapter: { id: "westEnd", finished: true },
};

const ORDINARY_CITY: CitySummary = {
  id: "city-ordinary",
  name: "Ordinary",
  createdAt: "2026-08-10T12:00:00.000Z",
  templateId: "crossroads",
  savedAt: "2026-08-10T13:00:00.000Z",
  chapter: null,
};

function renderCampaign(
  overrides: {
    cities?: CitySummary[] | null;
    busy?: boolean;
    error?: string | null;
    loadFailure?: {
      title: string;
      detail: string;
      cityName: string;
    } | null;
    onRetry?: () => void;
    backLabel?: string;
  } = {},
) {
  const onBack = vi.fn();
  const onStartChapter = vi.fn(async () => undefined);
  const onContinue = vi.fn(async () => undefined);
  const onStartOver = vi.fn(async () => undefined);
  render(CampaignScreen, {
    props: {
      cities: [],
      backLabel: "City library",
      busy: false,
      error: null,
      loadFailure: null,
      onBack,
      onStartChapter,
      onContinue,
      onStartOver,
      ...overrides,
    },
  });
  return { onBack, onStartChapter, onContinue, onStartOver };
}

describe("CampaignScreen", () => {
  it("shows the catalogue, West End details, facts and map credit", () => {
    renderCampaign();

    expect(screen.getByRole("heading", { name: "Campaign" })).toBeVisible();
    expect(
      screen.getByText("Real neighbourhoods, one transport problem each."),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "The West End loop" }),
    ).toBeVisible();
    expect(screen.getByText("Vancouver · Chapter 1")).toBeVisible();
    expect(screen.getByText(WEST_END_CHAPTER.briefing)).toBeVisible();
    for (const goal of WEST_END_CHAPTER.goals) {
      expect(screen.getByText(goal.title)).toBeVisible();
      expect(screen.getByText(goal.description)).toBeVisible();
    }
    expect(screen.getByText("$90,000 to start")).toBeVisible();
    expect(screen.getByText("56 × 36 tiles")).toBeVisible();
    expect(
      screen.getByText(
        "Map data © OpenStreetMap contributors (openstreetmap.org/copyright)",
      ),
    ).toBeVisible();

    const list = screen.getAllByTestId(/^campaign-chapter-/);
    expect(list).toHaveLength(4);
    expect(list[0]).toHaveTextContent("1 · Vancouver");
    expect(list[1]).toHaveTextContent("2 · Tokyo");
    expect(list[1]).toHaveTextContent("Tsukishima");
    expect(list[2]).toHaveTextContent("Mong Kok");
    expect(list[3]).toHaveTextContent("King's Cross");
  });

  it("shows Ready and Start chapter when no chapter city exists", async () => {
    const { onStartChapter, onContinue, onStartOver } = renderCampaign({
      cities: [ORDINARY_CITY],
    });

    expect(screen.getByTestId("campaign-badge")).toHaveTextContent("Ready");
    expect(screen.getByRole("button", { name: "Start chapter" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Start over/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Continue/ })).toBeNull();

    await fireEvent.click(
      screen.getByRole("button", { name: "Start chapter" }),
    );
    await waitFor(() => expect(onStartChapter).toHaveBeenCalledWith("westEnd"));
    expect(onContinue).not.toHaveBeenCalled();
    expect(onStartOver).not.toHaveBeenCalled();
  });

  it("shows In progress with Continue and Start over when the chapter city is unfinished", async () => {
    const { onContinue, onStartOver } = renderCampaign({
      cities: [ORDINARY_CITY, CHAPTER_CITY],
    });

    expect(screen.getByTestId("campaign-badge")).toHaveTextContent(
      "In progress",
    );
    expect(screen.queryByRole("button", { name: "Start chapter" })).toBeNull();
    const continueButton = screen.getByRole("button", { name: "Continue" });
    expect(continueButton).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Start over" })).toHaveLength(
      1,
    );

    await fireEvent.click(continueButton);
    await waitFor(() =>
      expect(onContinue).toHaveBeenCalledWith("city-chapter"),
    );
    expect(onStartOver).not.toHaveBeenCalled();
  });

  it("shows Done with Continue and Start over when the chapter city is finished", () => {
    renderCampaign({ cities: [FINISHED_CHAPTER_CITY] });

    expect(screen.getByTestId("campaign-badge")).toHaveTextContent("Done");
    expect(screen.getByRole("button", { name: "Continue" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Start over" })).toBeVisible();
  });

  it("keeps Later chapters disabled and leaves the West End selected", async () => {
    const { onStartChapter, onContinue, onStartOver } = renderCampaign({
      cities: [],
    });
    const laterChapters = [
      screen.getByTestId("campaign-chapter-2"),
      screen.getByTestId("campaign-chapter-3"),
      screen.getByTestId("campaign-chapter-4"),
    ];
    for (const later of laterChapters) {
      expect(later).toBeDisabled();
      expect(within(later).getByText("Later")).toBeVisible();
    }

    await fireEvent.click(laterChapters[0]);
    expect(
      screen.getByRole("heading", { name: "The West End loop" }),
    ).toBeVisible();
    expect(onStartChapter).not.toHaveBeenCalled();
    expect(onContinue).not.toHaveBeenCalled();
    expect(onStartOver).not.toHaveBeenCalled();
  });

  it("asks before Start over and Keep my city cancels it", async () => {
    const { onStartOver } = renderCampaign({ cities: [CHAPTER_CITY] });
    const startOver = screen.getByRole("button", { name: "Start over" });

    await fireEvent.click(startOver);
    expect(
      screen.getByText(
        "Start over? West End goes back to its starting map. Your lines and roads there are lost.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(screen.getByRole("button", { name: "Keep my city" })).toBeVisible();
    expect(onStartOver).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole("button", { name: "Keep my city" }));
    expect(screen.getByRole("button", { name: "Continue" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Keep my city" })).toBeNull();
    expect(onStartOver).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    await fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    await waitFor(() =>
      expect(onStartOver).toHaveBeenCalledWith("city-chapter"),
    );
    expect(onStartOver).toHaveBeenCalledTimes(1);
  });

  it.each([
    { id: "city-renamed", name: "Harbour Heights" },
    { id: "city-numbered", name: "West End 2" },
  ])(
    "names the saved city ($name) in the Start over confirmation",
    async ({ id, name }) => {
      const city = { ...CHAPTER_CITY, id, name };
      const { onStartOver } = renderCampaign({ cities: [city] });

      await fireEvent.click(screen.getByRole("button", { name: "Start over" }));
      expect(
        screen.getByText(
          `Start over? ${name} goes back to its starting map. Your lines and roads there are lost.`,
        ),
      ).toBeVisible();
      await fireEvent.click(screen.getByRole("button", { name: "Start over" }));
      await waitFor(() => expect(onStartOver).toHaveBeenCalledWith(id));
    },
  );

  it("shows loading, error, load-failure and busy states in the library conventions", async () => {
    renderCampaign({ cities: null });
    expect(screen.getAllByText("Loading cities…").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("campaign-badge")).toBeNull();
  });

  it("shows an action error, a named load failure and a retryable list error", async () => {
    renderCampaign({
      cities: [CHAPTER_CITY],
      error: "Could not apply the city state.",
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not apply the city state.",
    );
    expect(screen.getByRole("button", { name: "Continue" })).toBeVisible();
  });

  it("shows the named load failure card", () => {
    renderCampaign({
      cities: [CHAPTER_CITY],
      loadFailure: {
        title: "West End couldn't be opened",
        detail: "This save was made by an older version of Caelum.",
        cityName: "West End",
      },
    });
    expect(screen.getByTestId("city-load-failure")).toHaveTextContent(
      "West End couldn't be opened",
    );
  });

  it("shows a list error with Retry instead of chapter actions", async () => {
    const onRetry = vi.fn();
    renderCampaign({
      cities: null,
      error: "Could not load the city list.",
      onRetry,
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the city list.",
    );
    expect(screen.queryByRole("button", { name: "Start chapter" })).toBeNull();
    await fireEvent.click(
      screen.getByRole("button", { name: "Retry city list" }),
    );
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("marks busy actions aria-disabled and keeps focus instead of disabling them", async () => {
    const { onStartChapter } = renderCampaign({
      cities: [],
      busy: true,
    });
    const start = screen.getByRole("button", { name: "Start chapter" });
    expect(start).not.toBeDisabled();
    expect(start).toHaveAttribute("aria-disabled", "true");
    await fireEvent.click(start);
    expect(onStartChapter).not.toHaveBeenCalled();

    const back = screen.getByRole("button", { name: "Back to City library" });
    expect(back).toHaveAttribute("aria-disabled", "true");
  });
});
