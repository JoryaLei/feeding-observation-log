# 食材库分类与记录选项 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the soup-like food form, a three-level feeding-ease record, and user-managed multi-tag food-library categorization.

**Architecture:** Keep nutrition tags on the `food` entity because they describe a food, not a single meal attempt. Add a normalized `feedingEase` field to entries while retaining read compatibility for legacy `isSmooth` booleans; SQLite-style IndexedDB records need no schema migration, while the Supabase contract stores a checked text column and returns both fields during the transition.

**Tech Stack:** Vanilla ES modules, IndexedDB with fake-indexeddb tests, Supabase PostgreSQL RPC migration, Playwright.

## Global Constraints

- Tags are limited to `碳水`、`脂肪`、`动物蛋白`、`植物蛋白`、`膳食纤维`、`调味料`; zero or more tags are valid.
- A food appears in every tag group that it has; untagged foods appear only in `未分类`.
- Tags are organization metadata only and must not affect observation, stability, preference, or feeding guidance.
- Preserve old `isSmooth: true` as `顺利` and `isSmooth: false` as `不太顺利`; never reinterpret existing data as `很不顺利`.
- Do not silently resolve food conflicts; tag edits stay in the existing explicit food-conflict path.
- Keep the Cozy Stickerbook visual language, keyboard focus behavior, 44 px targets, and responsive single-column mobile grouping.

---

### Task 1: Define compatible domain values and local persistence

**Files:**
- Modify: `js/domain.js:1-35`
- Modify: `js/local-db.js:82-105, 324-358`
- Test: `tests/unit/domain.test.mjs`
- Test: `tests/unit/local-db.test.mjs`

**Interfaces:**
- Produces `NUTRITION_TAGS`, `FEEDING_EASE_LEVELS`, `normalizeNutritionTags(tags)`, and `feedingEaseForEntry(entry)` from `js/domain.js`.
- Extends a persisted `food` with `nutritionTags: string[]` and a persisted `foodEntry` with `feedingEase: "顺利" | "不太顺利" | "很不顺利"`.
- Extends `setFoodFlags(db, foodId, updates)` to accept a `nutritionTags` array after sanitizing it against `NUTRITION_TAGS`.

- [ ] **Step 1: Write the failing domain tests**

```js
test("food tags keep allowed unique labels in display order", () => {
  assert.deepEqual(
    normalizeNutritionTags(["调味料", "碳水", "调味料", "未知标签"]),
    ["碳水", "调味料"]
  );
});

test("feeding ease reads legacy booleans without making a stronger claim", () => {
  assert.equal(feedingEaseForEntry({ isSmooth: true }), "顺利");
  assert.equal(feedingEaseForEntry({ isSmooth: false }), "不太顺利");
  assert.equal(feedingEaseForEntry({ feedingEase: "很不顺利", isSmooth: true }), "很不顺利");
});
```

- [ ] **Step 2: Run the targeted domain test and verify failure**

Run: `pnpm test:unit -- --test-name-pattern="food tags|feeding ease"`

Expected: FAIL because the exported helpers do not exist.

- [ ] **Step 3: Implement the small domain helpers and draft defaults**

```js
export const NUTRITION_TAGS = ["碳水", "脂肪", "动物蛋白", "植物蛋白", "膳食纤维", "调味料"];
export const FEEDING_EASE_LEVELS = ["顺利", "不太顺利", "很不顺利"];

export function feedingEaseForEntry(entry) {
  if (FEEDING_EASE_LEVELS.includes(entry?.feedingEase)) return entry.feedingEase;
  return entry?.isSmooth === false ? "不太顺利" : "顺利";
}
```

Make `normalizeNutritionTags` deduplicate and order only recognized strings by `NUTRITION_TAGS`; initialize a new draft entry with `feedingEase: "顺利"` and `nutritionTags: []`. Add `汤水状` to `FOOD_FORMS`.

- [ ] **Step 4: Write failing local persistence tests**

