const { test, expect } = require("@playwright/test");

// 表格裡的股票名稱和代號要連到同一個站內個股頁，都在原分頁開啟。
const PAGES = [
  "index", "twse", "tpex", "gap", "volume-candle", "xiaoge-strategy",
  "vcp", "head-shoulders", "volatility", "screener",
];

test.describe("stock name links match the code links", () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
  });

  for (const name of PAGES) {
    test(name, async ({ page }) => {
      await page.goto(`/${name}.html`);
      await expect(page.locator("tbody a.stock-link").first()).toBeVisible({ timeout: 60000 });
      const rows = await page.locator("tbody tr:has(a.stock-link)").evaluateAll((trs) =>
        trs.map((tr) =>
          [...tr.querySelectorAll("a.stock-link")].map((a) => ({
            text: a.textContent.trim(),
            href: a.getAttribute("href"),
            target: a.target,
          })),
        ),
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const links of rows) {
        expect(links).toHaveLength(2);
        const [code, stockName] = links;
        expect(code.href).toBe(`stock?id=${code.text}`);
        expect(stockName.text).not.toBe("");
        expect(stockName.href).toBe(code.href);
        expect(stockName.target).toBe(code.target);
      }
    });
  }

  test("clicking a name opens the stock page in the same tab", async ({ page }) => {
    await page.goto("/index.html");
    const link = page.locator("#stock-list tr").first().locator("a.stock-link").nth(1);
    const href = await link.getAttribute("href");
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/${href.replace("?", "(\\.html)?\\?")}$`));
    expect(page.context().pages()).toHaveLength(1);
  });
});
