import { expect, test } from "@playwright/test";

async function openMealDrawer(page) {
  await page.goto("/");
  await expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");
  await page.getByTestId("add-first-meal").click();
  await expect(page.locator("#mealDrawer")).toBeVisible();
}

async function completeFoodEntry(drawer, index, {
  name,
  amount,
  form,
  method,
  preference
}) {
  const entry = drawer.locator("[data-food-entry]").nth(index);
  await entry.getByLabel("食材名称").fill(name);
  await entry.getByLabel("进食量").fill(amount);
  await entry.getByLabel("食材形态").selectOption({ label: form });
  await entry.getByLabel("进食方式").selectOption({ label: method });
  await entry.getByRole("button", { name: preference, exact: true }).click();
}

async function readStoredMeal(page) {
  return page.evaluate(async () => {
    const request = indexedDB.open("feeding-observation-v1");
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = db.transaction(["meals", "foodEntries", "milkFeeds"], "readonly");
    const getAll = (store) => new Promise((resolve, reject) => {
      const read = transaction.objectStore(store).getAll();
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
    const [meals, entries, milkFeeds] = await Promise.all([
      getAll("meals"), getAll("foodEntries"), getAll("milkFeeds")
    ]);
    db.close();
    return { meals, entries, milkFeeds };
  });
}

async function seedHistoryMeals(page) {
  await page.goto("/");
  await expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");
  await page.evaluate(async () => {
    const request = indexedDB.open("feeding-observation-v1");
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = db.transaction(["meals", "foodEntries", "milkFeeds", "foods"], "readwrite");
    const meals = [
      { id: "history-meal-1", date: "2026-08-18", mealTime: "09:10", title: "南瓜早餐", foodName: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢", isSmooth: true, observeIndividually: true, notes: "接受良好", feedTime: "10:00", offeredMl: 150, consumedMl: 120 },
      { id: "history-meal-2", date: "2026-08-18", mealTime: "12:20", title: "西兰花午餐", foodName: "西兰花", amount: "3 小朵", form: "碎末/颗粒", method: "手抓吃", preference: "一般", isSmooth: false, observeIndividually: false, notes: "有些犹豫", feedTime: "13:00", offeredMl: 120, consumedMl: 90 },
      { id: "history-meal-3", date: "2026-08-18", mealTime: "18:10", title: "小米粥晚餐", foodName: "小米粥", amount: "半碗", form: "糊状", method: "宝宝自己勺吃", preference: "很喜欢", isSmooth: true, observeIndividually: false, notes: "主动张嘴", feedTime: "19:00", offeredMl: 180, consumedMl: 160 }
    ];
    for (const [index, meal] of meals.entries()) {
      const foodId = `history-food-${index + 1}`;
      transaction.objectStore("meals").put({
        id: meal.id, accountId: "local", date: meal.date, mealTime: meal.mealTime,
        title: meal.title, notes: "", version: 1, createdAt: "2026-08-18T00:00:00.000Z", updatedAt: "2026-08-18T00:00:00.000Z"
      });
      transaction.objectStore("foodEntries").put({
        id: `history-entry-${index + 1}`, accountId: "local", mealId: meal.id, foodId,
        foodName: meal.foodName, amount: meal.amount, form: meal.form, method: meal.method,
        preference: meal.preference, isSmooth: meal.isSmooth, observeIndividually: meal.observeIndividually,
        notes: meal.notes, sortOrder: 0
      });
      transaction.objectStore("milkFeeds").put({
        id: `history-milk-${index + 1}`, accountId: "local", mealId: meal.id,
        feedTime: meal.feedTime, offeredMl: meal.offeredMl, consumedMl: meal.consumedMl
      });
      transaction.objectStore("foods").put({
        id: foodId, accountId: "local", name: meal.foodName, normalizedName: meal.foodName,
        isNew: false, observeIndividually: false, needsObservation: false, isStable: false,
        version: 1, createdAt: "2026-08-18T00:00:00.000Z", updatedAt: "2026-08-18T00:00:00.000Z"
      });
    }
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    db.close();
  });
  await page.reload();
  await expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");
}

test("runtime sync configuration loads before the application shell", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.FEEDING_RUNTIME_CONFIG)).toBe("object");
  await expect(page.locator("#main")).toBeVisible();
});

