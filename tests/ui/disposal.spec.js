const { test, expect } = require("@playwright/test");

// disposal.html: watch list with trigger prices, active disposals, record
// query (merged from the old punish page), stats on demand. API responses come from fixtures (the production API sends no CORS
// headers for localhost).
const WATCH = {
  twse: {
    date: "2026-12-07",
    market: "twse",
    items: [
      { id: "064127", name: "大立光永豐64購01", status: "連續二次" },
      {
        id: "1623",
        name: "大東電",
        status: "115年12月4日至115年12月7日連續二次",
        trigger: {
          close: 172.5, sum6: 32.52, sum5: 25.8, trigger_up: 183.5, trigger_up_pct: 6.38,
          trigger_down: null, limit_up: 189.75, limit_down: 155.25, note: "",
        },
      },
    ],
  },
  tpex: {
    date: "2026-12-07",
    market: "tpex",
    items: [
      {
        id: "6690",
        name: "安碁資訊",
        status: "連續二次",
        trigger: {
          close: 302.5, sum6: 47.45, sum5: 39.64, trigger_up: 268, trigger_up_pct: -11.4,
          trigger_down: null, limit_up: 332.75, limit_down: 272.25, note: "跌停也會觸發",
        },
      },
    ],
  },
};

const FAR = "2099-12-31";
const PUNISH = [
  { publish_date: "2026-12-03", measure: "第一次處置", id: "2313", name: "華通", accumulated: 1,
    condition: "連續三次", from: "2026-12-04", to: FAR },
  { publish_date: "2026-11-01", measure: "第一次處置", id: "9999", name: "已出關", accumulated: 1,
    condition: "連續三次", from: "2026-11-02", to: "2026-11-06" },
];

