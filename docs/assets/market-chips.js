// 首頁「開盤前看／收盤後看」：夜盤、美股、匯率，與三大法人、期貨未平倉、Put/Call 比、融資。
// 資料是 src/fetch_market_chips.py 每天寫到 R2 的 market_chips.json。
(function (root) {
  "use strict";

  const WINDOW = 60; // 位置最多看近 60 個交易日
  const MIN_DAYS = 20; // 少於 20 天不畫位置
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const esc = (v) =>
    String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const md = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;
  const cls = (v) => (v > 0 ? "price-up" : v < 0 ? "price-down" : "");
  const fmt = (v, d) => Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  // 四捨五入後是 0 就不帶正負號
  const signed = (v, d) => {
    const s = fmt(v, d);
    return (/[1-9]/.test(s) ? (v > 0 ? "+" : "−") : "") + s;
  };

  // 上市、上櫃都有才加總，缺一邊就當作沒有
  const both = (o, pick) => {
    const a = o && pick(o.twse);
    const b = o && pick(o.tpex);
    return isNum(a) && isNum(b) ? a + b : null;
  };
  const inst = (who) => (d) => {
    const v = both(d.inst, (m) => m && m[who]);
    return v == null ? null : v / 1e8;
  };
  const METRICS = [
    { key: "foreign", label: "外資買賣超", unit: "億元", digits: 1, sign: true, get: inst("foreign") },
    { key: "trust", label: "投信買賣超", unit: "億元", digits: 1, sign: true, get: inst("trust") },
    { key: "dealer", label: "自營商買賣超", unit: "億元", digits: 1, sign: true, get: inst("dealer") },
    { key: "oi", label: "外資台指期淨部位", unit: "口", digits: 0, sign: true, get: (d) => (d.oi && isNum(d.oi.foreign) ? d.oi.foreign : null) },
    { key: "pcr", label: "Put/Call 比", unit: "%", digits: 1, get: (d) => (isNum(d.pcr) ? d.pcr : null) },
    {
      key: "margin",
      label: "融資餘額",
      unit: "億元",
      digits: 0,
      get: (d) => {
        const v = both(d.margin, (m) => m);
        return v == null ? null : v / 1e5;
      },
    },
  ];
  const US_KEYS = ["ixic", "sox", "tsm", "vix"];

  // 最後一個值在 values 裡的位置：0＝最低，100＝最高
  function position(values) {
    const v = values.filter(isNum);
    if (v.length < MIN_DAYS) return null;
    const last = v[v.length - 1];
    return Math.round((100 * v.filter((x) => x < last).length) / (v.length - 1));
  }

  // 收盤後：date 當天（含）以前最近一個已收盤的交易日
  function afterClose(doc, date) {
    const days = doc.days.filter((d) => d.date <= date && d.fut);
    if (!days.length) return null;
    const win = days.slice(-WINDOW);
    const last = win[win.length - 1];
    const prev = win[win.length - 2];
    return {
      date: last.date,
      count: win.length,
      rows: METRICS.map((m) => {
        const value = m.get(last);
        const before = prev ? m.get(prev) : null;
        return {
          ...m,
          value,
          diff: value == null || before == null ? null : value - before,
          pos: value == null ? null : position(win.map(m.get)),
        };
      }),
    };
  }

  // 開盤前：latest 時用手上最新的；看歷史日期時，只用那天開盤前已經知道的數字
  function preOpen(doc, date, latest) {
    const nights = doc.days.filter((d) => d.night && (latest || d.date <= date));
    const night = nights[nights.length - 1] || null;
    const before = (d) => latest || d < (night ? night.date : date);
    const us = US_KEYS.map((k) => {
      const s = doc.us && doc.us[k];
      const days = s ? s.days.filter(([d]) => before(d)) : [];
      if (days.length < 2) return null;
      const [day, close] = days[days.length - 1];
      return { name: s.name, date: day, close, pct: 100 * (close / days[days.length - 2][1] - 1) };
    }).filter(Boolean);
    const fx = doc.days.filter((d) => isNum(d.usdtwd) && before(d.date));
    const rate = fx[fx.length - 1];
    if (!night && !us.length && !rate) return null;
    return {
      night: night && { date: night.date, ...night.night },
      us,
      fx: rate && { date: rate.date, value: rate.usdtwd, prev: fx.length > 1 ? fx[fx.length - 2].usdtwd : null },
    };
  }

  function preOpenHtml(p) {
    if (!p) return '<p class="mc-note">這一天沒有夜盤與美股資料。</p>';
    const n = p.night;
    const usDates = [...new Set(p.us.map((x) => x.date))];
    const row = (name, value, extra) => `<li><span>${name}</span><b>${value}</b>${extra}</li>`;
    return (
      (n
        ? `<p class="mc-big ${cls(n.change)}">${fmt(n.close, 0)}</p><p class="mc-sub">台指期夜盤${isNum(n.change) && isNum(n.pct) ? ` <b class="${cls(n.change)}">${signed(n.change, 0)}（${signed(n.pct, 2)}%）</b>` : ""}</p>`
        : '<p class="mc-sub">沒有台指期夜盤資料。</p>') +
      '<ul class="mc-rows">' +
      p.us.map((x) => row(esc(x.name), fmt(x.close, 2), `<b class="${cls(x.pct)}">${signed(x.pct, 2)}%</b>`)).join("") +
      (p.fx ? row("美元／台幣", p.fx.value.toFixed(3), p.fx.prev == null ? "" : `<small>前一日 ${p.fx.prev.toFixed(3)}</small>`) : "") +
      "</ul>" +
      `<p class="mc-note">${[
        n ? `夜盤：${md(n.date)} 開盤前結束的一段（期交所）` : "",
        usDates.length === 1 ? `美股：${md(usDates[0])} 收盤（Yahoo Finance）` : usDates.length ? `美股收盤：${p.us.map((x) => `${esc(x.name)} ${md(x.date)}`).join("、")}（Yahoo Finance）` : "",
        p.fx ? `匯率：${md(p.fx.date)}（期交所）` : "",
      ]
        .filter(Boolean)
        .join("；")}。</p>`
    );
  }

  function afterCloseHtml(a, first) {
    if (!a) return `<p class="mc-note">這一天沒有大盤籌碼資料${first ? `，資料從 ${esc(first)} 開始` : ""}。</p>`;
    const shows = a.count >= MIN_DAYS;
    const rows = a.rows.map((r) => {
      const v = r.value == null ? '<span class="mc-none">暫缺</span>' : `<b class="${r.sign ? cls(r.value) : ""}">${r.sign ? signed(r.value, r.digits) : fmt(r.value, r.digits)}</b>`;
      const bar = r.pos == null ? "" : `<span class="mc-pos" role="img" aria-label="近 ${a.count} 日位置 ${r.pos}，0 最低、100 最高"><i style="left:${r.pos}%"></i></span>`;
      return `<tr><th scope="row">${r.label}<small>${r.unit}</small></th><td>${v}</td><td>${r.diff == null ? "—" : signed(r.diff, r.digits)}</td>${shows ? `<td>${bar}</td>` : ""}</tr>`;
    });
    return (
      `<table class="mc-table"><thead><tr><th scope="col">項目</th><th scope="col">最新</th><th scope="col">較前日</th>${shows ? `<th scope="col">近 ${a.count} 日位置</th>` : ""}</tr></thead><tbody>${rows.join("")}</tbody></table>` +
      `<p class="mc-note">${shows ? `位置：最左是近 ${a.count} 個交易日最低，最右是最高。` : ""}買賣超與融資為上市加上櫃。資料日期 ${esc(a.date)}，來源：證交所、櫃買中心、期交所。</p>`
    );
  }

  const CSS =
    ".mc-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.6fr);gap:var(--s4);margin-top:var(--s4)}.mc-grid[hidden]{display:none}.mc-grid .card{margin:0;min-width:0}" +
    ".mc-big{margin:0;font-family:var(--font-num);font-size:40px;font-weight:600;line-height:1.1}.mc-sub{margin:4px 0 8px}.mc-sub b,.mc-rows b,.mc-table td{font-family:var(--font-num);font-weight:600}" +
    ".mc-rows{margin:0;padding:0;list-style:none}.mc-rows li{display:grid;grid-template-columns:minmax(0,1fr) auto 72px;gap:12px;align-items:baseline;padding:9px 0;border-bottom:1px solid var(--border)}.mc-rows li:last-child{border-bottom:0}.mc-rows b{text-align:right}.mc-rows small{grid-column:1/-1;text-align:right;font-size:12px;color:var(--text-muted)}" +
    ".mc-table{width:100%;border-collapse:collapse}.mc-table th,.mc-table td{padding:10px 8px;border-bottom:1px solid var(--border);text-align:right;white-space:nowrap}.mc-table th:first-child{padding-left:0;text-align:left}.mc-table th:last-child,.mc-table td:last-child{padding-right:0}" +
    ".mc-table thead th{background:none;font-size:12px;font-weight:500;color:var(--text-muted)}.mc-table tbody th{background:none;font-size:14px;font-weight:400;color:var(--text)}.mc-table th small{margin-left:6px;font-size:12px;color:var(--text-muted)}.mc-table td:last-child{width:28%}.mc-none{font-family:var(--font);font-weight:400;color:var(--text-muted)}" +
    ".mc-pos{display:block;position:relative;height:6px;margin:0 7px;border-radius:3px;background:var(--border-strong)}.mc-pos i{position:absolute;top:-4px;width:14px;height:14px;margin-left:-7px;border-radius:50%;background:var(--accent)}" +
    ".mc-note{margin:var(--s3) 0 0;font-size:12px;line-height:1.7;color:var(--text-muted)}" +
    "@media(max-width:760px){.mc-grid{grid-template-columns:minmax(0,1fr)}.mc-table th,.mc-table td{padding:9px 5px;font-size:13px}.mc-table tbody th small{display:block;margin:0}.mc-table td:last-child{width:22%}}";

  // el 是空的容器；回傳 show(date, latest)，換日期時呼叫。
  function mount(el) {
    if (!document.getElementById("market-chips-css")) {
      const s = document.createElement("style");
      s.id = "market-chips-css";
      s.textContent = CSS;
      document.head.appendChild(s);
    }
    el.className = "mc-grid";
    el.innerHTML =
      '<section class="card" aria-labelledby="mc-pre"><h2 class="card-title" id="mc-pre">開盤前看</h2><div></div></section>' +
      '<section class="card" aria-labelledby="mc-post"><h2 class="card-title" id="mc-post">收盤後看</h2><div></div></section>';
    const [pre, post] = el.querySelectorAll("section > div");
    let doc = null;
    let pending = null;
    let view = null;

    function draw() {
      if (!doc || !view) return;
      pre.innerHTML = preOpenHtml(preOpen(doc, view.date, view.latest));
      post.innerHTML = afterCloseHtml(afterClose(doc, view.date), doc.days[0] && doc.days[0].date);
    }
    async function load() {
      root.UIData.renderState(pre, "loading", { rows: 5 });
      root.UIData.renderState(post, "loading", { rows: 6 });
      try {
        doc = await root.UIData.loadJSON(root.UIData.dataUrl("market_chips.json"));
        draw();
      } catch (e) {
        if (e && e.status === 404) {
          el.hidden = true; // 每日抓取還沒跑過第一次
          return;
        }
        pre.innerHTML = '<p class="mc-note">暫時載入不到。</p>';
        root.UIData.renderState(post, "error", { message: "大盤籌碼暫時載入不到", onRetry: load });
      }
    }
    return function show(date, latest) {
      view = { date, latest };
      if (!pending) pending = load();
      else draw();
      return pending;
    };
  }

  const api = { position, afterClose, preOpen, preOpenHtml, afterCloseHtml, signed, mount };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.MarketChips = api;
})(typeof window !== "undefined" ? window : globalThis);
