const { test, expect } = require("@playwright/test");
const { ADMIN, CORS, signIn } = require("./session");
const { chips, brokers } = require("./fixtures/chips-2330.json");

// Member sign-in: header button, account menu, prompts in place of features that
// need signing in, and the dashboard's level settings. The API is mocked.
const MEMBER = { id: "m1", email: "member@example.com", admin: false, paid: false };
const AUTH = "https://market.smallplum.xyz/api/mktobs/auth";
const access = (signup_open, level = "login") => ({
  signup_open,
  features: { stock_chips: { label: "個股籌碼與分點排行", level }, warrant_filter: { label: "權證篩選", level } },
});
const setAccess = (page, body) => page.route("**/data/access.json", (r) => r.fulfill({ json: body }));
const shot = (page, name) => page.screenshot({ path: `test-results/shots/account-${name}-${test.info().project.name}.png` });
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const refuse = (status, error) => ({ status, headers: CORS, json: { error } });

async function mockChips(page, answer) {
  await page.route(/\/api\/mktobs\/stock\//, (r) => {
    const data = r.request().url().includes("/brokers") ? brokers : chips;
    return r.fulfill(answer ? answer() : { headers: CORS, json: data });
  });
}

test("a visitor signs in from the chips prompt and returns to the stock", async ({ page }) => {
  let signedIn = false;
  await setAccess(page, access(true));
  await mockChips(page, () => (signedIn ? { headers: CORS, json: chips } : refuse(401, "login_required")));
  await page.route(AUTH + "/me", (r) => r.fulfill({ headers: CORS, json: MEMBER }));
  let next = "";
  await page.route(AUTH + "/google/login*", (r) => {
    next = new URL(r.request().url()).searchParams.get("next");
    signedIn = true;
    return r.fulfill({ status: 302, headers: { location: next } });
  });
  await page.goto("/stock.html?id=2330", { waitUntil: "networkidle" });
  await expect(page.locator(".login-btn")).toBeVisible();
  const card = page.locator("#stock-chips");
  await card.scrollIntoViewIfNeeded();
  await expect(card).toContainText("登入後查看籌碼");
  await expect(page.locator("#stock-brokers")).toContainText("登入後查看分點排行");
  await card.scrollIntoViewIfNeeded();
  await shot(page, "gate");
  expect(await overflow(page)).toBeLessThanOrEqual(0);

  await card.getByRole("button", { name: "使用 Google 帳戶登入" }).click();
  await expect(page.locator("[data-account-menu]")).toHaveText("M");
  expect(next).toBe("http://127.0.0.1:4173/stock.html?id=2330");
  await page.locator("#stock-chips").scrollIntoViewIfNeeded();
  await expect(page.locator("#stock-chips .ck-stat")).toHaveCount(5);
});

test("the prompt says so while signing up is closed", async ({ page }) => {
  await setAccess(page, access(false));
  await page.route("**/api/mktobs/warrant/filter", (r) => r.fulfill(refuse(401, "login_required")));
  await page.goto("/warrant-filter.html", { waitUntil: "networkidle" });
  await expect(page.locator("#result-state")).toContainText("目前還沒有開放註冊");
  await expect(page.locator("#result-state [data-google-login]")).toHaveCount(0);
  await expect(page.locator(".login-btn")).toBeVisible(); // the admin can still sign in
  await expect(page.locator(".empty-state, .banner-error")).toHaveCount(0);
});

test("a paid feature tells a member it needs a plan", async ({ page }) => {
  await signIn(page, MEMBER);
  await page.route("**/api/mktobs/warrant/filter", (r) => r.fulfill(refuse(403, "plan_required")));
  await page.goto("/warrant-filter.html", { waitUntil: "networkidle" });
  await expect(page.locator("#result-state")).toContainText("需要付費方案");
  await expect(page.locator("#result-state button")).toHaveCount(0);
});

