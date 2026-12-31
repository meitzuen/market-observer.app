const test = require("node:test");
const assert = require("node:assert/strict");
const J = require("../../../docs/assets/journal.js");

const D = ["2026-12-31", "2027-01-04", "2027-01-05", "2027-01-06"];
const bar = (date, open, close, high = Math.max(open, close), low = Math.min(open, close)) => ({ date, open, high, low, close });
const entry = (x = {}) => ({ id: "1", stock_id: "2330", tags: [], notes: [], archived: false, entry_from: "2027-01-01", created_at: "2026-12-31T12:00:00+00:00", ...x });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const row = (path, market = path.map(() => 0), e = {}) => ({ e: entry(e), t: { state: "ok", path, market } });

test("returns start at the first open after the record, never at that day's close", () => {
  const bars = J.prepare([bar(D[0], 90, 100), bar(D[1], 110, 121), bar(D[2], 121, 99)], []);
  const t = J.track(entry(), bars, D.slice(1), { [D[1]]: [1, 2] });
  assert.equal(t.date, D[1]);
  near(t.path[0], 10);
  near(t.path[1], -10);
  assert.deepEqual(t.market, [1, 2]);
});

test("a record made before the open counts from that same day", () => {
  const bars = J.prepare([bar(D[1], 100, 105)], []);
  assert.equal(J.track(entry({ entry_from: D[1] }), bars, [], {}).date, D[1]);
});

test("waiting, missing and locked limit-up are told apart", () => {
  const old = [bar(D[0], 100, 100)];
  assert.equal(J.track(entry(), J.prepare(old, []), [], {}).state, "waiting");
  assert.equal(J.track(entry(), null, [], {}).state, "nodata");
  assert.equal(J.track(entry(), J.prepare([...old, bar(D[1], 110, 110)], []), [], {}).state, "locked");
  assert.equal(J.track(entry(), J.prepare([...old, bar(D[1], 110, 110, 110, 105)], []), [], {}).state, "ok");
});

test("dividends are added back and a halted day keeps the last close", () => {
  const bars = J.prepare([bar(D[1], 100, 100), bar(D[3], 90, 90)], [[D[3], 0.9]]);
  const t = J.track(entry(), bars, D.slice(1), { [D[1]]: [0, 0, 0] });
  t.path.forEach((v) => near(v, 0));
  assert.equal(t.path.length, 3);
});

test("without a market baseline the stock is still tracked, just not compared", () => {
  const t = J.track(entry(), J.prepare([bar(D[1], 100, 110)], []), [], {});
  const r = J.result({ e: entry(), t });
  near(r.ret, 10 - 0.585);
  assert.equal(r.excess, null);
  const s = J.stats([{ e: entry(), t }], 1);
  assert.deepEqual([s.n, s.compared, s.beat, s.market], [1, 0, null, null]);
});

test("costs follow the kind of security", () => {
  assert.deepEqual(["2330", "0050", "00679B"].map(J.cost), [0.585, 0.385, 0.285]);
});

test("stats: net of costs, median, and archived records still count", () => {
  const rows = [row([10], [2]), row([0.5], [2]), row([-20], [-30], { archived: true }), row([])];
  const s = J.stats(rows, 1);
  assert.equal(s.n, 3);
  near(s.avg, -9.5 / 3 - 0.585);
  near(s.median, 0.5 - 0.585);
  near(s.win, 100 / 3); // +0.5% 扣成本後是賠的
  near(s.beat, 200 / 3);
  near(s.excess, (8 - 1.5 + 10) / 3);
  assert.equal(s.few, true);
  assert.equal(J.stats([], 5).avg, null);
});

test("byTag counts a record once under each of its tags", () => {
  const out = J.byTag([row([4], [0], { tags: ["突破", "籌碼"] }), row([2], [0], { tags: ["突破"] }), row([1], [0])], 1);
  assert.deepEqual(out.map((o) => [o.tag, o.compared]), [["突破", 2], ["籌碼", 1], ["未分類", 1]]);
  near(out[0].excess, 3);
});

test("averagePath compares the same records on both lines", () => {
  const p = J.averagePath([row([1, 3], [1, 1]), row([3, 5], [0, 2]), row([99], [99])], 2);
  assert.deepEqual(p, { n: 2, mine: [0, 2, 4], market: [0, 0.5, 1.5] });
  assert.equal(J.averagePath([], 5), null);
});

test("due lists the latest finished horizon until it is reviewed", () => {
  const long = Array(21).fill(0);
  assert.deepEqual(J.due([row(long)]).map((d) => d.day), [20]);
  assert.equal(J.due([row(long, long, { notes: [{ day: 5 }, { day: null }] })]).length, 1);
  assert.equal(J.due([row(long, long, { notes: [{ day: 20 }] })]).length, 0);
  assert.equal(J.due([row(long, long, { archived: true }), row([1, 2, 3, 4])]).length, 0);
});

test("snapshot uses only same-day signals and index", () => {
  const history = [bar(D[0], 100, 100), bar(D[1], 95, 99)];
  const index = [{ date: "115/12/31", index: 100 }, { date: "116/01/04", index: 110 }];
  const s = J.snapshot({ history, signals: { date: D[1], now: ["vcp"] }, index, events: [[D[1], 0.9]] });
  assert.deepEqual(s, { date: D[1], close: 99, change_pct: 10, signals: ["vcp"], index: 110, index_vs_ma20: null, index_vs_ma60: null });
  const late = J.snapshot({ history, signals: { date: D[0], now: ["vcp"] }, index: index.slice(0, 1) });
  assert.deepEqual([late.signals, late.index, late.change_pct], [[], null, -1]);
  assert.equal(J.snapshot({ history: [] }), null);
});

test("client explains refusals", async () => {
  const reply = (status, body) => J.client({ API_BASE: "https://x", sessionFetch: async () => ({ ok: status < 400, status, json: async () => body }) });
  await assert.rejects(reply(409, { error: "journal_locked" }).edit("1", {}), (e) => e.status === 409 && /只能追記/.test(e.message));
  await assert.rejects(reply(401, {}).list(), /請先登入/);
  assert.deepEqual(await reply(200, { items: [1] }).list(), [1]);
  assert.equal(await reply(204).remove("1"), null);
});
