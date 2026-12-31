import { fireEvent, render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import ChapterResultsCard from "../../src/components/ChapterResultsCard.svelte";
import { WEST_END_CHAPTER } from "../../src/domain/catalog/chapters";
import type { GameState } from "../../src/domain/types";
import { createTestGameState } from "../helpers/gameState";

function finishedState(overrides: Partial<GameState> = {}): GameState {
  return createTestGameState({
    day: 3,
    budget: 91_234,
    populationCount: 82,
    chapter: {
      id: "westEnd",
      goals: [
        { kind: "streets", met: true, value: 3, target: 3 },
        { kind: "residents", met: true, value: 82, target: 80 },
        { kind: "transitShare", met: true, value: 55, target: 50 },
      ],
      finished: true,
      growthWaitingForJobs: false,
    },
    ...overrides,
  });
}

function renderCard(options: { busy?: boolean; gameState?: GameState } = {}) {
  const onKeepPlaying = vi.fn();
  const onBackToCampaign = vi.fn();
  const view = render(ChapterResultsCard, {
    props: {
      gameState: options.gameState ?? finishedState(),
      busy: options.busy ?? false,
      onKeepPlaying,
      onBackToCampaign,
    },
  });
  return { onKeepPlaying, onBackToCampaign, ...view };
}

describe("ChapterResultsCard", () => {
  it("shows the chapter finish and the same values as the top bar", () => {
    renderCard();

    const dialog = screen.getByRole("dialog", {
      name: WEST_END_CHAPTER.completeTitle,
    });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(
      screen.getByRole("heading", { name: "Chapter complete" }),
    ).toBeVisible();
    expect(screen.getByText("Vancouver · Chapter 1")).toBeVisible();
    const badge = screen.getByTestId("chapter-results-badge");
    expect(badge).toBeVisible();
    expect(badge.getAttribute("src")).toContain("chapter-complete");
    expect(badge).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText(WEST_END_CHAPTER.closingMessage)).toBeVisible();
    expect(screen.getByTestId("chapter-results-day")).toHaveTextContent(
      "Day 4",
    );
    expect(screen.getByTestId("chapter-results-residents")).toHaveTextContent(
      "82",
    );
    expect(
      screen.getByTestId("chapter-results-transit-share"),
    ).toHaveTextContent("55%");
    expect(screen.getByTestId("chapter-results-money")).toHaveTextContent(
      "$91,234",
    );
    for (const label of [
      "finished",
      "residents",
      "trips by transit",
      "in the bank",
    ]) {
      expect(screen.getByText(label)).toBeVisible();
    }
    const keepPlaying = screen.getByRole("button", {
      name: "Keep playing this city",
    });
    const back = screen.getByRole("button", { name: "Back to campaign" });
    expect(keepPlaying).toBeEnabled();
    expect(keepPlaying).toHaveClass("chapter-results-button--secondary");
    expect(back).toBeEnabled();
    expect(back).toHaveClass("chapter-results-button--primary");
    expect(dialog).toHaveFocus();
  });

  it("disables both buttons while a save runs and works again after", async () => {
    const gameState = finishedState();
    const onKeepPlaying = vi.fn();
    const onBackToCampaign = vi.fn();
    const { rerender } = render(ChapterResultsCard, {
      props: { gameState, busy: true, onKeepPlaying, onBackToCampaign },
    });
    const keepPlaying = screen.getByRole("button", {
      name: "Keep playing this city",
    });
    const back = screen.getByRole("button", { name: "Back to campaign" });
    expect(keepPlaying).toBeDisabled();
    expect(back).toBeDisabled();
    await fireEvent.click(keepPlaying);
    await fireEvent.click(back);
    expect(onKeepPlaying).not.toHaveBeenCalled();
    expect(onBackToCampaign).not.toHaveBeenCalled();

    await rerender({
      gameState,
      busy: false,
      onKeepPlaying,
      onBackToCampaign,
    });
    expect(keepPlaying).toBeEnabled();
    expect(back).toBeEnabled();
    await fireEvent.click(keepPlaying);
    await fireEvent.click(back);
    expect(onKeepPlaying).toHaveBeenCalledTimes(1);
    expect(onBackToCampaign).toHaveBeenCalledTimes(1);
  });

  it("moves focus back into the dialog when busy disables the focused button", async () => {
    const gameState = finishedState();
    const onKeepPlaying = vi.fn();
    const onBackToCampaign = vi.fn();
    const { rerender } = render(ChapterResultsCard, {
      props: { gameState, busy: false, onKeepPlaying, onBackToCampaign },
    });
    const dialog = screen.getByRole("dialog", {
      name: WEST_END_CHAPTER.completeTitle,
    });
    const keepPlaying = screen.getByRole("button", {
      name: "Keep playing this city",
    });
    keepPlaying.focus();
    expect(keepPlaying).toHaveFocus();

    // Chromium blurs a focused button when busy disables it (jsdom leaves
    // focus on the disabled button, so the component must recover both).
    await rerender({
      gameState,
      busy: true,
      onKeepPlaying,
      onBackToCampaign,
    });
    expect(dialog).toHaveFocus();
    await fireEvent.keyDown(dialog, { key: "Tab" });
    expect(dialog).toHaveFocus();

    await rerender({
      gameState,
      busy: false,
      onKeepPlaying,
      onBackToCampaign,
    });
    await fireEvent.keyDown(dialog, { key: "Tab" });
    expect(keepPlaying).toHaveFocus();
  });

  it("holds focus on the dialog after a click beside the card and traps Tab", async () => {
    renderCard();
    const dialog = screen.getByRole("dialog", {
      name: WEST_END_CHAPTER.completeTitle,
    });
    const keepPlaying = screen.getByRole("button", {
      name: "Keep playing this city",
    });
    const back = screen.getByRole("button", { name: "Back to campaign" });

    keepPlaying.focus();
    await fireEvent.mouseDown(dialog);
    expect(dialog).toHaveFocus();
    await fireEvent.mouseDown(
      screen.getByText(WEST_END_CHAPTER.closingMessage),
    );
    expect(dialog).toHaveFocus();

    back.focus();
    await fireEvent.keyDown(dialog, { key: "Tab" });
    expect(keepPlaying).toHaveFocus();
    await fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(back).toHaveFocus();

    await fireEvent.keyDown(dialog, { key: "Tab" });
    expect(keepPlaying).toHaveFocus();

    dialog.focus();
    await fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(back).toHaveFocus();
    dialog.focus();
    await fireEvent.keyDown(dialog, { key: "Tab" });
    expect(keepPlaying).toHaveFocus();
  });
});
