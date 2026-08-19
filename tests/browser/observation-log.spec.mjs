import { expect, test } from "@playwright/test";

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

  for (const name of ["今天", "历史", "食材库", "设置"]) {
    await expect(page.getByTestId(`desktop-nav-${name === "今天" ? "today" : name === "历史" ? "history" : name === "食材库" ? "foods" : "settings"}`)).toHaveAccessibleName(name);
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
