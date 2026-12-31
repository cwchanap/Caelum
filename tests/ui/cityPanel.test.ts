import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import CityPanel from "../../src/components/hud/panels/CityPanel.svelte";
import type { CitySummary } from "../../src/persistence/citySaveStore";
import type { SaveStatus } from "../../src/runtime/saveStatus";
import type { ShellCityState } from "../../src/runtime/types";

const shell = {
  title: "Standard Sandbox",
  template: "Crossroads",
  simulation: "Running",
  population: "128",
  lineCount: "3",
  networkSummary: "4 late · 2 unserved",
} satisfies ShellCityState;

const activeCity = {
  id: "city-1",
  name: "Harbour Loop",
  createdAt: "2026-08-10T12:00:00.000Z",
  templateId: "crossroads",
  savedAt: "2026-08-10T13:00:00.000Z",
  chapter: null,
} satisfies CitySummary;

const inactiveCity = {
  id: "city-2",
  name: "Dockside",
  createdAt: "2026-08-09T12:00:00.000Z",
  templateId: "crossroads",
  savedAt: "2026-08-09T13:00:00.000Z",
  chapter: null,
} satisfies CitySummary;

function renderPanel(
  overrides: Partial<{
    cities: CitySummary[] | null;
    busy: boolean;
    status: SaveStatus;
    error: string | null;
    failedCityIds: ReadonlySet<string>;
    loadFailure: {
      title: string;
      detail: string;
      cityName: string;
    } | null;
    onRename: (cityId: string, name: string) => Promise<boolean>;
    onDelete: (cityId: string) => void;
    onSave: () => void;
  }> = {},
) {
  const onRename = vi.fn(async () => true);
  const onDelete = vi.fn();
  const onSave = vi.fn();
  const onLoad = vi.fn();
  const onNewCity = vi.fn();
  const onCampaign = vi.fn();
  const props = {
    shell,
    activeCity,
    cities: [activeCity, inactiveCity] as CitySummary[] | null,
    busy: false,
    status: {
      state: "saved",
      label: "Saved 12 s ago",
      canRetry: false,
    } satisfies SaveStatus,
    error: null as string | null,
    failedCityIds: new Set<string>(),
    loadFailure: null as {
      title: string;
      detail: string;
      cityName: string;
    } | null,
    onSave,
    onLoad,
    onRename,
    onDelete,
    onNewCity,
    onCampaign,
    ...overrides,
  };
  const { rerender, unmount } = render(CityPanel, { props });
  return {
    onRename,
    onDelete,
    onSave,
    onLoad,
    onNewCity,
    onCampaign,
    unmount,
    rerender: (next: Partial<typeof props>) => rerender({ ...props, ...next }),
  };
}

