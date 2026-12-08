import type { RuntimePersistenceView } from "./workingSaveRuntime";

export type SaveStatusState = "saving" | "failed" | "dirty" | "saved" | "none";

export interface SaveStatus {
  state: SaveStatusState;
  label: string;
  canRetry: boolean;
}

// One semantic projection shared by the topbar chip and the City dock.
// Precedence: saving > no-active fallback > failed > dirty > saved — the
// saving>failed>dirty>saved order is scoped to an active city. Busy never
// relabels an active city — it only disables actions (an unpaused city
// stays dirty between autosaves by design).
export function saveStatus(
  view: RuntimePersistenceView,
  nowMs: number,
): SaveStatus {
  if (view.save === "saving") {
    return { state: "saving", label: "Saving…", canRetry: false };
  }
  if (view.activeCity === null) {
    return {
      state: "none",
      label: view.busy ? "Working…" : "Not saved",
      canRetry: false,
    };
  }
  if (view.save === "failed") {
    return { state: "failed", label: "Couldn't save", canRetry: true };
  }
  if (view.dirty) {
    return { state: "dirty", label: "Unsaved changes", canRetry: false };
  }
  const savedAtMs = Date.parse(view.activeCity.savedAt);
  if (!Number.isFinite(savedAtMs)) {
    return { state: "none", label: "Not saved", canRetry: false };
  }
  const seconds = Math.max(0, Math.floor((nowMs - savedAtMs) / 1000));
  const age =
    seconds < 60
      ? `${seconds} s`
      : seconds < 3600
        ? `${Math.floor(seconds / 60)} min`
        : seconds < 86400
          ? `${Math.floor(seconds / 3600)} h`
          : `${Math.floor(seconds / 86400)} d`;
  return { state: "saved", label: `Saved ${age} ago`, canRetry: false };
}
