const test = require("node:test");
const assert = require("node:assert/strict");
const { gateContent, isFresh, loginErrorText } = require("../../../docs/assets/account.js");

const chips = { name: "籌碼", desc: "說明" };

test("the prompt offers a login only when it can work", () => {
  assert.deepEqual(gateContent(401, true, chips), { title: "登入後查看籌碼", desc: "說明", login: true });
  assert.equal(gateContent(401, null, chips).login, true); // unknown: let them try
  assert.equal(gateContent(401, false, chips).login, false);
  assert.match(gateContent(401, false, chips).desc, /還沒有開放註冊/);
  assert.equal(gateContent(403, true, chips).login, false);
  assert.match(gateContent(403, true, chips).title, /付費/);
});

test("a remembered signup state expires after five minutes", () => {
  assert.equal(isFresh(null, 0), false);
  assert.equal(isFresh({ signup_open: true, at: 1000 }, 1000 + 299999), true);
  assert.equal(isFresh({ signup_open: true, at: 1000 }, 1000 + 300000), false);
  assert.equal(isFresh({ signup_open: true, at: 5000 }, 1000), false); // clock moved back
});

test("each reason for a failed login has its own explanation; unknown ones get the general one", () => {
  const texts = ["cancelled", "google_failed", "forbidden"].map(loginErrorText);
  assert.equal(new Set(texts).size, 3);
  assert.equal(loginErrorText("<b>"), texts[2]);
});