```js
test("new food saves normalized tags and a very-not-smooth attempt", async () => {
  await saveMealBundle(db, {
    ...mealBundle(),
    entries: [{ ...mealBundle().entries[0], feedingEase: "很不顺利", nutritionTags: ["膳食纤维", "碳水"] }]
  });
  const [food] = await listFoodSummaries(db);
  assert.deepEqual(food.nutritionTags, ["碳水", "膳食纤维"]);
  assert.equal((await getMealBundle(db, "meal-1")).entries[0].feedingEase, "很不顺利");
});
```

- [ ] **Step 5: Persist tags only when creating a food and validate later edits**

In `ensureFood`, set `nutritionTags: normalizeNutritionTags(entry.nutritionTags)`. In `setFoodFlags`, replace a supplied `nutritionTags` with the normalized array before `foods.put`, then enqueue the existing `food` operation. Do not copy draft-only tags onto an existing food. `listFoodSummaries` should normalize a missing legacy `nutritionTags` value to `[]` in its returned summary.

- [ ] **Step 6: Run the focused unit suites**

Run: `pnpm test:unit -- --test-name-pattern="food tags|feeding ease|new food saves|food summaries derive"`

Expected: PASS; the prior food summary and account-isolation tests remain green.

- [ ] **Step 7: Commit the domain and persistence change**

```bash
git add js/domain.js js/local-db.js tests/unit/domain.test.mjs tests/unit/local-db.test.mjs
git commit -m "feat: persist food tags and feeding ease"
```

### Task 2: Extend the Supabase payload contract without breaking old records

**Files:**
- Modify: `supabase/migrations/20260818_feeding_observation.sql:1-70, 143-580`
- Modify: `tests/unit/supabase-contract.test.mjs`

**Interfaces:**
- `public.foods.nutrition_tags text[] not null default '{}'` stores only the six allowed labels.
- `public.food_entries.feeding_ease text not null default '顺利'` stores `顺利`、`不太顺利` or `很不顺利`.
- `apply_food_sync`, `apply_meal_sync`, and `pull_all_changes` accept/return `nutritionTags` and `feedingEase` while continuing to return `isSmooth` for existing clients.

- [ ] **Step 1: Write failing migration contract tests**

```js
test("food and entry sync preserve tags and three-level feeding ease", () => {
  assert.match(sql, /nutrition_tags text\[\] not null default '\{\}'/);
  assert.match(sql, /feeding_ease text not null default '顺利'/);
  assert.match(sql, /'nutritionTags', f\.nutrition_tags/);
  assert.match(sql, /'feedingEase', e\.feeding_ease/);
  assert.match(sql, /feeding_ease = coalesce\(v_entry ->> 'feedingEase'/);
});
```

- [ ] **Step 2: Run the focused contract test and verify failure**

Run: `pnpm test:unit -- --test-name-pattern="food and entry sync preserve"`

Expected: FAIL because the SQL has neither field.

- [ ] **Step 3: Update the SQL schema and RPC serialization**

Add checked columns to the table definitions and idempotent `alter table ... add column if not exists` statements for an already-provisioned project. The tag check must reject an array element outside the six literal labels. In `apply_food_sync`, insert and update `nutrition_tags` from `p_food -> 'nutritionTags'`, defaulting to an empty array. In `apply_meal_sync`, write `feeding_ease` from `feedingEase`; when it is absent, derive `不太顺利` only for a legacy `isSmooth: false`, otherwise default to `顺利`. Include both values in conflict and pull JSON objects.

- [ ] **Step 4: Run all Supabase contract tests**

Run: `pnpm test:unit -- --test-name-pattern="milk quantities|authenticated browser|pull_all_changes|cloud deletion|food entry order|food and entry sync"`

Expected: PASS; existing RLS and deletion safety assertions remain unchanged.

- [ ] **Step 5: Commit the database contract update**

```bash
git add supabase/migrations/20260818_feeding_observation.sql tests/unit/supabase-contract.test.mjs
git commit -m "feat: sync food taxonomy metadata"
```

### Task 3: Add record controls and grouped library rendering

