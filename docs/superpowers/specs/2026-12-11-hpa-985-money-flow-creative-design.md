# HPA-985 — Daily money flow and Creative HUD

Linear: [HPA-985](https://linear.app/cwchanap/issue/HPA-985/show-the-money-flow-and-hide-money-in-creative) (L14, L11). Baseline main `357a42ea` after HPA-984 (#94); HPA-981 and HPA-984 are done. One PR for design and implementation. Revised after [design review](https://github.com/cwchanap/Caelum/pull/95#pullrequestreview-6311093590).

## Outcome and visual target

Standard shows cash and a stable last-completed-day operating result. At midnight a short notice reports fares and the actual running-cost charge. Creative replaces the money card with a purple sparkle icon, **Creative** / **building is free**, labels Build prices **Free**, and omits fleet/operating prices throughout the active HUD and docks. Counts, controls, target intervals and underlying Rust quotes remain.

References inspected: the ticket's `r3-main-screen-extras.png` (money/day-end and Creative panels) and `01-game-sunny-diorama.png` (money card in full layout); HTML `uat3-fix-mockups.html?screen=hud` is an additional reference. Refresh attachments through Linear; no expiring URLs or committed captures. Examples −$3,300 / day and +$4,600 / day indicate treatment, not fixed values. Preserve PR #94's four-card layout, 72px top inset, centered clock, compact breakpoints, Build grid and Standard affordability cues. Use inline SVG and existing visual tokens, not new art or dependencies.

## D1 — Two durable accounting fields, updated at existing posting sites

**Correction to ticket premise:** main credits completed transit journeys immediately in `trips.rs::advance_active_trips_with_zero_delta_ids` via `transit_income::apply_transit_income`; `operating_cost::apply_day_boundary_charge` charges the operational fleet at midnight. Do not change the timing, amount, eligibility, trip-completion gate, cost formula, saturation, purchase/refund policy, or ordering of these mutations. Do not derive fares from total budget deltas: those include construction, fleet purchases, undo and debug adjustments.

Store just two new fields on `GameSnapshot` in `model.rs`: `day_fares: i32` (current day's posted fare total, nonnegative, saturating) and `last_closed_day: Option<ClosedDayEconomy>`. Define the shared serde camelCase record:

```ts
interface ClosedDayEconomy {
  day: number; // zero-based closed day; HUD adds 1 like formatSnapshotClock
  fares: number; // nonnegative posted fare total
  runningCosts: number; // nonnegative posted boundary debit
}
```

- Fresh sandbox/reset starts with dayFares=0 and lastClosedDay=null. In `transit_income.rs::apply_transit_income`, retain the existing Creative/no-income early return and budget mutation, then accumulate the posted fare (isolated budget after minus budget before, saturating as needed). Keep the existing completed_trips > 0 gate in trips.rs. No signature changes to trip resolution or tick pipeline.
- In `operating_cost.rs::apply_day_boundary_charge`, retain the same-day and Creative early return, apply the existing operational fleet debit, then set last_closed_day from previous_day, day_fares and the posted debit (isolated budget before minus budget after). Reset day_fares to zero. **Close outside the total > 0 block:** a zero-cost/zero-fare day still yields a real summary. No other helper writes these fields. Both positive posted deltas are measured at the exact existing mutation sites, including saturation at budget bounds.
- Existing substeps split at midnight; the charge/close runs after sync_clock and before trip resolution, so arrivals resolved exactly at midnight accrue to the new day. A coarse tick closes each crossed day naturally and retains only the latest record. No new event mechanism. The pure `presentation::project_update` reads last_closed_day from the snapshot for every frame, including full reads, dispatch and rejection; no engine-owned accumulator, projection wrapper or parity exception.
- Creative never credits fares or charges operating costs and leaves day_fares=0/last_closed_day=null. No new accounting mutations or modes. Keep the record nonnegative; use existing simple scalar validation conventions if needed for an invalid current-schema record, not a new persistence subsystem.

### Snapshot v15 and development saves

The ticket allows, but does not require, session-only data. Persisting these two fields avoids partial-day semantics and signature threading. They survive normal save/load unchanged, including a mid-day fare total and the last closed day. No toast on load; D3 is only a live tick effect. Failed candidate restore leaves existing state untouched; reset and new city initialize empty history.

This is a breaking development schema change: increment Rust and TS `SNAPSHOT_SCHEMA_VERSION` from 14 to 15, update the raw `RustGameSnapshot` contract, sandbox constructor, all current-schema literals/fixtures, generated sandbox JSON golden fixtures and version-specific expectations/docs. Reuse the existing typed version probe and candidate-first validation. No migration, serde defaults for legacy data or compatibility aliases. Follow the current save-store namespace pattern: browser `DEFAULT_DATABASE_NAME` from caelum-city-saves-v9 to v10 and DATABASE_VERSION 9→10, native `CITY_DIRECTORY` from cities-v9 to cities-v10; update both adapters' affected tests and docs. Old development city records are no longer visible/loadable via the default stores; do not add destructive cross-namespace deletion or migration. Native changes are only the storage namespace/shared schema, not a new host behavior or API.

## D2 — Standard money card and frame projection

Extend `PresentationFrame` and flat `GameState` with lastClosedDay only; dayFares is durable state, not a live UI field. `presentationView.ts` always reads it from the frame and normalizes Rust Option undefined to null; never carry a previous city's summary. Update the existing snapshot and presentation builders.

Derive a discriminated Standard/Creative money view in `runtimeSelectors.ts` / `runtime/types.ts`. Standard balance uses the unchanged formatBudget (including existing negative balance formatting); add a small signed-money formatter only for the net line and notice amounts. Until the first close, use the existing live sum of serviceMetrics.dailyOperatingCost, showing **Daily cost $800**. After a close, use that day's fares minus runningCosts, never the current fleet cost. Signed text: −$3,300 / day (ink-safe red), +$4,600 / day (ink-safe green), $0 / day (neutral). Use signs as well as colors. Title/accessibility explains last completed Day N and both amounts. Zero is a real summary, not a missing sentinel. Changes in cash or current fleet do not change yesterday's figure.

Keep topbar-metric-money and existing readout geometry; the Standard Money label may remain to match the established HPA-984 layout. Creative shows sparkle, Creative / building is free; no currency or money label/icon in visible or accessible text. Preserve other cards, data entry, compact breakpoints and inset.

## D3 — Day-end notice in existing UI state

Add `ui.dayEndNotice: ClosedDayEconomy | null` next to trackTapNotice, initialized to null by createUiState(). On the accepted live tick path in `createGameRuntime.ts` (intent-less tick commit, not a dispatch/preview), set it only when lastClosedDay is non-null and its day differs from the previous state's lastClosedDay.day. Use the new closed record as the notice identity. Creative never closes a day; restore/reset install UI via createUiState() rather than this tick path, so loading a saved summary does not replay it. Repeated frame publishes don't generate notices. For an artificial multi-day tick only the latest summary is shown, with no queue.

Shell projection formats the notice as **Day 2 closed. Fares +$5,400 · running costs −$800** when closing zero-based day 1, using the actual values (including +$0/−$0 in Standard). Make a small `src/components/DayEndNotice.svelte` rendered from App.svelte in the game workspace. A stable polite live region, compact noninteractive pointer-transparent card below the topbar, distinct from the existing top-center ActionFeedback/draft strip; teal coin/info SVG, existing spacing/shadow, compact wrap as needed. No focus stealing, no permanent map inset, no generic notification framework.

Use one independent timer reusing FEEDBACK_VISIBLE_MS (4s) and the existing identity-guard pattern. Sync it with published ui.dayEndNotice (not freshly formatted view identity); cancel/replace on notice identity change, cancel on null/resetUi/successful reset/restore, expire only its own still-current object without changing save dirty state. Follow existing feedback suspension/start/stop pattern; stopRuntime/fatal/dispose and installRestoredGameplay cancel the notice timer and any admitted tick after stop cannot arm one until start. Do not couple cancellation to ordinary ActionFeedback timer rearming/expiry. Restore and reset already replace UiState, so no redundant session bookkeeping. Keep existing gameplay rejection/draft feedback visible and independent; a day-end note can coexist with either.

## D4 — Centralized price presentation policy (not gameplay policy)

Add `formatQuote(preset: EconomyPreset, amount: number): string | null` alongside formatBudget and budgetShortfall in runtimeSelectors.ts. It returns null in Creative, otherwise formatBudget(amount). No currency zeros are fabricated. Keep numeric quote fields and existing Rust availability/eligibility/shortfall/busy checks intact. Null display labels never authorize a deployment. No extra component-wide showPrices state or duplicate price policy.

| Surface | Change |
| --- | --- |
| selectInitialFleetView / RouteEditorInitialFleetView | Add nullable costLabel and runningCostLabel (preserve Standard shortfall $0/day and /day formatting). Derive the existing qualifier text as Standard cost/budget wording or Creative nonfinancial estimate. RouteEditor and RouteEditorFooter use these labels and omit price rows/suffixes when absent; Save & run, fleet, target, edit and all gates remain. |
| Lines service selector / ShellServiceState | Add nullable nextVehicleCostLabel, dailyOperatingCostLabel, estimatedDeploymentCostLabel, estimatedDailyOperatingCostLabel; preserve Standard missing-deploy-estimate em dash, using null exclusively for hidden deploy-price row. Other unavailable quotes remain null as appropriate. Add nullable retire refund-note label to omit the no-refund suffix in Creative while preserving it in Standard. LinesPanel renders only present labels; keep numeric gating. **Deploy button is inside the existing price row**: keep it and its described-by note even if the price label is absent; render a control-only row when needed. |
| BuildPanel | Use formatQuote(...) ?? "Free" for all paid tiles and armed building metadata (unit suffix only when quote exists); literal free stays Free. Keep budgetShortfall and Standard unit-specific wording. The dual-lane description in buildGroups.ts currently embeds "up to $200"; make its description mode-aware through the same price helper, preserving Standard text and a nonfinancial Creative description for both the selected footer and aria-describedby. No blanket DOM filtering. |
| buildRoadMutationPreview / mapTextOverlay | Make costLabel nullable via formatQuote. Existing cursor placement and road-preview badges use formatQuote or costLabel with Free fallback, preserving the Standard zero-cost preview's Free and all nonfinancial warnings. |
| Topbar, City/Data/Inspect, shelf and gameplay feedback | Apply D2 and audit mounted text/titles/descriptions/live regions for currency leaks. No new economy logic or suppression of unrelated errors. |

New City starting capital is outside active gameplay and is not redesigned. Standard prices, shortfalls, negative balance behavior, route save/deploy/add/retire and affordability semantics remain. Creative has no financial labels, prices, daily costs or budget warnings in active gameplay, including accessible text. Its underlying nominal quotes are still available for actions.

## Non-goals and validation

No fare/cost rebalance or timing changes, transaction history, finance dashboard, persistence migration, general toast system, new art/SFX, layout redesign or HPA-986 work. No native-specific acceptance is needed for the shared gameplay/schema change; existing native/store CI remains required.

Risk-focused coverage: midnight attribution, zero-cost closure, one save/load round trip, signed/fallback display, notice identity/expiry/load, and Creative price labels plus real action flow. Reuse existing fare eligibility, operating-cost, persistence and timer test coverage. Extend existing routes.spec.ts and topbarViewport.spec.ts rather than add a new economy E2E suite. Keep one short actual Rust/WASM rollover on the browser path (not a fare-journey test matrix), and one browser MCP visual acceptance against both Linear PNGs. The companion plan specifies the gates. No tests or acceptance claims until implementation actually runs.
