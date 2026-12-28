const { test, expect } = require("@playwright/test");

// 個股頁「個股事件」卡片與經濟行事曆的「持股事件」。資料讀 data/events 的 fixture。
test("stock page lists upcoming events, revenue and announcements", async ({ page }) => {
  await page.route(/market\.smallplum\.xyz/, (r) => r.abort());
  await page.goto("/stock.html?id=2330");
  const card = page.locator("#stock-events");
  await expect(card).toContainText("除息：現金 6 元");
  await expect(card).toContainText("停止融券賣出到 12/31");
  await expect(card).toContainText("5,619.1");
  await expect(card.locator(".ev-wide li")).toHaveCount(5);
  await card.locator("[data-more]").click();
  await expect(card.locator(".ev-wide li")).toHaveCount(7);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("stock page still shows events when the shard is missing, and can retry a failure", async ({ page }) => {
  await page.route(/market\.smallplum\.xyz/, (r) => r.abort());
  await page.route("**/data/events/23.json", (r) => r.fulfill({ status: 404 }));
  let down = true;
  await page.route("**/data/events/upcoming.json", (r) => (down ? r.fulfill({ status: 500 }) : r.continue()));
  await page.goto("/stock.html?id=2330");
  const card = page.locator("#stock-events");
  await expect(card).toContainText("個股事件暫時載入不到");
  down = false;
  await card.locator('[data-action="retry"]').click();
  await expect(card).toContainText("除息：現金 6 元");
  await expect(card).toContainText("查無月營收");
});

test("calendar shows events only for held stocks, also with an old saved filter", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2098-12-20T04:00:00Z"));
  await page.route("**/api/mktobs/econ_calendar", (r) => r.fulfill({ json: [{ uid: "a", date: "2098-12-21", time: null, category: "us", importance: 2, title: "CPI", note: "", estimated: false, source: "" }] }));
  await page.route("**/assets/us-bills.json", (r) => r.fulfill({ json: { events: [] } }));
  await page.addInitScript(() => {
    localStorage.setItem("portfolio_holdings", JSON.stringify([{ id: "h", stockId: "2330" }]));
    localStorage.setItem("econcal", JSON.stringify({ v: 2, view: "list", cats: ["us"], hi: false }));
  });
  await page.goto("/econ-calendar.html");
  const day = page.locator('.ec-day[data-day="2099-01-02"]');
  await expect(day).toContainText("2330 台積電 除息");
  await expect(day.locator("a")).toHaveAttribute("href", "stock?id=2330");
  await expect(page.locator("#list-view")).not.toContainText("5536");
});