test("account menu: who is signed in, keyboard close, logout", async ({ page }) => {
  await setAccess(page, access(true));
  await signIn(page, ADMIN);
  await page.goto("/ui-gallery.html", { waitUntil: "networkidle" });
  const avatar = page.locator("[data-account-menu]");
  await avatar.click();
  const menu = page.locator("#account-menu");
  await expect(menu).toContainText("admin@example.com");
  await expect(menu.getByRole("link", { name: "管理後台" })).toBeVisible();
  await expect(menu).toBeInViewport({ ratio: 1 });
  await shot(page, "menu");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(avatar).toBeFocused();

  // A logout the server did not confirm must not look like one.
  await page.route(AUTH + "/logout", (r) => r.fulfill({ status: 500, headers: CORS }));
  await avatar.click();
  await menu.getByRole("button", { name: "登出", exact: true }).click();
  await expect(menu).toContainText("登出沒有成功");
  await expect(avatar).toBeVisible();
});

test("a member sees no dashboard link, and an ended session signs them out", async ({ page }) => {
  await setAccess(page, access(true));
  await signIn(page, MEMBER);
  await page.goto("/ui-gallery.html", { waitUntil: "networkidle" });
  await page.locator("[data-account-menu]").click();
  await expect(page.locator("#account-menu")).toContainText("member@example.com");
  await expect(page.locator("#account-menu a")).toHaveCount(0);
  await page.unroute(/\/api\/mktobs\/auth\/me/);
  await page.route(AUTH + "/me", (r) => r.fulfill(refuse(401, "")));
  await page.evaluate(() => UIAuth.me({ force: true }));
  await expect(page.locator(".login-btn")).toBeVisible();
  await expect(page.locator("#account-menu")).toHaveCount(0);
});

test("a refused login is explained once and the address is cleaned", async ({ page }) => {
  await page.goto("/stock.html?id=2330&auth_error=forbidden", { waitUntil: "networkidle" });
  await expect(page.locator("[data-login-error]")).toContainText("登入沒有完成");
  expect(new URL(page.url()).search).toBe("?id=2330");
  await page.locator("[data-login-error] button").click();
  await expect(page.locator("[data-login-error]")).toHaveCount(0);
});

test("header fits narrow screens with the login button and with the avatar", async ({ page }) => {
  await setAccess(page, access(true));
  await page.goto("/ui-gallery.html", { waitUntil: "networkidle" });
  for (const width of [320, 390, 768, 900, 1024]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(page.locator(".login-btn")).toBeInViewport({ ratio: 1 });
    expect(await overflow(page), `${width}px`).toBeLessThanOrEqual(0);
  }
  await page.evaluate(() => localStorage.setItem("mktobs_member", '{"email":"m@example.com"}') || Shell.refreshAccount());
  await page.setViewportSize({ width: 320, height: 700 });
  await page.locator("[data-account-menu]").click();
  await expect(page.locator("#account-menu")).toBeInViewport({ ratio: 1 });
});

test("dashboard: a member without rights can switch account", async ({ page }) => {
  await signIn(page, MEMBER);
  await page.goto("/dashboard.html");
  await expect(page.locator("#auth-error")).toContainText("member@example.com 沒有管理權限");
  await expect(page.locator("#access")).toBeHidden();
  await page.route(AUTH + "/logout", (r) => r.fulfill({ status: 204, headers: CORS }));
  await page.getByRole("button", { name: "登出這個帳號" }).click();
  await expect(page.getByRole("button", { name: "使用 Google 帳戶登入" })).toBeVisible();
  await expect(page.locator("#auth-error")).toBeHidden();
  await expect(page.locator("#switch-btn")).toBeHidden();
});

