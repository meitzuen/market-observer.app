const { test, expect } = require("@playwright/test");

// 持股試算：停損風險、賣出、已實現損益與還原。
const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
const HOLD = [{ id: "h1", stockId: "2330", buyDate: "2024-01-02", unit: "lot", shares: 2000, costPrice: 500 }];

test.beforeEach(async ({ page }) => {
  await page.route("**/data/stock_info.json", (r) => r.fulfill(json({ 2330: { name: "測試股", type: "twse", industry: "半導體業" } })));
  await page.route("**/data/twse/stock_history/2330.json", (r) => r.fulfill(json([{ date: "2024-01-02", close: 500 }, { date: "2024-01-03", close: 600 }])));
  await page.goto("/404.html").catch(() => {});
  await page.evaluate((h) => localStorage.setItem("portfolio_holdings", JSON.stringify(h)), HOLD);
});

test("set a stop and capital, sell half, then undo", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await page.goto("/portfolio.html");
  await expect(page.locator("#risk-body")).toContainText("填上停損價");

  await page.click("[data-edit]");
  await page.fill("#h-stop", "540");
  await page.fill("#h-init", "450");
  await page.fill("#h-tag", "VCP");
  await page.click("#form-submit-btn");
  await expect(page.locator("#risk-body .pf-big")).toHaveText("−120,000"); // (600−540)×2000

  await page.click("#settings-btn");
  await page.fill("#s-capital", "2400000");
  await page.click('#settings-panel [type="submit"]');
  await expect(page.locator("#risk-body")).toContainText("5.0%");
  await expect(page.locator("#mix-body")).toContainText("半導體業");
  await expect(page.locator("#mix-body")).toContainText("50.0%");

  await page.click("[data-sell]");
  await expect(page.locator("#x-price")).toHaveValue("600");
  await page.fill("#x-shares", "3000");
  await page.click('#sell-panel [type="submit"]');
  await expect(page.locator("#sell-error")).toContainText("賣出股數");
  await page.fill("#x-shares", "1000");
  await expect(page.locator("#x-cost")).toHaveValue("3367"); // 712＋855＋1800
  await page.click('#sell-panel [type="submit"]');
  await expect(page.locator("#done-body .pf-big")).toHaveText("+96,633");
  await expect(page.locator("#done-body")).toContainText("+1.9R"); // 96,633 ÷ 50,000
  await expect(page.locator("#strat-body")).toContainText("VCP");
  await expect(page.locator("#holdings-tbody")).toContainText("1 張");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

  await page.reload();
  await expect(page.locator("#done-body .pf-big")).toHaveText("+96,633");
  await page.click("[data-undo]");
  await expect(page.locator("#done-area")).toBeHidden();
  await expect(page.locator("#holdings-tbody")).toContainText("2 張");
  expect(errors).toEqual([]);
});

test("a failed save keeps the old data and says so", async ({ page }) => {
  await page.goto("/portfolio.html");
  await page.click("[data-sell]");
  await expect(page.locator("#x-price")).toHaveValue("600");
  await page.evaluate(() => {
    const real = Storage.prototype.setItem;
    let n = 0;
    Storage.prototype.setItem = function (k, v) {
      if (n++ === 1) throw new Error("full");
      return real.call(this, k, v);
    };
  });
  await page.click('#sell-panel [type="submit"]');
  await expect(page.locator("#sell-error")).toContainText("沒有保存");
  expect(await page.evaluate(() => [JSON.parse(localStorage.portfolio_trades).length, JSON.parse(localStorage.portfolio_holdings)[0].shares])).toEqual([0, 2000]);
});
