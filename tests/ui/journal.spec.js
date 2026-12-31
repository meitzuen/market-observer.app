const { test, expect } = require("@playwright/test");
const { CORS, signIn } = require("./session");

// 選股日誌：記一檔、開盤後鎖定、追記、回顧，以及列表裡的「＋」。
const MEMBER = { email: "member@example.com", admin: false };
const DATES = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10));
const bars = (step) => DATES.map((date, i) => ({ date, open: 100 + i * step, high: 101 + i * step, low: 99 + i * step, close: 100 + i * step, volume: 1000 }));
const FAR = "2099-01-01T01:00:00+00:00";

function entry(x = {}) {
  return {
    id: "a1", stock_id: "2330", stock_name: "測試一", reason: "<b>守住</b>月線", tags: ["回測月線"], archived: false, notes: [],
    snapshot: { date: DATES[0], close: 100, change_pct: 1.5, signals: ["vcp"], index: 23000, index_vs_ma20: 1.2, index_vs_ma60: -3 },
    created_at: DATES[0] + "T12:00:00+00:00", entry_from: DATES[1], locks_at: DATES[1] + "T01:00:00+00:00", ...x,
  };
}

// 假的後端，規則和 market-observer.api 的 /journal 一樣
async function setup(page, items = [], member = MEMBER) {
  const api = { items, calls: [], fail: null };
  const json = (body) => ({ contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/data/stock_info.json", (r) => r.fulfill(json({ 2330: { name: "測試一", type: "twse" }, 2454: { name: "測試二", type: "emerging" } })));
  await page.route("**/data/twse/stock_history/2330.json", (r) => r.fulfill(json(bars(1))));
  await page.route("**/data/twse/stock_history/2454.json", (r) => r.fulfill(json(bars(-1))));
  await page.route("**/data/twse/stock_signals.json", (r) => r.fulfill(json({ dates: DATES, stocks: { 2454: { vcp: { t: [29], on: 1 } } } })));
  await page.route("**/data/twse/adj_factor.json", (r) => r.fulfill(json({ events: {} })));
  await page.route("**/data/journal/calendar.json", (r) => r.fulfill(json({ dates: DATES })));
  await page.route("**/data/journal/market/2026-10.json", (r) => r.fulfill(json({ paths: { [DATES[1]]: DATES.slice(1).map((_, i) => i * 0.5) } })));
  if (!member) return api;
  await signIn(page, member);
  await page.route(/\/api\/mktobs\/journal/, (r) => {
    const req = r.request();
    const method = req.method();
    if (method === "OPTIONS") return r.fulfill({ status: 200, headers: CORS });
    const send = (status, body) => r.fulfill({ status, headers: CORS, json: body });
    if (api.fail) return send(...api.fail);
    if (method === "GET") return send(200, { items: api.items });
    expect(req.headers()["x-requested-with"]).toBe("mktobs");
    const [, id, part] = new URL(req.url()).pathname.match(/\/journal(?:\/([^/]+))?(?:\/([^/]+))?$/);
    const body = method === "DELETE" ? null : req.postDataJSON();
    api.calls.push([method, part || "", body]);
    if (!id) {
      const e = { ...entry(), ...body, id: "new", created_at: new Date().toISOString(), entry_from: "2099-01-01", locks_at: FAR };
      api.items = [e, ...api.items];
      return send(201, e);
    }
    const e = api.items.find((x) => x.id === id);
    if (method === "DELETE") {
      api.items = api.items.filter((x) => x !== e);
      return r.fulfill({ status: 204, headers: CORS });
    }
    if (part === "notes") e.notes = [...e.notes, { ...body, at: "2026-10-30T12:00:00+00:00" }];
    else Object.assign(e, body);
    return send(part === "notes" ? 201 : 200, e);
  });
  return api;
}

const noOverflow = async (page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

test("visitors get the sign-in prompt and no API call", async ({ page }) => {
  let asked = 0;
  await page.route(/\/api\/mktobs\/journal/, (r) => { asked++; return r.abort(); });
  await setup(page, [], null);
  await page.goto("/journal.html");
  await expect(page.locator("#journal-state .gate")).toContainText("選股日誌");
  expect(asked).toBe(0);
});

test("add from the page, then edit and delete before the open", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  const api = await setup(page);
  await page.goto("/journal.html");
  await expect(page.locator("#journal-state")).toContainText("還沒有紀錄");
  await page.getByRole("button", { name: "＋ 記一檔" }).click();
  const dlg = page.locator(".jr-dlg");
  await dlg.locator('[type="submit"]').click();
  await expect(dlg.locator(".jr-err")).toContainText("先選一檔");
  await dlg.locator("#jr-stock").fill("測試二");
  await dlg.locator("[data-pick]").click();
  await expect(dlg.locator(".jr-snap")).toContainText("VCP 型態");
  await dlg.locator('[type="submit"]').click();
  await expect(dlg.locator(".jr-err")).toContainText("寫下理由");
  await dlg.locator("#jr-reason").fill("外資連買");
  await dlg.locator('[data-tag="籌碼"]').click();
  await dlg.locator("#jr-tag").fill("法說會");
  await noOverflow(page);
  await dlg.locator('[type="submit"]').click();
  await expect(dlg).toHaveCount(0);
  expect(api.calls[0]).toEqual(["POST", "", {
    stock_id: "2454", stock_name: "測試二", reason: "外資連買", tags: ["籌碼", "法說會"],
    snapshot: { date: DATES[29], close: 71, change_pct: -1.39, signals: ["vcp"], index: null, index_vs_ma20: null, index_vs_ma60: null },
  }]);
  const card = page.locator(".jl-card");
  await expect(card).toContainText("等下一個開盤");

  await card.locator('[data-act="edit"]').click();
  await dlg.locator("#jr-reason").fill("外資連買五天");
  await dlg.locator('[type="submit"]').click();
  await expect(card.locator(".jl-why")).toHaveText("外資連買五天");
  await card.locator('[data-act="remove"]').click();
  await expect(page.locator("#journal-state")).toContainText("還沒有紀錄");
  expect(errors).toEqual([]);
});

test("after the open: returns, review and archive, but no edit", async ({ page }) => {
  const api = await setup(page, [entry(), entry({ id: "a2", stock_id: "2454", stock_name: "測試二", tags: ["突破"] })]);
  await page.goto("/journal.html");
  const card = page.locator('.jl-card[data-entry="a1"]');
  // 隔天開盤 101 買進，最後收盤 129：+27.7%，扣成本 0.585%
  await expect(card.locator(".jl-top b")).toHaveText("+27.1%");
  await expect(card).toContainText("+13.7%"); // 全市場 +14%
  await expect(card.locator(".jl-why")).toHaveText("<b>守住</b>月線");
  await expect(card.locator('[data-act="edit"]')).toHaveCount(0);
  await expect(card.locator('[data-act="remove"]')).toHaveCount(0);
  await noOverflow(page);

  await page.getByRole("tab", { name: "回顧" }).click();
  await expect(page).toHaveURL(/#review$/);
  const review = page.locator("#journal-review");
  // 第 20 日收盤 120/101＝+18.8%、80/99＝−19.2%，平均再扣成本 0.585%
  await expect(review.locator(".jl-say")).toHaveText("記下的股票 20 日後平均 −0.8%，中位數 −0.8%");
  await expect(review).toContainText("樣本 2 筆，不足 30");
  await expect(review.locator(".jl-bar")).toHaveCount(2);
  await expect(review.locator("h2").last()).toHaveText("該回顧的 2 檔");
  await noOverflow(page);
  await review.locator('[data-entry="a1"] [data-verdict="holds"]').click();
  await page.locator("#jr-note").fill("量縮");
  await page.locator('.jr-dlg [type="submit"]').click();
  await expect(review.locator("h2").last()).toHaveText("該回顧的 1 檔");
  expect(api.calls.pop()).toEqual(["POST", "notes", { text: "量縮", day: 20, verdict: "holds" }]);
  await review.locator('[data-h="60"]').click();
  await expect(review).toContainText("還沒有紀錄滿 60 個交易日");

  await page.getByRole("tab", { name: "日誌" }).click();
  await expect(card.locator(".jl-note")).toContainText("滿 20 日回顧　理由成立　量縮");
  await card.locator('[data-act="archive"]').click();
  await expect(card).toHaveCount(0);
  await expect(page.locator(".jl-side")).toContainText("樣本 2 筆"); // 收起仍計入
  await page.locator("[data-archived]").click();
  await expect(card).toHaveCount(1);
});

test("a refused save keeps what was typed; a failed load can be retried", async ({ page }) => {
  const api = await setup(page, [entry()]);
  api.fail = [500, {}];
  await page.goto("/journal.html");
  await expect(page.locator("#journal-state")).toContainText("紀錄讀取失敗");
  api.fail = null;
  await page.locator('[data-action="retry"]').click();
  await expect(page.locator(".jl-card")).toHaveCount(1);
  api.fail = [409, { error: "journal_duplicate" }];
  await page.goto("/stock.html?id=2330");
  await page.getByRole("button", { name: "＋ 記到選股日誌" }).click();
  await page.locator("#jr-reason").fill("再記一次");
  await page.locator('.jr-dlg [type="submit"]').click();
  await expect(page.locator(".jr-err")).toContainText("今天已經記過了");
  await expect(page.locator("#jr-reason")).toHaveValue("再記一次");
});

test("lists get one ＋ per stock for members only", async ({ page }) => {
  await page.goto("/gap.html");
  await expect(page.locator("td a.stock-link").first()).toBeAttached();
  await expect(page.locator(".jr-add")).toHaveCount(0);
  await setup(page);
  await page.goto("/gap.html");
  const row = page.locator("tr", { has: page.locator("td a.stock-link") }).first();
  await expect(row.locator(".jr-add")).toHaveCount(1);
  await row.locator(".jr-add").click();
  await expect(page.locator("#jr-title")).toContainText("記一檔");
  await expect(page).toHaveURL(/gap\.html$/);
});
