import { fireEvent, render, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import { describe, expect, it, vi } from "vitest";
import CommandPanel from "../../src/components/hud/CommandPanel.svelte";

describe("CommandPanel", () => {
  it("renders a labelled region and focuses it after opening", async () => {
    render(CommandPanel, {
      props: {
        destination: "build",
        title: "Build",
        canClose: true,
        onClose: vi.fn(),
      },
    });

    const region = screen.getByRole("region", { name: "Build" });
    expect(region).toHaveAttribute("id", "command-panel-build");
    expect(screen.getByRole("heading", { name: "Build" })).toHaveAttribute(
      "title",
      "Build",
    );
    await tick();
    expect(region).toHaveFocus();
  });

  it("calls close and disables the close control when closing is unavailable", async () => {
    const onClose = vi.fn();
    const { rerender } = render(CommandPanel, {
      props: {
        destination: "lines",
        title: "Lines",
        canClose: true,
        onClose,
      },
    });

    const close = screen.getByRole("button", { name: "Close Lines" });
    await fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);

    await rerender({
      destination: "lines",
      title: "Lines",
      canClose: false,
      onClose,
    });
    expect(screen.getByRole("button", { name: "Close Lines" })).toBeDisabled();
  });

  it("derives the close label from the title unless it is overridden", async () => {
    const onClose = vi.fn();
    const { rerender } = render(CommandPanel, {
      props: {
        destination: "lines",
        title: "New bus line",
        canClose: true,
        onClose,
      },
    });

    // The default names what the × really does for this destination.
    const close = screen.getByRole("button", { name: "Close New bus line" });
    await fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);

    // The Lines dock keeps "Close Lines" even while a draft retitles the
    // header: × collapses without cancelling.
    await rerender({
      destination: "lines",
      title: "New bus line",
      closeLabel: "Close Lines",
      canClose: true,
      onClose,
    });
    expect(
      screen.queryByRole("button", { name: "Close New bus line" }),
    ).toBeNull();
    await fireEvent.click(screen.getByRole("button", { name: "Close Lines" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