test.describe("disposal page", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
    await page.route("**/daily/disposal_watch", (route) => {
      const m = route.request().url().includes("/tpex/") ? "tpex" : "twse";
      route.fulfill({ json: WATCH[m] });
    });
    await page.route("**/daily/punishment**", (route) =>
      route.fulfill({ json: route.request().url().includes("/twse/") ? PUNISH : [] }),
    );
  });

  test("lists common stocks with trigger prices, hides warrants", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/disposal.html", { waitUntil: "networkidle" });
    const rows = page.locator("#watch-list tr");
    await expect(rows).toHaveCount(2);
    // sorted by required move: 安碁 (-11.4%) first
    await expect(rows.nth(0)).toContainText("安碁資訊");
    await expect(rows.nth(0)).toContainText("跌停也會觸發");
    await expect(rows.nth(1)).toContainText("≥ 183.5");
    await expect(page.locator("#watch-date")).toContainText("1 檔權證");
    expect(errors).toEqual([]);
  });

  test("shows only disposals that have not ended", async ({ page }) => {
    await page.goto("/disposal.html", { waitUntil: "networkidle" });
    const rows = page.locator("#active-list tr");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("華通");
    await expect(rows.first()).toContainText("處置中");
  });

  test("past day loads the R2 snapshot and marks later disposals", async ({ page }) => {
    await page.route("**/data/*/punish_history.json", (route) =>
      route.fulfill({
        json: route.request().url().includes("/twse/")
          ? [{ publish_date: "2026-12-02", measure: "第一次處置", id: "1623", name: "大東電",
               accumulated: 1, condition: "連續三次", from: "2026-12-09", to: "2026-12-15" }]
          : [],
      }),
    );
    let liveCalls = 0;
    await page.route("**/daily/disposal_watch", (route) => {
      liveCalls++;
      route.fulfill({ json: WATCH.twse });
    });
    await page.goto("/disposal.html", { waitUntil: "networkidle" });
    const before = liveCalls;
    await expect(page.locator("#watch-day option[value='2026-12-01']")).toHaveCount(1);
    await page.selectOption("#watch-day", "2026-12-01");
    const rows = page.locator("#watch-list tr");
    await expect(rows).toHaveCount(2);
    await expect(page.locator("#watch-list tr", { hasText: "大東電" })).toContainText("12-02 公告處置");
    await expect(page.locator("#watch-list tr", { hasText: "嘉晶" })).toContainText("未處置");
    expect(liveCalls).toBe(before);
  });

  const day = (n) => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const row = (o) => ({ measure: "第一次處置", accumulated: 1, condition: "連續三次", from: day(1), to: FAR, ...o });

  test("record query: defaults to 7 days, reuses loaded rows, sorts and re-queries", async ({ page }) => {
    const calls = [];
    await page.route("**/daily/punishment**", (route) => {
      const u = new URL(route.request().url());
      calls.push(u.pathname + u.search);
      if (u.searchParams.get("start_date") < "2010") return route.fulfill({ json: [] });
      route.fulfill({ json: u.pathname.includes("/twse/")
        ? [
            row({ id: "2313", name: "華通", publish_date: day(2), accumulated: 2 }),
            row({ id: "1101", name: "<b>台泥</b>", publish_date: day(16), from: day(15), to: day(10) }),
            row({ id: "3016", name: "嘉晶", publish_date: day(9), from: day(8), to: day(5), accumulated: 10, condition: "連續三次(./attention.html)" }),
          ]
        : [row({ id: "6690", name: "安碁資訊", publish_date: day(1) })] });
    });
    await page.goto("/disposal.html", { waitUntil: "networkidle" });
    const rows = page.locator("#query-list tr");
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText("安碁資訊");
    await expect(page.locator("#query-count")).toHaveText("共 3 筆");
    await expect(page.locator("#query-list")).not.toContainText("attention");
    expect(calls).toHaveLength(2); // shared with 處置中

    // 次數 sorts as a number
    await page.click('#query-head th[data-key="accumulated"] button');
    await expect(rows.first()).toContainText("嘉晶"); // published earlier, period overlaps
    await expect(page.locator('#query-head th[data-key="accumulated"]')).toHaveAttribute("aria-sort", "descending");

    // a wider range inside 21 days needs no new request; markup in names stays text
    await page.selectOption("#query-market", "twse");
    await page.fill("#query-start", day(20));
    await page.click("#query-btn");
    await expect(rows).toHaveCount(3);
    await expect(page.locator("#query-list")).toContainText("<b>台泥</b>");
    expect(calls).toHaveLength(2);

    await page.fill("#query-start", "2000-01-01");
    await page.fill("#query-end", "2000-01-02");
    await page.click("#query-btn");
    await expect(page.locator("#query-state .empty-state")).toBeVisible();
    await expect(rows).toHaveCount(0);
    expect(calls).toHaveLength(3);

    await page.fill("#query-start", "2000-01-03");
    await page.click("#query-btn");
    await expect(page.locator("#query-state")).toContainText("日期範圍不正確");
    expect(calls).toHaveLength(3);
  });

  test("record query failure shows retry and recovers", async ({ page }) => {
    await page.route("**/daily/punishment**", (route) => route.abort());
    await page.goto("/disposal.html", { waitUntil: "networkidle" });
    await expect(page.locator("#query-state .banner-error")).toContainText("資料載入失敗");
    await page.route("**/daily/punishment**", (route) =>
      route.fulfill({ json: [row({ id: "2313", name: "華通", publish_date: day(0) })] }));
    await page.click("#query-state [data-action=retry]");
    await expect(page.locator("#query-list tr")).toHaveCount(2);
    await expect(page.locator("#query-state .banner-error")).toHaveCount(0);
  });

  test("old punish address redirects here", async ({ page }) => {
    await page.goto("/punish.html");
    await expect(page).toHaveURL(/\/disposal(\.html)?#records$/);
    await expect(page.locator("#records")).toBeVisible();
  });

  test("watch API failure shows retry", async ({ page }) => {
    await page.route("**/daily/disposal_watch", (route) => route.fulfill({ status: 502, body: "x" }));
    await page.goto("/disposal.html", { waitUntil: "networkidle" });
    await expect(page.locator("#watch-state [data-action=retry]")).toBeVisible();
  });
});
