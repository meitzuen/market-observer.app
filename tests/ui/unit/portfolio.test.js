const test = require("node:test");
const assert = require("node:assert");
const P = require("../../../docs/assets/portfolio.js");

const S = { capital: 1000000, discount: 10, minFee: 20 };
const semi = { name: "A", industry: "半導體業" };
const lot = { id: "h1", stockId: "2330", buyDate: "2026-01-05", unit: "lot", shares: 2000, costPrice: 100, stop: 90, initStop: 90, tag: "VCP" };

test("fees: floor, discount and minimum", () => {
  assert.equal(P.fee(100000, S), 142);
  assert.equal(P.fee(100000, { discount: 6, minFee: 20 }), 85);
  assert.equal(P.fee(1000, S), 20);
  assert.equal(P.fee(0, S), 0);
});

test("tax rate by kind of security", () => {
  const rate = (id, industry, buy = "a", sell = "2026-12-28") => P.taxRate(id, { industry }, buy, sell);
  assert.equal(rate("2330", "半導體業"), 0.003);
  assert.equal(rate("2330", "半導體業", "2026-12-28"), 0.0015);
  assert.equal(rate("0050", "ETF"), 0.001);
  assert.equal(rate("0050", "ETF", "2026-12-28"), 0.001);
  assert.equal(rate("00679B", "上櫃指數股票型基金(ETF)"), 0);
  assert.equal(P.taxRate("2330", undefined, "a", "b"), 0.003);
});

test("evaluate: net profit, risk to the stop, and states", () => {
  const r = P.evaluate(lot, semi, 110, "2026-01-05", S);
  // 手續費 285＋313（313.5 捨去）、證交稅 660；基準日等於買進日也不當成當沖
  assert.equal(r.pl, 20000 - 285 - 313 - 660);
  assert.equal(r.risk, 40000);
  assert.equal(r.state, "ok");
  assert.equal(P.evaluate(lot, semi, 85, "2026-01-06", S).state, "hit");
  assert.equal(P.evaluate(lot, semi, 85, "2026-01-06", S).risk, 0);
  assert.equal(P.evaluate({ ...lot, stop: null }, semi, 85, "2026-01-06", S).state, "nostop");
  assert.equal(P.evaluate(lot, semi, null, "2026-01-06", S).value, null);
});

test("summarize: shares of capital, and no totals from missing prices", () => {
  const a = P.evaluate(lot, semi, 110, "2026-01-06", S);
  const b = P.evaluate({ ...lot, id: "h2", stop: undefined }, { industry: "航運業" }, 50, "2026-01-06", S);
  const s = P.summarize([a, b], 1000000);
  assert.equal(s.riskShare, 0.04);
  assert.equal(s.cash, 680000);
  assert.equal(s.noStop, 1);
  assert.deepEqual(s.groups.map((g) => [g.name, g.share]), [["半導體業", 0.22], ["航運業", 0.1]]);
  const free = P.summarize([a, b], null);
  assert.equal(free.riskShare, null);
  assert.equal(free.groups[0].share, 220000 / 320000);
  const missing = P.summarize([a, P.evaluate(lot, semi, null, "2026-01-06", S)], 1000000);
  assert.equal(missing.pl, null);
  assert.equal(missing.cash, null);
  assert.equal(missing.noPrice, 1);
});

test("sell part, sell the rest, and undo both", () => {
  const ask = { price: 120, date: "2026-01-20", cost: 500 };
  const one = P.sell([lot], [], "h1", { ...ask, shares: 500, tradeId: "t1" });
  assert.equal(one.holdings[0].shares, 1500);
  const two = P.sell(one.holdings, one.trades, "h1", { ...ask, shares: 1500, tradeId: "t2" });
  assert.equal(two.holdings.length, 0);
  const back = P.undo(two.holdings, two.trades, "t2");
  assert.equal(back.holdings[0].shares, 1500);
  const all = P.undo(back.holdings, back.trades, "t1");
  assert.deepEqual(all.holdings, [lot]);
  assert.deepEqual(all.trades, []);
});

