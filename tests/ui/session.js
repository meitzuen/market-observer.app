// Shared by specs that need a signed-in member. The session cookie belongs to the
// API domain and is HttpOnly, so tests set the hint auth.js keeps and mock /auth/me.

// The API is called with credentials, which browsers refuse together with "*".
const CORS = {
  "access-control-allow-origin": "http://127.0.0.1:4173",
  "access-control-allow-credentials": "true",
  "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
  "access-control-allow-headers": "content-type,x-requested-with",
};
const ADMIN = { email: "admin@example.com", admin: true };

async function signIn(page, member = ADMIN) {
  await page.addInitScript((m) => localStorage.setItem("mktobs_member", JSON.stringify(m)), member);
  await page.route(/\/api\/mktobs\/auth\/me/, (r) => r.fulfill({ headers: CORS, json: member }));
}

module.exports = { ADMIN, CORS, signIn };
