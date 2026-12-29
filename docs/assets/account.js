(function (root) {
  "use strict";

  // Member sign-in UI: the header button and account menu, the prompt shown in
  // place of a feature that needs signing in, and the notice after a refused
  // login. shell.js loads this (after auth.js) on every page and draws the header
  // button itself, so the header does not jump. Loaded as window.Account.

  const ACCESS_URL = "https://market.smallplum.xyz/api/mktobs/access";
  const ACCESS_KEY = "mktobs_access"; // {signup_open, at}
  const ACCESS_TTL_MS = 300000;

  const esc = (v) =>
    String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // ---- pure helpers (unit-tested) ------------------------------------------

  // What to show for a refused feature. `status` is the API's answer: 401 needs a
  // member, 403 needs a paid plan. `signupOpen` is null when it is not known.
  function gateContent(status, signupOpen, feature) {
    if (status === 403) {
      return { title: "這項功能需要付費方案", desc: "付費方案目前還沒有開放。", login: false };
    }
    if (signupOpen === false) {
      return { title: `${feature.name}僅限會員使用`, desc: "目前還沒有開放註冊。", login: false };
    }
    return { title: `登入後查看${feature.name}`, desc: feature.desc, login: true };
  }

  // Why the backend sent someone back without signing them in.
  function loginErrorText(reason) {
    if (reason === "cancelled") return "你取消了 Google 登入。";
    if (reason === "google_failed") return "網站無法向 Google 確認你的帳號，請稍後再試。";
    return "這個 Google 帳號目前無法登入。可能是還沒開放註冊，或帳號已停用。";
  }

  const isFresh = (saved, now) => !!saved && typeof saved.at === "number" && now - saved.at >= 0 && now - saved.at < ACCESS_TTL_MS;

  const api = { ACCESS_URL, gateContent, loginErrorText, isFresh };

  // ---- DOM (browser only) ---------------------------------------------------

  if (typeof document !== "undefined") {
    const UIAuth = root.UIAuth;

    const GOOGLE_ICON =
      '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
    const googleButtonHtml = () =>
      `<button class="google-btn" type="button" data-google-login>${GOOGLE_ICON}<span>使用 Google 帳戶登入</span></button>`;

    // ---- is signing up open? -------------------------------------------------

    function readAccess() {
      try {
        return JSON.parse(localStorage.getItem(ACCESS_KEY));
      } catch (e) {
        return null;
      }
    }

    function saveAccess(signupOpen) {
      try {
        localStorage.setItem(ACCESS_KEY, JSON.stringify({ signup_open: signupOpen, at: Date.now() }));
      } catch (e) { /* storage blocked: asked again on the next page */ }
    }

    // true / false, or null when the API cannot be reached.
    let asking = null;
    function signupOpen() {
      const saved = readAccess();
      if (isFresh(saved, Date.now())) return Promise.resolve(saved.signup_open === true);
      if (!asking) {
        asking = fetch(ACCESS_URL, { credentials: "omit" })
          .then((r) => {
            if (!r.ok) throw new Error("HTTP " + r.status);
            return r.json();
          })
          .then((a) => {
            saveAccess(a.signup_open === true);
            return a.signup_open === true;
          })
          .catch(() => null)
          .finally(() => { asking = null; });
      }
      return asking;
    }

    // ---- prompt in place of a feature ------------------------------------------

    // Decorative bars behind the prompt, not data.
    const bars = Array.from({ length: 44 }, (_, i) => {
      const v = Math.sin(i * 0.7) * 22 + Math.cos(i * 1.9) * 14;
      return `<rect x="${i * 18 + 4}" width="11" y="${(v > 0 ? 60 - v : 60).toFixed(1)}" height="${(Math.abs(v) + 3).toFixed(1)}" fill="${v > 0 ? "var(--up)" : "var(--down)"}"/>`;
    }).join("");

    // Fills `el` when an API answered `status` 401 or 403.
    // feature: {name: "籌碼", desc: "法人買賣超…"}.
    async function gate(el, status, feature) {
      // The header may still show a member whose session has ended.
      if (status === 401 && UIAuth.hint()) UIAuth.me({ force: true }).catch(() => {});
      const mark = (el.gateMark = {});
      const c = gateContent(status, status === 401 ? await signupOpen() : null, feature);
      if (el.gateMark !== mark) return;
      el.innerHTML =
        `<div class="gate"><svg class="gate-art" viewBox="0 0 800 120" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>` +
        `<div class="gate-body"><strong>${esc(c.title)}</strong><p>${esc(c.desc)}</p>${c.login ? googleButtonHtml() : ""}</div></div>`;
    }

    // The prompt shell.js puts over a page that needs signing in.
    function fillPageGate() {
      const el = document.querySelector(".page-gate");
      if (!el) return;
      gate(el.querySelector(".card"), 401, { name: el.dataset.name, desc: "使用 Google 帳戶免費登入，登入後會回到這一頁。" });
    }

    // ---- account menu -----------------------------------------------------------

    const avatar = () => document.querySelector("[data-account-menu]");

    function closeMenu(returnFocus) {
      const menu = document.getElementById("account-menu");
      if (!menu) return;
      menu.remove();
      const b = avatar();
      if (!b) return;
      b.setAttribute("aria-expanded", "false");
      if (returnFocus) b.focus();
    }

    function openMenu(button) {
      const m = UIAuth.hint();
      if (!m) return;
      const menu = document.createElement("div");
      menu.id = "account-menu";
      menu.className = "account-menu";
      menu.innerHTML =
        `<div class="account-head"><span class="account-avatar" aria-hidden="true">${esc(m.email.charAt(0).toUpperCase())}</span><span>${esc(m.email)}</span></div>` +
        (m.admin ? '<a href="dashboard">管理後台</a>' : "") +
        '<button type="button" data-logout="one">登出</button>' +
        '<button type="button" data-logout="all">登出所有裝置</button>' +
        '<p class="account-error" role="alert" hidden></p>';
      button.setAttribute("aria-expanded", "true");
      button.parentElement.append(menu);
    }

    async function logout(button) {
      const menu = button.closest(".account-menu");
      menu.querySelectorAll("button").forEach((b) => { b.disabled = true; });
      try {
        await UIAuth.logout({ all: button.dataset.logout === "all" });
        location.reload(); // members-only content must not stay on screen
      } catch (e) {
        menu.querySelectorAll("button").forEach((b) => { b.disabled = false; });
        const p = menu.querySelector(".account-error");
        p.textContent = "登出沒有成功，請再試一次。";
        p.hidden = false;
      }
    }

    document.addEventListener("click", (e) => {
      if (e.target.closest("[data-google-login]")) return UIAuth.login();
      const out = e.target.closest("[data-logout]");
      if (out) return logout(out);
      const b = e.target.closest("[data-account-menu]");
      if (b) return b.getAttribute("aria-expanded") === "true" ? closeMenu(false) : openMenu(b);
      if (!e.target.closest(".account-menu")) closeMenu(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeMenu(true);
    });

    // ---- after coming back from Google ---------------------------------------

    function showLoginError() {
      const reason = new URLSearchParams(location.search).get("auth_error");
      if (reason === null) return;
      history.replaceState(history.state, "", UIAuth.cleanUrl(location.href));
      const el = document.createElement("div");
      el.className = "banner banner-warn";
      el.setAttribute("role", "alert");
      el.setAttribute("data-login-error", "");
      el.innerHTML =
        `<span>登入沒有完成。${loginErrorText(reason)}</span><button type="button" class="banner-close" aria-label="關閉">✕</button>`;
      el.querySelector("button").addEventListener("click", () => el.remove());
      document.getElementById("site-header").insertAdjacentElement("afterend", el);
    }

    Object.assign(api, { googleButtonHtml, signupOpen, saveAccess, gate, fillPageGate });

    UIAuth.onChange(() => {
      closeMenu(false);
      root.Shell.refreshAccount();
    });
    showLoginError();
    UIAuth.me().catch(() => { /* API down: keep showing the last known member */ });
    fillPageGate();
  }

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.Account = api;
})(typeof window !== "undefined" ? window : globalThis);
