# Task 9 implementation report

Status: DONE_WITH_CONCERNS

## Completed requirements

- Audited `index.html`, `styles.css`, `app.js`, and the new application modules. The executable observation recorder contains no remaining planner implementation, so no business-code deletion was necessary.
- Added an executable browser regression guard in `tests/browser/observation-log.spec.mjs` that:
  - scans rendered/application sources for every banned legacy term and plan-generation control;
  - seeds representative old planner records in `localStorage` before startup;
  - records `Storage.getItem`/`Storage.key` access and asserts no old records are read;
  - records IndexedDB database names and asserts only `feeding-observation-v1` is opened;
  - asserts the new meals, food entries, and foods stores remain empty and the clean-start action is visible.
- Preserved all Task 1-8 observation-recorder behavior. No user files or directories were deleted.
- Did not modify the observation-log spec or `docs/supabase-setup.md`, because no implementation behavior changed and no deployed Supabase credentials/project were configured for a legitimate live test.

## Verification

### Passed

Command:

```text
/Users/lyy/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/pnpm test:unit
```

Output:

```text
tests 42
pass 42
fail 0
duration_ms 138.101459
```

Commands:

```text
git diff --check
/Users/lyy/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node --check tests/browser/observation-log.spec.mjs
```

Output: both exited 0 with no diagnostics.

Static residue command:

```text
rg -n "weekly-feeding-plans|feeding-assessment|准备度评估|恢复推荐计划|发现|辅食周计划|(?:生成|制定|恢复).{0,12}(?:辅食)?计划|localStorage" index.html styles.css app.js js/domain.js js/local-db.js js/sync-queue.js js/supabase-sync.js
```

Output: no matches (exit 1), as expected.

### Browser and visual checks

The in-app Browser successfully loaded `http://127.0.0.1:4173/#page-today` at 1440 x 1000.

- Page title: `今天 · 辅食观察记录`.
- Meaningful empty-state content and `记录第一餐` were visible.
- Primary action was visible without scrolling.
- No framework error overlay was present.
- Console warning/error query returned `[]`.
- Visual inspection found no overlap, clipped text, missing assets, or incoherent semantic color use.
- Screenshot captured outside source at `/tmp/task9-today-desktop.png`; it is not committed.

The focused standalone Playwright command did not complete. In the restricted environment, Playwright could not bind the configured static-server port (`PermissionError: [Errno 1] Operation not permitted`). A sandbox-external rerun required approval and was interrupted while waiting after 230 seconds. Therefore the full desktop/mobile Playwright suite and the remaining requested screenshots (Today with records, multi-meal History month, filtered Food Library, and signed-out Settings at both viewports) are not reported as passed.

## External blocker

The real two-account Supabase isolation smoke test was not run. No deployed Supabase project configuration or two test accounts were available. No credentials, account identifiers, or fabricated result were added to the repository. This remains an operator verification documented in `docs/supabase-setup.md`.

## Self-review

- Scope is limited to the Task 9 browser regression file; existing planner design/history documents were intentionally retained because the task limits removal to named application/test files and prohibits deleting unrelated user files.
- The guard checks both static absence and runtime clean-start behavior, so a future reintroduction through either source or migration logic should fail visibly.
- No screenshot, trace, generated report, credential, or runtime configuration was added to tracked source.
- The new instrumentation is installed before app startup and preserves native method `this` binding and optional IndexedDB version behavior.

## Verdicts

- Spec compliance: PASS for legacy removal, clean-start behavior, and preservation of the observation recorder; EXTERNAL BLOCKER for the real two-account Supabase check; NOT FULLY VERIFIED for the complete Playwright and requested multi-view visual matrix.
- Code quality: PASS. The change is focused, deterministic, and contains no production-only test hooks.

## Task 9 fix round 1: account-isolated food evidence

- Fixed food-summary matching so an account-scoped food only includes entries whose `accountId` and linked parent meal account both equal the food account. `listFoodSummaries` now drops malformed child entries whose account does not equal their parent meal before enriching display evidence.
- Added an IndexedDB regression with two accounts sharing the same normalized food name and two deliberately malformed cross-account child links. Both summaries retain only their own linked meal title, time, amount, form, and method.
- Verification:

```text
PATH=/Users/lyy/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:/Users/lyy/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback:$PATH pnpm test:unit
tests 45
pass 45
fail 0
duration_ms 111.795375
```

```text
node --check js/domain.js
node --check js/local-db.js
node --check tests/unit/local-db.test.mjs
git diff --check
```

All four static/syntax checks exited 0 with no diagnostics. Browser reruns are intentionally deferred to the parent task.

## Integration fix: favicon console noise

- Declared a minimal inline SVG favicon in `index.html`. The document no longer relies on the browser's fallback request for `/favicon.ico`, preventing the known 404 while adding no asset file or visible application UI.

## Integration fix: meal-entry draft preservation

- Fixed a post-Task-8 regression where resolving a food name on blur rebuilt the entire food-entry DOM while focus was moving to the amount field. Rapid input could therefore target a detached amount input and leave `mealDraft.entries[index].amount` empty.
- Food resolution now updates the affected entry controls, status labels, history defaults, and observation disclosure in place. The amount and other live controls retain their DOM identity, while structural add/remove and validation renders keep the existing draft synchronization safeguards.
- Unit suite: 42 passed, 0 failed. `node --check app.js`, `node --check tests/browser/observation-log.spec.mjs`, and `git diff --check` passed.
- The requested focused desktop Playwright command (`records a new food|validates milk inline`) was attempted twice, but both sandbox-external Chrome launches were interrupted while awaiting approval and produced no test result. The parent task must rerun those two tests before reporting browser verification as passed.

### Round 2: milk draft event ordering

- The parent rerun confirmed `records a new food with observation defaults and complete food-level fields` passes after the in-place food-resolution fix.
- Fixed the remaining milk validation race: native `<details>` `toggle` delivery could initialize and write the default milk time after the user had already cleared the visible field. Activating the summary now creates the milk draft synchronously before the details element opens, and each milk input immediately writes its captured user value to the draft. The existing `toggle` handler is retained only as an idempotent fallback for programmatic opening.
- Unit suite: 42 passed, 0 failed. `node --check app.js`, `node --check tests/browser/observation-log.spec.mjs`, and `git diff --check` passed.
- The parent task must rerun the focused desktop `validates milk inline` Playwright test; this child task did not request a third sandbox-external Chrome approval after two prior approval waits were interrupted.

### Round 3: existing-food display name ownership

- Fixed the second-meal existing-food regression found by `food library renders`. The food-name `input` event already stores the exact user display name in `mealDraft`; the later `change` handler was unnecessarily rereading the whole form and then resolving from the event node, allowing a transient/stale node value to clear that canonical name.
- Blur/change resolution now reads the food name from the draft established by the input event, while explicit suggestion clicks continue to pass their selected display name. Food resolution no longer performs a whole-form synchronization because it updates the resolved entry in place and does not replace unrelated controls.
- Prior in-place entry updates, milk initialization ordering, and Task 8 account-safety behavior remain unchanged.
- Unit suite: 44 passed, 0 failed. `node --check app.js`, `node --check tests/browser/observation-log.spec.mjs`, and `git diff --check` passed.
- The focused desktop `food library renders` Playwright test remains for the parent task to rerun; no additional sandbox-external Chrome approval was requested after the prior approval waits were interrupted.

### Integration fix: latest food evidence ordering

- Fixed food-library summary ordering when two attempts share the same calendar date and meal time. Summary entries still sort by the linked meal's actual `date` and `mealTime`, then use the parent meal's stable `createdAt` and entry ID as deterministic fallbacks.
- `listFoodSummaries` now supplies parent meal creation evidence to the pure `summarizeFood` function. The food detail record list remains unchanged; the deferred date-deduplication presentation issue was not expanded into this fix.
- Added pure-domain and IndexedDB regressions proving the newer same-time meal supplies `碎末/颗粒 · 手抓吃` as `lastEntry` while the count remains 2.

### Integration fix: linked meal evidence in food detail

