const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const file = require.resolve("../../../docs/assets/auth.js");
const area = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
// A fresh module with its own storage, as on a new page.
function load({ member, pending } = {}) {
  globalThis.localStorage = area();
  globalThis.sessionStorage = area();
  globalThis.location = { href: "https://observe.smallplum.xyz/stock?id=2330&auth_error=forbidden#chips" };
  localStorage.setItem("mktobs_id_token", "old");
  if (member) localStorage.setItem("mktobs_member", JSON.stringify(member));
  if (pending) sessionStorage.setItem("mktobs_login_pending", "1");
  delete require.cache[file];
  return require(file);
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const MEI = { id: "1", email: "a@example.com", admin: false, paid: false };

test("a visitor who never signed in costs no request; the old token is removed", async () => {
  const A = load();
  assert.equal(await A.me({ fetchImpl: () => assert.fail("no request expected") }), null);
  assert.equal(localStorage.getItem("mktobs_id_token"), null);
});

test("coming back from Google asks who it is, with the cookie, and remembers it", async () => {
  const A = load({ pending: true });
  let changed = 0;
  A.onChange(() => changed++);
  const m = await A.me({
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://market.smallplum.xyz/api/mktobs/auth/me");
      assert.equal(init.credentials, "include");
      return reply(200, MEI);
    },
  });
  assert.deepEqual(m, MEI);
  assert.deepEqual(A.hint(), { email: "a@example.com", admin: false });
  assert.equal(changed, 1);
  assert.equal(sessionStorage.getItem("mktobs_login_pending"), null);
});

test("an ended session clears the hint; an outage keeps it and can be retried", async () => {
  const A = load({ member: MEI });
  await assert.rejects(A.me({ fetchImpl: async () => reply(503) }), { status: 503 });
  assert.equal(A.hint().email, "a@example.com");
  assert.equal(await A.me({ fetchImpl: async () => reply(401) }), null);
  assert.equal(A.hint(), null);
});

test("login returns to the same page without the old error", () => {
  const A = load();
  let to = "";
  A.login({ redirect: (u) => { to = u; } });
  assert.equal(
    to,
    "https://market.smallplum.xyz/api/mktobs/auth/google/login?next=" +
      encodeURIComponent("https://observe.smallplum.xyz/stock?id=2330#chips"),
  );
  assert.equal(sessionStorage.getItem("mktobs_login_pending"), "1");
});

test("logout only forgets the member once the server confirmed", async () => {
  const A = load({ member: MEI });
  await assert.rejects(A.logout({ fetchImpl: async () => reply(500) }));
  assert.ok(A.hint());
  let sent;
  await A.logout({ all: true, fetchImpl: async (...a) => { sent = a; return reply(204); } });
  assert.match(sent[0], /\/logout-all$/);
  assert.equal(sent[1].headers["X-Requested-With"], "mktobs");
  assert.equal(A.hint(), null);
});

test("a slow answer from before the logout does not sign the member back in", async () => {
  const A = load({ member: MEI });
  let release;
  const slow = A.me({ fetchImpl: () => new Promise((r) => { release = () => r(reply(200, MEI)); }) });
  await A.logout({ fetchImpl: async () => reply(204) });
  release();
  await slow;
  assert.equal(A.hint(), null);
});

test("only writes carry the cross-site header; a 401 sends admins to sign in", async () => {
  const A = load({ member: MEI });
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push(init); return reply(url === "x" ? 200 : 401); };
  let to = "";
  await A.apiFetch("x", { credentials: "omit" }, { fetchImpl });
  await A.apiFetch("y", { method: "PUT", headers: { "Content-Type": "a" } }, { fetchImpl, redirect: (u) => { to = u; } });
  assert.deepEqual(seen, [
    { credentials: "include" },
    { method: "PUT", credentials: "include", headers: { "Content-Type": "a", "X-Requested-With": "mktobs" } },
  ]);
  assert.equal(to, "/dashboard");
  assert.equal(A.hint(), null);
});

test("shell.js loads the same versions the pages do", () => {
  const record = require("../asset-versions.json");
  const shell = fs.readFileSync(path.resolve(__dirname, "../../../docs/assets/shell.js"), "utf8");
  const refs = [...shell.matchAll(/"([a-z-]+\.js)\?v=([^"]+)"/g)];
  assert.equal(refs.length, 4);
  for (const [, name, v] of refs) assert.equal(v, record["assets/" + name].v, name);
});
