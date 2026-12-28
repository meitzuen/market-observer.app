const { test, expect } = require("@playwright/test");
const { CORS, signIn } = require("./session");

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

// ---- 登入後存到帳號 ----
const MEMBER = { id: "m1", email: "member@example.com", admin: false, paid: false };
const NONE = { capital: null, discount: 10, minFee: 20 };

// 假的帳號後端，規則和 webservice.market 的 /portfolio 一樣
async function account(page, doc = { holdings: [], trades: [], settings: NONE, rev: 0 }) {
  const api = { doc, fail: 0, puts: 0 };
  await signIn(page, MEMBER);
  await page.route(/\/api\/mktobs\/portfolio$/, (r) => {
    const req = r.request();
    if (req.method() === "OPTIONS") return r.fulfill({ status: 200, headers: CORS });
    if (api.fail) return r.fulfill({ status: api.fail, headers: CORS, json: { error: "x" } });
    if (req.method() === "PUT") {
      const b = req.postDataJSON();
      api.puts++;
      if (req.headers()["x-requested-with"] !== "mktobs") return r.fulfill({ status: 400, headers: CORS, json: {} });
      if (b.rev !== api.doc.rev) return r.fulfill({ status: 409, headers: CORS, json: { error: "portfolio_conflict" } });
      api.doc = { ...b, rev: b.rev + 1 };
    }
    return r.fulfill({ headers: CORS, json: api.doc });
  });
  return api;
}

test("a member moves this browser's records into the account", async ({ page }) => {
  const api = await account(page);
  await page.goto("/portfolio.html");
  const bar = page.locator("#account-status");
  await expect(bar).toContainText("還有 1 筆持股、0 筆交易紀錄");
  await expect(page.locator("#holdings-tbody tr")).toHaveCount(0);
  api.fail = 503;
  await bar.getByRole("button", { name: "移到帳號" }).click();
  await expect(bar).toContainText("沒有保存");
  expect(await page.evaluate(() => !!localStorage.portfolio_holdings)).toBe(true);
  api.fail = 0;
  await bar.getByRole("button", { name: "重試" }).click();
  await expect(page.locator("#holdings-tbody tr")).toHaveCount(1);
  await expect(bar).toBeEmpty();
  expect(api.doc.holdings[0].id).toBe("h1");
  expect(await page.evaluate(() => localStorage.portfolio_holdings)).toBeUndefined();
  expect(await page.evaluate(() => JSON.parse(localStorage.portfolio_account))).toEqual({ email: MEMBER.email, ids: ["2330"] });
  await expect(page.locator("#where-note")).toContainText("存在你的帳號");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("a change from another device is loaded instead of overwritten", async ({ page }) => {
  await page.evaluate(() => localStorage.clear());
  const api = await account(page, { holdings: HOLD, trades: [], settings: NONE, rev: 3 });
  page.on("dialog", (d) => d.accept());
  await page.goto("/portfolio.html");
  await expect(page.locator("#holdings-tbody tr")).toHaveCount(1);
  api.doc = { ...api.doc, holdings: [...HOLD, { ...HOLD[0], id: "h2" }], rev: 4 };
  await page.click("[data-del]");
  await expect(page.locator("#account-status")).toContainText("另一台裝置剛改過");
  await expect(page.locator("#holdings-tbody tr")).toHaveCount(2);
  expect(api.doc.rev).toBe(4);
  await page.locator("[data-del]").first().click();
  await expect(page.locator("#holdings-tbody tr")).toHaveCount(1);
  expect(api.doc.rev).toBe(5);
});

test("when the account cannot be read, nothing can be saved over it", async ({ page }) => {
  const api = await account(page, { holdings: HOLD, trades: [], settings: NONE, rev: 1 });
  api.fail = 500;
  await page.goto("/portfolio.html");
  await expect(page.locator("#account-status")).toContainText("暫時讀不到");
  await page.click("#settings-btn");
  await page.fill("#s-capital", "5");
  await page.click('#settings-panel [type="submit"]');
  await expect(page.locator("#settings-error")).toContainText("還沒讀到");
  expect(api.puts).toBe(0);
  api.fail = 0;
  await page.locator("#account-status button").click();
  await expect(page.locator("#holdings-tbody tr")).toHaveCount(1);
});