test("auth callback hash remains intact until Supabase restores the session", async ({ page }) => {
  await page.addInitScript(() => {
    window.FEEDING_SYNC_CLIENT = {
      auth: {
        getSession: async () => {
          window.authCallbackHashSeenByClient = window.location.hash;
          return { data: { session: null }, error: null };
        },
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
      },
      rpc: async () => ({ data: { meals: [], entries: [], milkFeeds: [], foods: [] }, error: null })
    };
  });

  await page.goto("/#access_token=test-access-token&refresh_token=test-refresh-token&token_type=bearer");

  await expect.poll(() => page.evaluate(() => window.authCallbackHashSeenByClient)).toBe(
    "#access_token=test-access-token&refresh_token=test-refresh-token&token_type=bearer"
  );
  await expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");
  await expect(page).toHaveURL(/#page-today$/);
});

test("empty shell replaces the legacy planner and starts on Today", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByText("周计划", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/准备度/)).toHaveCount(0);
  await expect(page.getByText("发现", { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-page="profile"], #page-profile, #page-baby')).toHaveCount(0);

  await expect(page.locator("#page-today")).toBeVisible();
  await expect(page.locator("#page-today")).toHaveAttribute("data-active", "true");
  await expect(page.getByRole("button", { name: "记录第一餐" })).toBeVisible();

  const visibleNav = page.locator(".desktop-nav:visible, .mobile-tab-bar:visible");
  for (const name of ["今天", "历史", "食材库", "设置"]) {
    await expect(visibleNav.getByRole("button", { name, exact: true })).toHaveAccessibleName(name);
  }
});

test("application source and storage startup exclude the legacy planner", async ({ page }) => {
  await page.addInitScript(() => {
    const legacyFixtures = {
      "weekly-feeding-plans": [{ id: "legacy-plan", title: "legacy" }],
      "feeding-assessment": { ready: true },
      "meal-records": [{ id: "legacy-meal", food: "legacy" }],
      complementaryFeedingStartDate: "2026-01-01",
      planPeriodStart: "2026-01-05"
    };
    for (const [key, value] of Object.entries(legacyFixtures)) {
      localStorage.setItem(key, JSON.stringify(value));
    }

    window.__legacyStorageReads = [];
    window.__openedDatabaseNames = [];
    const originalGetItem = Storage.prototype.getItem;
    const originalKey = Storage.prototype.key;
    Storage.prototype.getItem = function getItem(key) {
      window.__legacyStorageReads.push(String(key));
      return originalGetItem.call(this, key);
    };
    Storage.prototype.key = function key(index) {
      window.__legacyStorageReads.push(`key:${index}`);
      return originalKey.call(this, index);
    };

    const originalOpen = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, version) => {
      window.__openedDatabaseNames.push(String(name));
      return version === undefined ? originalOpen(name) : originalOpen(name, version);
    };
  });

  await page.goto("/");
  await expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");

  const sourcePaths = [
    "/index.html",
    "/styles.css",
    "/app.js",
    "/js/domain.js",
    "/js/local-db.js",
    "/js/sync-queue.js",
    "/js/supabase-sync.js"
  ];
  const sources = await page.evaluate(async (paths) => Promise.all(paths.map(async (path) => ({
    path,
    text: await fetch(path).then((response) => response.text())
  }))), sourcePaths);
  const bannedLegacyTerms = [
    "weekly-feeding-plans",
    "feeding-assessment",
    "准备度评估",
    "恢复推荐计划",
    "发现",
    "辅食周计划"
  ];
  for (const { path, text } of sources) {
    for (const term of bannedLegacyTerms) {
      expect(text, `${path} must not contain ${term}`).not.toContain(term);
    }
    expect(text, `${path} must not contain plan-generation controls`)
      .not.toMatch(/(?:生成|制定|恢复)[^\n<>]{0,12}(?:辅食)?计划/);
  }
  for (const { path, text } of sources.filter(({ path }) => path.endsWith(".js"))) {
    expect(text, `${path} must not read legacy localStorage records`)
      .not.toMatch(/localStorage\s*(?:\.\s*(?:getItem|key)|\[)/);
  }

  await expect(page.getByRole("button", { name: /(?:生成|制定|恢复).*计划/ })).toHaveCount(0);
  const startupEvidence = await page.evaluate(async () => {
    const request = indexedDB.open("feeding-observation-v1");
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = db.transaction(["meals", "foodEntries", "foods"], "readonly");
    const getCount = (storeName) => new Promise((resolve, reject) => {
      const count = transaction.objectStore(storeName).count();
      count.onsuccess = () => resolve(count.result);
      count.onerror = () => reject(count.error);
    });
    const [mealCount, entryCount, foodCount] = await Promise.all([
      getCount("meals"), getCount("foodEntries"), getCount("foods")
    ]);
    db.close();
    return {
      openedDatabaseNames: window.__openedDatabaseNames,
      legacyStorageReads: window.__legacyStorageReads,
      mealCount,
      entryCount,
      foodCount
    };
  });

  expect(new Set(startupEvidence.openedDatabaseNames)).toEqual(new Set(["feeding-observation-v1"]));
  expect(startupEvidence.legacyStorageReads).toEqual([]);
  expect(startupEvidence).toMatchObject({ mealCount: 0, entryCount: 0, foodCount: 0 });
  await expect(page.getByRole("button", { name: "记录第一餐" })).toBeVisible();
});

test("empty shell keeps the mobile primary navigation visible", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "mobile navigation contract");
  await page.goto("/");

  const bottomTabs = page.getByTestId("mobile-tab-bar");
  await expect(bottomTabs).toBeVisible();
  await expect(bottomTabs.getByRole("button", { name: "今天" })).toBeVisible();
  await expect(bottomTabs.getByRole("button", { name: "历史" })).toBeVisible();
  await expect(bottomTabs.getByRole("button", { name: "食材库" })).toBeVisible();
});

