const test = require("node:test");
const assert = require("node:assert/strict");
const E = require("../../../docs/assets/stock-events.js");
const C = require("../../../docs/assets/econ-calendar.js");

const events = [
  { id: "2330", name: "台積電", market: "twse", type: "exdiv", date: "2027-01-05", note: "除息：現金 6 元" },
  { id: "2330", name: "台積電", market: "twse", type: "short", date: "2026-12-20", end: "2026-12-29", note: "除息" },
  { id: "2330", name: "台積電", market: "twse", type: "daytrade", date: "2026-12-01", end: "2026-12-05", note: "" },
  { id: "5536", name: "聖暉*", market: "tpex", type: "exdiv", date: "2027-01-11", note: "除息，金額未公告" },
];

test("upcoming keeps events that have not ended, nearest first", () => {
  assert.deepEqual(E.upcomingFor(events, "2330", "2026-12-28").map((e) => e.type), ["short", "exdiv"]);
});

test("calendar events only cover held stocks and are valid calendar rows", () => {
  const evs = E.calendarEvents({ events }, ["5536", "2330"]);
  assert.equal(evs.length, 4);
  assert.ok(evs.every((e) => C.CATS[e.category]));
  assert.equal(evs[0].title, "2330 台積電 除息");
  assert.equal(E.calendarEvents({ events }, []).length, 0);
  assert.ok(!C.API_CATS.includes("hold"));
});

test("held ids survive missing or broken storage", () => {
  const st = (v) => ({ localStorage: { getItem: () => v } });
  assert.deepEqual(E.heldIds(st('[{"stockId":"2330"},{"stockId":"2330"},{}]')), ["2330"]);
  assert.deepEqual(E.heldIds(st(null)), []);
  assert.deepEqual(E.heldIds(st("{oops")), []);
  assert.deepEqual(E.heldIds({ get localStorage() { throw new Error("blocked"); } }), []);
});

test("titles are escaped and missing growth is a dash", () => {
  assert.match(E.newsHtml([{ date: "2026-12-27", time: "07:00", title: "<img src=x>" }]), /&lt;img/);
  assert.match(E.revenueHtml([{ month: "2026-11", value: 561906541, mom: -4.26, yoy: null, ytd: 45.29 }]), /5,619\.1[\s\S]*−4\.3%[\s\S]*—/);
});

test("heldIds uses the account's list only for the member who is signed in", () => {
  const win = (o) => ({ localStorage: { getItem: (k) => (k in o ? JSON.stringify(o[k]) : null) } });
  const local = { portfolio_holdings: [{ stockId: "2330" }], portfolio_account: { email: "a@x", ids: ["2317"] } };
  const { heldIds } = require("../../../docs/assets/stock-events.js");
  assert.deepEqual(heldIds(win({ ...local, mktobs_member: { email: "a@x" } })), ["2317"]);
  assert.deepEqual(heldIds(win({ ...local, mktobs_member: { email: "b@x" } })), ["2330"]);
  assert.deepEqual(heldIds(win(local)), ["2330"]);
});
