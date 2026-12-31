const test = require("node:test");
const assert = require("node:assert");
const W = require("../../../docs/assets/quotes.js");
const P = require("../../../docs/assets/portfolio.js");

test("which codes are warrants", () => {
  for (const id of ["079999", "719999", "03009T", "72572U"]) assert.ok(W.isWarrant(id), id);
  for (const id of ["2330", "00663L", "00679B", "020000", "01001T", "910322"]) assert.ok(!W.isWarrant(id), id);
});

test("negative price is a bid, null is no price", () => {
  const shard = { dates: ["a", "b", "c"], items: { "079999": { name: "甲", market: "twse", kind: "購", p: [1.2, null, -0.9] } } };
  assert.deepEqual(W.read(shard, "079999").history, [{ date: "a", close: 1.2 }, { date: "c", close: 0.9, bid: true }]);
  assert.ok(W.read(shard, "079999").info.warrant);
  assert.equal(W.read(shard, "079998"), null);
  assert.ok(W.covers("00663L") && W.covers("00878") && !W.covers("0050") && !W.covers("2330"));
  assert.deepEqual(W.read({ dates: ["a"], items: { "00663L": { name: "正2", market: "twse", p: [68.85] } } }, "00663L").info, { name: "正2", type: "twse" });
});

test("expiry prefers the last trading day", () => {
  assert.deepEqual(W.expiry({ last: "2027-03-08", exp: "2027-03-10" }, "2026-12-31"), { label: "最後交易日", date: "2027-03-08", days: 67, state: "ok" });
  assert.equal(W.expiry({ exp: "2027-01-30" }, "2026-12-31").state, "soon");
  assert.equal(W.expiry({ exp: "2026-12-30" }, "2026-12-31").state, "over");
  assert.equal(W.expiry({}, "2026-12-31"), null);
});

test("warrants pay 0.1% tax", () => {
  assert.equal(P.taxRate("079999", { warrant: {}, industry: "半導體業" }, "a", "b"), 0.001);
});
