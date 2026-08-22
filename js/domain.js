export const FOOD_FORMS = ["糊状", "泥状", "碎末/颗粒", "条状/块状手指食物", "饼状", "汤水状", "其他"];
export const FEEDING_METHODS = ["成人勺喂", "宝宝自己勺吃", "手抓吃", "其他"];
export const PREFERENCE_LEVELS = ["很喜欢", "喜欢", "一般", "犹豫", "拒绝"];
export const NUTRITION_TAGS = ["碳水", "脂肪", "动物蛋白", "植物蛋白", "膳食纤维", "调味料"];
export const FEEDING_EASE_LEVELS = ["顺利", "不太顺利", "很不顺利"];

const foodCollator = new Intl.Collator("zh-CN");

function formatDate(now) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatTime(now) {
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

export function normalizeFoodName(value) {
  return String(value ?? "").replace(/\s+/gu, "").trim();
}

export function normalizeNutritionTags(tags) {
  const selected = new Set(Array.isArray(tags) ? tags : []);
  return NUTRITION_TAGS.filter((tag) => selected.has(tag));
}

export function feedingEaseForEntry(entry) {
  if (FEEDING_EASE_LEVELS.includes(entry?.feedingEase)) return entry.feedingEase;
  return entry?.isSmooth === false ? "不太顺利" : "顺利";
}

export function selectFoodForEntry(entry, selectedFoodName, recentByFood) {
  const normalizedFoodName = normalizeFoodName(selectedFoodName);
  const recentFood = recentByFood instanceof Map ? recentByFood.get(normalizedFoodName) : null;
  const recentEntry = recentFood?.lastEntry ?? recentFood;
  const displayFoodName = String(selectedFoodName ?? "").trim();

  return {
    ...entry,
    foodName: displayFoodName,
    normalizedFoodName,
    form: recentEntry?.form ?? "",
    method: recentEntry?.method ?? "",
    isNewSuggestion: !recentFood,
    observeIndividually: !recentFood
  };
}

export function createMealDraft(now, recentByFood) {
  const foodName = "";

  return {
    date: formatDate(now),
    mealTime: formatTime(now),
    title: "",
    notes: "",
    entries: [{
      foodName,
      amount: "",
      form: "",
      method: "",
      preference: "",
      isSmooth: null,
      feedingEase: "顺利",
      nutritionTags: [],
      isNewSuggestion: true,
      observeIndividually: true,
      notes: ""
    }],
    milkFeed: null
  };
}

export function defaultMealTitle(entries) {
  return (entries ?? [])
    .map((entry) => normalizeFoodName(entry.foodName))
    .filter(Boolean)
    .join(" + ");
}

export function validateMealDraft(draft) {
  const fieldErrors = {};
  const entries = Array.isArray(draft?.entries) ? draft.entries : [];

  if (entries.length === 0) {
    fieldErrors.entries = "请至少添加一种食材";
  }

  entries.forEach((entry, index) => {
    if (!normalizeFoodName(entry?.foodName)) {
      fieldErrors[`entries.${index}.foodName`] = "请填写食材名称";
    }
    if (String(entry?.amount ?? "").trim() === "") {
      fieldErrors[`entries.${index}.amount`] = "请填写进食量";
    }
    if (!PREFERENCE_LEVELS.includes(entry?.preference)) {
      fieldErrors[`entries.${index}.preference`] = "请选择喜欢程度";
    }
  });

  const milkFeed = draft?.milkFeed;
  if (milkFeed) {
    const offered = milkFeed.offeredMl;
    const consumed = milkFeed.consumedMl;
    const feedTime = String(milkFeed.feedTime ?? "").trim();
    const offeredMissing = offered === "" || offered == null;
    const consumedMissing = consumed === "" || consumed == null;
    const offeredValid = !offeredMissing && Number.isInteger(Number(offered)) && Number(offered) >= 0;
    const consumedValid = !consumedMissing && Number.isInteger(Number(consumed)) && Number(consumed) >= 0;

    if (!feedTime) {
      fieldErrors["milkFeed.feedTime"] = "请填写喂奶时间";
    } else if (!/^([01]\d|2[0-3]):[0-5]\d$/u.test(feedTime)) {
      fieldErrors["milkFeed.feedTime"] = "喂奶时间格式不正确";
    }
    if (offeredMissing) {
      fieldErrors["milkFeed.offeredMl"] = "请填写提供量";
    } else if (!offeredValid) {
      fieldErrors["milkFeed.offeredMl"] = "提供量必须是非负整数";
    }
    if (consumedMissing) {
      fieldErrors["milkFeed.consumedMl"] = "请填写摄入量";
    } else if (!consumedValid) {
      fieldErrors["milkFeed.consumedMl"] = "摄入量必须是非负整数";
    }
    if (offeredValid && consumedValid && Number(consumed) > Number(offered)) {
      fieldErrors["milkFeed.consumedMl"] = "摄入量不能大于提供量";
    }
  }

  return { valid: Object.keys(fieldErrors).length === 0, fieldErrors };
}

export function summarizeFood(food, entries) {
  const foodAccountId = food?.accountId;
  const matchingEntries = (entries ?? [])
    .filter((entry) => {
      const belongsToFood = entry.foodId === food?.id
        || normalizeFoodName(entry.foodName) === normalizeFoodName(food?.name ?? food?.foodName);
      if (!belongsToFood) return false;
      if (!foodAccountId) return true;
      return entry.accountId === foodAccountId && entry.mealAccountId === foodAccountId;
    })
    .slice()
    .sort((left, right) => (
      String(right.date ?? "").localeCompare(String(left.date ?? ""))
      || String(right.mealTime ?? "").localeCompare(String(left.mealTime ?? ""))
      || String(right.mealCreatedAt ?? right.createdAt ?? "").localeCompare(String(left.mealCreatedAt ?? left.createdAt ?? ""))
      || String(right.id ?? "").localeCompare(String(left.id ?? ""))
    ));

  return {
    ...food,
    entries: matchingEntries,
    count: matchingEntries.length,
    lastEntry: matchingEntries[0] ?? null
  };
}

export function groupMealsForCalendar(meals, monthCursor) {
  const grouped = new Map();
  for (const value of meals ?? []) {
    const meal = value?.meal ?? value;
    if (!String(meal.date ?? "").startsWith(monthCursor)) continue;
    const day = grouped.get(meal.date) ?? { visible: [], remainingCount: 0 };
    const entries = value?.entries ?? meal.entries ?? [];
    day.visible.push({
      ...meal,
      entries,
      milkFeed: value?.milkFeed ?? meal.milkFeed ?? null,
      foodSummary: entries.map((entry) => String(entry.foodName ?? "").trim()).filter(Boolean).join("、") || meal.title || "未命名餐食"
    });
    grouped.set(meal.date, day);
  }

  for (const day of grouped.values()) {
    day.visible.sort((left, right) => String(left.mealTime ?? "").localeCompare(String(right.mealTime ?? ""), "zh-CN") || foodCollator.compare(String(left.title ?? ""), String(right.title ?? "")));
    day.remainingCount = Math.max(0, day.visible.length - 2);
    day.visible = day.visible.slice(0, 2);
  }
  return grouped;
}

export function createConflictCopy(localMeal, remoteMeal) {
  return {
    ...localMeal,
    id: undefined,
    sourceMealId: localMeal.id,
    sourceVersion: localMeal.version,
    remoteVersion: remoteMeal.version,
    title: `${localMeal.title || "未命名餐食"}（冲突副本）`,
    conflictWith: remoteMeal.id
  };
}
