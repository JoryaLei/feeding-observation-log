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

test("runtime sync configuration loads before the application shell", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.FEEDING_RUNTIME_CONFIG)).toBe("object");
  await expect(page.locator("#main")).toBeVisible();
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
  await drawer.getByLabel("喂奶时间").fill("");
  await drawer.getByTestId("save-meal").click();
  await expect(drawer.getByText("请填写喂奶时间", { exact: true })).toBeVisible();
  await expect(drawer.getByText("请填写提供量", { exact: true })).toBeVisible();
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
  await page.reload();
  await expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");

  const after = await readStoredMeal(page);
  expect(after.meals).toHaveLength(1);
  expect(after.entries).toHaveLength(1);
  expect(after.meals[0].id).toBe(before.meals[0].id);
  expect(after.entries[0].id).toBe(before.entries[0].id);
  expect(after.entries[0]).toMatchObject({ amount: "3 小勺", preference: "很喜欢" });
});