test("sell rejects bad input", () => {
  const ok = { shares: 1, price: 1, date: "2026-02-01", cost: 0 };
  for (const bad of [{ shares: 2001 }, { shares: 0 }, { shares: NaN }, { price: 0 }, { date: "2026-01-04" }, { date: "" }, { cost: NaN }])
    assert.throws(() => P.sell([lot], [], "h1", { ...ok, ...bad }));
});

test("results: net profit, R multiple, stats by strategy", () => {
  const t = (sellPrice, more) => ({ id: "t", lot: { ...lot, ...more }, shares: 1000, sellPrice, sellDate: "2026-02-01", cost: 1000 });
  const win = P.result(t(121));
  assert.equal(win.pl, 20000);
  assert.equal(win.r, 2);
  const loss = P.result(t(91));
  assert.equal(loss.r, -1);
  assert.equal(P.result(t(121, { initStop: null })).r, null);
  assert.equal(P.result(t(121, { initStop: 105 })).r, null);
  const st = P.stats([win, loss]);
  assert.equal(st.winRate, 0.5);
  assert.equal(st.payoff, 2);
  assert.equal(P.stats([win]).payoff, null);
  assert.deepEqual(P.byStrategy([win, loss, P.result(t(121, { tag: null }))]).map((x) => [x.name, x.count]), [["VCP", 2], ["未分類", 1]]);
});

test("store reads the old holdings format and survives broken data", () => {
  const mem = (o) => ({ getItem: (k) => (k in o ? o[k] : null), setItem: (k, v) => (o[k] = v) });
  const old = [{ id: "h", stockId: "2330", buyDate: "2024-01-02", unit: "lot", shares: 1000, costPrice: 500 }];
  const d = P.store(mem({ portfolio_holdings: JSON.stringify(old) })).load();
  assert.deepEqual(d.holdings, old);
  assert.deepEqual(d.settings, { capital: null, discount: 10, minFee: 20 });
  const broken = P.store(mem({ portfolio_holdings: "{", portfolio_trades: "[null,{}]", portfolio_settings: '{"discount":0}' })).load();
  assert.deepEqual([broken.holdings, broken.trades, broken.settings.discount], [[], [], 10]);
  assert.deepEqual(P.store(null).load().holdings, []);
});

test("account store sends the revision it read and reports the status of a refusal", async () => {
  const calls = [];
  let status = 200;
  const auth = {
    API_BASE: "https://api",
    sessionFetch: async (url, init) => {
      calls.push([url, init]);
      return { ok: status === 200, status, json: async () => ({ holdings: [lot], trades: [], settings: S, rev: calls.length }) };
    },
  };
  const st = P.accountStore(auth);
  assert.deepEqual(await st.load(), { holdings: [lot], trades: [], settings: S });
  await st.save({ holdings: [], trades: [], settings: S });
  assert.equal(calls[1][0], "https://api/api/mktobs/portfolio");
  assert.equal(JSON.parse(calls[1][1].body).rev, 1);
  status = 409;
  await assert.rejects(st.save({ holdings: [], trades: [], settings: S }), { status: 409 });
  assert.equal(JSON.parse(calls[2][1].body).rev, 2);
});

test("merge keeps the account's rows and settings, and adds only new ids", () => {
  const none = { capital: null, discount: 10, minFee: 20 };
  const local = { holdings: [{ ...lot, shares: 1 }, { ...lot, id: "h2" }], trades: [{ id: "t" }], settings: S };
  const m = P.merge({ holdings: [lot], trades: [], settings: none }, local);
  assert.deepEqual(m.holdings.map((h) => [h.id, h.shares]), [["h1", 2000], ["h2", 2000]]);
  assert.equal(m.trades.length, 1);
  assert.equal(m.settings, none);
  assert.equal(P.merge({ holdings: [], trades: [], settings: none }, local).settings, S);
});
