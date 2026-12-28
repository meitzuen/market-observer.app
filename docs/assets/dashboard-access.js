(function () {
  "use strict";

  // Dashboard card for who may use which feature, and whether visitors may sign
  // up. Loaded as window.AccessEditor; open() after sign-in.

  const $ = (id) => document.getElementById(id);
  const LEVELS = [["public", "公開"], ["login", "登入"], ["paid", "付費"]];
  let saved = null;
  let draft = null;

  // {signup_open, features: {key: level}}, the shape the API saves.
  const toDraft = (a) => ({
    signup_open: a.signup_open,
    features: Object.fromEntries(Object.entries(a.features).map(([k, f]) => [k, f.level])),
  });

  function status(msg, err) {
    const el = $("acc-status");
    el.textContent = msg; // text, never HTML
    el.classList.toggle("err", !!err);
  }

  function warnings() {
    const levels = Object.values(draft.features);
    const out = [];
    if (!draft.signup_open && levels.some((l) => l !== "public")) out.push("註冊還沒開放，設成「登入」或「付費」的功能目前只有你看得到。");
    if (draft.signup_open && levels.includes("paid")) out.push("網站還不能收費，設成「付費」的功能會員也用不了。");
    if (draft.signup_open && !saved.signup_open) out.push("開放後任何人都能用 Google 帳戶加入，請先準備好隱私權說明。");
    return out;
  }

  function render() {
    $("acc-signup").checked = draft.signup_open;
    const box = $("acc-features");
    box.textContent = "";
    for (const [key, f] of Object.entries(saved.features)) {
      const label = document.createElement("label");
      label.textContent = f.label;
      const select = document.createElement("select");
      LEVELS.forEach(([value, text]) => select.append(new Option(text, value, false, value === draft.features[key])));
      select.addEventListener("change", () => {
        draft.features[key] = select.value;
        refresh();
      });
      label.append(select);
      box.append(label);
    }
    refresh();
  }

  function refresh() {
    const dirty = JSON.stringify(draft) !== JSON.stringify(toDraft(saved));
    $("acc-save").disabled = !dirty;
    $("acc-revert").disabled = !dirty;
    $("acc-warning").textContent = warnings().join("");
    status(dirty ? "尚未儲存" : "");
  }

  async function open() {
    $("access").hidden = false;
    $("acc-controls").disabled = true;
    $("acc-retry").hidden = true;
    status("載入中…");
    try {
      const res = await fetch(Account.ACCESS_URL, { credentials: "omit" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      saved = await res.json();
      draft = toDraft(saved);
      render();
      $("acc-controls").disabled = false;
    } catch (e) {
      status("無法讀取目前的設定（" + e.message + "）", true);
      $("acc-retry").hidden = false;
    }
  }

  async function save() {
    $("acc-controls").disabled = true;
    status("儲存中…");
    try {
      const res = await UIAuth.apiFetch(Account.ACCESS_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      saved = await res.json();
      draft = toDraft(saved);
      Account.saveAccess(saved.signup_open);
      render();
      status("已儲存，訪客最慢約一小時後看到登入按鈕的變化");
    } catch (e) {
      status("儲存失敗（" + e.message + "），請稍後再試", true);
    } finally {
      $("acc-controls").disabled = false;
    }
  }

  $("acc-signup").addEventListener("change", (e) => {
    draft.signup_open = e.target.checked;
    refresh();
  });
  $("acc-save").addEventListener("click", save);
  $("acc-revert").addEventListener("click", () => {
    draft = toDraft(saved);
    render();
  });
  $("acc-retry").addEventListener("click", open);

  window.AccessEditor = { open };
})();
