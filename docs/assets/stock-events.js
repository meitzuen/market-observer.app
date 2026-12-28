// 個股事件：即將到來的除權息、停券、停止先賣後買，加上月營收與重大訊息（個股頁）。
// 資料由 src/fetch_stock_events.py 每天累積到 R2 的 events/，來源是證交所與櫃買中心 OpenAPI。
// 經濟行事曆的「持股事件」也用這裡的 calendarEvents。
(function (root) {
  "use strict";

  const esc = (v) =>
    String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const md = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;
  const pct = (v) => (isNum(v) ? (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1) + "%" : "—");
  const cls = (v) => (v > 0 ? "price-up" : v < 0 ? "price-down" : "");
  const NEWS_FIRST = 5;
  const LABELS = { exdiv: "除權息", short: "停止融券賣出", daytrade: "停止先賣後買當沖" };

  // 一筆事件 → 給人看的一句話
  function describe(e) {
    if (e.type === "exdiv") return e.note;
    const why = e.note ? `（${e.note}）` : "";
    return `${LABELS[e.type]}${e.end ? `到 ${md(e.end)}` : ""}${why}`;
  }

  // 還沒結束的事件，近的在前
  function upcomingFor(events, id, today) {
    return (events || [])
      .filter((e) => e.id === id && (e.end || e.date) >= today)
      .sort((a, b) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type));
  }

  // upcoming.json → 行事曆事件，只留 ids 裡的股票
  function calendarEvents(doc, ids) {
    const want = new Set(ids);
    return ((doc && doc.events) || [])
      .filter((e) => want.has(e.id) && LABELS[e.type])
      .map((e) => ({
        date: e.date,
        time: null,
        category: "hold",
        importance: 2,
        title: `${e.id} ${e.name} ${e.type === "exdiv" ? e.note.split("：")[0].split("，")[0] : LABELS[e.type]}`,
        note: describe(e),
        estimated: false,
        source: e.market === "tpex" ? "櫃買中心" : "證交所",
        stock: e.id,
        uid: `hold:${e.type}:${e.id}:${e.date}`,
      }));
  }

  // 持股試算裡的代號：登入時用帳號的（portfolio.html 留下的代號清單），沒登入用這台瀏覽器的
  function heldIds(win) {
    try {
      const member = JSON.parse(win.localStorage.getItem("mktobs_member") || "null");
      const account = JSON.parse(win.localStorage.getItem("portfolio_account") || "null");
      if (member && account && account.email === member.email && Array.isArray(account.ids)) return account.ids.map(String);
      const rows = JSON.parse(win.localStorage.getItem("portfolio_holdings") || "[]");
      return [...new Set(rows.map((h) => String(h.stockId || "")).filter(Boolean))];
    } catch (e) {
      return [];
    }
  }

  function upcomingHtml(rows, today) {
    if (!rows.length) return '<p class="ev-none">目前公告中沒有除權息、停券或停止先賣後買。</p>';
    return (
      '<ul class="ev-list">' +
      rows
        .map((e) => `<li><time>${md(e.date)}</time><span>${esc(describe(e))}${e.date <= today && e.type !== "exdiv" ? ' <span class="tag tag-warn">進行中</span>' : ""}</span></li>`)
        .join("") +
      "</ul>"
    );
  }

  function revenueHtml(rows) {
    if (!rows || !rows.length) return '<p class="ev-none">查無月營收。</p>';
    const r = rows[0];
    const yi = (v) => (v / 1e5).toLocaleString("en-US", { maximumFractionDigits: v < 1e6 ? 2 : 1 });
    return (
      `<div class="ev-rev"><b>${yi(r.value)}<i>億元</i></b><span>${r.month.replace("-", "/")}</span></div>` +
      `<dl class="ev-kv"><div><dt>月增</dt><dd class="${cls(r.mom)}">${pct(r.mom)}</dd></div><div><dt>年增</dt><dd class="${cls(r.yoy)}">${pct(r.yoy)}</dd></div>` +
      `<div><dt>累計年增</dt><dd class="${cls(r.ytd)}">${pct(r.ytd)}</dd></div></dl>`
    );
  }

  function newsHtml(rows, expanded) {
    if (!rows || !rows.length) return '<p class="ev-none">累積期間內沒有重大訊息。</p>';
    return (
      '<ul class="ev-list">' +
      rows
        .slice(0, expanded ? undefined : NEWS_FIRST)
        .map((n) => `<li><time>${md(n.date)}<small>${esc(n.time)}</small></time><span>${esc(n.title)}</span></li>`)
        .join("") +
      "</ul>" +
      (rows.length > NEWS_FIRST && !expanded ? `<button type="button" class="btn ev-more" data-more>顯示全部 ${rows.length} 則</button>` : "")
    );
  }

  const CSS =
    ".ev-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px 32px}.ev-grid h3{margin:0 0 8px;font-size:13px;font-weight:600;color:var(--text-muted)}.ev-wide{grid-column:1/-1}" +
    ".ev-list{margin:0;padding:0;list-style:none}.ev-list li{display:grid;grid-template-columns:52px minmax(0,1fr);gap:12px;padding:8px 0;border-bottom:1px solid var(--border);overflow-wrap:anywhere}.ev-list li:last-child{border-bottom:0}" +
    ".ev-list time{font-family:var(--font-num);font-weight:600}.ev-list small{display:block;font-size:12px;font-weight:400;color:var(--text-muted)}.ev-none{margin:0;color:var(--text-muted)}" +
    ".ev-rev{display:flex;align-items:baseline;justify-content:space-between}.ev-rev b{font-family:var(--font-num);font-size:26px;font-weight:600}.ev-rev i{margin-left:4px;font-size:12px;font-style:normal;color:var(--text-muted)}.ev-rev span{color:var(--text-muted)}" +
    ".ev-kv{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:8px 0 0}.ev-kv dt{font-size:12px;color:var(--text-muted)}.ev-kv dd{margin:0;font-family:var(--font-num);font-size:16px}.ev-more{margin-top:8px}.ev-note{margin:var(--s4) 0 0;font-size:12px;line-height:1.7;color:var(--text-muted)}" +
    "@media(max-width:760px){.ev-grid{grid-template-columns:minmax(0,1fr)}.ev-more{min-height:44px}}";

  function taipeiToday(now) {
    return new Date((now || new Date()).getTime() + 8 * 3600000).toISOString().slice(0, 10);
  }

  async function mount(el, { id, market }) {
    if (!el || !/^\d{4,6}[A-Z]?$/.test(id)) return;
    if (!document.getElementById("stock-events-css")) {
      const s = document.createElement("style");
      s.id = "stock-events-css";
      s.textContent = CSS;
      document.head.appendChild(s);
    }
    el.hidden = false;
    el.innerHTML = '<div class="card-title"><span>個股事件</span></div><div class="ev-body"></div>';
    const body = el.querySelector(".ev-body");
    const load = (p) => root.UIData.loadJSON(root.UIData.dataUrl(p));

    async function start() {
      root.UIData.renderState(body, "loading", { rows: 4 });
      const [up, shard] = await Promise.allSettled([load("events/upcoming.json"), load(`events/${id.slice(0, 2)}.json`)]);
      // 404 的分檔代表這個代號開頭還沒有任何營收或訊息，不是錯誤
      const missing = shard.status === "rejected" && shard.reason && shard.reason.status === 404;
      if (up.status === "rejected" || (shard.status === "rejected" && !missing)) {
        root.UIData.renderState(body, "error", { message: "個股事件暫時載入不到", onRetry: start });
        return;
      }
      const stocks = missing ? {} : shard.value.stocks;
      const own = Object.prototype.hasOwnProperty.call(stocks, id) ? stocks[id] : {};
      const today = taipeiToday();
      const draw = (expanded) => {
        body.innerHTML =
          `<div class="ev-grid"><section><h3>即將到來</h3>${upcomingHtml(upcomingFor(up.value.events, id, today), today)}</section>` +
          `<section><h3>月營收</h3>${revenueHtml(own.revenue)}</section>` +
          `<section class="ev-wide"><h3>重大訊息</h3>${newsHtml(own.news, expanded)}</section></div>` +
          `<p class="ev-note">來源：${market === "tpex" ? "櫃買中心" : "證交所"} OpenAPI，更新於 ${esc(up.value.updated.slice(0, 16).replace("T", " "))}。` +
          "重大訊息隔天才會收錄，從這張卡片上線那天開始累積，保留近 90 天；即時內容請看公開資訊觀測站。</p>";
        const more = body.querySelector("[data-more]");
        if (more) more.addEventListener("click", () => draw(true));
      };
      draw(false);
    }
    return start();
  }

  const api = { describe, upcomingFor, calendarEvents, heldIds, upcomingHtml, revenueHtml, newsHtml, mount };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.StockEvents = api;
})(typeof window !== "undefined" ? window : globalThis);
