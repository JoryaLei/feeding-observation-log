import { expect, test } from "@playwright/test";

test("runtime sync configuration loads before the application shell", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof window.FEEDING_RUNTIME_CONFIG)).toBe("object");
  await expect(page.locator("#main")).toBeVisible();
});
