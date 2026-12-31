import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "svelte";
import CityList from "../../src/components/city/CityList.svelte";
import CityLibraryScreen from "../../src/components/city/CityLibraryScreen.svelte";
import NewCityScreen from "../../src/components/NewCityScreen.svelte";
import { SANDBOX_TEMPLATE_LABELS } from "../../src/domain/catalog/sandboxTemplates";
import type { CitySummary } from "../../src/persistence/citySaveStore";
import { MAP_SIZES, NEW_CITY_DEFAULTS } from "../../src/scenario/sandbox";

const CITIES = [
  {
    id: "city-new",
    name: "Maple Junction",
    createdAt: "2026-08-10T12:00:00.000Z",
    templateId: "crossroads",
    savedAt: "2026-08-10T13:00:00.000Z",
    chapter: null,
  },
  {
    id: "city-old",
    name: "Harbour City",
    createdAt: "2026-08-09T12:00:00.000Z",
    templateId: "blankGrid",
    savedAt: "2026-08-09T13:00:00.000Z",
    chapter: null,
  },
] satisfies CitySummary[];

function renderList(
  busy = false,
  activeNameReadOnly = false,
  failedCityIds?: ReadonlySet<string>,
) {
  const onLoad = vi.fn();
  const onRename = vi.fn(async () => true);
  const onDelete = vi.fn();
  render(CityList, {
    props: {
      cities: CITIES,
      activeCityId: "city-new",
      busy,
      failedCityIds,
      activeNameReadOnly,
      onLoad,
      onRename,
      onDelete,
    },
  });
  return { onLoad, onRename, onDelete };
}

/** Activate a row's pencil-activated name editor and return its input. */
async function openRowEditor(cityId: string, name: string) {
  await fireEvent.click(screen.getByRole("button", { name: `Rename ${name}` }));
  return screen.getByTestId(`city-name-${cityId}`) as HTMLInputElement;
}

