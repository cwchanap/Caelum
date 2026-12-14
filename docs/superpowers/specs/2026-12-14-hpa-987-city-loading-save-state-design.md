# HPA-987 design — City loading and truthful save state

- [Linear HPA-987 (High)](https://linear.app/cwchanap/issue/HPA-987/fix-city-loading-and-show-the-real-save-state)
- Baseline: main `f3ad051521e68d52a84d2d18155f6285c62fbf9e` (UAT round 4).
- Companion: [implementation plan](../plans/2026-12-14-hpa-987-city-loading-save-state.md).
- One PR for H1, L12, M1, L13 and L10. This document proposes work; it is not implementation or acceptance evidence.

## Goal

A player must be able to reopen any city built using the supported ordinary road/track tools, know that routine clock progress is being autosaved, and recover from a city-specific load failure without losing a healthy city. Match the ticket's two supplied mockups, not a new visual design.

## Verified baseline and root causes

| Area | Current code on main | Consequence |
| --- | --- | --- |
| Crossing | `crates/caelum-core/src/transit.rs:1653` allows track on empty or road tiles with no structure owner; `persistence/map.rs:159` rejects every road+track tile with InvalidInfrastructureCoexistence. `road.rs:1419` also allows road placement over bare track. | Legal built state can save but cannot restore. |
| Structures | `road.rs:59–100` applies edits to a candidate, syncs roundabout ports and refreshes automatic junctions before returning; `refresh_automatic_junctions` at 770+ assigns structure ownership based on road connections without checking track. `roundabouts.rs:187` already blocks track in a roundabout footprint. | Merely narrowing the restore check without protecting road edits can leave another route to an invalid owned crossing. |
| Dirty state | `createGameRuntime.ts:628–636` marks every applied dispatch/tick dirty; reset also marks dirty. `workingSaveRuntime.ts` drains gameplay inside one busy gate and clears dirty only after a successful write/install. The existing timer (1909+) uses dirty and a 60,000 ms interval. | Tick-only progress is treated like a player construction edit in the chip and close handlers. |
| Load | `workingSaveRuntime.ts` saves a dirty current city before reading the destination; a definite restore rejection preserves the engine and active city, whereas a thrown restore/install clears ambiguous identity. `App.svelte:257` refreshes list metadata after Load but surfaces the shared generic error; `CityLibraryScreen.svelte:40` prefers the last-played ID without considering failures. | A broken city remains Continue's target; no destination name or recovery guidance. |
| Shell | `App.svelte:103` derives one saveStatus for Topbar and City dock, using the existing one-second clock; both close paths (884+) check dirty. Topbar's retry separator relies on collapsed whitespace before a button. NewCityScreen has placeholder Riverside. | Incorrect warning and small copy/layout issues. |

## 1. One durable crossing rule

Keep the current snapshot schema, Rust engine, topology, track path and both thin host contracts. A tile may be ordinary road + track when it has no road structure owner. Its road edges, track flag, area and one-way data survive the normal save/restore path; existing road/track rendering and vehicle interaction stay unchanged. No special crossing entity, signals, collision system, migration, or repair tool.

Narrow the map validator's InvalidInfrastructureCoexistence condition to **track on a structure-owned tile** (including automatic junctions and roundabouts). Do not remove other tile, road ownership, entity, schema or topology checks. Use the current diagnostic code. Existing same-schema UAT crossing saves become readable through normal restore. No schema bump.

Maintain this invariant at creation time too. The explicit roundabout and track placement rules already reject owned overlap. Road mutation is the remaining observed path: the shared candidate in `road.rs::apply_road_mutation` can acquire ownership when refreshing automatic junctions around an existing crossing. Before accepting that candidate, reject a newly structure-owned track tile using the existing BlockedTile point rejection (both preview and commit already use the candidate path). Leave the original map, topology, routes, track, budget and undo state unchanged. Confirm the reproducer in a targeted Rust test; no change to junction detection, pruning, routing, or ordinary road/track overlap. Do not broaden the check to legal crossings or silently erase track.

## 2. Two meanings of dirty, one save pipeline

Keep `RuntimePersistenceView.dirty` as the durable-snapshot pending bit for the existing autosave timer and pre-save on load/create. Add one boolean `playerDirty` (unsaved player changes), with invariant playerDirty implies dirty. No revision counter, second save queue, extra timer, or new storage operation. `markDirty(source: "simulation" | "player")` sets dirty for either source and only sets playerDirty for player changes; a simulation mark never clears it.

| Event | dirty | playerDirty |
| --- | --- | --- |
| Applied tick, including growth/day rollover | true | unchanged |
| Applied pause/speed control | true | unchanged |
| Applied gameplay mutation (build, paint, demolish, undo, line creation/edit/rename/recolor, service changes etc.) | true | true |
| Successful gameplay reset | true | true |
| Successful changed active-city rename | true | true |
| No-op/rejected action, local UI selection/draft, rejected rename, inactive-city rename | unchanged | unchanged |
| Save write succeeds; new city/load installs successfully; active city deleted or ambiguous restore clears identity | false | false |
| Save fails | retained | retained |

Classify at `commitDispatchResult` from the existing optional GameIntent (undefined = tick; setPaused/setSpeed = clock controls; other applied intents = edit). Do not use scene changes or elapsed time as an edit proxy. Ensure route-save helper calls keep passing the intent; reset is explicit. Rename currently writes metadata immediately through the existing renameCity store method: preserve that durability and name validation. A changed active rename marks the snapshot pending for the ticket's requested amber-until-save feedback; the name itself is already durable. Do not dirty a different city's gameplay on an inactive rename; no-op rename does not mark. These are explicit product interpretations of the ticket rather than changing the store contract.

All dirty checks in workingSaveRuntime for switch pre-save and create pre-save, and in createGameRuntime for timer admission, stay on dirty. Keep the existing one busy gate and gameplay drain; clear both flags only where the existing dirty flag clears after successful save/activation or loss of identity. Save failure preserves both. Save Now and Retry still use the same capture/write. Clock-only progression is still saved on the existing 60-second eligible interval even when the chip stays calm; interaction guards can defer attempts as before. A save snapshot is paused on restore as today. Do not promise an unconditional 60-second recovery bound during failed/blocked saves.

Close protection in App uses playerDirty consistently: browser beforeunload, native existing close-save/escape flow, and closeEscape clearing/current-version guard. With only clock progress, close without an unsaved-edit prompt (native likewise need not force a close save); with an edit, preserve current browser prompt and native save-on-close/failure protection. Failed save remains visibly retryable; don't conflate the warning state with leave policy. Update architecture notes describing the two flags.

### Save-status projection

Keep one shared pure projection `saveStatus(view, nowMs, clockRunning)` in saveStatus.ts. App derives clockRunning from the actual gameplay snapshot (`!state.paused && state.speed > 0`); never from the rAF host lifecycle. Keep the existing data-state values and age formatting. Priority is saving > no-active fallback > failed > playerDirty > saved. Busy alone does not change the label. Invalid/missing savedAt retains the existing Not saved fallback.

- Clean-running (including tick-only dirty): green saved state, checkmark and **Autosaved N s ago** (age uses the last successful durable savedAt; same min/hour/day rollover).
- Paused/zero speed without player edits: green **Saved N s ago**. Pause alone does not introduce amber.
- Player edits: amber **Unsaved changes** until success.
- Saving: neutral **Saving…**. A failed save is red **Couldn't save · Retry** in topbar, with actual spacing before the button. City dock shares the status label and its existing Save Now recovery.
- No active city: existing Working…/Not saved behavior. A successful create/load/manual save is a valid baseline for Autosaved while running; wording describes the autosave mode and most recent durable save, not a separate save-history field.

Use shared semantic tokens, keep a real button for Retry with current busy behavior, and use the existing clock age timer. Add no second status indicator.

## 3. Destination-specific failure, session-only exclusion

Keep the existing candidate-first restoration and one persistence busy gate. Distinguish a destination read/restore/install failure from a pre-switch save failure or rejected admission. Add a small load-specific WorkingSaveError variant (e.g. loadFailed with original typed store/backend cause) only at the target read/restore boundary; preserve unavailable/disposed and switchSaveFailed as their current errors. A gate/drain error, busy, failed list/rename/delete/create, or a failed pre-save must not mark the target broken. Preserve original diagnostic internally, not in copy. Definite restore rejection preserves active identity, gameplay and save; ambiguous thrown restore/install must retain the current identity-clearing behavior, not claim rollback. Update exhaustive formatter/tests for the typed variant. No diagnostic-string matching.

App already owns session-level city list and navigation. Keep a session-only set of failed city IDs and a nullable last failed destination (ID, name, safe reason); update immutably for Svelte reactivity from handleLoadCity's result. Capture the requested name from the current summary before awaiting the load; fallback to a safe name if unavailable. A real target failure marks only that city and surfaces one named danger card, whether loaded via Continue or row Load. Keep generic list/action/save errors separate; do not render the old generic load error alongside the card. The existing refreshCities(true) after failure must preserve it and the exclusion set; a list refresh or autosave must not reset them.

- Use one small shared city load-failure card in Library and City dock; adapt layout to dock width. For unsupported schema/invalid snapshot, match the mockup's named title and explanation that it may be older or damaged, with "Delete {name} or open another city." For read/host failure, use neutral "The save couldn't be read/opened" and the same next steps rather than assert corruption. Never expose raw diagnostics or claim that untested cities were validated; other cities remain available. Keep role=alert and normal Svelte escaping.
- Pass failed IDs to the existing CityList in both surfaces. A marked row uses danger tint/outline, **Can't open** badge in place of the saved-time text and no Load action for this session; Delete uses the existing two-click confirmation and name-flush/disabled behavior. The card explains the next steps, no duplicate destructive button. A successful deletion removes that ID and its card (if selected); a failed delete keeps the badge.
- Continue: filter out failed IDs, prefer the existing healthy last-played ID; if missing/failed, choose newest eligible city via sortCitySummaries (savedAt descending, existing ID tie-break; do not assume a locally updated list stays sorted). Clicking Continue loads only that target, never silently loops over saves. If it fails, show its error and offer the next eligible city. If all failed, omit Continue and leave New City plus deletable rows. No change to healthy last-played preference or persistent key except existing successful activation behavior.
- Clear the active failure card on successful load/create or successful deletion of its target. Keep the rest of failed IDs for the mounted session even across dock/library transitions, rename, list refresh or another successful city load. A full app reload resets exclusion, as requested. Preserve ordinary list Retry, rename flush, candidate gate, delete confirmation and list request-id protection.

## 4. UI fidelity and scope

Authoritative Linear resources (retrieved HTML source, 1440x900): `uat4-fix-mockups.html?screen=load` / `r4-load.png` show a red bordered alert with a danger icon/title, Harbour's tinted row and badge, Delete only, green Continue Riverside and New City. `?screen=save` / `r4-save.png` show the checkmarked green age chip, amber edit chip, muted Saving…, red failed chip with a spaced Retry, and empty field "Name your city". Use the current Sunny Diorama font/spacing/palette in styles.css and responsive structure; the mockup's yellow annotations and fixed-position background overlays are not UI to ship. Change NewCityScreen placeholder only; retain label, disabled Create city hint, validation, template and layout. No asset/SFX task required.

Out of scope: save repair/history/migrations, new persistence services, retries/backoff, schema/host/store protocol changes, new crossing traffic rules, redesigning docks, unrelated Build or Inspect/Lines feedback (HPA-989/HPA-991), art. No backward-compatibility wrapper; this fix simply recognizes a current-schema legal state.

## Acceptance summary

Rust engine round-trip with a real built road/track crossing and operational metro (including tick after restore); negative owned-track and candidate mutation regression. Runtime tests for dirty distinction, two eligible autosave intervals, failed save, switching, rename and close guards. Actual browser/WASM/IndexedDB E2E for crossing Save/Continue/Load, malformed-target failure and next-city recovery from both surfaces, autosave state and placeholder/retry. One browser MCP acceptance at 1440x900 compares actual screenshots to Linear load/save mockups, checks behavior and readable dock layout; evidence in PR, not human approval. Existing CI stays green. No native MCP pass for shared code. See plan for exact checks.
