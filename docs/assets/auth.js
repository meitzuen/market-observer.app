(function (root) {
  "use strict";

  // Member session helper. Signing in is a full-page trip through the backend's
  // Google login, which sets an HttpOnly session cookie on the API domain. Page
  // scripts never see that cookie; they only keep a hint of who is signed in, so
  // visitors who never signed in cost no request and the header can draw at once.
  // The hint grants nothing: the backend checks the cookie on every request.
  // Loaded as window.UIAuth.

  const API_BASE = "https://market.smallplum.xyz";
  const AUTH_BASE = API_BASE + "/api/mktobs/auth";
  const HINT_KEY = "mktobs_member"; // {email, admin}
  const PENDING_KEY = "mktobs_login_pending"; // set while away at Google
  const SAFE_METHODS = /^(GET|HEAD|OPTIONS)$/i;

  const defaultFetch = (...a) => root.fetch(...a);
  const listeners = [];
  let cache = null; // Promise of me(), cleared on logout / failure / force

  // ---- storage (blocked storage just means "not signed in") ------------------

  function read(area, key) {
    try {
      return root[area].getItem(key);
    } catch (e) {
      return null;
    }
  }

  function write(area, key, value) {
    try {
      if (value == null) root[area].removeItem(key);
      else root[area].setItem(key, value);
    } catch (e) {}
  }

  // Who was signed in at the last check, or null.
  function hint() {
    try {
      const m = JSON.parse(read("localStorage", HINT_KEY));
      return m && typeof m.email === "string" ? { email: m.email, admin: m.admin === true } : null;
    } catch (e) {
      return null;
    }
  }

  function setHint(m) {
    const before = JSON.stringify(hint());
    write("localStorage", HINT_KEY, m ? JSON.stringify({ email: String(m.email || ""), admin: m.admin === true }) : null);
    if (JSON.stringify(hint()) !== before) listeners.forEach((f) => f());
  }

  // ---- session -------------------------------------------------------------

  // {id, email, admin, paid} when signed in, null when not. Throws (with .status)
  // when the backend cannot answer. Asks the backend only if this browser has
  // signed in before or has just come back from Google.
  function me(opts) {
    const o = opts || {};
    if (cache && !o.force) return cache;
    const pending = read("sessionStorage", PENDING_KEY);
    if (!o.force && !pending && !hint()) return Promise.resolve(null);
    const f = o.fetchImpl || defaultFetch;
    const p = (async () => {
      const res = await f(AUTH_BASE + "/me", { credentials: "include" });
      if (res.status !== 401 && !res.ok) {
        const err = new Error("HTTP " + res.status);
        err.status = res.status;
        throw err;
      }
      const m = res.status === 401 ? null : await res.json();
      write("sessionStorage", PENDING_KEY, null);
      if (cache === p) setHint(m); // a logout or newer check meanwhile wins
      return m;
    })();
    cache = p;
    // A failure must not stick: the next call (e.g. Retry) fetches again.
    p.catch(() => {
      if (cache === p) cache = null;
    });
    return p;
  }

  async function isAdmin(opts) {
    try {
      const m = await me(opts);
      return !!(m && m.admin);
    } catch (e) {
      return false;
    }
  }

  // The current address without the error a refused login left on it.
  function cleanUrl(href) {
    const u = new URL(href);
    u.searchParams.delete("auth_error");
    return u.href;
  }

  // Leaves for Google and comes back to this page.
  function login(deps) {
    const go = (deps && deps.redirect) || ((u) => root.location.assign(u));
    write("sessionStorage", PENDING_KEY, "1");
    go(AUTH_BASE + "/google/login?next=" + encodeURIComponent(cleanUrl(root.location.href)));
  }

  // Ends the session on the server; `all` ends it on every device. Throws when
  // the server did not confirm, because the cookie would still be valid.
  async function logout(opts) {
    const o = opts || {};
    const f = o.fetchImpl || defaultFetch;
    const res = await f(AUTH_BASE + (o.all ? "/logout-all" : "/logout"), {
      method: "POST",
      credentials: "include",
      headers: { "X-Requested-With": "mktobs" },
    });
    // 401: the session was already gone.
    if (!res.ok && res.status !== 401) throw new Error("HTTP " + res.status);
    cache = null;
    setHint(null);
  }

  // Calls `f` whenever the signed-in member changes.
  function onChange(f) {
    listeners.push(f);
  }

  // ---- API calls -----------------------------------------------------------

  // fetch that carries the session cookie. Writes also carry the header the
  // backend requires against cross-site requests.
  function sessionFetch(url, init, fetchImpl) {
    const opts = Object.assign({}, init, { credentials: "include" });
    if (!SAFE_METHODS.test(opts.method || "GET")) {
      opts.headers = Object.assign({}, opts.headers, { "X-Requested-With": "mktobs" });
    }
    return (fetchImpl || defaultFetch)(url, opts);
  }

  // For admin tools: like sessionFetch, but a 401 sends the user to /dashboard
  // to sign in again (the response is still returned).
  async function apiFetch(url, init, deps) {
    const d = deps || {};
    const redirect = d.redirect || ((u) => root.location.assign(u));
    const res = await sessionFetch(url, init, d.fetchImpl);
    if (res.status === 401) {
      cache = null;
      setHint(null);
      redirect("/dashboard");
    }
    return res;
  }

  const api = { API_BASE, AUTH_BASE, hint, me, isAdmin, login, logout, onChange, cleanUrl, sessionFetch, apiFetch };
  // Left by the previous sign-in method; nothing reads it any more.
  write("localStorage", "mktobs_id_token", null);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.UIAuth = api;
})(typeof window !== "undefined" ? window : globalThis);
