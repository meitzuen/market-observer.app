const test = require("node:test");
const assert = require("node:assert");
const B = require("../../../docs/assets/broker-import.js");

// 欄位和排列照券商原檔，內容是假的
const FUBON = `類別,證券名稱,即時庫存(股),昨日餘額,淨值,今買成(股),今賣成(股),付出成本,現價,資產市值,成本均價,原幣損益試算,獲利率,幣別,融資金額,
"融資","甲公司(1101)","10,000","10,000","1","0","0","1","68.20","682,000","79.36","-1","-1%","TWD","230,000",
"現股","台積電(2330)","5","5","1","0","0","1","2,155.00","10,775","2,169.80","-1","-1%","TWD","0",
"融券","乙公司(2454)","1,000","1,000","1","0","0","1","1.00","1","1.00","1","1%","TWD","0",
"現股","丙公司(2317)","0","5","0","0","5","0","1.00","0","0.00","0","0%","TWD","0",
`;
const CATHAY = `股票名稱,\t類別,\t庫存股數,\t持有成本,\t成交均價,\t現價,\t股票現值,\t未實現損益,\t預估報酬率,\t手續費,\t交易稅,\t幣別\r
台積電(2330),現股,5000,356040,71.18,68.55,342274,-13766,-3.87%,135,341,台幣\r
甲元大61購05(079999),現股,10000,11104,1.11,1.23,12284,1180,10.63%,4,12,台幣\r
\r
股票名稱,\t類別,\t庫存股數,\t持有成本,\t成交均價,\t現價,\t股票現值,\t融資金額,\t利息,\t未實現損益,\t預估報酬率,\t手續費,\t交易稅,\t幣別\r
戊公司(2419),融資,2000,20020,24.50,26.40,52621,29000,61,3540,17.68%,21,158,台幣\r
\r
股票名稱,\t類別,\t庫存股數,\t持有成本,\t成交均價,\t現價,\t股票現值,\t未實現損益,\t預估報酬率,\t手續費,\t幣別\r
\r
`;

test("fubon: quoted thousands, margin, and what is left out", () => {
  const f = B.parse(FUBON);
  assert.equal(f.broker, "fubon");
  assert.deepEqual(f.rows, [
    { id: "imp-fubon-margin-1101", stockId: "1101", name: "甲公司", kind: "margin", shares: 10000, costPrice: 79.36 },
    { id: "imp-fubon-cash-2330", stockId: "2330", name: "台積電", kind: "cash", shares: 5, costPrice: 2169.8 },
  ]);
  assert.deepEqual(f.skipped.map((s) => s.why), ["不支援「融券」", "庫存是 0 股"]);
});

test("cathay: three sections with different columns, warrants included", () => {
  const f = B.parse(CATHAY);
  assert.equal(f.brokerName, "國泰");
  assert.deepEqual(f.rows.map((r) => [r.id, r.shares, r.costPrice]), [
    ["imp-cathay-cash-2330", 5000, 71.18],
    ["imp-cathay-cash-079999", 10000, 1.11],
    ["imp-cathay-margin-2419", 2000, 24.5],
  ]);
  assert.deepEqual(f.skipped, []);
});

test("other files and unreadable numbers are not guessed", () => {
  assert.throws(() => B.parse("代號,數量\n2330,1\n"), /看不出是富邦或國泰/);
  const bad = B.parse(CATHAY.replace("5000,356040,71.18", "5000,356040,--"));
  assert.equal(bad.rows.length, 2);
  assert.equal(bad.skipped[0].why, "股數或均價讀不出來");
});

test("the same stock listed twice is averaged", () => {
  const f = B.parse(CATHAY.replace("甲元大61購05(079999),現股,10000,11104,1.11", "台積電(2330),現股,5000,1,81.18"));
  assert.deepEqual([f.rows[0].shares, f.rows[0].costPrice], [10000, 76.18]);
});

test("decodes Big5 and UTF-8", () => {
  assert.equal(B.decode(Uint8Array.from([0xa5, 0x78, 0xbf, 0x6e, 0xb9, 0x71])), "台積電");
  assert.equal(B.decode(new TextEncoder().encode("台積電")), "台積電");
});

test("importing again updates instead of adding, and keeps stop, tag and date", () => {
  const first = B.apply([], B.plan(B.parse(CATHAY), []).rows, "2026-12-31");
  assert.equal(first.length, 3);
  assert.deepEqual(first[0], { id: "imp-cathay-cash-2330", stockId: "2330", buyDate: "2026-12-31", unit: "lot", shares: 5000, costPrice: 71.18, stop: null, initStop: null, tag: null });
  first[0] = { ...first[0], stop: 60, tag: "VCP", buyDate: "2026-01-02" };

  assert.ok(B.plan(B.parse(CATHAY), first).rows.every((r) => r.state === "same"));
  const later = B.parse(CATHAY.replace("5000,356040,71.18", "5500,356040,72.00").replace(/^戊公司.*$/m, ""));
  const p = B.plan(later, first);
  assert.deepEqual(p.rows.map((r) => r.state), ["update", "same"]);
  assert.deepEqual(p.gone.map((h) => h.stockId), ["2419"]);
  const next = B.apply(first, p.rows, "2027-01-01");
  assert.equal(next.length, 3); // 賣掉的不自動刪
  assert.deepEqual([next[0].shares, next[0].costPrice, next[0].unit, next[0].stop, next[0].tag, next[0].buyDate], [5500, 72, "share", 60, "VCP", "2026-01-02"]);
});

test("brokers do not overwrite each other; manual holdings are flagged", () => {
  const fubon = B.apply([], B.parse(FUBON).rows, "2026-12-31");
  const p = B.plan(B.parse(CATHAY), [...fubon, { id: "h_1", stockId: "2419" }]);
  assert.deepEqual(p.rows.map((r) => r.state), ["add", "add", "manual"]);
  assert.deepEqual(p.gone, []);
});
