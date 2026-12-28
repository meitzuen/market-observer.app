const { test, expect } = require("@playwright/test");

// 首頁「開盤前看／收盤後看」。fixture 最後一天是只有夜盤的 10/23，行情最後一天是 10/22。
const card = (page) => page.locator("#market-chips");

test("home shows pre-open and after-close panels and follows the date picker", async ({ page }) => {
  await page.goto("/index.html");
  await expect(card(page)).toContainText("38,100");
  await expect(card(page)).toContainText("夜盤：10/23 開盤前結束的一段");
  await expect(card(page)).toContainText("資料日期 2026-10-22");
  await expect(card(page).locator("tbody tr")).toHaveCount(6);
  await expect(card(page).locator(".mc-pos")).toHaveCount(6);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  expect(await card(page).evaluate((el) => [...el.querySelectorAll("section")].every((s) => s.scrollWidth <= s.clientWidth))).toBe(true);
  await page.selectOption("#date-picker", "2026-10-21");
  await expect(card(page)).toContainText("夜盤：10/21 開盤前結束的一段");
  await expect(card(page)).toContainText("美股：10/20 收盤");
  await expect(card(page)).toContainText("資料日期 2026-10-21");
});

test("home hides the panels before the first fetch, and can retry a failure", async ({ page }) => {
  let status = 404;
  await page.route("**/data/market_chips.json", (r) => (status ? r.fulfill({ status }) : r.continue()));
  await page.goto("/index.html");
  await expect(card(page)).toBeHidden();
  status = 500;
  await page.reload();
  await expect(card(page)).toContainText("大盤籌碼暫時載入不到");
  status = 0;
  await card(page).locator('[data-action="retry"]').click();
  await expect(card(page)).toContainText("38,100");
});