test("empty shell preserves the Cozy visual contract", async ({ page }) => {
  await page.goto("/");

  const primaryAction = page.getByTestId("add-meal-primary");
  await expect(primaryAction).toBeVisible();
  const actionBox = await primaryAction.boundingBox();
  const viewport = page.viewportSize();
  expect(actionBox).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(actionBox.y + actionBox.height).toBeLessThanOrEqual(viewport.height);

  await expect(page.getByTestId("status-new")).toContainText("新食材");
  await expect(page.getByTestId("status-observation")).toContainText("需观察");
  await expect(page.getByTestId("status-stable")).toContainText("已稳定");

  const overlap = await page.evaluate(() => {
    const heading = document.querySelector("#today-title")?.getBoundingClientRect();
    const action = document.querySelector('[data-testid="add-meal-primary"]')?.getBoundingClientRect();
    if (!heading || !action) return true;
    return !(heading.right <= action.left || action.right <= heading.left || heading.bottom <= action.top || action.bottom <= heading.top);
  });
  expect(overlap).toBe(false);

  const screenshot = await page.screenshot({ animations: "disabled", fullPage: false });
  expect(screenshot.byteLength).toBeGreaterThan(10_000);
});

test("empty history does not fabricate meal records", async ({ page }) => {
  await page.goto("/");
  await page.locator('[data-page-target="history"]:visible').first().click();

  await expect(page.locator("#page-history")).toBeVisible();
  await expect(page.locator("#historyDayDetail")).toContainText("未选择日期");
  await expect(page.locator('[data-testid="history-calendar"] .meal-sticker')).toHaveCount(0);
  await expect(page.getByText("南瓜泥", { exact: true })).toHaveCount(0);
  await expect(page.getByText("1 餐", { exact: true })).toHaveCount(0);
});

test("month and week history preserve separate meals and their own milk values", async ({ page }, testInfo) => {
  await seedHistoryMeals(page);
  await page.locator('[data-page-target="history"]:visible').first().click();

  const dateCell = page.getByTestId("history-date-2026-08-18");
  await expect(dateCell.getByTestId("calendar-meal-sticker")).toHaveCount(2);
  await expect(dateCell).toContainText("还有 1 餐");
  await expect(dateCell.getByRole("button", { name: "8月18日 09:10 南瓜，奶提供150毫升，摄入120毫升", exact: true })).toBeVisible();
  await expect(dateCell.getByRole("button", { name: "8月18日 12:20 西兰花，奶提供120毫升，摄入90毫升", exact: true })).toBeVisible();

  await dateCell.getByRole("button", { name: "查看8月18日详情" }).click();
  const detail = testInfo.project.name === "mobile" ? page.locator("#dayDetailDialog") : page.locator("#historyDayDetail");
  await expect(detail).toBeVisible();
  await expect(detail.getByTestId("day-detail-meal")).toHaveCount(3);
  await expect(detail).toContainText("南瓜");
  await expect(detail).toContainText("2 小勺");
  await expect(detail).toContainText("泥状");
  await expect(detail).toContainText("成人勺喂");
  await expect(detail).toContainText("喜欢");
  await expect(detail).toContainText("单独观察");
  await expect(detail).toContainText("接受良好");
  await expect(detail).toContainText("奶 10:00");
  await expect(detail).toContainText("奶 13:00");
  await expect(detail).toContainText("奶 19:00");

  if (testInfo.project.name === "mobile") {
    await detail.getByRole("button", { name: "关闭单日详情" }).click();
  }
  await page.getByTestId("history-week-view").click();
  await expect(page.getByTestId("history-week-timeline")).toBeVisible();
  await expect(page.getByTestId("history-week-timeline").getByTestId("calendar-meal-sticker")).toHaveCount(3);
  await expect(page.getByTestId("history-week-timeline")).toContainText("150 / 120 ml");
  await expect(page.getByTestId("history-week-timeline")).toContainText("120 / 90 ml");
  await expect(page.getByTestId("history-week-timeline")).toContainText("180 / 160 ml");
});

