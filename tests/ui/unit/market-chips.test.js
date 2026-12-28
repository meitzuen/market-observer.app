const test = require("node:test");
const assert = require("node:assert");
const MC = require("../../../docs/assets/market-chips.js");

const day = (date, foreign, more) => ({
  date,
  fut: { close: 100, change: 1, pct: 1 },
  night: { close: 90 + Number(date.slice(8)), change: -1, pct: -1 },
  inst: { twse: { foreign: foreign * 1e8, trust: 0, dealer: 0 }, tpex: { foreign: 1e8, trust: 0, dealer: 0 } },
  margin: { twse: 3e5, tpex: 1e5 },
  oi: { foreign: -5 },
  pcr: 80,
  usdtwd: 30 + Number(date.slice(8)) / 100,
  ...more,
});
const doc = {
  days: [day("2026-01-05", 1), day("2026-01-06", 2), day("2026-01-07", 4), { date: "2026-01-08", night: { close: 98, change: 2, pct: 2 } }],
  us: { ixic: { name: "那斯達克", days: [["2026-01-05", 100], ["2026-01-06", 110], ["2026-01-07", 99]] } },
};
const row = (a, key) => a.rows.find((r) => r.key === key);

test("after close uses the last closed day, not a day that only has a night session", () => {
  const a = MC.afterClose(doc, "2026-01-08");
  assert.equal(a.date, "2026-01-07");
  assert.equal(row(a, "foreign").value, 5);
  assert.equal(row(a, "foreign").diff, 2);
  assert.equal(row(a, "margin").value, 4);
  assert.equal(MC.afterClose(doc, "2026-01-04"), null);
});

test("after close leaves a total empty when one market is missing", () => {
  const partial = { days: [day("2026-01-05", 1), day("2026-01-06", 2, { inst: { twse: { foreign: 1, trust: 1, dealer: 1 } } })] };
  const a = MC.afterClose(partial, "2026-01-06");
  assert.equal(row(a, "foreign").value, null);
  assert.match(MC.afterCloseHtml(a), /暫缺/);
});

test("pre-open: latest shows the newest night; a past date only sees what was known before its open", () => {
  const now = MC.preOpen(doc, "2026-01-07", true);
  assert.equal(now.night.date, "2026-01-08");
  assert.equal(now.us[0].date, "2026-01-07");
  assert.equal(Math.round(now.us[0].pct), -10);
  assert.equal(now.fx.date, "2026-01-07");
  const past = MC.preOpen(doc, "2026-01-07", false);
  assert.equal(past.night.date, "2026-01-07");
  assert.equal(past.us[0].date, "2026-01-06");
  assert.equal(past.fx.date, "2026-01-06");
});

test("position runs from 0 at the low to 100 at the high, and needs 20 days", () => {
  const up = Array.from({ length: 20 }, (_, i) => i);
  assert.equal(MC.position(up), 100);
  assert.equal(MC.position([...up].reverse()), 0);
  assert.equal(MC.position(up.slice(1)), null);
});

test("signed drops the sign when the value rounds to zero", () => {
  assert.equal(MC.signed(-0.04, 1), "0.0");
  assert.equal(MC.signed(-1234.5, 1), "−1,234.5");
  assert.equal(MC.signed(3, 0), "+3");
});

test("names from the data file are escaped", () => {
  const bad = { days: doc.days, us: { ixic: { ...doc.us.ixic, name: "<img>" } } };
  assert.ok(!MC.preOpenHtml(MC.preOpen(bad, "2026-01-07", true)).includes("<img>"));
});
