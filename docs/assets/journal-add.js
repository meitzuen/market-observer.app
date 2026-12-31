// 「記一檔」表單，以及選股、策略列表裡每檔股票旁的「＋」。shell.js 在登入後載入；
// 日誌頁和個股頁自己載入。任何帶 data-journal-add="代號" 的按鈕都會打開表單。
(function (root) {
  "use strict";

  const TAGS = ["突破", "回測月線", "爆量長紅", "籌碼", "基本面", "題材"];
  const TAGS_KEY = "mktobs_journal_tags"; // 自己加過的分類
  const SRC = document.currentScript.src;
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const listeners = [];

  const CSS =
    ".jr-add{width:24px;height:24px;margin-left:6px;padding:0;border:1px solid var(--border-strong);border-radius:6px;background:none;color:var(--text-muted);font:600 14px/1 var(--font);cursor:pointer;vertical-align:middle}" +
    ".jr-add:hover{color:var(--accent);border-color:var(--accent)}" +
    ".jr-dlg{width:min(480px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow:auto;padding:var(--s5);border:1px solid var(--border-strong);border-radius:var(--radius-lg);background:var(--surface);color:var(--text)}" +
    ".jr-dlg::backdrop{background:#030711bf}.jr-dlg h2{margin:0;font-size:18px}.jr-dlg form{display:grid;gap:14px;min-width:0}.jr-dlg form>*{min-width:0}" +
    ".jr-dlg label,.jr-dlg legend{font-size:13px;color:var(--text-muted)}.jr-dlg fieldset{margin:0;padding:0;border:0}" +
    ".jr-dlg textarea,.jr-dlg input{display:block;width:100%;margin-top:6px;padding:10px;border:1px solid var(--border-strong);border-radius:var(--radius);background:var(--surface-2);color:var(--text);font:16px/1.5 var(--font)}.jr-dlg textarea{min-height:96px;resize:vertical}" +
    ".jr-snap{padding:10px 12px;border-radius:var(--radius);background:var(--surface-2);font-size:13px;overflow-wrap:anywhere}.jr-snap p{margin:2px 0}.jr-snap b{font-family:var(--font-num)}" +
    ".jr-tags{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.jr-tags .chip{min-height:36px}.jr-newtag{display:flex;gap:6px;margin-top:8px}.jr-newtag input{margin:0;padding:6px 10px}.jr-newtag .btn{flex:none}" +
    ".jr-hits{display:grid;gap:4px;margin-top:6px}.jr-hits .btn{justify-content:flex-start;min-height:40px}" +
    ".jr-acts{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}.jr-acts .btn{min-height:44px}.jr-err{margin:0;color:var(--warn);font-size:13px}.jr-err:empty{display:none}" +
    ".jr-toast{position:fixed;left:50%;bottom:24px;z-index:400;max-width:calc(100vw - 24px);padding:10px 16px;border-radius:var(--radius);background:var(--surface);box-shadow:var(--shadow-pop);transform:translateX(-50%)}" +
    "@media(max-width:760px){.jr-add{width:32px;height:32px}}";

  function style() {
    if (document.getElementById("journal-add-css")) return;
    const s = document.createElement("style");
    s.id = "journal-add-css";
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function script(name, file) {
    if (root[name]) return Promise.resolve(root[name]);
    return new Promise((ok, fail) => {
      const s = document.createElement("script");
      s.src = new URL(file, SRC).href;
      s.onload = () => ok(root[name]);
      s.onerror = () => fail(new Error("載入失敗"));
      document.head.appendChild(s);
    });
  }
  const journal = () => script("Journal", "journal.js?v=journal1");

  const loading = {};
  let failures = 0;
  // 讀不到就回 null；404 是真的沒有這份資料，其他錯誤下次再試
  const data = (p) => (loading[p] ||= root.UIData.loadJSON(root.UIData.dataUrl(p)).catch((e) => {
    if (e.status !== 404) {
      failures++;
      delete loading[p];
    }
    return null;
  }));

  // stock_info 的市場別可能過時（例如剛上市），找不到就試另一個市場
  async function history(id, info) {
    const markets = info && info.type === "tpex" ? ["tpex", "twse"] : ["twse", "tpex"];
    for (const market of markets) {
      const rows = await data(`${market}/stock_history/${id}.json`);
      if (Array.isArray(rows) && rows.length) return { market, rows };
    }
    return { market: markets[0], rows: [] };
  }

  const own = (o, k) => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);

  async function takeSnapshot(id) {
    const [J, S, all] = await Promise.all([journal(), script("StockSignals", "stock-signals.js?v=signals1"), data("stock_info.json")]);
    const info = own(all, id);
    const { market, rows } = await history(id, info);
    const [sig, index, adj] = await Promise.all([data(`${market}/stock_signals.json`), data(`${market}/index_history.json`), data(`${market}/adj_factor.json`)]);
    const signals = sig && Array.isArray(sig.dates) ? { date: sig.dates[sig.dates.length - 1], now: S.collect(sig, id).now } : null;
    return J.snapshot({ history: rows, signals, index, events: own(adj && adj.events, id) });
  }

  function snapshotHtml(s, missing) {
    if (!s) return `<p>${missing || "查無這檔的股價，只會記下理由。"}</p>`;
    const pct = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(2) + "%";
    const names = s.signals.map((k) => (root.StockSignals && root.StockSignals.STRATEGIES[k] ? root.StockSignals.STRATEGIES[k].name : k));
    const ma = [["月線", s.index_vs_ma20], ["季線", s.index_vs_ma60]].filter((x) => x[1] != null).map(([n, v]) => `${v >= 0 ? "高於" : "低於"}${n} ${Math.abs(v).toFixed(1)}%`);
    return (
      `<p><b>${esc(s.date)}</b>　收盤 <b>${s.close == null ? "—" : s.close.toLocaleString("en-US")}</b>${s.change_pct == null ? "" : `　漲跌 <b>${pct(s.change_pct)}</b>`}</p>` +
      `<p>策略訊號：${names.length ? names.map(esc).join("、") : "沒有符合的"}</p>` +
      `<p>大盤：${s.index == null ? "當天指數還沒公布" : `<b>${s.index.toLocaleString("en-US")}</b>${ma.length ? "　" + ma.join("、") : ""}`}</p>`
    );
  }

  const readTags = () => {
    try {
      const v = JSON.parse(localStorage.getItem(TAGS_KEY));
      return Array.isArray(v) ? v.filter((t) => typeof t === "string") : [];
    } catch (e) {
      return [];
    }
  };
  function rememberTags(tags) {
    const mine = [...new Set([...tags.filter((t) => !TAGS.includes(t)), ...readTags()])].slice(0, 12);
    try {
      localStorage.setItem(TAGS_KEY, JSON.stringify(mine));
    } catch (e) { /* 瀏覽器不讓存：下次重打就好 */ }
  }

  function toast(html) {
    document.querySelectorAll(".jr-toast").forEach((e) => e.remove());
    const el = document.createElement("div");
    el.className = "jr-toast";
    el.setAttribute("role", "status");
    el.innerHTML = html;
    document.body.append(el);
    setTimeout(() => el.remove(), 6000);
  }

  function dialog(html) {
    style();
    const d = document.createElement("dialog");
    d.className = "jr-dlg";
    d.innerHTML = html;
    document.body.append(d);
    d.addEventListener("close", () => d.remove());
    d.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) d.close(); });
    d.showModal();
    return d;
  }

  // 送出表單：等待時鎖住按鈕，失敗把原因留在表單上，不清掉已經打的字
  function submit(d, work) {
    const form = d.querySelector("form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const b = form.querySelector('[type="submit"]');
      const err = form.querySelector(".jr-err");
      err.textContent = "";
      b.disabled = true;
      try {
        await work();
        d.close();
      } catch (x) {
        err.textContent = x.message;
        if (x.status === 401 && root.Account) err.insertAdjacentHTML("beforeend", root.Account.googleButtonHtml());
        b.disabled = false;
      }
    });
  }

  // 新增（id 可省略，由使用者搜尋）或修改 entry
  async function open({ id, entry } = {}) {
    const J = await journal();
    let stock = entry ? { id: entry.stock_id, name: entry.stock_name } : id ? { id, name: "" } : null;
    let snap = entry ? Promise.resolve(entry.snapshot) : null;
    const chosen = new Set(entry ? entry.tags : []);
    const d = dialog(
      `<form novalidate><h2 id="jr-title"></h2><div id="jr-find"${stock ? " hidden" : ""}><label>股票代號或名稱<input id="jr-stock" autocomplete="off" maxlength="20"></label><div class="jr-hits"></div></div>` +
      `<div class="jr-snap" hidden></div><label>為什麼記它<textarea id="jr-reason" maxlength="1000" placeholder="例如：外資連買五天，股價守在月線上"></textarea></label>` +
      `<fieldset><legend>理由分類（可複選，回顧時會分開統計）</legend><div class="jr-tags"></div><div class="jr-newtag"><input id="jr-tag" maxlength="20" placeholder="自訂分類" aria-label="自訂分類"><button type="button" class="btn" data-newtag>加分類</button></div></fieldset>` +
      `<p class="jr-err" role="alert"></p><div class="jr-acts"><button type="button" class="btn" data-close>取消</button><button type="submit" class="btn btn-primary">${entry ? "儲存" : "加入日誌"}</button></div></form>`,
    );
    d.setAttribute("aria-labelledby", "jr-title");
    const $ = (s) => d.querySelector(s);
    const title = () => { $("#jr-title").textContent = (entry ? "修改：" : "記一檔") + (stock ? `${entry ? "" : "："}${stock.name} ${stock.id}` : ""); };
    const drawTags = () => {
      $(".jr-tags").innerHTML = [...new Set([...TAGS, ...readTags(), ...chosen])].map((t) => `<button type="button" class="chip${chosen.has(t) ? " active" : ""}" aria-pressed="${chosen.has(t)}" data-tag="${esc(t)}">${esc(t)}</button>`).join("");
    };
    async function pick(s) {
      stock = s;
      $("#jr-find").hidden = true;
      const box = $(".jr-snap");
      box.hidden = false;
      box.innerHTML = "<p>讀取當天股價與訊號…</p>";
      title();
      if (!entry) {
        snap = takeSnapshot(s.id).catch(() => null);
        const info = own(await data("stock_info.json"), s.id);
        if (info && info.name) { stock.name = info.name; title(); }
      }
      const v = await snap;
      box.innerHTML = (entry ? "" : "<p>自動記下，不用填</p>") + snapshotHtml(v, entry && "加入時沒有股價資料。");
    }
    title();
    drawTags();
    if (entry) $("#jr-reason").value = entry.reason;
    if (stock) { pick(stock); $("#jr-reason").focus(); }

    $("#jr-stock").addEventListener("input", async () => {
      const q = $("#jr-stock").value;
      const hits = root.Shell.searchStocks(q, await data("stock_info.json"), 6);
      if (q !== $("#jr-stock").value) return;
      $(".jr-hits").innerHTML = hits.map((h) => `<button type="button" class="btn" data-pick="${esc(h.id)}">${esc(h.id)} ${esc(h.name)}</button>`).join("");
    });
    const addTag = () => {
      const t = $("#jr-tag").value.trim();
      if (!t) return;
      chosen.add(t);
      $("#jr-tag").value = "";
      drawTags();
    };
    for (const [input, act] of [["#jr-stock", () => { const b = $("[data-pick]"); if (b) b.click(); }], ["#jr-tag", addTag]]) {
      $(input).addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.isComposing) return;
        e.preventDefault();
        act();
      });
    }
    d.addEventListener("click", (e) => {
      const hit = e.target.closest("[data-pick]");
      if (hit) { pick({ id: hit.dataset.pick, name: "" }); $("#jr-reason").focus(); }
      const t = e.target.closest("[data-tag]");
      if (t) {
        if (!chosen.delete(t.dataset.tag)) chosen.add(t.dataset.tag);
        drawTags();
        d.querySelector(`[data-tag="${CSS_ESC(t.dataset.tag)}"]`).focus();
      }
      if (e.target.closest("[data-newtag]")) addTag();
    });
    submit(d, async () => {
      addTag(); // 打了分類但沒按「加分類」
      const reason = $("#jr-reason").value.trim();
      if (!stock) throw new Error("請先選一檔股票。");
      if (!reason) throw new Error("請寫下理由，之後回顧才知道當時在想什麼。");
      if (chosen.size > 10) throw new Error("分類最多 10 個。");
      const tags = [...chosen];
      const api = J.client(root.UIAuth);
      const saved = entry ? await api.edit(entry.id, { reason, tags }) : await api.add({ stock_id: stock.id, stock_name: stock.name, reason, tags, snapshot: await snap });
      rememberTags(tags);
      toast(entry ? "已更新" : `已記下 ${esc(stock.name || stock.id)}　<a href="journal">看選股日誌</a>`);
      listeners.forEach((f) => f(saved));
    });
  }
  const CSS_ESC = (v) => root.CSS.escape(v);

  // 追記或回顧。day＝滿幾日的回顧
  async function note(entry, { day = null, verdict = null } = {}) {
    const J = await journal();
    let v = verdict;
    const d = dialog(
      `<form novalidate><h2 id="jr-title">${day ? `滿 ${day} 日回顧` : "追記"}：${esc(entry.stock_name)} ${esc(entry.stock_id)}</h2><div class="jr-snap"><p>當初的理由</p><p>${esc(entry.reason)}</p></div>` +
      `<fieldset><legend>理由還成立嗎？</legend><div class="jr-tags">${[["holds", "成立"], ["broken", "不成立"]].map(([k, t]) => `<button type="button" class="chip" data-verdict="${k}">${t}</button>`).join("")}</div></fieldset>` +
      `<label>想補充什麼<textarea id="jr-note" maxlength="1000"></textarea></label><p class="jr-err" role="alert"></p><div class="jr-acts"><button type="button" class="btn" data-close>取消</button><button type="submit" class="btn btn-primary">儲存</button></div></form>`,
    );
    d.setAttribute("aria-labelledby", "jr-title");
    const draw = () => d.querySelectorAll("[data-verdict]").forEach((b) => {
      b.classList.toggle("active", b.dataset.verdict === v);
      b.setAttribute("aria-pressed", b.dataset.verdict === v);
    });
    draw();
    d.addEventListener("click", (e) => {
      const b = e.target.closest("[data-verdict]");
      if (b) { v = v === b.dataset.verdict ? null : b.dataset.verdict; draw(); }
    });
    submit(d, async () => {
      const text = d.querySelector("#jr-note").value.trim();
      if (!text && !v) throw new Error("請選一個答案，或寫下補充。");
      const saved = await J.client(root.UIAuth).note(entry.id, { text, day, verdict: v });
      toast("已儲存");
      listeners.forEach((f) => f(saved));
    });
  }

  // ---- 列表裡的「＋」 ----

  const LINK = 'td a[href^="stock?id="]';
  function decorate() {
    for (const a of document.querySelectorAll(`main ${LINK}, .container ${LINK}`)) {
      const row = a.closest("tr");
      if (row.querySelector("[data-journal-add]")) continue;
      const id = new URL(a.href).searchParams.get("id");
      if (!/^[0-9A-Z]{4,10}$/.test(id || "")) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "jr-add";
      b.dataset.journalAdd = id;
      b.title = "記到選股日誌";
      b.setAttribute("aria-label", `把 ${id} 記到選股日誌`);
      b.textContent = "＋";
      a.after(b);
    }
  }

  function start() {
    style();
    let queued = false;
    const run = () => {
      queued = false;
      decorate();
    };
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(run);
    }).observe(document.body, { childList: true, subtree: true });
    decorate();
  }

  // capture：列表的整列可能另有點擊動作
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-journal-add]");
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    open({ id: b.dataset.journalAdd || undefined }).catch(() => toast("表單載入失敗，請稍後再試。"));
  }, true);

  root.JournalAdd = { open, note, start, data, failures: () => failures, own, history, snapshotHtml, toast, onChange: (f) => listeners.push(f) };
})(window);
