# HPA-985 — Daily money flow and Creative HUD

Linear: [HPA-985](https://linear.app/cwchanap/issue/HPA-985/show-the-money-flow-and-hide-money-in-creative) (L14, L11). Baseline main `357a42ea` after HPA-984 (#94); HPA-981 and HPA-984 are done. One PR for design and implementation.

## Outcome and visual target

Standard shows the cash balance and a stable last-completed-day operating result. At midnight it briefly reports fares and the actual running-cost charge. Creative replaces the money card with a purple sparkle icon, **Creative** / **building is free** (reuse card geometry), labels all Build prices **Free**, and omits fleet/operating prices throughout the in-game HUD and docks. Counts, controls, target intervals and underlying Rust quotes remain.

References inspected: the ticket's `r3-main-screen-extras.png` (money/day-end and Creative panels) and `01-game-sunny-diorama.png` (money card in full layout); HTML `uat3-fix-mockups.html?screen=hud` is an additional reference. The signed attachments are refreshed through Linear, not committed or linked with expiring URLs. The examples −$3,300 / day and +$4,600 / day indicate treatment, not fixed values; the separate toast example is illustrative. Preserve PR #94's four-card layout, 72px top inset, centered clock, compact breakpoints, Build grid and existing affordability cues in Standard. No art generation: use inline SVG like Topbar's existing icons and existing tokens, not a sprite or library.

## D1 — Record actual daily fares and debits in Rust

**Correction to ticket premise:** main credits completed transit journeys immediately in `trips.rs::advance_active_trips_with_zero_delta_ids` via `transit_income::apply_transit_income`; `operating_cost::apply_day_boundary_charge` charges the operational fleet at midnight. Never change the timing, amount, cost formula, fare eligibility, trip completion gate, purchase/refund policy or ordering of these mutations. Do not use total budget deltas: they include construction, fleet purchases, undo and debug adjustments.

Add a small engine-owned, nonserialized daily accumulator (e.g. `DayEconomy` in `day_economy.rs`), initialized in `GameEngine::from_parts` and used only by the existing tick/substep path. Fields: current day's credited fares (nonnegative, use existing saturating i32 money semantics), whether the current day is fully observed, and optional last closed day record. No persisted ledger/history, no new ECS resource, no TS arithmetic over budget differences, no snapshot-schema bump. Expose a camelCase presentation-only record:

```ts
interface ClosedDayEconomy {
  day: number; // zero-based closed day; HUD adds 1 like formatSnapshotClock
  fares: number; // actual credited total, nonnegative
  runningCosts: number; // actual boundary debit, nonnegative
  complete: boolean; // all fares for this day were observed
}
// PresentationFrame / flat GameState:
// lastClosedDay: ClosedDayEconomy | null
```

- Pass the accumulator through `tick_trips` to `advance_tick_substep`; reuse the existing exact day boundary splitting. At the existing boundary-charge site (after sync_clock, before vehicle/trip resolution), close `previous_day` using accumulated fares and the actual debit. Reset accumulator to zero and mark the next day complete. Trips resolved at the new midnight instant are credited in the new day, consistent with the existing updated clock and call ordering. Include zero-income/cost days. No changes to time advancement, population scheduling or day indexing.
- Return the credited amount from the existing `apply_transit_income` helper and the debited amount from `apply_day_boundary_charge` (use isolated before/after budget inside each mutation, not a separate recomputation; zero for Creative and no-op). Thread the credited amount out of the existing private active-trip resolution pass to the substep, ignoring it in the public snapshot-only test/tool wrapper. Keep the original `completed_trips > 0` gate and saturating budget operations. Accumulate once per pass; never recredit terminal trips. Do not mutate budget from the accumulator.
- Maintain latest closed-day record across frames, dispatches (including rejection/no-op), saves in the same live city and reads. Use an engine projection helper that calls the existing pure `presentation::project_update` and fills the live frame's lastClosedDay. Route `presentation()`, `frame_update()` and tick's direct projection through it; snapshot-only projection defaults to None (no fictional historical values). Keep the other projection data and scene/frame behavior unchanged. Both WASM and native already serialize the same frame; no new host command or host-specific logic.
- Paused/speed-zero/no boundary ticks do not close a day. A coarse tick spanning several days closes each at the existing substeps; the frame carries only the latest record (same as the HUD). Ordinary host ticks are short and each real player rollover publishes separately. No queue of historical toasts for artificial multi-day advances.

### Session boundaries and full-day semantics

Fresh city/reset starts at time 0 and can report the whole first day. Successful restore/new-city/reset uses a fresh engine, not another city's ledger; snapshot for save is read-only with respect to this accumulator. If restoring any progressed save, including a save at midnight (it may already have credited a trip), start with no previous result and an incomplete current day. At its first rollover, record the partial total and label the toast **Fares since load** rather than presenting a fabricated full-day figure. Keep the money secondary line on its live daily-cost fallback until one wholly observed day closes; from the following rollover the ordinary full-day line/notice applies. Zero is a valid complete result, not a missing-value sentinel. Failed candidate restore leaves the current tracker untouched. This is a deliberate implementation choice permitted by the ticket's nonpersistent presentation requirement; no persistence changes or historical reconstruction.

Creative neither collects a fare nor pays a charge. Do not record/display closed-day financial summaries in Creative. No currency changes on transition, since mode is selected at city creation. Budget/quote data remain internal and retain the existing authority for all purchase and service actions.

## D2 — Shell projection and Standard money card

In `src/runtime/backend/types.ts` extend PresentationFrame, in `src/domain/types.ts` extend GameState, and in `presentationView.ts` always project the new frame field (normalize Rust Option undefined to null just as other Option fields; do not retain a previous city's summary). Audit constructors/fixtures including `tests/fixtures/rustSnapshot.ts`, `tests/helpers/gameState.ts`, real-WASM smoke and native mock contracts. No field on RustGameSnapshot or save envelopes.

Derive one money view in `runtimeSelectors.ts` / `runtime/types.ts`: discriminated Standard (balance, secondary label and tone/title) or Creative. Use the existing sum of serviceMetrics.dailyOperatingCost as the live fallback before the first complete close; show **Daily cost $800** as today. After a complete close, use fares minus that day's runningCosts, never current fleet cost. Signed formatting: −$3,300 / day (red, ink-safe), +$4,600 / day (green, ink-safe), $0 / day (neutral), normal grouping; negative balance should use conventional −$N formatting if changing the money card's formatter, not alter unrelated Standard quote labels. Title/accessibility says last completed Day N and includes both amounts. Use signs as well as color. A purchase, fleet change or fare during the day changes balance but not the last-day figure.

Keep `topbar-metric-money` and existing readout geometry/test hooks (money label may remain in Standard for HPA-984 layout). Creative card displays no currency, no money icon/label, and no price in title or accessible name. Reuse existing compact viewport behavior; tighten only changed text as needed, no new HUD band.

## D3 — Day-end notification

Emit only when the accepted live tick advances day and carries a new lastClosedDay whose day is the just-closed day (latest if coarse tick). At Day 3 00:00 close zero-based day 1 as **Day 2 closed. Fares +$5,400 · running costs −$800**. Use actual summary values, including +$0/−$0 if appropriate in Standard; partial variant as above. No toast on hydration/restore/reset, repeated frames, dispatch/preview, save, paused/no-op tick, or Creative. At midnight after a restore, only the actual new tick can show the partial notice.

A single independent short-lived info notice is enough. In `createGameRuntime.ts` keep one local notice (UI-only) and one expiry timer (reuse 4-second duration constant used for ActionFeedback). Expose through UiState/ShellState or a small runtime-owned field passed to the shell selector; create it only at the successful tick commit, not a reactive effect on every frame. Clear previous timer on replacement, reset and installRestoredGameplay, stop/fatal/dispose; an expiry commits only for its own notice identity and never changes save dirty state. Clear even if the new city is on the same numerical day. Keep the existing rejection/road/track/draft feedback state, dismissal and priority untouched; a new fare notice must not replace it or be hidden by route-editor state.

Render a compact noninteractive, pointer-transparent day-end card in App/game workspace (small `DayEndNotice.svelte` if useful) below the topbar, aligned to the stage and separate from the existing top-center ActionFeedback/draft strip. Reuse card typography, teal coin/info icon and existing spacing/shadow. Stable polite status/live-region text only changes on the notice; no focus steal or reannouncement on tick. Allow wrap on compact screens. Check coexistence with draft/rejection, map/dock, and save controls; do not reserve permanent canvas space or add a global notification framework. Latest notice replaces older one in unusually rapid rollovers.

## D4 — Creative price presentation, not policy

Use `state.rules.economyPreset === "creative"` as the single policy input, not the budget value. Pass explicit economyPreset or derived showPrices into the already composed components; no duplicate state, context store or DOM text-filter. Keep numeric quotes and eligibility checks on the underlying view/runtime as-is (including `budgetShortfall` returning zero in Creative). Do not set costs to zero, change whether Save & run auto-deploys, or loosen deployment/add/retire/busy gates.

| Surface on main | Creative change |
| --- | --- |
| Topbar.svelte | Creative card (D2), no currency in text/title/accessible name |
| BuildPanel.svelte | costLabel returns Free for all tiles, selected/armed building metadata also Free; no shortfall badge/reason (existing helper already does this) |
| RouteEditor.svelte | Keep After saving fleet and target rows, omit running-cost row and budget qualifier/shortfall copy; use nonfinancial estimate qualifier if needed |
| RouteEditorFooter.svelte | Save & run, no quoted cost suffix (existing Edit/Save behavior unchanged) |
| LinesPanel.svelte | Keep fleet counts, headways, service actions, quote-availability and deployment gates; hide actual/estimated daily and deploy-cost rows; remove Add vehicle cost from aria-label and title, keep action text; preserve required-fleet counts and deploy/retry controls |
| mapTextOverlay.ts / MapTextOverlay.svelte | Existing placement and road-preview visible/a11y badges already use Free; confirm no route or other hover amount slips through |
| City/Data/Inspect, shelf, gameplay feedback | Audit actual mounted text, titles, descriptions, live regions; no other monetary labels found in these panels on main; gate any overlooked economy-only display, not unrelated errors |

The New City starting-capital control is outside the active HUD/docks and not redesigned here. Existing Standard prices, warnings and affordability remain unchanged, including zero/negative-budget scenarios. Creative should show no currency amount (including $0), daily-cost label or budget-warning text in active gameplay; no hidden accessible price text. Nonfinancial placement/routing errors still surface. Preserve all other UI and renderer behavior.

## Non-goals

Economy balancing or new revenue models, transaction history, finance dashboard, persisted ledger, save migrations, native-specific changes, new assets/SFX, layout redesign, and HPA-986 vehicle/keyboard work.

## Validation

Implement the focused Rust, presentation, DOM and real browser coverage in the companion plan; run existing CI. Browser MCP acceptance against the actual Linear PNGs is required, not a human signoff. One browser platform (Chromium + real WASM) is sufficient; this work has no renderer-specific/native change. Use existing Canvas2D startup fallback only if needed for composition screenshots; assert actual renderer path and label evidence. No acceptance claims until implementation and tests actually run.