describe("CityList", () => {
  it("marks the active row and loads an inactive city by ID", async () => {
    const { onLoad } = renderList();
    const active = screen.getByTestId("city-row-city-new");
    const inactive = screen.getByTestId("city-row-city-old");

    expect(within(active).getByText("Active")).toBeVisible();
    expect(within(active).getByText("Crossroads")).toBeVisible();
    expect(within(inactive).getByText("Blank Grid")).toBeVisible();
    expect(
      within(active).queryByRole("button", { name: "Load Maple Junction" }),
    ).toBeNull();

    await fireEvent.click(
      within(inactive).getByRole("button", { name: "Load Harbour City" }),
    );
    await waitFor(() => expect(onLoad).toHaveBeenCalledWith("city-old"));
  });

  it("labels a chapter city Campaign · Vancouver and leaves ordinary West End unchanged", () => {
    const chapterCity: CitySummary = {
      ...CITIES[0],
      id: "city-chapter",
      name: "West End",
      templateId: "westEnd",
      chapter: { id: "westEnd", finished: false },
    };
    const ordinaryWestEnd: CitySummary = {
      ...CITIES[1],
      templateId: "westEnd",
      chapter: null,
    };
    render(CityList, {
      props: {
        cities: [chapterCity, ordinaryWestEnd],
        activeCityId: null,
        busy: false,
        onLoad: vi.fn(),
        onRename: vi.fn(async () => true),
        onDelete: vi.fn(),
      },
    });

    expect(
      within(screen.getByTestId("city-row-city-chapter")).getByText(
        "Campaign · Vancouver",
      ),
    ).toBeVisible();
    expect(
      within(screen.getByTestId("city-row-city-old")).getByText(
        SANDBOX_TEMPLATE_LABELS.westEnd,
      ),
    ).toBeVisible();
  });

  it("marks a failed city with a Can't open badge and no Load button", async () => {
    vi.useFakeTimers();
    try {
      const { onDelete } = renderList(false, false, new Set(["city-old"]));
      const failed = screen.getByTestId("city-row-city-old");
      const healthy = screen.getByTestId("city-row-city-new");

      expect(failed).toHaveClass("city-list-row--failed");
      expect(
        within(failed).getByTestId("city-load-badge-city-old"),
      ).toHaveTextContent("Can't open");
      // The badge replaces the saved-time line; the template stays.
      expect(within(failed).queryByText(/^Saved/)).toBeNull();
      expect(within(failed).getByText("Blank Grid")).toBeVisible();
      expect(
        within(failed).queryByRole("button", { name: "Load Harbour City" }),
      ).toBeNull();
      expect(
        within(failed).getByRole("button", { name: "Delete Harbour City" }),
      ).toBeVisible();

      expect(healthy).not.toHaveClass("city-list-row--failed");
      expect(
        within(healthy).queryByTestId("city-load-badge-city-new"),
      ).toBeNull();

      // Delete still arms and confirms on a failed row.
      await fireEvent.click(
        within(failed).getByRole("button", { name: "Delete Harbour City" }),
      );
      expect(failed).toHaveClass("city-list-row--armed");
      await fireEvent.click(
        within(failed).getByRole("button", {
          name: "Confirm delete Harbour City",
        }),
      );
      await vi.waitFor(() => expect(onDelete).toHaveBeenCalledWith("city-old"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the city name as row text with a pencil, not an always-open input", () => {
    renderList();
    const row = screen.getByTestId("city-row-city-old");

    // The name is visible text; the editor opens only through the pencil.
    expect(within(row).getByTestId("city-name-city-old")).toHaveTextContent(
      "Harbour City",
    );
    expect(within(row).getByTestId("city-name-city-old")).toHaveAttribute(
      "title",
      "Harbour City",
    );
    expect(
      within(row).getByRole("button", { name: "Rename Harbour City" }),
    ).toBeVisible();
    expect(within(row).queryByRole("textbox")).toBeNull();
  });

  it("renders a colored initial avatar in every row", () => {
    renderList();
    const avatarNew = within(
      screen.getByTestId("city-row-city-new"),
    ).getByTestId("city-avatar");
    const avatarOld = within(
      screen.getByTestId("city-row-city-old"),
    ).getByTestId("city-avatar");

    expect(avatarNew).toHaveTextContent(/^M$/);
    expect(avatarOld).toHaveTextContent(/^H$/);
    // The color is derived from the stable city id as an inline style.
    expect(avatarNew.style.backgroundColor).not.toBe("");
    expect(avatarOld.style.backgroundColor).not.toBe("");
  });

  it("preserves surrogate-pair initials in the city avatar", () => {
    render(CityList, {
      props: {
        cities: [{ ...CITIES[0], name: " 𐐷 Town" }],
        activeCityId: null,
        busy: false,
        onLoad: vi.fn(),
        onRename: vi.fn(async () => true),
        onDelete: vi.fn(),
      },
    });
    expect(screen.getByTestId("city-avatar").textContent).toBe("𐐷");
  });

  it("derives the avatar color from city.id, not the editable name", () => {
    const baseProps = {
      activeCityId: "city-new",
      busy: false,
      onLoad: vi.fn(),
      onRename: vi.fn(async () => true),
      onDelete: vi.fn(),
    };
    const first = render(CityList, { props: { cities: CITIES, ...baseProps } });
    const avatarNew = within(
      screen.getByTestId("city-row-city-new"),
    ).getByTestId("city-avatar");
    const avatarOld = within(
      screen.getByTestId("city-row-city-old"),
    ).getByTestId("city-avatar");
    const colorNew = avatarNew.style.backgroundColor;
    expect(colorNew).not.toBe("");
    expect(avatarOld.style.backgroundColor).not.toBe(colorNew);
    first.unmount();

    // A different name on the same id keeps the id-derived color while the
    // initial follows the new name.
    render(CityList, {
      props: {
        cities: [{ ...CITIES[0], name: "Zephyr Junction" }, CITIES[1]],
        ...baseProps,
      },
    });
    const renamed = within(screen.getByTestId("city-row-city-new")).getByTestId(
      "city-avatar",
    );
    expect(renamed.style.backgroundColor).toBe(colorNew);
    expect(renamed).toHaveTextContent(/^Z$/);
  });

  it("trims an inline rename and commits once on Enter followed by blur", async () => {
    const { onRename } = renderList();
    const input = await openRowEditor("city-new", "Maple Junction");

    await fireEvent.input(input, { target: { value: "  Maple Central  " } });
    await fireEvent.keyDown(input, { key: "Enter" });
    await fireEvent.blur(input);

    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith("city-new", "Maple Central");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("rejects a whitespace-only city name", async () => {
    const { onRename } = renderList();
    const input = await openRowEditor("city-new", "Maple Junction");

    await fireEvent.input(input, { target: { value: "   " } });
    await fireEvent.blur(input);

    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByTestId("city-name-city-new")).toHaveTextContent(
      "Maple Junction",
    );
  });

  it("warns a row draft duplicating another city's name and blocks the rename", async () => {
    const { onRename } = renderList();
    const input = await openRowEditor("city-new", "Maple Junction");

    // cityNameKey normalization: different case and inner spacing still
    // collide with the other row's saved name.
    await fireEvent.input(input, { target: { value: "harbour  city" } });
    expect(
      screen.getByText(
        "You already have a city called Harbour City. Pick another name.",
      ),
    ).toBeVisible();

    await fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).not.toHaveBeenCalled();
    // The duplicate draft stays open for an explicit retry.
    expect(screen.getByTestId("city-name-city-new")).toBe(input);
    expect(input).toHaveValue("harbour  city");
  });

  it("restores the canonical city name and contains Escape", async () => {
    const { onRename } = renderList();
    const input = await openRowEditor("city-new", "Maple Junction");
    const parentEscape = vi.fn();
    window.addEventListener("keydown", parentEscape);

    await fireEvent.input(input, { target: { value: "Unsaved name" } });
    await fireEvent.keyDown(input, { key: "Escape" });

    expect(onRename).not.toHaveBeenCalled();
    expect(parentEscape).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByTestId("city-name-city-new")).toHaveTextContent(
      "Maple Junction",
    );
    window.removeEventListener("keydown", parentEscape);
  });

  it("commits a pending rename before loading the city", async () => {
    const { onLoad, onRename } = renderList();
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    // mousedown.preventDefault keeps the press from blur-committing the
    // draft, so the click itself must flush it before firing onLoad.
    await fireEvent.click(
      screen.getByRole("button", { name: "Load Harbour City" }),
    );

    expect(onRename).toHaveBeenCalledWith("city-old", "Harbour Reef");
    await waitFor(() => expect(onLoad).toHaveBeenCalledWith("city-old"));
  });

  it("keeps the draft and skips the load when the rename is refused", async () => {
    const onLoad = vi.fn();
    const onRename = vi.fn(async () => false);
    render(CityList, {
      props: {
        cities: CITIES,
        activeCityId: "city-new",
        busy: false,
        onLoad,
        onRename,
        onDelete: vi.fn(),
      },
    });
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(
      screen.getByRole("button", { name: "Load Harbour City" }),
    );

    // The refused rename re-opens the draft so a retry can commit it; the
    // load must not discard it by replacing the library.
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: "Rename Harbour City" }),
      ).toHaveValue("Harbour Reef"),
    );
    expect(onRename).toHaveBeenCalledWith("city-old", "Harbour Reef");
    expect(onLoad).not.toHaveBeenCalled();
  });

  it("re-opens the draft when a blur-committed rename is refused", async () => {
    const onRename = vi.fn(async () => false);
    render(CityList, {
      props: {
        cities: CITIES,
        activeCityId: "city-new",
        busy: false,
        onLoad: vi.fn(),
        onRename,
        onDelete: vi.fn(),
      },
    });
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.blur(input);

    expect(onRename).toHaveBeenCalledWith("city-old", "Harbour Reef");
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: "Rename Harbour City" }),
      ).toHaveValue("Harbour Reef"),
    );
  });

  it("requires two Delete clicks", async () => {
    vi.useFakeTimers();
    try {
      const { onDelete } = renderList();
      const row = screen.getByTestId("city-row-city-old");
      const del = within(row).getByRole("button", {
        name: "Delete Harbour City",
      });

      await fireEvent.click(del);
      // Armed: the button keeps its Delete text under the confirm accessible
      // name, Keep replaces the whole non-delete slot, the metadata sublines
      // become the destructive warning, and nothing is deleted yet.
      expect(del).toHaveTextContent("Delete");
      expect(del).toHaveAccessibleName("Confirm delete Harbour City");
      expect(row).toHaveClass("city-list-row--armed");
      expect(within(row).getByRole("button", { name: "Keep" })).toBeVisible();
      expect(
        within(row).queryByRole("button", { name: "Load Harbour City" }),
      ).toBeNull();
      expect(within(row).queryByText("Blank Grid")).toBeNull();
      expect(within(row).queryByText(/^Saved/)).toBeNull();
      expect(within(row).getByText("Delete for good?")).toBeVisible();
      expect(onDelete).not.toHaveBeenCalled();

      await fireEvent.click(
        within(row).getByRole("button", {
          name: "Confirm delete Harbour City",
        }),
      );
      await vi.waitFor(() => expect(onDelete).toHaveBeenCalledWith("city-old"));
      expect(onDelete).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("disarms five seconds after arming and restores the resting row", async () => {
    vi.useFakeTimers();
    try {
      const { onDelete } = renderList();
      const row = screen.getByTestId("city-row-city-old");
      const del = within(row).getByRole("button", {
        name: "Delete Harbour City",
      });

      await fireEvent.click(del);
      expect(row).toHaveClass("city-list-row--armed");

      await vi.advanceTimersByTimeAsync(5_000);
      expect(row).not.toHaveClass("city-list-row--armed");
      expect(del).toHaveAccessibleName("Delete Harbour City");
      expect(
        within(row).getByRole("button", { name: "Load Harbour City" }),
      ).toBeVisible();
      expect(within(row).getByText("Blank Grid")).toBeVisible();
      expect(within(row).queryByText("Delete for good?")).toBeNull();
      expect(within(row).queryByRole("button", { name: "Keep" })).toBeNull();
      expect(onDelete).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("disarms on an outside click but not on the arming or confirming press", async () => {
    // Fake timers keep the pending five-second disarm from racing the
    // assertions in this test, which never advances time.
    vi.useFakeTimers();
    try {
      const { onDelete } = renderList();
      const row = screen.getByTestId("city-row-city-old");
      const del = within(row).getByRole("button", {
        name: "Delete Harbour City",
      });

      await fireEvent.click(del);
      // The arming press itself must not read as an outside click.
      expect(row).toHaveClass("city-list-row--armed");

      await fireEvent.click(document.body);
      expect(row).not.toHaveClass("city-list-row--armed");
      expect(del).toHaveAccessibleName("Delete Harbour City");
      expect(onDelete).not.toHaveBeenCalled();

      // Rearm and confirm: the confirming press is not an outside click.
      await fireEvent.click(del);
      expect(row).toHaveClass("city-list-row--armed");
      await fireEvent.click(
        within(row).getByRole("button", {
          name: "Confirm delete Harbour City",
        }),
      );
      await vi.waitFor(() => expect(onDelete).toHaveBeenCalledWith("city-old"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("Keep disarms without deleting, and rearming restarts the timer", async () => {
    vi.useFakeTimers();
    try {
      const { onDelete } = renderList();
      const row = screen.getByTestId("city-row-city-old");
      const del = within(row).getByRole("button", {
        name: "Delete Harbour City",
      });

      await fireEvent.click(del);
      // Disarm partway into the first window so a stale, uncleared timer
      // would expire while the rearmed row must still be armed.
      await vi.advanceTimersByTimeAsync(3_000);
      await fireEvent.click(within(row).getByRole("button", { name: "Keep" }));
      expect(row).not.toHaveClass("city-list-row--armed");
      expect(
        within(row).getByRole("button", { name: "Load Harbour City" }),
      ).toBeVisible();
      expect(onDelete).not.toHaveBeenCalled();

      // The rearmed row runs a fresh five-second window, not the old one:
      // the original deadline (2 s from now) passes while still armed, and
      // only the fresh deadline disarms it.
      await fireEvent.click(del);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(row).toHaveClass("city-list-row--armed");
      await vi.advanceTimersByTimeAsync(3_000);
      expect(row).not.toHaveClass("city-list-row--armed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips the delete when the confirming press flushes a refused rename", async () => {
    vi.useFakeTimers();
    try {
      const onRename = vi.fn(async () => false);
      const onDelete = vi.fn();
      render(CityList, {
        props: {
          cities: CITIES,
          activeCityId: "city-new",
          busy: false,
          onLoad: vi.fn(),
          onRename,
          onDelete,
        },
      });
      const input = await openRowEditor("city-old", "Harbour City");
      await fireEvent.input(input, { target: { value: "Harbour Reef" } });

      const row = screen.getByTestId("city-row-city-old");
      await fireEvent.click(
        within(row).getByRole("button", { name: "Delete Harbour City" }),
      );
      await fireEvent.click(
        within(row).getByRole("button", {
          name: "Confirm delete Harbour City",
        }),
      );

      // The confirm flushes names before deleting, so a refused rename
      // blocks the delete exactly like it blocks the load.
      await vi.waitFor(() =>
        expect(onRename).toHaveBeenCalledWith("city-old", "Harbour Reef"),
      );
      expect(onDelete).not.toHaveBeenCalled();
      expect(row).not.toHaveClass("city-list-row--armed");
      await vi.waitFor(() =>
        expect(
          screen.getByRole("textbox", { name: "Rename Harbour City" }),
        ).toHaveValue("Harbour Reef"),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("disarms on an outside click when the city id needs selector escaping", async () => {
    render(CityList, {
      props: {
        cities: [{ ...CITIES[0], id: "city-quote'", name: "Quoted City" }],
        activeCityId: null,
        busy: false,
        onLoad: vi.fn(),
        onRename: vi.fn(async () => true),
        onDelete: vi.fn(),
      },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: "Delete Quoted City" }),
    );
    expect(document.querySelector(".city-list-row--armed")).not.toBeNull();

    await fireEvent.click(document.body);

    expect(document.querySelector(".city-list-row--armed")).toBeNull();
  });

  it("keeps Delete armed when opening the armed row's name editor", async () => {
    renderList();
    const row = screen.getByTestId("city-row-city-old");
    await fireEvent.click(
      within(row).getByRole("button", { name: "Delete Harbour City" }),
    );
    expect(row).toHaveClass("city-list-row--armed");

    await fireEvent.click(
      within(row).getByRole("button", { name: "Rename Harbour City" }),
    );

    expect(
      screen.getByRole("textbox", { name: "Rename Harbour City" }),
    ).toBeVisible();
    expect(row).toHaveClass("city-list-row--armed");
  });

  it("returns focus to Delete when Keep disarms the row", async () => {
    renderList();
    const row = screen.getByTestId("city-row-city-old");
    const deleteButton = within(row).getByRole("button", {
      name: "Delete Harbour City",
    });
    await fireEvent.click(deleteButton);
    const keep = within(row).getByRole("button", { name: "Keep" });
    keep.focus();

    await fireEvent.click(keep);

    expect(row).not.toHaveClass("city-list-row--armed");
    expect(deleteButton).toHaveFocus();
  });

  it("disarms when persistence turns busy", async () => {
    const onRename = vi.fn(async () => true);
    const { rerender } = render(CityList, {
      props: {
        cities: CITIES,
        activeCityId: "city-new",
        busy: false,
        onLoad: vi.fn(),
        onRename,
        onDelete: vi.fn(),
      },
    });
    const row = screen.getByTestId("city-row-city-old");

    await fireEvent.click(
      within(row).getByRole("button", { name: "Delete Harbour City" }),
    );
    expect(row).toHaveClass("city-list-row--armed");

    await rerender({ busy: true });
    expect(row).not.toHaveClass("city-list-row--armed");
    expect(
      screen.getByRole("button", { name: "Delete Harbour City" }),
    ).toBeDisabled();
  });

  it("disarms when the armed city disappears from the list", async () => {
    const onRename = vi.fn(async () => true);
    const { rerender } = render(CityList, {
      props: {
        cities: CITIES,
        activeCityId: null,
        busy: false,
        onLoad: vi.fn(),
        onRename,
        onDelete: vi.fn(),
      },
    });
    const row = screen.getByTestId("city-row-city-old");

    await fireEvent.click(
      within(row).getByRole("button", { name: "Delete Harbour City" }),
    );
    expect(row).toHaveClass("city-list-row--armed");

    await rerender({ cities: [CITIES[0]] });
    expect(screen.queryByTestId("city-row-city-old")).toBeNull();
    // If the same id returns, it comes back resting, not still armed.
    await rerender({ cities: CITIES });
    expect(screen.getByTestId("city-row-city-old")).not.toHaveClass(
      "city-list-row--armed",
    );
  });

  it("marks row name text dir=auto so RTL names ellipsize the right end", () => {
    // An RTL city name inside an LTR ellipsized container clips the wrong
    // end unless the name element carries dir="auto" itself.
    render(CityList, {
      props: {
        cities: [
          { ...CITIES[0], id: "city-rtl", name: "الرياض المركزية" },
          CITIES[1],
        ],
        activeCityId: null,
        busy: false,
        onLoad: vi.fn(),
        onRename: vi.fn(async () => true),
        onDelete: vi.fn(),
      },
    });

    expect(screen.getByTestId("city-name-city-rtl")).toHaveAttribute(
      "dir",
      "auto",
    );
    expect(screen.getByTestId("city-name-city-old")).toHaveAttribute(
      "dir",
      "auto",
    );
  });

  it("drops a row Load whose name flush resolves after the list unmounts", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const onLoad = vi.fn();
    const { unmount } = render(CityList, {
      props: {
        cities: CITIES,
        activeCityId: "city-new",
        busy: false,
        onLoad,
        onRename,
        onDelete: vi.fn(),
      },
    });
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(
      screen.getByRole("button", { name: "Load Harbour City" }),
    );

    // The library swaps out (or the dock panel closes) while the rename
    // write is still in flight: the deferred Load must not reopen the city
    // the user already left.
    unmount();
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onLoad).not.toHaveBeenCalled();
  });

  it("drops a confirmed row Delete whose name flush resolves after the list unmounts", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const onDelete = vi.fn();
    const { unmount } = render(CityList, {
      props: {
        cities: CITIES,
        activeCityId: "city-new",
        busy: false,
        onLoad: vi.fn(),
        onRename,
        onDelete,
      },
    });
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    const row = screen.getByTestId("city-row-city-old");
    await fireEvent.click(
      within(row).getByRole("button", { name: "Delete Harbour City" }),
    );
    await fireEvent.click(
      within(row).getByRole("button", {
        name: "Confirm delete Harbour City",
      }),
    );

    // Same unmount race as Load, but destructive: a late Delete would
    // remove a city the user is no longer looking at.
    unmount();
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onDelete).not.toHaveBeenCalled();
  });

  it("drops a confirmed row Delete whose target left the list during the name flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const onDelete = vi.fn();
    const { rerender } = render(CityList, {
      props: {
        cities: CITIES,
        activeCityId: "city-new",
        busy: false,
        onLoad: vi.fn(),
        onRename,
        onDelete,
      },
    });
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    const row = screen.getByTestId("city-row-city-old");
    await fireEvent.click(
      within(row).getByRole("button", { name: "Delete Harbour City" }),
    );
    await fireEvent.click(
      within(row).getByRole("button", {
        name: "Confirm delete Harbour City",
      }),
    );

    // The confirmed id must still be listed when the flush lands: a
    // target that departed mid-flush must not be deleted sight-unseen.
    await rerender({ cities: [CITIES[0]] });
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onDelete).not.toHaveBeenCalled();
  });

  it("still deletes a confirmed row whose target is failed", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const onDelete = vi.fn();
    const { rerender } = render(CityList, {
      props: {
        cities: CITIES,
        activeCityId: "city-new",
        busy: false,
        failedCityIds: new Set<string>(),
        onLoad: vi.fn(),
        onRename,
        onDelete,
      },
    });
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    const row = screen.getByTestId("city-row-city-old");
    await fireEvent.click(
      within(row).getByRole("button", { name: "Delete Harbour City" }),
    );
    await fireEvent.click(
      within(row).getByRole("button", {
        name: "Confirm delete Harbour City",
      }),
    );

    // Delete is the recovery path for a failed city: the target picking
    // up a failed mark mid-flush must not block the confirmed delete.
    await rerender({ failedCityIds: new Set(["city-old"]) });
    resolveRename(true);
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith("city-old"));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("drops a row Load whose target turned failed during the name flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const onLoad = vi.fn();
    const { rerender } = render(CityList, {
      props: {
        cities: CITIES,
        activeCityId: "city-new",
        busy: false,
        failedCityIds: new Set<string>(),
        onLoad,
        onRename,
        onDelete: vi.fn(),
      },
    });
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(
      screen.getByRole("button", { name: "Load Harbour City" }),
    );

    // While the rename flush is pending the clicked city fails to open
    // elsewhere: the stale continuation must not retry it — that would be
    // a load the user never asked for after the failure was known.
    await rerender({ failedCityIds: new Set(["city-old"]) });
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onLoad).not.toHaveBeenCalled();
  });

  it("drops a row Load whose target left the list during the name flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const onLoad = vi.fn();
    const { rerender } = render(CityList, {
      props: {
        cities: CITIES,
        activeCityId: "city-new",
        busy: false,
        failedCityIds: new Set<string>(),
        onLoad,
        onRename,
        onDelete: vi.fn(),
      },
    });
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(
      screen.getByRole("button", { name: "Load Harbour City" }),
    );

    // The clicked city is gone by the time the flush lands (e.g. a delete
    // committed elsewhere): loading must not fire for a vanished id.
    await rerender({ cities: [CITIES[0]] });
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onLoad).not.toHaveBeenCalled();
  });

  it("still loads a row whose target stays listed and openable after the flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const onLoad = vi.fn();
    const { rerender } = render(CityList, {
      props: {
        cities: CITIES,
        activeCityId: "city-new",
        busy: false,
        failedCityIds: new Set<string>(),
        onLoad,
        onRename,
        onDelete: vi.fn(),
      },
    });
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(
      screen.getByRole("button", { name: "Load Harbour City" }),
    );

    // A different city's failure mid-flush must not block this load: the
    // revalidation checks the clicked id, not the whole failed set.
    await rerender({ failedCityIds: new Set(["city-new"]) });
    resolveRename(true);
    await waitFor(() => expect(onLoad).toHaveBeenCalledWith("city-old"));
    expect(onLoad).toHaveBeenCalledTimes(1);
  });

  it("ignores a second row Load while the first name flush is still pending", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const onLoad = vi.fn();
    render(CityList, {
      props: {
        cities: [
          CITIES[0],
          CITIES[1],
          {
            ...CITIES[1],
            id: "city-third",
            name: "Third City",
            savedAt: "2026-08-08T13:00:00.000Z",
          },
        ],
        activeCityId: "city-new",
        busy: false,
        failedCityIds: new Set<string>(),
        onLoad,
        onRename,
        onDelete: vi.fn(),
      },
    });
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    const harbourLoad = screen.getByRole("button", {
      name: "Load Harbour City",
    });
    const thirdLoad = screen.getByRole("button", { name: "Load Third City" });
    await fireEvent.click(harbourLoad);

    // The pending window marks every row Load aria-disabled — never
    // natively disabled, so keyboard focus survives — instead of leaving
    // an enabled-looking control that silently swallows the press.
    expect(harbourLoad).toHaveAttribute("aria-disabled", "true");
    expect(thirdLoad).toHaveAttribute("aria-disabled", "true");
    expect(thirdLoad).toBeEnabled();

    // A second press during the first flush repeats nothing useful: both
    // deferred loads would race the persistence gate into a spurious busy
    // error, so the single-flight guard drops it like Continue does.
    await fireEvent.click(thirdLoad);

    resolveRename(true);
    await waitFor(() => expect(onLoad).toHaveBeenCalledWith("city-old"));
    expect(onLoad).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(thirdLoad).not.toHaveAttribute("aria-disabled"));
  });

  it("disables city mutations while persistence is busy", async () => {
    const { onLoad } = renderList(true);
    // Load stays focusable like the library's Continue/New City: it is
    // aria-disabled (and the press is dropped) instead of natively
    // disabled, so a flush or autosave flipping busy cannot drop
    // keyboard focus to <body>.
    const load = screen.getByRole("button", { name: "Load Harbour City" });
    expect(load).not.toBeDisabled();
    expect(load).toHaveAttribute("aria-disabled", "true");
    await fireEvent.click(load);
    expect(onLoad).not.toHaveBeenCalled();
    for (const pencil of screen.getAllByRole("button", { name: /^Rename / })) {
      expect(pencil).toBeDisabled();
    }
    for (const button of screen.getAllByRole("button", { name: /^Delete / })) {
      expect(button).toBeDisabled();
    }
  });

  describe("with activeNameReadOnly (the City dock)", () => {
    it("keeps the active row name read-only and labels it Playing", () => {
      renderList(false, true);

      const activeRow = screen.getByTestId("city-row-city-new");
      const rowName = within(activeRow).getByTestId("city-name-city-new");
      expect(rowName).toHaveTextContent("Maple Junction");
      expect(within(activeRow).queryByRole("textbox")).toBeNull();
      expect(
        within(activeRow).queryByRole("button", {
          name: "Rename Maple Junction",
        }),
      ).toBeNull();
      expect(within(activeRow).getByText("Playing")).toBeVisible();
      expect(within(activeRow).queryByText("Active")).toBeNull();

      // Inactive rows keep the pencil-activated editor, Load and Delete.
      const inactiveRow = screen.getByTestId("city-row-city-old");
      expect(
        within(inactiveRow).getByRole("button", {
          name: "Rename Harbour City",
        }),
      ).toBeVisible();
      expect(
        within(inactiveRow).getByRole("button", { name: "Load Harbour City" }),
      ).toBeVisible();
    });

    it("retains two-click Delete on the read-only active row", async () => {
      const { onDelete } = renderList(false, true);

      const row = screen.getByTestId("city-row-city-new");
      const del = within(row).getByRole("button", {
        name: "Delete Maple Junction",
      });
      await fireEvent.click(del);
      // Armed dock row: Keep replaces the Playing marker under the confirm
      // accessible name, and nothing is deleted before the confirming press.
      expect(del).toHaveTextContent("Delete");
      expect(del).toHaveAccessibleName("Confirm delete Maple Junction");
      expect(within(row).getByRole("button", { name: "Keep" })).toBeVisible();
      expect(within(row).queryByText("Playing")).toBeNull();
      expect(within(row).getByText("Delete for good?")).toBeVisible();
      expect(onDelete).not.toHaveBeenCalled();
      await fireEvent.click(del);
      expect(onDelete).toHaveBeenCalledWith("city-new");
    });

    it("marks the read-only active name dir=auto for RTL city names", () => {
      render(CityList, {
        props: {
          cities: [{ ...CITIES[0], name: "الرياض المركزية" }, CITIES[1]],
          activeCityId: "city-new",
          busy: false,
          activeNameReadOnly: true,
          onLoad: vi.fn(),
          onRename: vi.fn(async () => true),
          onDelete: vi.fn(),
        },
      });

      const rowName = screen.getByTestId("city-name-city-new");
      expect(rowName).toHaveTextContent("الرياض المركزية");
      expect(rowName).toHaveAttribute("dir", "auto");
    });

    it("keeps the read-only name and Delete available while busy only disables Delete", () => {
      renderList(true, true);

      const activeRow = screen.getByTestId("city-row-city-new");
      // The read-only name is plain text, not a disabled control.
      expect(
        within(activeRow).getByTestId("city-name-city-new"),
      ).toHaveTextContent("Maple Junction");
      expect(
        within(activeRow).getByRole("button", {
          name: "Delete Maple Junction",
        }),
      ).toBeDisabled();
    });
  });
});

describe("CityLibraryScreen", () => {
  function renderLibrary(
    onRename: (id: string, name: string) => Promise<boolean>,
    overrides: {
      cities?: CitySummary[] | null;
      lastPlayedCityId?: string | null;
      failedCityIds?: ReadonlySet<string>;
      loadFailure?: {
        title: string;
        detail: string;
        cityName: string;
      } | null;
      error?: string | null;
    } = {},
  ) {
    const onContinue = vi.fn();
    const onLoad = vi.fn();
    const onNewCity = vi.fn();
    const onCampaign = vi.fn();
    const props: ComponentProps<typeof CityLibraryScreen> = {
      cities: CITIES,
      activeCityId: null,
      lastPlayedCityId: null,
      failedCityIds: new Set<string>(),
      loadFailure: null,
      busy: false,
      error: null,
      onContinue,
      onLoad,
      onRename,
      onDelete: vi.fn(),
      onNewCity,
      onCampaign,
      ...overrides,
    };
    const rendered = render(CityLibraryScreen, { props });
    return {
      onContinue,
      onLoad,
      onNewCity,
      onCampaign,
      unmount: rendered.unmount,
      rerender: (next: Partial<ComponentProps<typeof CityLibraryScreen>>) =>
        rendered.rerender({ ...props, ...next }),
    };
  }

  it("renders the Continue card with name and saved time, plus Your cities count", () => {
    renderLibrary(vi.fn(async () => true));

    const continueButton = screen.getByRole("button", {
      name: /^Continue Maple Junction/,
    });
    expect(continueButton).toBeVisible();
    expect(continueButton.querySelector("time[datetime]")).toHaveAttribute(
      "datetime",
      CITIES[0].savedAt,
    );
    expect(screen.getByText("Your cities")).toBeVisible();
    expect(screen.getByText("Your cities")).toHaveTextContent("2");
    expect(screen.getByRole("button", { name: /^New City/ })).toBeVisible();
  });

  it("commits a pending row rename before opening Campaign", async () => {
    const onRename = vi.fn(async () => true);
    const { onCampaign } = renderLibrary(onRename);
    const input = await openRowEditor("city-new", "Maple Junction");

    await fireEvent.input(input, { target: { value: "Maple Central" } });
    await fireEvent.click(screen.getByRole("button", { name: /^Campaign/ }));

    expect(onRename).toHaveBeenCalledWith("city-new", "Maple Central");
    await waitFor(() => expect(onCampaign).toHaveBeenCalledTimes(1));
  });

  it("uses the same default template and size in the library hint and New City form", () => {
    renderLibrary(vi.fn(async () => true));
    render(NewCityScreen, {
      props: { busy: false, error: null, cities: [], onCreate: vi.fn() },
    });

    const template = SANDBOX_TEMPLATE_LABELS[NEW_CITY_DEFAULTS.templateId];
    const size = MAP_SIZES[NEW_CITY_DEFAULTS.mapSize].label;
    expect(screen.getByText(`${template} · ${size}`)).toBeVisible();
    const templateGroup = screen.getByRole("group", { name: "Template" });
    const sizeGroup = screen.getByRole("group", { name: "Map size" });
    expect(
      within(templateGroup).getByRole("radio", {
        name: new RegExp(`^${template}`),
      }),
    ).toBeChecked();
    expect(
      within(sizeGroup).getByRole("radio", {
        name: new RegExp(`^${size}`),
      }),
    ).toBeChecked();
  });

  it("commits a pending row rename before continuing", async () => {
    const onRename = vi.fn(async () => true);
    const { onContinue } = renderLibrary(onRename);
    const input = await openRowEditor("city-new", "Maple Junction");

    await fireEvent.input(input, { target: { value: "Maple Central" } });
    // Continue uses the same prevented mousedown as a row Load, so the click
    // itself flushes the draft before the continue swaps out the library.
    await fireEvent.click(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    );

    expect(onRename).toHaveBeenCalledWith("city-new", "Maple Central");
    await waitFor(() => expect(onContinue).toHaveBeenCalledWith("city-new"));
  });

  it("waits for an in-flight row rename before continuing", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onContinue } = renderLibrary(onRename);
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    );
    expect(onContinue).not.toHaveBeenCalled();

    resolveRename(true);
    await waitFor(() => expect(onContinue).toHaveBeenCalledWith("city-new"));
  });

  it("drops a Continue click whose target turned failed during the name flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onContinue, rerender } = renderLibrary(onRename);
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    );

    // While the rename flush is pending the clicked target fails: the
    // derived Continue selection moves to Harbour City, but the click must
    // not open it — or anything else — without a fresh user action.
    await rerender({ failedCityIds: new Set(["city-new"]) });
    expect(
      screen.getByRole("button", { name: /^Continue Harbour City/ }),
    ).toBeVisible();
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onContinue).not.toHaveBeenCalled();
  });

  it("drops a Continue click whose target left the list during the name flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onContinue, rerender } = renderLibrary(onRename);
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    );

    // The clicked city is gone by the time the flush lands (e.g. a delete
    // committed elsewhere): continuing must not throw or pick a fallback.
    await rerender({ cities: [CITIES[1]] });
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onContinue).not.toHaveBeenCalled();
  });

  it("queues only one deferred Continue while the name flush is pending", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onContinue } = renderLibrary(onRename);
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    const continueButton = screen.getByRole("button", {
      name: /^Continue Maple Junction/,
    });
    await fireEvent.click(continueButton);
    // A second press repeats the same intent; queueing another deferred
    // load would only bounce off the persistence busy gate as a spurious
    // "another action in progress" error.
    await fireEvent.click(continueButton);

    resolveRename(true);
    await waitFor(() => expect(onContinue).toHaveBeenCalledWith("city-new"));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it("re-enables Continue on the re-targeted city after a dropped flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onContinue, rerender } = renderLibrary(onRename);
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    );

    // The clicked target fails mid-flush: Continue re-targets to Harbour
    // City and stays aria-disabled until the stale flush settles, so a
    // press on the new target is never swallowed by the single-flight
    // guard — and the button is never really disabled, keeping keyboard
    // focus alive through the pending window.
    await rerender({ failedCityIds: new Set(["city-new"]) });
    const retargeted = screen.getByRole("button", {
      name: /^Continue Harbour City/,
    });
    await waitFor(() =>
      expect(retargeted).toHaveAttribute("aria-disabled", "true"),
    );
    expect(retargeted).toBeEnabled();

    resolveRename(true);
    await waitFor(() =>
      expect(retargeted).not.toHaveAttribute("aria-disabled"),
    );
    expect(retargeted).toBeEnabled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onContinue).not.toHaveBeenCalled();

    await fireEvent.click(retargeted);
    await waitFor(() => expect(onContinue).toHaveBeenCalledWith("city-old"));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it("keeps keyboard focus on Continue while its name flush is pending", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onContinue } = renderLibrary(onRename);
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    const continueButton = screen.getByRole("button", {
      name: /^Continue Maple Junction/,
    });
    // A keyboard user tabs to Continue and activates it; the pending flush
    // must not drop that focus to <body> the way a disabled attribute does.
    continueButton.focus();
    await fireEvent.click(continueButton);

    await waitFor(() =>
      expect(continueButton).toHaveAttribute("aria-disabled", "true"),
    );
    expect(continueButton).toBeEnabled();
    expect(continueButton).toHaveFocus();

    resolveRename(true);
    await waitFor(() => expect(onContinue).toHaveBeenCalledWith("city-new"));
    await waitFor(() =>
      expect(continueButton).not.toHaveAttribute("aria-disabled"),
    );
    expect(continueButton).toHaveFocus();
  });

  it("prevents held-Enter repeats on Continue so a re-targeted city needs a fresh press", () => {
    const { onContinue } = renderLibrary(
      vi.fn(async () => true),
      {
        lastPlayedCityId: "city-old",
      },
    );
    const continueButton = screen.getByRole("button", {
      name: /^Continue Harbour City/,
    });
    continueButton.focus();

    // jsdom does not turn Enter keydowns into clicks the way a browser
    // does, so pin the mechanism: a fresh Enter is left alone (the browser
    // clicks), while an auto-repeat is prevented — otherwise a key held
    // through a failed open would activate the re-targeted fallback city
    // once the pending window cleared, with no fresh press.
    const fresh = new KeyboardEvent("keydown", {
      key: "Enter",
      cancelable: true,
      bubbles: true,
    });
    continueButton.dispatchEvent(fresh);
    expect(fresh.defaultPrevented).toBe(false);

    const repeat = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      cancelable: true,
      bubbles: true,
    });
    continueButton.dispatchEvent(repeat);
    expect(repeat.defaultPrevented).toBe(true);
    expect(onContinue).not.toHaveBeenCalled();
  });

  it("keeps Continue, New City and Campaign aria-disabled, never natively disabled, while busy", async () => {
    const { onContinue, onLoad, onNewCity, onCampaign, rerender } =
      renderLibrary(vi.fn(async () => true));

    const continueButton = screen.getByRole("button", {
      name: /^Continue Maple Junction/,
    });
    const newCityButton = screen.getByRole("button", { name: /^New City/ });
    const campaignButton = screen.getByRole("button", { name: /^Campaign/ });
    continueButton.focus();

    // A busy flip (autosave, an in-flight rename write) must not natively
    // disable the focused card actions: jsdom does not reproduce the
    // browser's focus drop, so the pin is the mechanism — aria-disabled,
    // never disabled, focus retained, and the click guards swallow the
    // press for the whole busy window.
    await rerender({ busy: true });
    expect(continueButton).not.toBeDisabled();
    expect(continueButton).toHaveAttribute("aria-disabled", "true");
    expect(continueButton).toHaveFocus();
    expect(newCityButton).not.toBeDisabled();
    expect(newCityButton).toHaveAttribute("aria-disabled", "true");
    expect(campaignButton).not.toBeDisabled();
    expect(campaignButton).toHaveAttribute("aria-disabled", "true");

    await fireEvent.click(continueButton);
    await fireEvent.click(newCityButton);
    await fireEvent.click(campaignButton);
    expect(onContinue).not.toHaveBeenCalled();
    expect(onNewCity).not.toHaveBeenCalled();
    expect(onCampaign).not.toHaveBeenCalled();

    await rerender({ busy: false });
    expect(continueButton).not.toHaveAttribute("aria-disabled");
    expect(newCityButton).not.toHaveAttribute("aria-disabled");
    expect(campaignButton).not.toHaveAttribute("aria-disabled");
    await fireEvent.click(continueButton);
    await waitFor(() => expect(onContinue).toHaveBeenCalledWith("city-new"));
    await fireEvent.click(newCityButton);
    await waitFor(() => expect(onNewCity).toHaveBeenCalledTimes(1));
    await fireEvent.click(campaignButton);
    await waitFor(() => expect(onCampaign).toHaveBeenCalledTimes(1));
    expect(onLoad).not.toHaveBeenCalled();
  });

  it("marks every row Load aria-disabled while the name flush is pending", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onLoad } = renderLibrary(onRename);
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(
      screen.getByRole("button", { name: "Load Harbour City" }),
    );

    // Both rows' Load controls mark the pending window — aria-disabled,
    // still focusable — instead of an enabled-looking control that would
    // silently swallow the press.
    const loads = screen.getAllByRole("button", { name: /^Load / });
    expect(loads).toHaveLength(2);
    for (const load of loads) {
      expect(load).toHaveAttribute("aria-disabled", "true");
      expect(load).toBeEnabled();
    }

    resolveRename(true);
    await waitFor(() => expect(onLoad).toHaveBeenCalledWith("city-old"));
    expect(onLoad).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Load Harbour City" }),
      ).not.toHaveAttribute("aria-disabled"),
    );
  });

  it("drops a pending Continue when the library unmounts mid-flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onContinue, unmount } = renderLibrary(onRename);
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    );
    expect(onContinue).not.toHaveBeenCalled();

    // The player loads another city (or otherwise leaves) while the rename
    // flush is still pending: the library unmounts, so the deferred
    // Continue must not reopen the city it captured.
    unmount();
    resolveRename(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onContinue).not.toHaveBeenCalled();
  });

  it("continues the clicked city when a newer city appears during the name flush", async () => {
    let resolveRename!: (ok: boolean) => void;
    const onRename = vi.fn(
      () => new Promise<boolean>((done) => (resolveRename = done)),
    );
    const { onContinue, rerender } = renderLibrary(onRename);
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    );

    // A newer city landing mid-flush moves the derived target, but the
    // click still opens the city that was displayed — never a substitute.
    await rerender({
      cities: [
        {
          ...CITIES[0],
          id: "city-newest",
          name: "Newest Junction",
          savedAt: "2026-08-11T00:00:00.000Z",
        },
        ...CITIES,
      ],
    });
    expect(
      screen.getByRole("button", { name: /^Continue Newest Junction/ }),
    ).toBeVisible();
    resolveRename(true);

    await waitFor(() => expect(onContinue).toHaveBeenCalledWith("city-new"));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it("keeps the draft and skips New City when the rename is refused", async () => {
    const onRename = vi.fn(async () => false);
    const { onNewCity } = renderLibrary(onRename);
    const input = await openRowEditor("city-old", "Harbour City");

    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    await fireEvent.click(screen.getByRole("button", { name: /^New City/ }));

    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: "Rename Harbour City" }),
      ).toHaveValue("Harbour Reef"),
    );
    expect(onNewCity).not.toHaveBeenCalled();
  });

  it("retains loaded city controls for a non-list operation error", () => {
    const { container } = render(CityLibraryScreen, {
      props: {
        cities: CITIES,
        activeCityId: "city-new",
        lastPlayedCityId: null,
        failedCityIds: new Set<string>(),
        loadFailure: null,
        busy: false,
        error: "Could not rename city.",
        onContinue: vi.fn(),
        onLoad: vi.fn(),
        onRename: vi.fn(async () => true),
        onDelete: vi.fn(),
        onNewCity: vi.fn(),
        onCampaign: vi.fn(),
      },
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not rename city.",
    );
    expect(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    ).toBeVisible();
    // Live brand wordmark and the shipped brand icon on the key-art card.
    expect(screen.getByText("Caelum", { exact: true })).toBeVisible();
    expect(container.querySelector("img[src*='app-icon']")).not.toBeNull();
    expect(screen.getAllByTestId("city-avatar")).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "Load Harbour City" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Rename Maple Junction" }),
    ).toBeVisible();
    expect(screen.getAllByRole("button", { name: /^Delete / })).toHaveLength(2);
    expect(screen.getByRole("button", { name: /^New City/ })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Retry city list" }),
    ).toBeNull();
  });

  it("falls back to a healthy city when the last-played city failed to open", () => {
    renderLibrary(
      vi.fn(async () => true),
      {
        lastPlayedCityId: "city-old",
        failedCityIds: new Set(["city-old"]),
      },
    );

    // city-old was last played but failed, so Continue targets the newest
    // remaining city instead of hiding.
    expect(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    ).toBeVisible();
    const failed = screen.getByTestId("city-row-city-old");
    expect(failed).toHaveClass("city-list-row--failed");
    expect(
      within(failed).getByTestId("city-load-badge-city-old"),
    ).toHaveTextContent("Can't open");
    expect(
      within(failed).queryByRole("button", { name: "Load Harbour City" }),
    ).toBeNull();
  });

  it("hides Continue when every city failed but keeps New City and the list", () => {
    renderLibrary(
      vi.fn(async () => true),
      {
        failedCityIds: new Set(["city-new", "city-old"]),
      },
    );

    expect(screen.queryByRole("button", { name: /^Continue / })).toBeNull();
    expect(screen.getByRole("button", { name: /^New City/ })).toBeVisible();
    expect(screen.getByText("Your cities")).toHaveTextContent("2");
    expect(screen.getAllByTestId("city-load-badge-city-new")).toHaveLength(1);
    expect(screen.getAllByTestId("city-load-badge-city-old")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /^Load / })).toBeNull();
    // Delete stays available on every failed row.
    expect(screen.getAllByRole("button", { name: /^Delete / })).toHaveLength(2);
  });

  it("shows the named load-failure card above the city list", () => {
    renderLibrary(
      vi.fn(async () => true),
      {
        loadFailure: {
          title: "Harbour City couldn't be opened",
          detail:
            "The save couldn't be read. Delete Harbour City or open another city.",
          cityName: "Harbour City",
        },
      },
    );

    const alert = screen.getByTestId("city-load-failure");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent("Harbour City couldn't be opened");
    expect(alert).toHaveTextContent("The save couldn't be read.");
    expect(screen.getByTestId("city-list")).toBeVisible();
    expect(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    ).toBeVisible();
  });

  it("clamps the name in the Delete guidance, not a boilerplate substring", () => {
    // A city named "city" also matches the trailing "another city." —
    // the clamped span must wrap the guided name, so the text after the
    // span is the full remainder of the sentence.
    renderLibrary(
      vi.fn(async () => true),
      {
        loadFailure: {
          title: "city couldn't be opened",
          detail:
            "The save couldn't be read. Delete city or open another city.",
          cityName: "city",
        },
      },
    );

    const detailName = screen
      .getByTestId("city-load-failure")
      .querySelector(".city-load-failure-detail .city-load-failure-name");
    expect(detailName?.textContent).toBe("city");
    expect(detailName?.nextSibling?.textContent).toBe(" or open another city.");
  });

  it("lets a city error take priority over the load-failure card", () => {
    renderLibrary(
      vi.fn(async () => true),
      {
        error: "Could not rename city.",
        loadFailure: {
          title: "Harbour City couldn't be opened",
          detail: "The save couldn't be read.",
          cityName: "Harbour City",
        },
      },
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not rename city.",
    );
    expect(screen.queryByTestId("city-load-failure")).toBeNull();
  });

  it("uses a generic name placeholder on the New City form", () => {
    render(NewCityScreen, {
      props: { busy: false, error: null, cities: [], onCreate: vi.fn() },
    });

    expect(screen.getByLabelText("City name")).toHaveAttribute(
      "placeholder",
      "Name your city",
    );
  });

  it("shows Campaign only on the first-launch New City screen", async () => {
    const onOpenCampaign = vi.fn();
    const first = render(NewCityScreen, {
      props: {
        busy: false,
        error: null,
        cities: [],
        onCreate: vi.fn(),
        onOpenCampaign,
      },
    });
    const campaign = screen.getByRole("button", { name: "Campaign" });
    expect(campaign).toBeVisible();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    await fireEvent.click(campaign);
    expect(onOpenCampaign).toHaveBeenCalledTimes(1);
    first.unmount();

    render(NewCityScreen, {
      props: {
        busy: false,
        error: null,
        cities: [CITIES[0]],
        onCreate: vi.fn(),
        onCancel: vi.fn(),
        onOpenCampaign,
      },
    });
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Campaign" })).toBeNull();
  });
});