test("dashboard: the admin sets levels and opens signing up", async ({ page }) => {
  let saved = null;
  let now = access(false, "public");
  await page.route("**/data/access.json", (r) => {
    const req = r.request();
    if (req.method() === "PUT") {
      expect(req.headers()["x-requested-with"]).toBe("mktobs");
      saved = req.postDataJSON();
      now = access(saved.signup_open);
      now.features.warrant_filter.level = saved.features.warrant_filter;
    }
    return r.fulfill({ json: now });
  });
  await signIn(page);
  await page.goto("/dashboard.html");
  const card = page.locator("#access");
  await expect(card.locator("#acc-save")).toBeDisabled();
  await expect(card.locator("#acc-retry")).toBeHidden();
  await card.getByLabel("個股籌碼與分點排行").selectOption("login");
  await expect(card.locator("#acc-warning")).toContainText("只有你看得到");
  await card.getByLabel("開放訪客用 Google 帳戶註冊").check();
  await expect(card.locator("#acc-warning")).toContainText("隱私權說明");
  await card.scrollIntoViewIfNeeded();
  await shot(page, "dashboard");
  await card.getByRole("button", { name: "儲存" }).click();
  await expect(card.locator("#acc-status")).toContainText("已儲存");
  expect(saved).toEqual({ signup_open: true, features: { stock_chips: "login", warrant_filter: "public" } });
  await expect(card.locator("#acc-save")).toBeDisabled();
});

// Gating is off on localhost, where the session cookie does not work; turn it on.
const gatePages = (page) =>
  page.route("**/assets/shell.js*", async (r) => {
    const res = await r.fetch();
    const body = (await res.text()).replace(/const LOCAL = .*;/, "const LOCAL = false;");
    return r.fulfill({ response: res, body });
  });

test("signed out: market pages are open, any other page asks to sign in", async ({ page }) => {
  await gatePages(page);
  await setAccess(page, access(true));
  for (const open of ["/", "/twse", "/tpex.html", "/dashboard"]) {
    await page.goto(open);
    await expect(page.locator(".login-btn")).toBeVisible();
    await expect(page.locator(".page-gate")).toHaveCount(0);
    await expect(page.locator("#main")).toBeVisible();
  }
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  for (const [path, name] of [["/heatmap", "市場熱力圖"], ["/replay.html", "K 棒回放"], ["/stock?id=2330", "個股資料"]]) {
    await page.goto(path, { waitUntil: "networkidle" });
    await expect(page.locator(".page-gate")).toContainText("登入後查看" + name);
    await expect(page.locator(".page-gate").getByRole("button", { name: "使用 Google 帳戶登入" })).toBeVisible();
    const shown = await page.evaluate(() =>
      [...document.body.children].filter((e) => e.getClientRects().length).map((e) => e.id || e.className));
    expect(shown.filter((x) => !/^(site-header|site-footer|page-gate container|banner.*)$/.test(x))).toEqual([]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  }
  await shot(page, "page-gate");
});

test("signing in from a covered page opens it with its content drawn", async ({ page }) => {
  await gatePages(page);
  await setAccess(page, access(true));
  await page.route(AUTH + "/me", (r) => r.fulfill({ headers: CORS, json: MEMBER }));
  await page.route(AUTH + "/google/login*", (r) =>
    r.fulfill({ status: 302, headers: { location: new URL(r.request().url()).searchParams.get("next") } }));
  await page.goto("/heatmap");
  await page.locator(".page-gate").getByRole("button").click();
  await expect(page.locator("[data-account-menu]")).toHaveText("M");
  await expect(page.locator(".page-gate")).toHaveCount(0);
  await expect(page.locator("#treemap .tile").first()).toBeVisible();

  // When the session ends, the page is covered again.
  await page.unroute(AUTH + "/me");
  await page.route(AUTH + "/me", (r) => r.fulfill(refuse(401, "")));
  await page.evaluate(() => UIAuth.me({ force: true }));
  await expect(page.locator(".page-gate")).toContainText("登入後查看市場熱力圖");
  await expect(page.locator("#treemap")).toBeHidden();
});