**Files:**
- Modify: `app.js:1-35, 280-580, 700-825, 980-1210, 1580-1640`
- Modify: `index.html:146-170, 250-280`
- Modify: `styles.css:1095-1160, 1450-1545, 1900-1940`
- Test: `tests/browser/observation-log.spec.mjs`

**Interfaces:**
- `foodGroupMarkup(label, foods)` renders a named food-library section and calls the existing `foodCardMarkup` for each food.
- `groupFoodsByNutritionTag(foods)` returns the six tag groups in `NUTRITION_TAGS` order plus `未分类` only when nonempty.
- The existing `#foodFlagsForm` posts both status flags and `nutritionTags` to `setFoodFlags`.

- [ ] **Step 1: Write failing browser coverage**

```js
test("records soup-like food and very-not-smooth feeding", async ({ page }) => {
  await openMealDrawer(page);
  const entry = page.locator("#mealDrawer [data-food-entry]").first();
  await completeFoodEntry(page.locator("#mealDrawer"), 0, { name: "番茄汤", amount: "3 小勺", form: "汤水状", method: "成人勺喂", preference: "一般" });
  await entry.getByRole("button", { name: "很不顺利", exact: true }).click();
  await page.getByTestId("save-meal").click();
  await expect(page.getByTestId("today-meal-list")).toContainText("番茄汤");
});

test("food library repeats multi-tag foods and retains untagged foods", async ({ page }) => {
  // Save a new food tagged 碳水 and 膳食纤维, then an untagged new food.
  await expect(page.getByTestId("food-category-碳水")).toContainText("燕麦");
  await expect(page.getByTestId("food-category-膳食纤维")).toContainText("燕麦");
  await expect(page.getByTestId("food-category-未分类")).toContainText("南瓜");
});
```

- [ ] **Step 2: Run the two browser tests and verify failure**

Run: `pnpm exec playwright test tests/browser/observation-log.spec.mjs --grep "soup-like|repeats multi-tag" --workers=1`

Expected: FAIL because the form lacks the new choice and the library has no category sections.

- [ ] **Step 3: Implement meal-drawer controls with synchronized draft state**

Render a third `data-set-feeding-ease="很不顺利"` button beside `顺利` and `不太顺利`; use `feedingEaseForEntry(entry)` for button state, advanced-observation visibility, detail rendering, conflict previews, and food-card smooth counts. Replace boolean click handling with assignment to `mealDraft.entries[index].feedingEase`, while preserving `isSmooth` on older records. Under the new-food advanced controls, render six checkbox labels from `NUTRITION_TAGS`; collect checked values in `syncStaticDraftFields`. A selected existing food must hide and clear draft tag controls, so saving another attempt cannot overwrite its food metadata.

- [ ] **Step 4: Implement food-detail tag editing and grouped rendering**

Add a `食材分类` checkbox fieldset to `#foodFlagsForm`, populate it in `openFoodDetail`, and persist the selected values with the status updates. Render a labeled section per populated tag group, include text tags on each card, and render a populated `未分类` section last. Preserve the current search/state filters before grouping; when they leave no results, show the existing no-results notice. Add stable `data-testid="food-category-${label}"` attributes and responsive CSS for a section heading plus the existing card grid.

- [ ] **Step 5: Run focused browser regression coverage**

Run: `pnpm exec playwright test tests/browser/observation-log.spec.mjs --grep "records a new food|typing an existing|food library|soup-like|repeats multi-tag|settings explain" --workers=1`

Expected: PASS; verifies new food tags, existing-food safety, status persistence, and both desktop record controls.

- [ ] **Step 6: Run the full verification set**

Run: `pnpm test:unit && pnpm exec playwright test --workers=1 && git diff --check`

Expected: all unit and browser tests pass with no whitespace errors.

- [ ] **Step 7: Commit the user-interface and regression change**

```bash
git add app.js index.html styles.css tests/browser/observation-log.spec.mjs
git commit -m "feat: group food library by nutrition tags"
```
