import test from "node:test";
import assert from "node:assert/strict";
import {
  createMealDraft, defaultMealTitle, normalizeFoodName,
  validateMealDraft, groupMealsForCalendar, createConflictCopy, selectFoodForEntry, summarizeFood,
  normalizeNutritionTags, feedingEaseForEntry
} from "../../js/domain.js";

test("first food gets default new-food observation flags", () => {
  const draft = createMealDraft(new Date("2026-08-18T09:10:00"), new Map());
  assert.equal(draft.entries[0].isNewSuggestion, true);
  assert.equal(draft.entries[0].observeIndividually, true);
});

test("selecting an existing food restores its recorded form and method", () => {
  const entry = selectFoodForEntry(
    { foodName: "", form: "", method: "" },
    "  西 兰 花 ",
    new Map([["西兰花", { foodName: "西兰花", lastEntry: { form: "碎末/颗粒", method: "手抓吃" } }]])
  );
  assert.deepEqual(entry, {
    foodName: "西 兰 花",
    normalizedFoodName: "西兰花",
    form: "碎末/颗粒",
    method: "手抓吃",
    isNewSuggestion: false,
    observeIndividually: false
  });
});

test("selecting a new food enables individual observation without history defaults", () => {
  const entry = selectFoodForEntry({ foodName: "", form: "泥状", method: "成人勺喂" }, "南 瓜", new Map());
  assert.deepEqual(entry, {
    foodName: "南 瓜",
    normalizedFoodName: "南瓜",
    form: "",
    method: "",
    isNewSuggestion: true,
    observeIndividually: true
  });
});

test("default title follows the entered food order", () => {
  assert.equal(defaultMealTitle([{ foodName: "南瓜" }, { foodName: "西兰花" }]), "南瓜 + 西兰花");
});

test("normalization merges whitespace variants", () => {
  assert.equal(normalizeFoodName("  西 兰 花 "), "西兰花");
});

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

test("meal validation rejects missing food amount and impossible milk quantity", () => {
  const result = validateMealDraft({ entries: [{ foodName: "南瓜", amount: "" }], milkFeed: { feedTime: "10:00", offeredMl: 90, consumedMl: 120 } });
  assert.deepEqual(result.fieldErrors, {
    "entries.0.amount": "请填写进食量",
    "entries.0.preference": "请选择喜欢程度",
    "milkFeed.consumedMl": "摄入量不能大于提供量"
  });
});

test("meal validation requires a preference and whole-number milk quantities", () => {
  const result = validateMealDraft({
    entries: [{ foodName: "南瓜", amount: "2 小勺", preference: "" }],
    milkFeed: { feedTime: "10:00", offeredMl: 90.5, consumedMl: -1 }
  });
  assert.deepEqual(result.fieldErrors, {
    "entries.0.preference": "请选择喜欢程度",
    "milkFeed.offeredMl": "提供量必须是非负整数",
    "milkFeed.consumedMl": "摄入量必须是非负整数"
  });
});

test("meal validation accepts omitted milk and rejects every partial milk record", () => {
  const foodEntry = { foodName: "南瓜", amount: "2 小勺", preference: "喜欢" };
  assert.equal(validateMealDraft({ entries: [foodEntry], milkFeed: null }).valid, true);

  assert.deepEqual(
    validateMealDraft({ entries: [foodEntry], milkFeed: { feedTime: "", offeredMl: "", consumedMl: "" } }).fieldErrors,
    {
      "milkFeed.feedTime": "请填写喂奶时间",
      "milkFeed.offeredMl": "请填写提供量",
      "milkFeed.consumedMl": "请填写摄入量"
    }
  );
  assert.deepEqual(
    validateMealDraft({ entries: [foodEntry], milkFeed: { feedTime: "10:00", offeredMl: 150, consumedMl: "" } }).fieldErrors,
    { "milkFeed.consumedMl": "请填写摄入量" }
  );
});

test("calendar keeps two meals separately and counts the remainder", () => {
  const day = groupMealsForCalendar([
    { meal: { id: "c", date: "2026-08-18", mealTime: "18:00" }, entries: [{ foodName: "小米粥" }], milkFeed: { offeredMl: 180, consumedMl: 160 } },
    { meal: { id: "a", date: "2026-08-18", mealTime: "09:00" }, entries: [{ foodName: "南瓜" }], milkFeed: { offeredMl: 150, consumedMl: 120 } },
    { meal: { id: "b", date: "2026-08-18", mealTime: "12:00" }, entries: [{ foodName: "西兰花" }], milkFeed: { offeredMl: 120, consumedMl: 90 } }
  ], "2026-08").get("2026-08-18");
  assert.equal(day.visible.length, 2);
  assert.equal(day.remainingCount, 1);
  assert.deepEqual(day.visible.map((meal) => [meal.id, meal.foodSummary, meal.milkFeed.consumedMl]), [
    ["a", "南瓜", 120],
    ["b", "西兰花", 90]
  ]);
});

test("food summary uses meal creation time when attempts share a meal time", () => {
  const food = { id: "food-1", name: "南瓜" };
  const summary = summarizeFood(food, [
    { id: "entry-1", foodId: "food-1", date: "2026-08-18", mealTime: "09:10", mealCreatedAt: "2026-08-18T01:10:00.000Z", form: "泥状" },
    { id: "entry-2", foodId: "food-1", date: "2026-08-18", mealTime: "09:10", mealCreatedAt: "2026-08-18T01:11:00.000Z", form: "碎末/颗粒" }
  ]);

  assert.equal(summary.lastEntry.id, "entry-2");
  assert.equal(summary.lastEntry.form, "碎末/颗粒");
});

test("concurrent meal edit creates a clearly linked conflict copy", () => {
  const conflict = createConflictCopy({ id: "meal-1", title: "南瓜", version: 2 }, { id: "meal-1", title: "南瓜 + 米糊", version: 3 });
  assert.equal(conflict.sourceMealId, "meal-1");
  assert.match(conflict.title, /冲突副本/);
});