test("day detail edits in place and only soft deletes after explicit confirmation", async ({ page }, testInfo) => {
  await seedHistoryMeals(page);
  await page.locator('[data-page-target="history"]:visible').first().click();
  await page.getByTestId("history-date-2026-08-18").getByRole("button", { name: "查看8月18日详情" }).click();
  const detail = testInfo.project.name === "mobile" ? page.locator("#dayDetailDialog") : page.locator("#historyDayDetail");

  await detail.getByRole("button", { name: "编辑南瓜早餐" }).click();
  const drawer = page.locator("#mealDrawer");
  await drawer.getByLabel("进食量").fill("3 小勺");
  await drawer.getByTestId("save-meal").click();
  const afterEdit = await readStoredMeal(page);
  expect(afterEdit.meals.find((meal) => meal.id === "history-meal-1").id).toBe("history-meal-1");
  expect(afterEdit.entries.find((entry) => entry.mealId === "history-meal-1")).toMatchObject({ id: "history-entry-1", amount: "3 小勺" });
  await expect(detail).toContainText("3 小勺");

  await detail.getByRole("button", { name: "删除西兰花午餐" }).click();
  const confirmation = page.locator("#deleteMealDialog");
  await expect(confirmation).toContainText("西兰花午餐");
  await expect(confirmation).toContainText("2026年8月18日");
  await confirmation.getByRole("button", { name: "取消" }).click();
  expect((await readStoredMeal(page)).meals.find((meal) => meal.id === "history-meal-2").deletedAt).toBeUndefined();

  await detail.getByRole("button", { name: "删除西兰花午餐" }).click();
  await confirmation.getByRole("button", { name: "删除这餐" }).click();
  await expect(confirmation).toBeHidden();
  await expect(detail.getByTestId("day-detail-meal")).toHaveCount(2);
  const afterDelete = await readStoredMeal(page);
  expect(afterDelete.meals.find((meal) => meal.id === "history-meal-2").deletedAt).toBeTruthy();
  expect(afterDelete.entries.find((entry) => entry.mealId === "history-meal-2").deletedAt).toBeTruthy();
  expect(afterDelete.milkFeeds.find((milk) => milk.mealId === "history-meal-2").deletedAt).toBeTruthy();
});

test("range navigation clears a selected day before showing the next month", async ({ page }, testInfo) => {
  await seedHistoryMeals(page);
  await page.locator('[data-page-target="history"]:visible').first().click();
  await page.getByTestId("history-date-2026-08-18").getByRole("button", { name: "查看8月18日详情" }).click();
  if (testInfo.project.name === "mobile") {
    await page.locator("#dayDetailDialog").getByRole("button", { name: "关闭单日详情" }).click();
  }
  await expect(page.locator("#history-detail-title")).toContainText("2026年8月18日");

  await page.getByRole("button", { name: "下个月" }).click();

  await expect(page.locator("#calendar-title")).toHaveText("2026年9月");
  await expect(page.locator("#history-detail-title")).toHaveText("未选择日期");
  await expect(page.locator("#historyDayDetail")).not.toContainText("南瓜早餐");
  await expect(page.locator("#dayDetailDialog")).not.toContainText("南瓜早餐");
});

test("meal drawer returns focus after Escape and cancel", async ({ page }) => {
  await page.goto("/");
  const opener = page.getByTestId("add-first-meal");
  const drawer = page.locator("#mealDrawer");

  await opener.click();
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(opener).toBeFocused();

  await opener.click();
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: "取消" }).click();
  await expect(drawer).toBeHidden();
  await expect(opener).toBeFocused();
});

