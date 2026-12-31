// 選股日誌的計算與 API：加入後報酬、和全市場等權比較、統計、該回顧的紀錄。
// 畫面在 journal-page.js（日誌頁）與 journal-add.js（各頁的「＋」）。全市場基準由
// src/build_journal_market.py 產生，兩邊的進場、還原與停牌規則要一致。
(function (root) {
  "use strict";

  const HORIZONS = [5, 20, 60, 120];
  const FEW = 30; // 少於 30 筆就提醒樣本太少
  const LIMIT_UP = 1.095;
  const MARKET_COST = 0.585; // 買賣手續費 0.1425%×2＋證交稅 0.3%
  const isPrice = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
  const isEtf = (id) => /^00/.test(id);

  // 買賣成本 %：ETF 的證交稅 0.1%，債券 ETF 停徵
  function cost(id) {
    if (!isEtf(id)) return MARKET_COST;
    return /B$/.test(id) ? 0.285 : 0.385;
  }

  // 還原權息後的 K 棒，由舊到新。locked＝整天鎖在漲停，買不到。
  function prepare(rows, events) {
    const out = [];
    for (const r of (rows || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1))) {
      if (![r.open, r.high, r.low, r.close].every(isPrice)) continue;
      let f = 1;
      for (const e of events || []) if (r.date < e[0]) f *= e[1];
      const prev = out[out.length - 1];
      const close = r.close * f;
      const locked = r.open === r.high && r.open === r.low && r.open === r.close && !!prev && close >= prev.close * LIMIT_UP;
      out.push({ date: r.date, open: r.open * f, close, locked });
    }
    return out;
  }

  // 一筆紀錄加入後的走勢。path[h-1]、market[h-1]＝第 h 個交易日收盤的報酬 %（未扣成本）。
  // state：nodata 查無股價、waiting 還沒開盤、locked 開盤就鎖漲停、ok。
  function track(entry, bars, dates, paths) {
    if (!bars || !bars.length) return { state: "nodata", path: [], market: [] };
    const i = bars.findIndex((b) => b.date >= entry.entry_from);
    if (i < 0) return { state: "waiting", path: [], market: [] };
    const first = bars[i];
    if (first.locked) return { state: "locked", date: first.date, path: [], market: [] };
    const market = (paths && paths[first.date]) || [];
    // 照交易日曆走，停牌那天沿用最後收盤；沒有基準時只用個股自己的日期
    const at = market.length ? dates.indexOf(first.date) : -1;
    const days = at >= 0 ? dates.slice(at, at + market.length) : bars.slice(i).map((b) => b.date);
    const path = [];
    let k = i;
    for (const d of days) {
      while (k + 1 < bars.length && bars[k + 1].date <= d) k++;
      path.push(100 * (bars[k].close / first.open - 1));
    }
    return { state: "ok", date: first.date, path, market: at >= 0 ? market : [] };
  }

  // 第 h 日的淨報酬與贏大盤幅度；h 省略＝最新一天。還沒到就是 null。
  function result(row, h) {
    const n = h || row.t.path.length;
    const v = row.t.path[n - 1];
    const m = row.t.market[n - 1];
    if (v == null) return { ret: null, excess: null, market: null };
    const ret = v - cost(row.e.stock_id);
    return { ret, market: m == null ? null : m - MARKET_COST, excess: m == null ? null : ret - (m - MARKET_COST) };
  }

  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  function median(a) {
    if (!a.length) return null;
    const s = a.slice().sort((x, y) => x - y);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function stats(rows, h) {
    const rs = rows.map((r) => result(r, h)).filter((r) => r.ret != null);
    const ex = rs.filter((r) => r.excess != null);
    const share = (a, f) => (a.length ? (100 * a.filter(f).length) / a.length : null);
    return {
      n: rs.length,
      few: rs.length < FEW,
      avg: mean(rs.map((r) => r.ret)),
      median: median(rs.map((r) => r.ret)),
      win: share(rs, (r) => r.ret > 0),
      compared: ex.length,
      beat: share(ex, (r) => r.excess > 0),
      market: mean(ex.map((r) => r.market)),
      excess: mean(ex.map((r) => r.excess)),
      excessMedian: median(ex.map((r) => r.excess)),
    };
  }

  // 一筆紀錄可以有多個分類，會各算一次；沒分類的歸「未分類」
  function byTag(rows, h) {
    const m = new Map();
    for (const r of rows) {
      for (const t of r.e.tags.length ? r.e.tags : ["未分類"]) {
        if (!m.has(t)) m.set(t, []);
        m.get(t).push(r);
      }
    }
    return [...m].map(([tag, a]) => ({ tag, ...stats(a, h) })).filter((s) => s.compared).sort((a, b) => b.compared - a.compared || b.excess - a.excess);
  }

  // 滿 h 日的紀錄，從進場到第 h 日的平均走勢（同一批股票，兩條線才能比）
  function averagePath(rows, h) {
    const q = rows.filter((r) => r.t.path.length >= h && r.t.market.length >= h);
    const line = (k) => [0, ...Array.from({ length: h }, (_, i) => mean(q.map((r) => r.t[k][i])))];
    return q.length ? { n: q.length, mine: line("path"), market: line("market") } : null;
  }

  // 該回顧：滿 5／20／60／120 日而那一期還沒寫過回顧。只提醒最近滿的那一期。
  function due(rows) {
    const out = [];
    for (const r of rows) {
      if (r.e.archived) continue;
      const day = HORIZONS.filter((h) => r.t.path.length >= h).pop();
      if (day && !r.e.notes.some((n) => n.day >= day)) out.push({ row: r, day });
    }
    return out.sort((a, b) => b.day - a.day || (a.row.e.created_at < b.row.e.created_at ? 1 : -1));
  }

  const isOpen = (entry, now) => now < Date.parse(entry.locks_at);
  const taipeiDay = (iso) => new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 10);

  // ---- 加入當下的快照 ----

  // "115/10/22" → "2026-10-22"
  const rocToIso = (s) => s.replace(/^(\d+)\/(\d+)\/(\d+)$/, (_, y, m, d) => `${+y + 1911}-${m}-${d}`);

  function snapshot({ history, signals, index, events }) {
    const rows = (history || []).filter((r) => isPrice(r.close));
    const last = rows[rows.length - 1];
    if (!last) return null;
    const prev = rows[rows.length - 2];
    const round = (v) => Math.round(v * 100) / 100;
    // 除權息日的漲跌要跟參考價比
    const base = prev && (events || []).reduce((v, e) => (prev.date < e[0] && e[0] <= last.date ? v * e[1] : v), prev.close);
    const out = {
      date: last.date, close: last.close, change_pct: base ? round(100 * (last.close / base - 1)) : null,
      signals: signals && signals.date === last.date ? signals.now : [],
      index: null, index_vs_ma20: null, index_vs_ma60: null,
    };
    // 指數比個股晚公布：日期對不上就留空，不拿前一天的充數
    const idx = (index || []).filter((r) => isPrice(r.index));
    const at = idx.findIndex((r) => rocToIso(r.date) === last.date);
    if (at >= 0) {
      const v = idx[at].index;
      const vs = (n) => (at + 1 >= n ? round(100 * (v / mean(idx.slice(at + 1 - n, at + 1).map((r) => r.index)) - 1)) : null);
      Object.assign(out, { index: v, index_vs_ma20: vs(20), index_vs_ma60: vs(60) });
    }
    return out;
  }

  // ---- 後端 ----

  const ERRORS = {
    journal_duplicate: "這檔今天已經記過了，可以到選股日誌追記。",
    journal_locked: "已經開盤，理由不能再改，只能追記。",
    journal_full: "紀錄數量已達上限。",
    journal_not_found: "找不到這筆紀錄，可能已在別處刪除。",
  };

  // auth 是 UIAuth；失敗時丟出帶 status 的 Error，message 可以直接給使用者看。
  function client(auth) {
    const url = auth.API_BASE + "/api/mktobs/journal";
    async function call(path, method, body) {
      let res;
      try {
        res = await auth.sessionFetch(url + path, {
          method,
          cache: "no-store",
          ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
        });
      } catch (e) {
        throw new Error("連線失敗，請稍後再試。");
      }
      if (res.ok) return res.status === 204 ? null : res.json();
      const info = await res.json().catch(() => ({}));
      const text = res.status === 401 ? "請先登入。" : ERRORS[info.error] || "沒有儲存成功，請稍後再試。";
      throw Object.assign(new Error(text), { status: res.status, code: info.error });
    }
    const one = (id) => "/" + encodeURIComponent(id);
    return {
      list: async () => (await call("", "GET")).items,
      add: (d) => call("", "POST", d),
      edit: (id, d) => call(one(id), "PATCH", d),
      remove: (id) => call(one(id), "DELETE"),
      archive: (id, archived) => call(one(id) + "/archived", "PUT", { archived }),
      note: (id, d) => call(one(id) + "/notes", "POST", d),
    };
  }

  const api = { HORIZONS, FEW, isEtf, cost, prepare, track, result, stats, byTag, averagePath, due, isOpen, taipeiDay, snapshot, client };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.Journal = api;
})(typeof window !== "undefined" ? window : globalThis);
