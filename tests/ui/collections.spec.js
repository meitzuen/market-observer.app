const { test, expect } = require("@playwright/test");
const { ADMIN, CORS, signIn } = require("./session");

// Behaviour spec for the collection pages: bookmark and watchlist. Desktop
// only. Both pages talk to a cross-origin API that is blocked locally, so the
// API and the price files are served from route fixtures; expected values are
// computed in the test from those fixtures.

const API = "https://market.smallplum.xyz";
const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  headers: CORS,
  body: JSON.stringify(body),
});

async function mockAuth(page, admin) {
  if (admin) return signIn(page, ADMIN);
  await page.route(/\/api\/mktobs\/auth\/me/, (route) => route.fulfill(json({ detail: "not_authenticated" }, 401)));
}

function collectErrors(page) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

test.describe("collection pages behaviour", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
    await mockAuth(page, false); // logged out unless a test overrides it
  });

  // ---- bookmark ----------------------------------------------------------
  const BOOKMARKS = () => [
    { _id: { $oid: "a1" }, name: "Alpha Site", url: "https://alpha.example.com/x", note: "first note" },
    { _id: { $oid: "b2" }, name: "Beta Site", url: "https://beta.example.org/y", note: "" },
  ];

  const MEMBER = { email: "member@example.com", admin: false };

  async function mockBookmarks(page, opts = {}) {
    const state = { items: opts.items || BOOKMARKS(), fail: !!opts.fail, calls: [] };
    await page.route(/\/api\/mktobs\/bookmark/, async (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
      const body = req.postData() ? JSON.parse(req.postData()) : null;
      state.calls.push({ method: req.method(), url: req.url(), body });
      if (req.method() === "GET") {
        if (state.fail) return route.abort();
        return route.fulfill(json(state.items));
      }
      if (state.refuse) return route.fulfill(json({ detail: state.refuse.detail }, state.refuse.status));
      if (req.method() === "POST") return route.fulfill(json({ inserted_id: "c3" }, 201));
      if (req.method() === "PUT") return route.fulfill(json({ ok: true }));
      return route.fulfill(json({ ok: true }));
    });
    return state;
  }

  test("bookmark: fixture items render as tiles linking out", async ({ page }) => {
    const errors = collectErrors(page);
    const api = await mockBookmarks(page);
    await signIn(page, MEMBER);
    await page.goto("/bookmark.html");
    const cards = page.locator("#bookmark-grid .bookmark-tile");
    await expect(cards).toHaveCount(api.items.length);
    const links = page.locator("#bookmark-grid a.bookmark-name");
    for (let i = 0; i < api.items.length; i++) {
      await expect(links.nth(i)).toHaveAttribute("href", api.items[i].url);
      await expect(links.nth(i)).toHaveText(api.items[i].name);
      await expect(links.nth(i)).toHaveAttribute("target", "_blank");
    }
    await expect(cards.nth(0).locator(".bookmark-note")).toHaveText(api.items[0].note);
    await expect(cards.nth(1).locator(".bookmark-note")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("bookmark: signed out asks to sign in and requests nothing", async ({ page }) => {
    const api = await mockBookmarks(page);
    await page.goto("/bookmark.html");
    await expect(page.locator("#bookmark-state .gate")).toContainText("網頁書籤");
    await expect(page.locator("#toggle-form-btn")).toBeHidden();
    await expect(page.locator("#loading-msg")).toBeHidden();
    expect(api.calls).toEqual([]);
  });

  test("bookmark: addresses get https:// and bad ones or refusals are explained", async ({ page }) => {
    const api = await mockBookmarks(page);
    await signIn(page, MEMBER);
    await page.goto("/bookmark.html");
    await page.locator("#toggle-form-btn").click();
    await page.locator("#bm-name").fill("X");
    for (const bad of ["", "javascript:alert(1)", "a b"]) {
      await page.locator("#bm-url").fill(bad);
      await page.locator("#form-submit-btn").click();
      await expect(page.locator("#form-error")).toContainText("請輸入正確的網址");
    }
    expect(api.calls.filter((c) => c.method === "POST")).toEqual([]);

    await page.locator("#bm-url").fill("www.twse.com.tw");
    api.refuse = { status: 409, detail: "書籤數量已達上限" };
    await page.locator("#form-submit-btn").click();
    await expect(page.locator("#form-error")).toContainText("書籤數量已達上限");
    api.refuse = null;
    await page.locator("#form-submit-btn").click();
    await expect(page.locator("#bookmark-grid .bookmark-tile")).toHaveCount(3);
    expect(api.calls.at(-1).body.url).toBe("https://www.twse.com.tw");
  });

  test("bookmark: an ordinary member adds, edits and deletes their own", async ({ page }) => {
    const errors = collectErrors(page);
    const api = await mockBookmarks(page);
    await signIn(page, MEMBER);
    await page.goto("/bookmark.html");
    const cards = page.locator("#bookmark-grid .bookmark-tile");
    await expect(cards).toHaveCount(2);

    // add
    await page.locator("#toggle-form-btn").click();
    await page.locator("#bm-name").fill("Gamma");
    await page.locator("#bm-url").fill("https://gamma.example.net/z");
    await page.locator("#bm-note").fill("g note");
    await page.locator("#bm-group").fill("新聞");
    await page.locator("#form-submit-btn").click();
    await expect(cards).toHaveCount(3);
    const post = api.calls.find((c) => c.method === "POST");
    expect(post.body).toEqual({ name: "Gamma", url: "https://gamma.example.net/z", note: "g note", group: "新聞" });
    // groups come before ungrouped bookmarks
    await expect(page.locator(".group-title")).toHaveText(["新聞1", "未分組2"]);
    await expect(cards.nth(0).locator("a.bookmark-name")).toHaveText("Gamma");

    // edit and delete are out of the way until asked for
    await expect(page.locator("#bookmark-grid .btn-icon")).toHaveCount(0);
    await page.locator("#arrange-btn").click();

    // the new one can be edited right away
    await cards.nth(0).locator('.btn-icon[title="編輯"]').click();
    await page.locator("#bm-note").fill("g2");
    await page.locator("#form-submit-btn").click();
    await expect(cards.nth(0).locator(".bookmark-note")).toHaveText("g2");
    expect(api.calls.at(-1).url).toContain("/bookmark/c3");

    // edit another
    await cards.nth(1).locator('.btn-icon[title="編輯"]').click();
    await expect(page.locator("#bm-name")).toHaveValue("Alpha Site");
    await page.locator("#bm-name").fill("Alpha Renamed");
    await page.locator("#form-submit-btn").click();
    await expect(cards.nth(1).locator("a.bookmark-name")).toHaveText("Alpha Renamed");
    const put = api.calls.findLast((c) => c.method === "PUT");
    expect(put.url).toContain("/bookmark/a1");
    expect(put.body.name).toBe("Alpha Renamed");

    // delete the last
    page.once("dialog", (d) => d.accept());
    await cards.nth(2).locator('.btn-icon[title="刪除"]').click();
    await expect(cards).toHaveCount(2);
    const del = api.calls.find((c) => c.method === "DELETE");
    expect(del.url).toContain("/bookmark/b2");
    await expect(page.locator("#bookmark-grid")).not.toContainText("Beta Site");
    expect(errors).toEqual([]);
  });

  test("bookmark: empty collection shows the empty state", async ({ page }) => {
    await mockBookmarks(page, { items: [] });
    await signIn(page, MEMBER);
    await page.goto("/bookmark.html");
    await expect(page.locator("#empty-state .empty-state")).toBeVisible();
    await expect(page.locator("#bookmark-grid")).toBeHidden();
    await expect(page.locator(".banner-error")).toHaveCount(0);
  });

  test("bookmark: failed API shows error state and Retry recovers", async ({ page }) => {
    const errors = collectErrors(page);
    const api = await mockBookmarks(page, { fail: true });
    await signIn(page, MEMBER);
    await page.goto("/bookmark.html");
    const banner = page.locator("#bookmark-state .banner-error");
    await expect(banner).toBeVisible();
    // an error is not also reported as an empty collection
    await expect(page.locator("#empty-state")).toBeHidden();
    await expect(page.locator("#bookmark-grid .bookmark-tile")).toHaveCount(0);

    api.fail = false;
    await banner.locator('[data-action="retry"]').click();
    await expect(page.locator("#bookmark-grid .bookmark-tile")).toHaveCount(2);
    await expect(page.locator(".banner-error")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  const item = (id, group) => ({ _id: { $oid: id }, name: id, url: `https://${id}.example.com/`, note: `${id} note`, group });
  const GROUPED = () => [item("a", "官方"), item("b", "官方"), item("c", "新聞"), item("d", "")];
  const layout = (page) =>
    page.locator(".bookmark-group").evaluateAll((els) =>
      els.map((el) => [el.dataset.group, ...[...el.querySelectorAll(".bookmark-tile")].map((t) => t.dataset.id)].join(" ")),
    );
  const lastOrder = (api) => api.calls.filter((c) => c.url.endsWith("/bookmark/order")).at(-1)?.body.items;
  const handle = (page, id) => page.locator(`.bookmark-tile[data-id="${id}"] .drag-handle`);

  async function openArranging(page, opts) {
    const api = await mockBookmarks(page, { items: GROUPED(), ...opts });
    await signIn(page, MEMBER);
    await page.goto("/bookmark.html");
    await page.locator("#arrange-btn").click();
    return api;
  }

  async function dragTo(page, from, to) {
    const a = await from.boundingBox();
    const b = await to.boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
    await page.mouse.up();
  }

  test("bookmark: dragging moves within and across groups and saves once per drop", async ({ page }) => {
    const errors = collectErrors(page);
    const api = await openArranging(page);
    expect(await layout(page)).toEqual(["官方 a b", "新聞 c", " d"]);

    await dragTo(page, handle(page, "a"), page.locator('.bookmark-tile[data-id="b"]'));
    expect(await layout(page)).toEqual(["官方 b a", "新聞 c", " d"]);
    await expect.poll(() => lastOrder(api)?.map((i) => i.id).join("")).toBe("bacd");

    await dragTo(page, handle(page, "d"), page.locator('.bookmark-tile[data-id="c"]'));
    expect(await layout(page)).toEqual(["官方 b a", "新聞 d c"]);
    await expect.poll(() => lastOrder(api)).toEqual([
      { id: "b", group: "官方" },
      { id: "a", group: "官方" },
      { id: "d", group: "新聞" },
      { id: "c", group: "新聞" },
    ]);
    expect(api.calls.filter((c) => c.method === "PUT")).toHaveLength(2);

    // a click on the handle is not a move
    await handle(page, "a").click();
    expect(api.calls.filter((c) => c.method === "PUT")).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  test("bookmark: arrow keys move a bookmark, groups can be reordered and renamed", async ({ page }) => {
    const api = await openArranging(page);
    await handle(page, "b").focus();
    await page.keyboard.press("ArrowRight");
    expect(await layout(page)).toEqual(["官方 a", "新聞 b c", " d"]);
    await expect(handle(page, "b")).toBeFocused();

    const group = (name) => page.locator(`.bookmark-group[data-group="${name}"]`);
    await expect(group("官方").locator('[data-action="group-up"]')).toBeDisabled();
    await expect(group("新聞").locator('[data-action="group-down"]')).toBeDisabled();
    await expect(group("").locator("[data-action^=group]")).toHaveCount(0);
    await group("新聞").locator('[data-action="group-up"]').click();
    expect(await layout(page)).toEqual(["新聞 b c", "官方 a", " d"]);

    await group("").locator(".group-name").fill("其他");
    await page.keyboard.press("Enter");
    expect(await layout(page)).toEqual(["新聞 b c", "官方 a", "其他 d"]);
    await expect.poll(() => lastOrder(api)?.at(-1)).toEqual({ id: "d", group: "其他" });

    await page.locator("#arrange-btn").click();
    await expect(page.locator(".group-title")).toHaveText(["新聞2", "官方1", "其他1"]);
    await expect(page.locator("#bookmark-grid .btn-icon")).toHaveCount(0);
  });

  test("bookmark: an arrangement that was not saved is undone and reported", async ({ page }) => {
    const api = await openArranging(page);
    api.items = GROUPED();
    api.refuse = { status: 500, detail: "存不了" };
    await handle(page, "b").focus();
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator("#bookmark-state .banner-error")).toContainText("排列沒有存到：存不了");
    expect(await layout(page)).toEqual(["官方 a b", "新聞 c", " d"]);
  });

  test("bookmark: site icon replaces the letter only when it loads; names are escaped", async ({ page }) => {
    const evil = { ...item("a", '"><img src=x onerror=window.pwned=1>'), name: '<img src=x onerror="window.pwned=1">' };
    await mockBookmarks(page, { items: [evil, item("b", "x")] });
    // Playwright cannot route favicon.ico, so b's icon is swapped as it is rendered.
    await page.addInitScript(() => {
      const { get, set } = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
      const icon = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
      Object.defineProperty(Element.prototype, "innerHTML", {
        get,
        set(html) {
          set.call(this, String(html).replace("https://b.example.com/favicon.ico", icon));
        },
      });
    });
    await signIn(page, MEMBER);
    await page.goto("/bookmark.html");
    await expect(page.locator('[data-id="b"] .bookmark-icon img.ok')).toHaveCount(1);
    await expect(page.locator('[data-id="a"] .bookmark-icon img')).toHaveCount(0);
    await page.locator("#arrange-btn").click();
    await expect(page.locator('[data-id="a"] .bookmark-name')).toHaveText(evil.name);
    expect(await page.evaluate(() => window.pwned)).toBeUndefined();
  });

  test("bookmark: on a phone, notes show on a long press and dragging works by touch", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    const api = await mockBookmarks(page, { items: GROUPED() });
    await signIn(page, MEMBER);
    await page.goto("http://127.0.0.1:4173/bookmark.html");
    const cdp = await context.newCDPSession(page);
    const touch = (type, p) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [p] : [] });
    const center = async (l) => {
      const b = await l.boundingBox();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };

    const note = page.locator('[data-id="a"] .bookmark-note');
    await expect(note).toBeHidden();
    await touch("touchStart", await center(page.locator('[data-id="a"]')));
    await expect(note).toBeVisible();
    await touch("touchEnd");
    expect(context.pages()).toHaveLength(1); // the press did not open the site

    await page.locator("#arrange-btn").tap();
    await expect(note).toBeHidden();
    const from = await center(handle(page, "a"));
    const to = await center(page.locator('[data-id="c"]'));
    await touch("touchStart", from);
    for (let i = 1; i <= 10; i++) await touch("touchMove", { x: from.x, y: from.y + ((to.y - from.y) * i) / 10 });
    await touch("touchEnd");
    expect(await layout(page)).toEqual(["官方 b", "新聞 c a", " d"]);
    await expect.poll(() => lastOrder(api)?.map((i) => i.id).join("")).toBe("bcad");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await context.close();
  });

  // ---- watchlist ---------------------------------------------------------
  const MANIFEST = { twse: { daily_price: ["2024-01-03"] }, tpex: { daily_price: ["2024-01-03"] } };
  const TWSE = [
    { id: "2330", name: "台積電", open: 100, high: 110, low: 99, close: 105, volume: 50000000, change: 5, change_percent: 5.0 },
    { id: "2317", name: "鴻海", open: 50, high: 51, low: 48, close: 49, volume: 20000000, change: -1, change_percent: -2.0 },
    { id: "2454", name: "聯發科", open: 900, high: 920, low: 890, close: 910, volume: 3000000, change: 0, change_percent: 0 },
  ];
  const TPEX = [
    { id: "6488", name: "環球晶", open: 400, high: 410, low: 395, close: 405, volume: 1000000, change: 2, change_percent: 0.5 },
  ];
  const LISTS = () => [
    {
      _id: { $oid: "L1" },
      name: "AI 伺服器",
      order: 1,
      items: [
        { stock_id: "2330", note: "晶圓代工", is_top: true },
        { stock_id: "2317", note: "組裝", is_top: false },
        { stock_id: "2454", note: "IC設計", is_top: false },
      ],
    },
    { _id: { $oid: "L2" }, name: "櫃買精選", order: 2, items: [{ stock_id: "6488", note: "矽晶圓", is_top: false }] },
    { _id: { $oid: "L3" }, name: "空列表", order: 3, items: [] },
  ];

  async function mockWatchlist(page, opts = {}) {
    const state = { lists: opts.lists || LISTS(), fail: !!opts.fail, calls: [], manifestFail: !!opts.manifestFail };
    await page.route("**/data/manifest.json", (r) =>
      state.manifestFail ? r.abort() : r.fulfill(json(MANIFEST)),
    );
    await page.route("**/data/twse/daily_price/2024-01-03.json", (r) => r.fulfill(json(TWSE)));
    await page.route("**/data/tpex/daily_price/2024-01-03.json", (r) => r.fulfill(json(TPEX)));
    await page.route(/\/api\/mktobs\/watchlist/, async (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
      const body = req.postData() ? JSON.parse(req.postData()) : null;
      state.calls.push({ method: req.method(), url: req.url(), body });
      if (req.method() === "GET") {
        if (state.fail) return route.abort();
        return route.fulfill(json(state.lists));
      }
      return route.fulfill(json({ ok: true }));
    });
    return state;
  }

  const rowIds = (page) => page.locator("#watchlist-tbody tr td:first-child a");
  const allPrices = [...TWSE, ...TPEX];

  async function pickList(page, name) {
    await page.locator("#wl-selector-trigger").click();
    await page.locator(`.wl-dropdown-item[data-name="${name}"]`).click();
  }

  test("watchlist: each list shows exactly its own stocks with fixture prices", async ({ page }) => {
    const errors = collectErrors(page);
    const api = await mockWatchlist(page);
    await page.goto("/watchlist.html");
    await expect(page.locator("#wl-selector-label")).toHaveText(api.lists[0].name);

    const lists = api.lists.filter((l) => l.items.length > 0);
    expect(lists.length).toBeGreaterThanOrEqual(2);
    for (const [i, list] of lists.entries()) {
      if (i > 0) await pickList(page, list.name);
      await expect(page.locator("#active-list-name")).toHaveText(list.name);
      await expect(rowIds(page)).toHaveCount(list.items.length);
      const ids = await rowIds(page).allTextContents();
      expect(ids).toEqual(list.items.map((it) => it.stock_id));
      // links go to the stock page
      for (const id of ids) {
        await expect(page.locator(`#watchlist-tbody a[href="stock?id=${id}"]`)).toHaveCount(1);
      }
      // close price comes from the price fixture
      const firstClose = (await page.locator("#watchlist-tbody tr").first().locator("td").nth(2).textContent()).trim();
      const expected = allPrices.find((p) => p.id === list.items[0].stock_id).close.toFixed(2);
      expect(firstClose).toBe(expected);
    }

    // every list is selectable from the dropdown
    await page.locator("#wl-selector-trigger").click();
    await expect(page.locator(".wl-dropdown-item")).toHaveCount(api.lists.length);
    expect(errors).toEqual([]);
  });

  test("watchlist: sort by close and top-leader tag", async ({ page }) => {
    await mockWatchlist(page);
    await page.goto("/watchlist.html");
    await expect(rowIds(page)).toHaveCount(3);
    await page.locator('th[data-col="close"]').click();
    const asc = TWSE.map((s) => s).sort((a, b) => a.close - b.close).map((s) => s.id);
    expect(await rowIds(page).allTextContents()).toEqual(asc);
    await page.locator('th[data-col="close"]').click();
    expect(await rowIds(page).allTextContents()).toEqual([...asc].reverse());
    // 2330 is flagged as sector leader
    await expect(page.locator("#watchlist-tbody tr", { hasText: "2330" }).locator(".top-tag")).toHaveCount(1);
    await expect(page.locator(".top-tag")).toHaveCount(1);
  });

  test("watchlist: admin add and remove call the API and update rows", async ({ page }) => {
    const errors = collectErrors(page);
    const api = await mockWatchlist(page);
    await mockAuth(page, true);
    await page.goto("/watchlist.html");
    await expect(rowIds(page)).toHaveCount(3);
    await page.locator("#toggle-add-btn").click();
    await page.locator("#stock-id").fill("6488");
    await page.locator("#stock-note").fill("新標籤");
    await page.locator("#add-btn").click();
    await expect(rowIds(page)).toHaveCount(4);
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect(patch.url).toContain("/watchlist/");
    expect(patch.body).toEqual({ stock_id: "6488", note: "新標籤", is_top: false });

    await page.locator("#watchlist-tbody tr", { hasText: "2317" }).getByRole("button", { name: "移除" }).click();
    await expect(rowIds(page)).toHaveCount(3);
    const del = api.calls.find((c) => c.method === "DELETE");
    expect(del.url).toContain("/items/2317");
    expect(await rowIds(page).allTextContents()).not.toContain("2317");
    expect(errors).toEqual([]);
  });

  test("watchlist: empty list and no lists use the empty state", async ({ page }) => {
    await mockWatchlist(page);
    await page.goto("/watchlist.html");
    await pickList(page, "空列表");
    await expect(page.locator("#empty-state .empty-state")).toBeVisible();
    await expect(page.locator("#watchlist-table")).toBeHidden();

    const page2 = await page.context().newPage();
    await mockAuth(page2, true);
    await mockWatchlist(page2, { lists: [] });
    await page2.goto("/watchlist.html");
    await expect(page2.locator("#no-list-state .empty-state")).toBeVisible();
    await expect(page2.locator(".banner-error")).toHaveCount(0);
  });

  test("watchlist: failed list API shows error (not empty) and Retry recovers", async ({ page }) => {
    const errors = collectErrors(page);
    const api = await mockWatchlist(page, { fail: true });
    await page.goto("/watchlist.html");
    const banner = page.locator("#wl-state .banner-error");
    await expect(banner).toBeVisible();
    await expect(page.locator("#no-list-state")).toBeHidden();
    await expect(page.locator("#watchlist-section")).toBeHidden();

    api.fail = false;
    await banner.locator('[data-action="retry"]').click();
    await expect(rowIds(page)).toHaveCount(3);
    await expect(page.locator(".banner-error")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("watchlist: failed price manifest shows error, lists stay usable, Retry recovers", async ({ page }) => {
    const errors = collectErrors(page);
    const api = await mockWatchlist(page, { manifestFail: true });
    await page.goto("/watchlist.html");
    const banner = page.locator("#wl-state .banner-error");
    await expect(banner).toBeVisible();
    // watchlist itself still renders, prices fall back to the placeholder
    await expect(rowIds(page)).toHaveCount(3);
    const close = (await page.locator("#watchlist-tbody tr").first().locator("td").nth(2).textContent()).trim();
    expect(close).toBe("—");

    api.manifestFail = false;
    await banner.locator('[data-action="retry"]').click();
    await expect(page.locator(".banner-error")).toHaveCount(0);
    await expect
      .poll(async () =>
        (await page.locator("#watchlist-tbody tr").first().locator("td").nth(2).textContent()).trim(),
      )
      .toBe("105.00");
    expect(errors).toEqual([]);
  });
});