test("mobile shell keeps visible controls at least 44px", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "mobile touch-target contract");
  await page.goto("/");

  const undersizedToday = await page.locator("a:visible, button:visible, input:visible, summary:visible").evaluateAll((elements) =>
    elements
      .map((element) => ({ label: element.getAttribute("aria-label") || element.textContent?.trim() || element.tagName, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width < 44 || box.height < 44)
      .map(({ label, box }) => `${label}: ${Math.round(box.width)}x${Math.round(box.height)}`),
  );
  expect(undersizedToday).toEqual([]);

  await page.getByTestId("mobile-nav-history").click();
  const undersizedHistory = await page.locator("#page-history button:visible").evaluateAll((elements) =>
    elements
      .map((element) => ({ label: element.getAttribute("aria-label") || element.textContent?.trim() || element.tagName, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width < 44 || box.height < 44)
      .map(({ label, box }) => `${label}: ${Math.round(box.width)}x${Math.round(box.height)}`),
  );
  expect(undersizedHistory).toEqual([]);
});

test("records a new food with observation defaults and complete food-level fields", async ({ page }) => {
  await openMealDrawer(page);
  const drawer = page.locator("#mealDrawer");
  const firstEntry = drawer.locator("[data-food-entry]").first();

  await firstEntry.getByLabel("食材名称").fill("南瓜");
  await expect(drawer.getByLabel("餐食名称")).toHaveValue("南瓜");
  await expect(firstEntry.getByLabel("新食材")).toBeChecked();
  await expect(firstEntry.getByLabel("单独观察")).toBeChecked();
  await expect(firstEntry.getByText("新食材", { exact: true }).first()).toBeVisible();
  await completeFoodEntry(drawer, 0, {
    name: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢"
  });
  await drawer.getByTestId("save-meal").click();

  await expect(drawer).toBeHidden();
  const meal = page.getByTestId("today-meal-list").getByTestId("meal-sticker");
  await expect(meal).toContainText("南瓜");
  const stored = await readStoredMeal(page);
  expect(stored.meals).toHaveLength(1);
  expect(stored.entries).toHaveLength(1);
  expect(stored.entries[0]).toMatchObject({
    foodName: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢",
    isNewSuggestion: true, observeIndividually: true
  });
});

test("copies form defaults for another food and stops automatic titles after a manual edit", async ({ page }) => {
  await openMealDrawer(page);
  const drawer = page.locator("#mealDrawer");
  await completeFoodEntry(drawer, 0, {
    name: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢"
  });
  await drawer.getByTestId("add-food-entry").click();
  const secondEntry = drawer.locator("[data-food-entry]").nth(1);
  await secondEntry.getByLabel("食材名称").fill("西兰花");

  await expect(drawer.getByLabel("餐食名称")).toHaveValue("南瓜 + 西兰花");
  await expect(secondEntry.getByLabel("食材形态")).toHaveValue("泥状");
  await expect(secondEntry.getByLabel("进食方式")).toHaveValue("成人勺喂");
  await secondEntry.getByLabel("食材形态").selectOption({ label: "条状/块状手指食物" });
  await secondEntry.getByLabel("进食方式").selectOption({ label: "手抓吃" });

  await drawer.getByLabel("餐食名称").fill("午餐");
  await drawer.getByTestId("add-food-entry").click();
  await drawer.locator("[data-food-entry]").nth(2).getByLabel("食材名称").fill("土豆");
  await expect(drawer.getByLabel("餐食名称")).toHaveValue("午餐");
});

test("validates milk inline and renders its independent feed time", async ({ page }) => {
  await openMealDrawer(page);
  const drawer = page.locator("#mealDrawer");
  await completeFoodEntry(drawer, 0, {
    name: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢"
  });
  await drawer.getByLabel("辅食时间").fill("09:10");
  await drawer.getByText("关联瓶喂奶", { exact: true }).click();
  await drawer.getByLabel("提供量").fill("90");
  await drawer.getByTestId("save-meal").click();
  await expect(drawer.getByText("请填写摄入量", { exact: true })).toBeVisible();
  await expect(drawer.locator("#milkSection")).toHaveAttribute("open", "");

  await drawer.getByLabel("喂奶时间").fill("10:00");
  await drawer.getByLabel("提供量").fill("90");
  await drawer.getByLabel("摄入量").fill("120");
  await drawer.getByTestId("save-meal").click();
  await expect(drawer.getByText("摄入量不能大于提供量", { exact: true })).toBeVisible();
  await expect(drawer).toBeVisible();

  await drawer.getByLabel("提供量").fill("150");
  await drawer.getByTestId("save-meal").click();
  const meal = page.getByTestId("today-meal-list").getByTestId("meal-sticker");
  await expect(meal).toContainText("09:10");
  await expect(meal).toContainText("奶 10:00");
  await expect(meal).toContainText("150 / 120 ml");
});

test("opening optional milk alone does not validate and an existing milk feed can be removed", async ({ page }) => {
  await openMealDrawer(page);
  let drawer = page.locator("#mealDrawer");
  await completeFoodEntry(drawer, 0, {
    name: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢"
  });
  await drawer.getByText("关联瓶喂奶", { exact: true }).click();
  await drawer.getByTestId("save-meal").click();
  expect((await readStoredMeal(page)).milkFeeds).toHaveLength(0);

  await page.getByRole("button", { name: /编辑南瓜/ }).click();
  drawer = page.locator("#mealDrawer");
  await drawer.getByText("关联瓶喂奶", { exact: true }).click();
  await drawer.getByLabel("喂奶时间").fill("10:00");
  await drawer.getByLabel("提供量").fill("150");
  await drawer.getByLabel("摄入量").fill("120");
  await drawer.getByTestId("save-meal").click();
  expect((await readStoredMeal(page)).milkFeeds).toHaveLength(1);

  await page.getByRole("button", { name: /编辑南瓜/ }).click();
  drawer = page.locator("#mealDrawer");
  await drawer.getByRole("button", { name: "不记录这次奶量" }).click();
  await drawer.getByTestId("save-meal").click();
  expect((await readStoredMeal(page)).milkFeeds).toHaveLength(0);
});

test("typing an existing normalized food resolves history defaults and preserves the display name", async ({ page }) => {
  await openMealDrawer(page);
  let drawer = page.locator("#mealDrawer");
  await completeFoodEntry(drawer, 0, {
    name: "西兰花", amount: "1 小勺", form: "碎末/颗粒", method: "手抓吃", preference: "一般"
  });
  await drawer.getByTestId("save-meal").click();
  const original = await readStoredMeal(page);

  await page.getByTestId("add-meal-primary").click();
  drawer = page.locator("#mealDrawer");
  const entry = drawer.locator("[data-food-entry]").first();
  await entry.getByLabel("食材名称").fill("西 兰 花");
  await entry.getByLabel("食材名称").press("Tab");

  await expect(entry.getByLabel("食材名称")).toHaveValue("西 兰 花");
  await expect(entry.getByLabel("食材形态")).toHaveValue("碎末/颗粒");
  await expect(entry.getByLabel("进食方式")).toHaveValue("手抓吃");
  await expect(entry.getByLabel("新食材")).not.toBeChecked();
  await expect(entry.getByLabel("单独观察")).not.toBeChecked();

  await entry.getByLabel("进食量").fill("2 小勺");
  await entry.getByRole("button", { name: "喜欢", exact: true }).click();
  await drawer.getByTestId("save-meal").click();
  const stored = await readStoredMeal(page);
  const newest = stored.entries.find((candidate) => candidate.id !== original.entries[0].id);
  expect(newest).toMatchObject({
    foodId: original.entries[0].foodId,
    foodName: "西 兰 花",
    form: "碎末/颗粒",
    method: "手抓吃",
    isNewSuggestion: false,
    observeIndividually: false
  });
});

test("editing excludes soft-deleted food and milk children", async ({ page }) => {
  await openMealDrawer(page);
  let drawer = page.locator("#mealDrawer");
  await completeFoodEntry(drawer, 0, {
    name: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢"
  });
  await drawer.getByTestId("save-meal").click();

  await page.evaluate(async () => {
    const request = indexedDB.open("feeding-observation-v1");
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = db.transaction(["foodEntries", "milkFeeds"], "readwrite");
    transaction.objectStore("foodEntries").put({
      id: "entry-deleted", accountId: "local", mealId: (await new Promise((resolve, reject) => {
        const read = transaction.objectStore("foodEntries").getAll();
        read.onsuccess = () => resolve(read.result[0].mealId);
        read.onerror = () => reject(read.error);
      })), foodId: "food-deleted", foodName: "墓碑食材", amount: "1 小勺", deletedAt: new Date().toISOString()
    });
    const mealId = (await new Promise((resolve, reject) => {
      const read = transaction.objectStore("foodEntries").getAll();
      read.onsuccess = () => resolve(read.result[0].mealId);
      read.onerror = () => reject(read.error);
    }));
    transaction.objectStore("milkFeeds").put({
      id: "milk-deleted", accountId: "local", mealId, feedTime: "10:00", offeredMl: 150,
      consumedMl: 120, deletedAt: new Date().toISOString()
    });
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    db.close();
  });

  await page.reload();
  await expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");
  await page.getByRole("button", { name: /编辑南瓜/ }).click();
  drawer = page.locator("#mealDrawer");
  await expect(drawer.locator("[data-food-entry]")).toHaveCount(1);
  await expect(drawer.getByLabel("食材名称")).toHaveValue("南瓜");
  await expect(drawer.locator("#milkSection")).not.toHaveAttribute("open", "");
  await drawer.getByTestId("save-meal").click();

  const stored = await readStoredMeal(page);
  expect(stored.entries).toHaveLength(1);
  expect(stored.entries[0].foodName).toBe("南瓜");
  expect(stored.milkFeeds).toHaveLength(0);
});

test("reloads a locally saved meal and saves another meal while offline", async ({ page, context }) => {
  await openMealDrawer(page);
  let drawer = page.locator("#mealDrawer");
  await completeFoodEntry(drawer, 0, {
    name: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢"
  });
  await drawer.getByTestId("save-meal").click();
  const beforeReload = await readStoredMeal(page);
  expect(beforeReload.meals).toHaveLength(1);
  await page.reload();
  await expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");
  const afterReload = await readStoredMeal(page);
  expect(afterReload.meals).toHaveLength(1);
  await expect(page.getByTestId("today-meal-list")).toContainText("南瓜");

  await context.setOffline(true);
  await page.getByTestId("add-meal-primary").click();
  drawer = page.locator("#mealDrawer");
  await completeFoodEntry(drawer, 0, {
    name: "西兰花", amount: "1 小勺", form: "碎末/颗粒", method: "手抓吃", preference: "一般"
  });
  await drawer.getByTestId("save-meal").click();
  await expect(page.getByTestId("today-meal-list")).toContainText("西兰花");
  await expect(page.locator(".app-header > .sync-indicator")).toContainText("待同步 2 项");
});

test("edits a meal in place while preserving meal and entry ids", async ({ page }) => {
  await openMealDrawer(page);
  let drawer = page.locator("#mealDrawer");
  await completeFoodEntry(drawer, 0, {
    name: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢"
  });
  await drawer.getByTestId("save-meal").click();
  const before = await readStoredMeal(page);

  await page.getByRole("button", { name: /编辑南瓜/ }).click();
  drawer = page.locator("#mealDrawer");
  await drawer.locator("[data-food-entry]").first().getByLabel("进食量").fill("3 小勺");
  await drawer.locator("[data-food-entry]").first().getByRole("button", { name: "很喜欢", exact: true }).click();
  await drawer.getByTestId("save-meal").click();
  await expect(drawer).toBeHidden();
  await page.reload();
  await expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");

  const after = await readStoredMeal(page);
  expect(after.meals).toHaveLength(1);
  expect(after.entries).toHaveLength(1);
  expect(after.meals[0].id).toBe(before.meals[0].id);
  expect(after.entries[0].id).toBe(before.entries[0].id);
  expect(after.entries[0]).toMatchObject({ amount: "3 小勺", preference: "很喜欢" });
});

test("food library renders evidence, combines flags, and persists user status", async ({ page }) => {
  await openMealDrawer(page);
  let drawer = page.locator("#mealDrawer");
  await completeFoodEntry(drawer, 0, {
    name: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢"
  });
  await drawer.getByLabel("辅食时间").fill("09:10");
  await drawer.getByTestId("save-meal").click();
  await page.getByTestId("add-meal-primary").click();
  drawer = page.locator("#mealDrawer");
  await completeFoodEntry(drawer, 0, {
    name: "南瓜", amount: "3 小勺", form: "碎末/颗粒", method: "手抓吃", preference: "很喜欢"
  });
  await drawer.getByLabel("辅食时间").fill("12:20");
  await drawer.getByTestId("save-meal").click();

  await page.locator('[data-page-target="foods"]:visible').first().click();
  const card = page.getByTestId("food-card").filter({ hasText: "南瓜" });
  await expect(card).toContainText("已尝试 2 次");
  await expect(card).toContainText("碎末/颗粒");
  await expect(card).toContainText("手抓吃");
  await expect(card).toContainText("喜欢");
  await card.click();
  const detail = page.locator("#foodDetailDrawer");
  await expect(detail.getByRole("heading", { name: "关联餐食" })).toBeVisible();
  await expect(detail.getByTestId("food-linked-meal")).toHaveCount(2);
  await expect(detail.getByTestId("food-linked-meal").first()).toContainText("南瓜");
  await expect(detail.getByTestId("food-linked-meal").first()).toContainText("12:20");
  await expect(detail.getByTestId("food-linked-meal").first()).toContainText("3 小勺 · 碎末/颗粒 · 手抓吃");
  await expect(detail.getByTestId("food-linked-meal").nth(1)).toContainText("09:10");
  await detail.getByLabel("需观察").check();
  await detail.getByLabel("已稳定").check();
  await detail.getByRole("button", { name: "保存状态" }).click();
  await page.getByRole("button", { name: "需观察", exact: true }).click();
  await page.getByRole("button", { name: "已稳定", exact: true }).click();
  await expect(card).toBeVisible();
  await page.reload();
  await page.locator('[data-page-target="foods"]:visible').first().click();
  await page.getByTestId("food-card").filter({ hasText: "南瓜" }).click();
  await expect(page.locator("#foodDetailDrawer").getByLabel("需观察")).toBeChecked();
  await expect(page.locator("#foodDetailDrawer").getByLabel("已稳定")).toBeChecked();
});

test("records soup-like food with a very-not-smooth feeding result", async ({ page }) => {
  await openMealDrawer(page);
  const drawer = page.locator("#mealDrawer");
  const entry = drawer.locator("[data-food-entry]").first();
  await completeFoodEntry(drawer, 0, {
    name: "番茄汤", amount: "3 小勺", form: "汤水状", method: "成人勺喂", preference: "一般"
  });
  await entry.getByRole("button", { name: "很不顺利", exact: true }).click();
  await drawer.getByTestId("save-meal").click();

  const stored = await readStoredMeal(page);
  expect(stored.entries[0]).toMatchObject({ form: "汤水状", feedingEase: "很不顺利" });
});

test("food library repeats multi-tag foods and keeps untagged foods visible", async ({ page }) => {
  await openMealDrawer(page);
  let drawer = page.locator("#mealDrawer");
  let entry = drawer.locator("[data-food-entry]").first();
  await entry.getByLabel("食材名称").fill("燕麦");
  await entry.getByLabel("碳水").check();
  await entry.getByLabel("膳食纤维").check();
  await completeFoodEntry(drawer, 0, {
    name: "燕麦", amount: "2 小勺", form: "糊状", method: "成人勺喂", preference: "喜欢"
  });
  await drawer.getByTestId("save-meal").click();

  await page.getByTestId("add-meal-primary").click();
  drawer = page.locator("#mealDrawer");
  entry = drawer.locator("[data-food-entry]").first();
  await completeFoodEntry(drawer, 0, {
    name: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢"
  });
  await drawer.getByTestId("save-meal").click();

  await page.locator('[data-page-target="foods"]:visible').first().click();
  await expect(page.getByTestId("food-category-碳水")).toContainText("燕麦");
  await expect(page.getByTestId("food-category-膳食纤维")).toContainText("燕麦");
  await expect(page.getByTestId("food-category-未分类")).toContainText("南瓜");
});

test("settings explain local-only storage and conflict choices preserve focus", async ({ page }) => {
  await page.goto("/");
  await page.locator('[data-page-target="settings"]:visible').first().click();
  await expect(page.locator("#page-settings")).toContainText("仅保存在这台设备");
  await expect(page.getByTestId("auth-open")).toBeHidden();
  const clearTrigger = page.getByRole("button", { name: "清除本机数据" });
  await clearTrigger.click();
  await expect(page.locator("#dataActionDialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(clearTrigger).toBeFocused();

  await page.evaluate(() => window.observationApp.renderConflictDialog({
    id: "conflict-browser",
    local: {
      meal: { title: "本机南瓜", date: "2026-08-18", mealTime: "09:10", notes: "本机餐食备注", updatedAt: "2026-08-18T09:20:00" },
      entries: [{ foodName: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢", isSmooth: true, isNewSuggestion: true, observeIndividually: true, notes: "接受良好" }],
      milkFeed: { feedTime: "10:00", offeredMl: 150, consumedMl: 120 }
    },
    remote: {
      meal: { title: "云端南瓜", date: "2026-08-18", mealTime: "09:15", notes: "云端餐食备注", updatedAt: "2026-08-18T09:25:00" },
      entries: [{ foodName: "南瓜", amount: "3 小勺", form: "碎末/颗粒", method: "手抓吃", preference: "很喜欢", isSmooth: false, isNewSuggestion: false, observeIndividually: false, notes: "有些犹豫" }],
      milkFeed: { feedTime: "10:20", offeredMl: 120, consumedMl: 90 }
    }
  }, document.querySelector('[data-testid="sync-now"]')));
  const conflict = page.locator("#conflictDialog");
  const localVersion = conflict.locator("#conflictVersions > section").filter({
    has: page.getByRole("heading", { name: "本机版本", exact: true })
  });
  const remoteVersion = conflict.locator("#conflictVersions > section").filter({
    has: page.getByRole("heading", { name: "云端版本", exact: true })
  });
  await expect(conflict).toContainText("2026年8月18日 09:20");
  await expect(conflict).toContainText("2026年8月18日 09:25");
  await expect(conflict).toContainText("2 小勺");
  await expect(conflict).toContainText("碎末/颗粒");
  await expect(conflict).toContainText("手抓吃");
  await expect(conflict).toContainText("很喜欢");
  await expect(conflict).toContainText("不太顺利");
  await expect(localVersion.getByText("新食材", { exact: true })).toBeVisible();
  await expect(localVersion.getByText("单独观察", { exact: true })).toBeVisible();
  await expect(remoteVersion.getByText("已有食材", { exact: true })).toBeVisible();
  await expect(remoteVersion.getByText("非单独观察", { exact: true })).toBeVisible();
  await expect(conflict).toContainText("喂奶 10:20 · 提供 120 ml · 摄入 90 ml");
  await expect(conflict.getByRole("button", { name: "保留本机版本" })).toBeVisible();
  await expect(conflict.getByRole("button", { name: "保留云端版本" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("sync-now")).toBeFocused();

  await page.evaluate(() => window.observationApp.renderConflictDialog({
    id: "food-conflict-browser",
    entityType: "food",
    local: { name: "南瓜", isNew: true, observeIndividually: true, needsObservation: true, isStable: false, updatedAt: "2026-08-18T09:20:00" },
    remote: { name: "南瓜", isNew: false, observeIndividually: false, needsObservation: false, isStable: true, updatedAt: "2026-08-18T09:25:00" }
  }, document.querySelector('[data-testid="sync-now"]')));
  await expect(conflict.getByRole("heading", { name: "选择要保留的食材状态" })).toBeVisible();
  await expect(conflict).toContainText("新食材 · 单独观察 · 需观察");
  await expect(conflict).toContainText("已稳定");
  await page.keyboard.press("Escape");
});