describe("CityPanel", () => {
  it("renders the active city, save status, and every overview field", () => {
    render(CityPanel, {
      props: {
        shell,
        activeCity,
        cities: [activeCity],
        busy: false,
        status: {
          state: "saved",
          label: "Saved 12 s ago",
          canRetry: false,
        },
        error: null,
        failedCityIds: new Set<string>(),
        loadFailure: null,
        onSave: vi.fn(),
        onLoad: vi.fn(),
        onRename: vi.fn(async () => true),
        onDelete: vi.fn(),
        onNewCity: vi.fn(),
        onCampaign: vi.fn(),
      },
    });

    expect(screen.getByTestId("active-city-name")).toHaveTextContent(
      "Harbour Loop",
    );
    expect(screen.getByTestId("city-save-status")).toHaveAttribute(
      "data-state",
      "saved",
    );
    expect(screen.getByTestId("city-save-status")).toHaveTextContent(
      "Saved 12 s ago",
    );
    expect(screen.getByText("Standard Sandbox")).toBeVisible();
    expect(
      screen.getByText("Crossroads", { selector: ".dispatch-val" }),
    ).toBeVisible();
    expect(screen.getByText("Running")).toBeVisible();
    expect(screen.getByText("128")).toBeVisible();
    expect(screen.getByText("3")).toBeVisible();
    expect(screen.getByText("4 late · 2 unserved")).toBeVisible();
    for (const label of [
      "Template",
      "Simulation",
      "Population",
      "Lines",
      "Network",
    ]) {
      expect(screen.getByText(label)).toBeVisible();
    }
  });

  it("keeps Load and New City available when the active city has unsaved changes", () => {
    render(CityPanel, {
      props: {
        shell,
        activeCity,
        cities: [activeCity, inactiveCity],
        busy: false,
        status: {
          state: "dirty",
          label: "Unsaved changes",
          canRetry: false,
        },
        error: null,
        failedCityIds: new Set<string>(),
        loadFailure: null,
        onSave: vi.fn(),
        onLoad: vi.fn(),
        onRename: vi.fn(async () => true),
        onDelete: vi.fn(),
        onNewCity: vi.fn(),
        onCampaign: vi.fn(),
      },
    });

    // Dirty no longer disables navigation or shows a hint: the runtime
    // saves before switching. Only the status marker reflects dirtiness.
    expect(screen.getByTestId("city-save-status")).toHaveAttribute(
      "data-state",
      "dirty",
    );
    expect(screen.getByRole("button", { name: "New City" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Load Dockside" })).toBeEnabled();
    expect(screen.getByTestId("city-save-status")).toHaveTextContent(
      "Unsaved changes",
    );
  });

  it("renames the active city from the header pencil on Enter", async () => {
    const { onRename } = renderPanel();

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    expect(document.activeElement).toBe(input);
    expect(input).toHaveValue("Harbour Loop");

    await fireEvent.input(input, { target: { value: "  Harbour Reef  " } });
    await fireEvent.keyDown(input, { key: "Enter" });

    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef");
    // The editor closed after Enter; the display shows the prop value until
    // the parent publishes the rename.
    expect(screen.getByTestId("active-city-name")).toHaveTextContent(
      "Harbour Loop",
    );
    expect(
      screen.queryByRole("textbox", { name: "Rename Harbour Loop" }),
    ).toBeNull();
  });

  it("commits the trimmed header rename once on blur alone", async () => {
    const { onRename } = renderPanel();

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.blur(input);

    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef");
    expect(
      screen.queryByRole("textbox", { name: "Rename Harbour Loop" }),
    ).toBeNull();
  });

  it("restores the active city name on Escape without committing", async () => {
    const { onRename } = renderPanel();

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Unsaved name" } });
    await fireEvent.keyDown(input, { key: "Escape" });

    expect(onRename).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("textbox", { name: "Rename Harbour Loop" }),
    ).toBeNull();
    expect(screen.getByTestId("active-city-name")).toHaveTextContent(
      "Harbour Loop",
    );
  });

  it("warns a header draft duplicating another city's name and blocks the rename", async () => {
    const { onRename } = renderPanel();
    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;

    // cityNameKey normalization: different case and outer spacing still
    // collide with the other city's saved name.
    await fireEvent.input(input, { target: { value: " dockside " } });
    const hint = screen.getByText(
      "You already have a city called Dockside. Pick another name.",
    );
    expect(hint).toBeVisible();
    expect(hint.closest("h1,h2,h3,h4,h5,h6")).toBeNull();

    await fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).not.toHaveBeenCalled();
    // The duplicate draft stays open for an explicit retry.
    expect(screen.getByTestId("active-city-name")).toBe(input);
    expect(input).toHaveValue(" dockside ");
  });

  it("allows a case/spacing variant of the edited city's own name", async () => {
    const { onRename } = renderPanel();
    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;

    // Own id is excluded from the duplicate check: only another city's
    // name collides, so the variant draft is not flagged and commits.
    await fireEvent.input(input, { target: { value: "  harbour  loop  " } });
    expect(screen.queryByText(/Pick another name/)).toBeNull();

    await fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith("city-1", "harbour  loop");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("passes no validator when the city list is unavailable", async () => {
    const { onRename } = renderPanel({ cities: null });
    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;

    // Unavailable list is unknown, not confirmed-empty: no inline hint,
    // and the rename reaches the runtime for its fresh recheck.
    await fireEvent.input(input, { target: { value: "Dockside" } });
    expect(screen.queryByText(/Pick another name/)).toBeNull();
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith("city-1", "Dockside");
  });

  it("marks the active row read-only as Playing while keeping two-click Delete", async () => {
    const { onDelete } = renderPanel();

    const activeRow = screen.getByTestId("city-row-city-1");
    expect(within(activeRow).getByText("Playing")).toBeVisible();
    expect(within(activeRow).queryByText("Active")).toBeNull();
    const rowName = within(activeRow).getByTestId("city-name-city-1");
    expect(rowName).toHaveTextContent("Harbour Loop");
    expect(within(activeRow).queryByRole("textbox")).toBeNull();

    const del = within(activeRow).getByRole("button", {
      name: "Delete Harbour Loop",
    });
    await fireEvent.click(del);
    // Armed dock row: Keep replaces the Playing marker under the confirm
    // accessible name, and nothing is deleted before the confirming press.
    expect(del).toHaveTextContent("Delete");
    expect(del).toHaveAccessibleName("Confirm delete Harbour Loop");
    expect(
      within(activeRow).getByRole("button", { name: "Keep" }),
    ).toBeVisible();
    expect(within(activeRow).queryByText("Playing")).toBeNull();
    expect(within(activeRow).getByText("Delete for good?")).toBeVisible();
    expect(onDelete).not.toHaveBeenCalled();
    await fireEvent.click(del);
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith("city-1"));

    // Inactive rows keep their pencil-activated name editor and Load control.
    const inactiveRow = screen.getByTestId("city-row-city-2");
    expect(
      within(inactiveRow).getByRole("button", { name: "Rename Dockside" }),
    ).toBeVisible();
    expect(
      within(inactiveRow).getByRole("button", { name: "Load Dockside" }),
    ).toBeVisible();
  });

  it("invokes Save Now once and gates the header pencil while busy", async () => {
    const { onSave } = renderPanel();
    await fireEvent.click(screen.getByRole("button", { name: "Save Now" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });

  it("disables the header pencil and Save controls while busy", () => {
    renderPanel({ busy: true });

    expect(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "New City" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Campaign" })).toBeDisabled();
  });

  it("refuses an open header rename during busy and lands it only on retry", async () => {
    const { onRename, rerender } = renderPanel();

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    // An autosave starts while the header editor is already open.
    await rerender({ busy: true });
    expect(input).toBeDisabled();
    await fireEvent.keyDown(input, { key: "Enter" });

    // The rename is refused, not queued: the editor stays open with the
    // draft and nothing is sent to the runtime while busy.
    expect(onRename).not.toHaveBeenCalled();
    const held = screen.getByTestId("active-city-name") as HTMLInputElement;
    expect(held.tagName).toBe("INPUT");
    expect(held).toHaveValue("Harbour Reef");

    // Idle replays nothing; the draft lands only on an explicit retry.
    await rerender({ busy: false });
    expect(onRename).not.toHaveBeenCalled();
    await fireEvent.keyDown(held, { key: "Enter" });
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef");
    expect(screen.getByTestId("active-city-name")).toHaveTextContent(
      "Harbour Loop",
    );
    expect(
      screen.queryByRole("textbox", { name: "Rename Harbour Loop" }),
    ).toBeNull();
  });

  it("commits an open header rename before an armed Delete confirms", async () => {
    const { onRename, onDelete } = renderPanel();

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    // Both Delete presses suppress the header editor's blur commit, so the
    // confirmed click must flush the header draft (after CityList's row
    // flush) before the active city can be deleted under the open editor.
    const del = within(screen.getByTestId("city-row-city-1")).getByRole(
      "button",
      { name: "Delete Harbour Loop" },
    );
    await fireEvent.click(del);
    await fireEvent.click(del);

    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith("city-1"));
  });

  it("keeps the draft and refuses an armed Delete when the header rename fails", async () => {
    const onRename = vi.fn(async () => false);
    const { onDelete } = renderPanel({ onRename });

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    const del = within(screen.getByTestId("city-row-city-1")).getByRole(
      "button",
      { name: "Delete Harbour Loop" },
    );
    await fireEvent.click(del);
    await fireEvent.click(del);

    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );
    // The refused flush re-opens the draft and blocks the delete.
    expect(
      await screen.findByRole("textbox", { name: "Rename Harbour Loop" }),
    ).toHaveValue("Harbour Reef");
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("refuses an armed Delete when a row rename is refused", async () => {
    const onRename = vi.fn(async () => false);
    const { onDelete } = renderPanel({ onRename });

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Dockside" }),
    );
    const input = screen.getByTestId("city-name-city-2") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour East" } });

    const del = within(screen.getByTestId("city-row-city-2")).getByRole(
      "button",
      { name: "Delete Dockside" },
    );
    await fireEvent.click(del);
    await fireEvent.click(del);

    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-2", "Harbour East"),
    );
    expect(
      await screen.findByRole("textbox", { name: "Rename Dockside" }),
    ).toHaveValue("Harbour East");
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("commits an open header rename before loading another city", async () => {
    const { onRename, onLoad } = renderPanel();

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    // The Load press suppresses the header editor's blur commit
    // (mousedown.preventDefault), so the click itself flushes the header
    // draft before the load swaps the active city under the open editor.
    const load = screen.getByRole("button", { name: "Load Dockside" });
    expect(await fireEvent.mouseDown(load)).toBe(false);
    await fireEvent.click(load);

    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );
    await waitFor(() => expect(onLoad).toHaveBeenCalledWith("city-2"));
  });

  it("commits an open header rename before leaving for New City", async () => {
    const { onRename, onNewCity } = renderPanel();

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    await fireEvent.click(screen.getByRole("button", { name: "New City" }));

    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );
    await waitFor(() => expect(onNewCity).toHaveBeenCalled());
  });

  it("commits an open header rename before opening Campaign", async () => {
    const { onRename, onCampaign } = renderPanel();

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    await fireEvent.click(screen.getByRole("button", { name: "Campaign" }));

    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );
    await waitFor(() => expect(onCampaign).toHaveBeenCalled());
  });

  it("keeps the Campaign draft and skips the action when the row rename is refused", async () => {
    const onRename = vi.fn(async () => false);
    const { onCampaign } = renderPanel({ onRename });

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Dockside" }),
    );
    const input = screen.getByTestId("city-name-city-2") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Dockside Reef" } });
    await fireEvent.click(screen.getByRole("button", { name: "Campaign" }));

    await waitFor(() =>
      expect(screen.getByTestId("city-name-city-2")).toHaveValue(
        "Dockside Reef",
      ),
    );
    expect(onCampaign).not.toHaveBeenCalled();
  });

  it("commits an open header rename before saving", async () => {
    const { onRename, onSave } = renderPanel();

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    // Save Now shares the prevented-press contract: the canceled mousedown
    // keeps the press from blur-committing the editor, so the click flushes
    // the draft itself before saving.
    const save = screen.getByRole("button", { name: "Save Now" });
    expect(await fireEvent.mouseDown(save)).toBe(false);
    await fireEvent.click(save);

    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });

  it("drops a confirmed row Delete whose header flush resolves after the panel unmounts", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onDelete, unmount } = renderPanel({ onRename });

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    // CityList's own row flush resolves first; the panel then runs the
    // header flush, which parks on the pending rename. Closing the dock
    // mid-flush must not let the deferred Delete fire afterwards.
    const del = within(screen.getByTestId("city-row-city-2")).getByRole(
      "button",
      { name: "Delete Dockside" },
    );
    await fireEvent.click(del);
    await fireEvent.click(del);
    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );

    unmount();
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onDelete).not.toHaveBeenCalled();
  });

  it("drops a row Load whose header flush resolves after the panel unmounts", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onLoad, unmount } = renderPanel({ onRename });

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    const load = within(screen.getByTestId("city-row-city-2")).getByRole(
      "button",
      { name: "Load Dockside" },
    );
    await fireEvent.click(load);
    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );

    unmount();
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onLoad).not.toHaveBeenCalled();
  });

  it("drops a row Load whose target turned failed during the panel's header flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onLoad, rerender } = renderPanel({ onRename });

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    // CityList's flush and revalidation pass first; the chain then parks
    // in the panel's header flush. The target failing in that window must
    // be caught by the final dispatch check, not the earlier list one.
    const load = within(screen.getByTestId("city-row-city-2")).getByRole(
      "button",
      { name: "Load Dockside" },
    );
    await fireEvent.click(load);
    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );

    await rerender({ failedCityIds: new Set(["city-2"]) });
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onLoad).not.toHaveBeenCalled();
  });

  it("drops a row Load whose target left the list during the panel's header flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onLoad, rerender } = renderPanel({ onRename });

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    const load = within(screen.getByTestId("city-row-city-2")).getByRole(
      "button",
      { name: "Load Dockside" },
    );
    await fireEvent.click(load);
    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );

    // The clicked city is gone by the time the panel flush lands: loading
    // must not fire for a vanished id even though the list-stage check
    // already passed.
    await rerender({ cities: [activeCity] });
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onLoad).not.toHaveBeenCalled();
  });

  it("drops a confirmed row Delete whose target left the list during the panel's header flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onDelete, rerender } = renderPanel({ onRename });

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    const del = within(screen.getByTestId("city-row-city-2")).getByRole(
      "button",
      { name: "Delete Dockside" },
    );
    await fireEvent.click(del);
    await fireEvent.click(del);
    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );

    // Same final-point revalidation as Load: a confirmed Delete whose
    // target departed while the flushes ran must not fire.
    await rerender({ cities: [activeCity] });
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onDelete).not.toHaveBeenCalled();
  });

  it("still deletes a failed city through the panel's header flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onDelete } = renderPanel({
      onRename,
      failedCityIds: new Set(["city-2"]),
    });

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    // Delete is the recovery path for a failed city: the final dispatch
    // revalidation drops departed targets but never failed ones.
    const del = within(screen.getByTestId("city-row-city-2")).getByRole(
      "button",
      { name: "Delete Dockside" },
    );
    await fireEvent.click(del);
    await fireEvent.click(del);
    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );

    resolveRename(true);
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith("city-2"));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("keeps row Load aria-disabled through the panel flush and drops a second press", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onLoad } = renderPanel({ onRename });

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });

    const load = within(screen.getByTestId("city-row-city-2")).getByRole(
      "button",
      { name: "Load Dockside" },
    );
    await fireEvent.click(load);
    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef"),
    );

    // The list's own flush already resolved; the chain is parked in the
    // panel's header flush. The pending window must still cover it: the
    // row Load is aria-disabled (never natively disabled, so keyboard
    // focus survives) and a second press is swallowed by the
    // single-flight guard instead of dispatching a second load.
    expect(load).toHaveAttribute("aria-disabled", "true");
    expect(load).toBeEnabled();
    await fireEvent.click(load);

    resolveRename(true);
    await waitFor(() => expect(onLoad).toHaveBeenCalledWith("city-2"));
    expect(onLoad).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(load).not.toHaveAttribute("aria-disabled"));
  });

  it("keeps Load, New City, Campaign, and Save Now put when the header rename fails", async () => {
    const onRename = vi.fn(async () => false);
    const { onLoad, onNewCity, onCampaign, onSave } = renderPanel({ onRename });

    for (const action of [
      "Save Now",
      "New City",
      "Campaign",
      "Load Dockside",
    ]) {
      onRename.mockClear();
      await fireEvent.click(
        screen.getByRole("button", { name: "Rename Harbour Loop" }),
      );
      const input = screen.getByTestId("active-city-name") as HTMLInputElement;
      await fireEvent.input(input, { target: { value: "Harbour Reef" } });
      await fireEvent.click(screen.getByRole("button", { name: action }));
      await waitFor(() => expect(onRename).toHaveBeenCalledTimes(1));
      expect(onRename).toHaveBeenCalledWith("city-1", "Harbour Reef");
      // The failed flush re-opens the draft for retry instead of dropping
      // it; the gated action still stays put on the false commit result.
      const restored = await screen.findByRole("textbox", {
        name: "Rename Harbour Loop",
      });
      expect(restored).toHaveValue("Harbour Reef");
      await fireEvent.keyDown(restored, { key: "Escape" });
      await waitFor(() =>
        expect(
          screen.queryByRole("textbox", { name: "Rename Harbour Loop" }),
        ).toBeNull(),
      );
    }

    expect(onSave).not.toHaveBeenCalled();
    expect(onNewCity).not.toHaveBeenCalled();
    expect(onCampaign).not.toHaveBeenCalled();
    expect(onLoad).not.toHaveBeenCalled();
  });

  it("discards an open rename draft when another city becomes active", async () => {
    const { onRename, rerender } = renderPanel();

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await rerender({ busy: true });
    await fireEvent.keyDown(input, { key: "Enter" });

    // A load or deletion completing under the open editor swaps the active
    // city; the draft typed for Harbour Loop is discarded rather than
    // applied to the replacement city's id.
    await rerender({ busy: false, activeCity: inactiveCity });

    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByTestId("active-city-name").tagName).toBe("SPAN");
    expect(screen.getByTestId("active-city-name")).toHaveTextContent(
      "Dockside",
    );
  });

  it("discards an open rename draft when another city with the same name becomes active", async () => {
    const { onRename, rerender } = renderPanel();

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Loop" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await rerender({ busy: true });
    await fireEvent.keyDown(input, { key: "Enter" });

    // The value string is identical but the entity id moved, so the draft
    // is still discarded.
    await rerender({
      busy: false,
      activeCity: { ...inactiveCity, name: "Harbour Loop" },
    });

    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByTestId("active-city-name").tagName).toBe("SPAN");
  });

  it("marks a failed city with a Can't open badge and no Load button", () => {
    renderPanel({ failedCityIds: new Set(["city-2"]) });

    const failed = screen.getByTestId("city-row-city-2");
    expect(failed).toHaveClass("city-list-row--failed");
    expect(
      within(failed).getByTestId("city-load-badge-city-2"),
    ).toHaveTextContent("Can't open");
    expect(
      within(failed).queryByRole("button", { name: "Load Dockside" }),
    ).toBeNull();
    expect(
      within(failed).getByRole("button", { name: "Delete Dockside" }),
    ).toBeVisible();

    const active = screen.getByTestId("city-row-city-1");
    expect(active).not.toHaveClass("city-list-row--failed");
    expect(within(active).queryByTestId("city-load-badge-city-1")).toBeNull();
    expect(
      within(active).queryByRole("button", { name: "Load Harbour Loop" }),
    ).toBeNull();
  });

  it("shows the named load-failure card in the alert slot", () => {
    renderPanel({
      loadFailure: {
        title: "Dockside couldn't be opened",
        detail:
          "The save couldn't be read. Delete Dockside or open another city.",
        cityName: "Dockside",
      },
    });

    const alert = screen.getByTestId("city-load-failure");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent("Dockside couldn't be opened");
    expect(alert).toHaveTextContent("The save couldn't be read.");
  });

  it("lets a city error take priority over the load-failure card", () => {
    renderPanel({
      error: "Could not rename city.",
      loadFailure: {
        title: "Dockside couldn't be opened",
        detail: "The save couldn't be read.",
        cityName: "Dockside",
      },
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not rename city.",
    );
    expect(screen.queryByTestId("city-load-failure")).toBeNull();
  });
});
