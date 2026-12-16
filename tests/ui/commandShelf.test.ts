import { fireEvent, render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import CommandShelf from "../../src/components/hud/CommandShelf.svelte";

const command = {
  activeDestination: null,
  activeModeEyebrow: "Active mode",
  activeModeLabel: "Select",
  buildToolActive: false,
  routeDraftActive: false,
  selectActive: true,
  demolishActive: false,
  lineCount: 2,
  activeOverlayLabel: null,
} as const;

describe("CommandShelf", () => {
  it("renders exactly four destinations plus Select and Demolish", () => {
    render(CommandShelf, {
      props: {
        command,
        onSetDestination: vi.fn(),
        onSetTool: vi.fn(),
      },
    });
    expect(
      screen
        .getAllByTestId(/^command-destination-/)
        .map((node) => node.textContent?.trim()),
    ).toEqual(["BuildB", "Lines2", "Data", "City"]);
    expect(screen.getByRole("button", { name: "Select" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Demolish" })).toBeTruthy();
  });

  it("shows matching shortcut chips and preserves the buttons' accessible names", () => {
    render(CommandShelf, {
      props: {
        command,
        onSetDestination: vi.fn(),
        onSetTool: vi.fn(),
      },
    });

    const build = screen.getByTestId("command-destination-build");
    expect(build).toHaveAccessibleName("Build");
    expect(build).toHaveAttribute("aria-keyshortcuts", "b");
    expect(build).toHaveAttribute("title", "Build (B)");
    expect(build.querySelector(".command-shelf__shortcut")).toHaveTextContent(
      "B",
    );

    const select = screen.getByTestId("command-tool-select");
    expect(select).toHaveAccessibleName("Select");
    expect(select).toHaveAttribute("aria-keyshortcuts", "v");
    expect(select).toHaveAttribute("title", "Select (V)");
    expect(select.querySelector(".command-shelf__shortcut")).toHaveTextContent(
      "V",
    );

    const demolish = screen.getByTestId("command-tool-demolish");
    expect(demolish).toHaveAccessibleName("Demolish");
    expect(demolish).toHaveAttribute("aria-keyshortcuts", "d");
    expect(demolish).toHaveAttribute("title", "Demolish (D)");
    expect(
      demolish.querySelector(".command-shelf__shortcut"),
    ).toHaveTextContent("D");

    // All six buttons carry inline SVG icons; Select/Demolish must not
    // fall back to platform font glyphs.
    for (const control of [build, select, demolish]) {
      expect(control.querySelector("svg")).not.toBeNull();
      expect(control.textContent).not.toContain("⌖");
      expect(control.textContent).not.toContain("⌫");
    }

    expect(screen.getByTestId("command-destination-lines")).not.toHaveAttribute(
      "aria-keyshortcuts",
    );
    expect(screen.getByTestId("command-destination-data")).not.toHaveAttribute(
      "aria-keyshortcuts",
    );
    expect(screen.getByTestId("command-destination-city")).not.toHaveAttribute(
      "aria-keyshortcuts",
    );
  });

  it("tooltips the full overlay name on the ellipsized Data badge", () => {
    render(CommandShelf, {
      props: {
        command: { ...command, activeOverlayLabel: "Coverage" },
        onSetDestination: vi.fn(),
        onSetTool: vi.fn(),
      },
    });

    const badge = screen
      .getByTestId("command-destination-data")
      .querySelector(".command-shelf__badge--overlay");
    expect(badge).toHaveTextContent("Coverage");
    expect(badge).toHaveAttribute("title", "Coverage");
  });

  it("keeps Lines operable while gating every other command during a route draft", async () => {
    const onSetDestination = vi.fn();
    const onSetTool = vi.fn();
    render(CommandShelf, {
      props: {
        command: {
          ...command,
          activeDestination: "lines",
          routeDraftActive: true,
        },
        onSetDestination,
        onSetTool,
      },
    });

    // Blocked buttons keep aria-disabled and their gate description, but the
    // clicks still forward so the runtime can commit the blocked notice.
    for (const [label, destination] of [
      ["Build", "build"],
      ["Data", "data"],
      ["City", "city"],
    ] as const) {
      const button = screen.getByRole("button", { name: label });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      await fireEvent.click(button);
      expect(onSetDestination).toHaveBeenCalledWith(destination);
    }
    for (const [label, tool] of [
      ["Select", "inspect"],
      ["Demolish", "remove"],
    ] as const) {
      const toolButton = screen.getByRole("button", { name: label });
      expect(toolButton.getAttribute("aria-disabled")).toBe("true");
      await fireEvent.click(toolButton);
      expect(onSetTool).toHaveBeenCalledWith(tool);
    }

    const lines = screen.getByTestId("command-destination-lines");
    expect(lines.getAttribute("aria-disabled")).toBeNull();
    onSetDestination.mockClear();
    await fireEvent.click(lines);
    expect(onSetDestination).toHaveBeenCalledTimes(1);
    expect(onSetDestination).toHaveBeenCalledWith(null);
  });

  it("points every gated control at a nonempty draft-gate description", () => {
    render(CommandShelf, {
      props: {
        command: {
          ...command,
          activeDestination: "lines",
          routeDraftActive: true,
        },
        onSetDestination: vi.fn(),
        onSetTool: vi.fn(),
      },
    });

    const gate = document.getElementById("route-draft-shelf-gate");
    expect(gate).not.toBeNull();
    expect(gate!.textContent?.trim().length).toBeGreaterThan(0);
    const lines = screen.getByTestId("command-destination-lines");
    expect(lines).not.toHaveAttribute("aria-describedby");
    for (const control of screen
      .getByTestId("command-shelf")
      .querySelectorAll("button")) {
      if (control === lines) continue;
      expect(control).toHaveAttribute(
        "aria-describedby",
        "route-draft-shelf-gate",
      );
    }
  });

  it("renders the active-mode eyebrow and label pair", () => {
    render(CommandShelf, {
      props: {
        command: {
          ...command,
          activeModeEyebrow: "Painting",
          activeModeLabel: "Residential zone",
        },
        onSetDestination: vi.fn(),
        onSetTool: vi.fn(),
      },
    });

    const mode = screen.getByTestId("command-active-mode");
    expect(mode).toHaveTextContent("Painting");
    expect(mode).toHaveTextContent("Residential zone");
    expect(mode.querySelector(".command-shelf__eyebrow")).toHaveTextContent(
      "Painting",
    );
    expect(mode.querySelector(".command-shelf__mode-value")).toHaveTextContent(
      "Residential zone",
    );
  });

  it("lights Build for an armed build tool without expanding its panel", () => {
    render(CommandShelf, {
      props: {
        command: {
          ...command,
          activeModeEyebrow: "Placing",
          activeModeLabel: "Factory · 0°",
          buildToolActive: true,
        },
        onSetDestination: vi.fn(),
        onSetTool: vi.fn(),
      },
    });

    const build = screen.getByTestId("command-destination-build");
    expect(build.classList.contains("is-active")).toBe(true);
    // The panel stays closed: aria-expanded tracks the destination only.
    expect(build).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps destination labels accessible", () => {
    render(CommandShelf, {
      props: {
        command,
        onSetDestination: vi.fn(),
        onSetTool: vi.fn(),
      },
    });

    for (const label of ["Build", "Lines", "Data", "City"]) {
      expect(
        screen.getByRole("button", { name: new RegExp(label) }),
      ).toHaveAccessibleName(expect.stringContaining(label));
    }
  });

  it("orders the dock Build, Lines, Data, City, then Select and Demolish", () => {
    render(CommandShelf, {
      props: {
        command,
        onSetDestination: vi.fn(),
        onSetTool: vi.fn(),
      },
    });

    const ordered = [
      "command-destination-build",
      "command-destination-lines",
      "command-destination-data",
      "command-destination-city",
      "command-tool-select",
      "command-tool-demolish",
    ].map((id) => screen.getByTestId(id));
    for (let index = 0; index < ordered.length - 1; index += 1) {
      expect(
        ordered[index]!.compareDocumentPosition(ordered[index + 1]!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
    }
  });
});