- Replaced the deduplicated linked-date string with one row per linked meal in the food detail drawer. Each row retains and displays the meal title, date, meal time, and the attempt's amount, form, and method in the existing latest-first order.
- `listFoodSummaries` now derives `mealTitle` together with the existing `mealId`, `date`, `mealTime`, and meal creation fallback. Existing account filtering, user-set flags, and non-diagnostic behavior are unchanged.
- Extended the IndexedDB test to assert linked meal identity evidence and the focused browser contract to require two meal rows with their distinct times and attempt evidence.
- Unit suite: 44 passed, 0 failed. `node --check` for application/browser files and `git diff --check` passed.
- Focused desktop Playwright was attempted with `--grep "food library renders"`, but the sandbox denied binding `127.0.0.1:4173` before browser startup (`PermissionError: [Errno 1] Operation not permitted`). The parent environment must rerun this focused case outside the sandbox.

## Final fix wave: observation safety flows

### Account and destructive-action isolation

- The application now tracks both the accepted local-data account and the currently authenticated Supabase account. A change to either identity immediately closes every open drawer/dialog, invalidates meal, food, history, conflict, and deletion state, clears account-scoped rendered content, and reloads all four pages for the accepted account.
- Account-scoped async reads carry a UI revision guard. Meal saves, food-flag saves, meal deletion, conflict resolution, and data-management submissions refuse stale state instead of writing after an account transition.
- Data-management confirmations capture the action, accepted account, authenticated account, and UI revision at open time. Submission revalidates the captured context against a fresh Supabase session. Cloud deletion additionally requires the authenticated session to equal the accepted account. Normal sign-out clears both identities; the old account is no longer visible or editable after the state change.

### Cloud deletion recovery semantics

- Before invoking `delete_my_cloud_data`, the active account is atomically marked as a local archive and its existing sync operations/conflicts are removed. A failed or unknown deletion result remains in an explicit unconfirmed local-archive mode, so no background retry can recreate cloud data.
- While archived, saves remain immediate and local, but meal/food operations are not queued. Settings explains that the copy is local-only and replaces `立即同步` with an explicit `重新启用云端同步` action.
- Re-enabling clears stale queue/conflict state and deliberately rebuilds a full upload queue with active foods first and meals second, all against an empty-cloud version baseline. Any cloud data recreated elsewhere is handled by the normal explicit conflict flow.

### Recoverable conflicts and complete comparison

- Food conflicts are now stored with both snapshots and can be resolved with the same explicit local/cloud choices as meal conflicts. Keeping local requeues the latest local flags against the remote version; keeping cloud replaces the local food and removes its blocked operation.
- Meal conflict comparison now includes every food entry's amount, form, method, preference, smoothness, observation notes, meal notes, and the complete milk-feed time/offered/consumed values. Food conflicts show all four user-controlled status flags and timestamps.

### Optional milk and entry ordering

- Opening `关联瓶喂奶` alone no longer creates a milk draft or triggers validation. Inputting a milk field intentionally retains the section and validates the complete feed; `不记录这次奶量` removes new or existing milk data and clears its validation state.
- Cloud RPC input/output now maps local `sortOrder` to SQL `position` in both apply and pull/conflict snapshots. IndexedDB reconciliation normalizes older `position` payloads and meal bundles sort deterministically.

### Verification

```text
pnpm test:unit
tests 51
pass 51
fail 0
```

- `node --check app.js`: PASS.
- `node --check js/local-db.js`: PASS.
- `node --check js/supabase-sync.js`: PASS.
- `node --check tests/browser/observation-log.spec.mjs`: PASS.
- `node --check tests/unit/local-db.test.mjs`: PASS.
- `node --check tests/unit/sync-queue.test.mjs`: PASS.
- `git diff --check`: PASS.
- Browser execution: NOT RUN in this final wave by parent direction. Focused browser coverage was added for optional milk open/remove, complete meal conflict evidence, and food-conflict presentation; the parent task must execute it.
- Real Supabase deployment: NOT RUN. Applying the updated RPC migration, exercising delete/re-enable against a deployed project, and validating two real accounts remain external checks requiring configured project credentials.
