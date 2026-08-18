import test from "node:test";
import assert from "node:assert/strict";
import {
  createMealDraft, defaultMealTitle, normalizeFoodName,
  validateMealDraft, groupMealsForCalendar, createConflictCopy
} from "../../js/domain.js";

test("first food gets default new-food observation flags", () => {
  const draft = createMealDraft(new Date("2026-08-18T09:10:00"), new Map());
  assert.equal(draft.entries[0].isNewSuggestion, true);
  assert.equal(draft.entries[0].observeIndividually, true);
});

test("default title follows the entered food order", () => {
  assert.equal(defaultMealTitle([{ foodName: "南瓜" }, { foodName: "西兰花" }]), "南瓜 + 西兰花");
});

test("normalization merges whitespace variants", () => {
  assert.equal(normalizeFoodName("  西 兰 花 "), "西兰花");
});

test("meal validation rejects missing food amount and impossible milk quantity", () => {
  const result = validateMealDraft({ entries: [{ foodName: "南瓜", amount: "" }], milkFeed: { offeredMl: 90, consumedMl: 120 } });
  assert.deepEqual(result.fieldErrors, { "entries.0.amount": "请填写进食量", "milkFeed.consumedMl": "摄入量不能大于提供量" });
});

test("calendar keeps two meals separately and counts the remainder", () => {
  const day = groupMealsForCalendar([{ id: "a", date: "2026-08-18", mealTime: "09:00" }, { id: "b", date: "2026-08-18", mealTime: "12:00" }, { id: "c", date: "2026-08-18", mealTime: "18:00" }], "2026-08").get("2026-08-18");
  assert.equal(day.visible.length, 2);
  assert.equal(day.remainingCount, 1);
});

test("concurrent meal edit creates a clearly linked conflict copy", () => {
  const conflict = createConflictCopy({ id: "meal-1", title: "南瓜", version: 2 }, { id: "meal-1", title: "南瓜 + 米糊", version: 3 });
  assert.equal(conflict.sourceMealId, "meal-1");
  assert.match(conflict.title, /冲突副本/);
});
