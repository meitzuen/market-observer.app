const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("@playwright/test");

// 個股頁「歷史股價走勢」上方的當日資訊列。Prices come from the 2330 fixture.
const history = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures/data/twse/stock_history/2330.json"), "utf8"),
);
const fmt = (n) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ma = (rows, i, n) =>
  i + 1 < n ? "-" : fmt(rows.slice(i - n + 1, i + 1).reduce((sum, d) => sum + d.close, 0) / n);
const open = (page) => page.goto("/stock.html?id=2330", { waitUntil: "networkidle" });
const useHistory = (page, rows) => page.route("**/stock_history/2330.json", (r) => r.fulfill({ json: rows }));
const expectDay = async (page, rows, i) => {
  const bar = page.locator("#day-bar");
  await expect(bar.locator(".db-date")).toContainText(rows[i].date);
  await expect(bar.locator(".db-ma")).toHaveText([5, 20, 60].map((n) => `MA${n}${ma(rows, i, n)}`));
  await expect(bar).toContainText(`收${fmt(rows[i].close)}`);
};

test("shows the latest day, with MA60 in white", async ({ page }) => {
  await open(page);
  await expectDay(page, history, history.length - 1);
  await expect(page.locator("#day-bar .db-ma").nth(2)).toHaveCSS("color", "rgb(255, 255, 255)");
});

test("follows the crosshair and returns to the latest day", async ({ page }) => {
  await open(page);
  await expect(page.locator("#priceChart canvas").first()).toBeVisible();
  await expect(page.locator("#ma60-legend")).toHaveCSS("color", "rgb(255, 255, 255)");
  const chart = page.locator("#priceChart");
  await chart.scrollIntoViewIfNeeded();
  const box = await chart.boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
  const date = page.locator("#day-bar .db-date");
  await expect(date).not.toContainText(history.at(-1).date);
  const shown = (await date.textContent()).replace("日期", "");
  await expectDay(page, history, history.findIndex((d) => d.date === shown));
  await page.mouse.move(box.x + box.width * 0.5, box.y - 150);
  await expectDay(page, history, history.length - 1);
});

test("shows - for averages a new listing has no data for", async ({ page }) => {
  const rows = history.slice(0, 30);
  await useHistory(page, rows);
  await open(page);
  await expectDay(page, rows, rows.length - 1);
  await expect(page.locator("#day-bar .db-ma").nth(2)).toHaveText("MA60-");
});

test("five-digit prices and large volumes fit without overlapping", async ({ page }) => {
  await useHistory(
    page,
    history.map((d) => ({
      ...d, open: d.open * 9, high: d.high * 9, low: d.low * 9, close: d.close * 9, volume: 137786000,
    })),
  );
  if (page.viewportSize().width < 600) await page.setViewportSize({ width: 360, height: 800 });
  await open(page);
  await expect(page.locator("#day-bar .db-date")).toBeVisible();
  const clipped = await page.locator("#day-bar > div:not(.db-sep)").evaluateAll((els) =>
    els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent),
  );
  expect(clipped).toEqual([]);
});

test("still shows the day when the chart library fails to load", async ({ page }) => {
  await page.route("**/lightweight-charts.standalone.production.js", (r) => r.abort());
  await open(page);
  await expectDay(page, history, history.length - 1);
});
