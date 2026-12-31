// 讀券商匯出的未實現損益 CSV（富邦、國泰），整理成持股試算要加的持股。
// 只在瀏覽器裡解析，檔案不會上傳。畫面在 portfolio.html。
(function (root) {
  "use strict";

  // 欄名是用 2026-12-31 匯出的檔案對的；券商改版、對不到欄位就報錯，不猜。
  const BROKERS = {
    fubon: { name: "富邦", kind: "類別", stock: "證券名稱", shares: "即時庫存(股)", cost: "成本均價" },
    cathay: { name: "國泰", kind: "類別", stock: "股票名稱", shares: "庫存股數", cost: "成交均價" },
  };
  // 上市 03～08、上櫃 70～73 開頭的六碼是權證，不匯入
  const WARRANT = /^(0[3-8]\d{3}|7[0-3]\d{3})[0-9A-Z]$/;
  const KINDS = { 現股: "cash", 融資: "margin" };

  // 台灣券商的 CSV 是 Big5；用 Excel 另存過可能變成 UTF-8
  function decode(buffer) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch (e) {
      return new TextDecoder("big5").decode(buffer);
    }
  }

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let quoted = false;
    const s = String(text).replace(/^\uFEFF/, "");
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quoted) {
        if (c === '"' && s[i + 1] === '"') cell += s[++i];
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === "," || c === "\n") {
        row.push(cell.trim());
        cell = "";
        if (c === "\n") {
          rows.push(row);
          row = [];
        }
      } else cell += c;
    }
    if (cell || row.length) rows.push([...row, cell.trim()]);
    return rows;
  }

  function number(raw) {
    const s = String(raw == null ? "" : raw).replace(/,/g, "");
    return /^\d+(\.\d+)?$/.test(s) ? Number(s) : null;
  }

  function brokerOf(header) {
    return Object.keys(BROKERS).find((b) => ["kind", "stock", "shares", "cost"].every((k) => header.includes(BROKERS[b][k])));
  }

  // → { broker, rows: [{ id, stockId, name, kind, shares, costPrice }], skipped: [{ name, why }] }
  function parse(text) {
    let broker = null;
    let col = null;
    const found = new Map();
    const skipped = [];
    for (const r of parseCsv(text)) {
      if (!r.some(Boolean)) continue;
      const b = brokerOf(r);
      if (b) {
        // 國泰的現股、融資、融券各有一段，每段的欄位不同
        broker = b;
        col = Object.fromEntries(["kind", "stock", "shares", "cost"].map((k) => [k, r.indexOf(BROKERS[b][k])]));
        continue;
      }
      if (!col) continue;
      const label = r[col.stock] || "";
      const m = label.match(/^(.*)\(([0-9A-Z]{4,10})\)$/);
      const kind = KINDS[r[col.kind]];
      const shares = number(r[col.shares]);
      const costPrice = number(r[col.cost]);
      if (!m) {
        skipped.push({ name: label || r.filter(Boolean).slice(0, 2).join(" "), why: "看不出股票代號" });
      } else if (WARRANT.test(m[2])) {
        skipped.push({ name: label, why: "權證" });
      } else if (!kind) {
        skipped.push({ name: label, why: `不支援「${r[col.kind] || "空白"}」` });
      } else if (shares === 0) {
        skipped.push({ name: label, why: "庫存是 0 股" });
      } else if (!shares || !costPrice) {
        skipped.push({ name: label, why: "股數或均價讀不出來" });
      } else {
        const id = `imp-${broker}-${kind}-${m[2]}`;
        const prev = found.get(id);
        if (prev) {
          const total = prev.shares + shares;
          prev.costPrice = round((prev.costPrice * prev.shares + costPrice * shares) / total);
          prev.shares = total;
        } else found.set(id, { id, stockId: m[2], name: m[1].trim(), kind, shares, costPrice });
      }
    }
    if (!broker) throw new Error("看不出是富邦或國泰的未實現損益檔，請用券商匯出的 CSV 原檔");
    return { broker, brokerName: BROKERS[broker].name, rows: [...found.values()], skipped };
  }

  const round = (v) => Math.round(v * 10000) / 10000;

  // 和現有持股比對。id 由券商＋現股／融資＋代號組成，所以同一檔再匯入一次是更新，不會多一筆。
  // state：add 新的、update 股數或均價變了、same 沒變、manual 已經手動加過同一檔（預設不勾）
  function plan(file, holdings) {
    const byId = new Map(holdings.map((h) => [h.id, h]));
    const rows = file.rows.map((r) => {
      const prev = byId.get(r.id);
      if (prev) return { ...r, prev, state: prev.shares === r.shares && prev.costPrice === r.costPrice ? "same" : "update" };
      const manual = holdings.some((h) => h.stockId === r.stockId && !String(h.id).startsWith("imp-"));
      return { ...r, state: manual ? "manual" : "add" };
    });
    const ids = new Set(file.rows.map((r) => r.id));
    // 上次匯入有、這次檔案沒有：多半是賣掉了，留給使用者記賣出，不自動刪
    const gone = holdings.filter((h) => String(h.id).startsWith(`imp-${file.broker}-`) && !ids.has(h.id));
    return { rows, gone };
  }

  // 更新時保留買入日期、停損和策略，只換股數與均價
  function apply(holdings, rows, buyDate) {
    const picked = new Map(rows.map((r) => [r.id, r]));
    const unit = (shares) => (shares % 1000 === 0 ? "lot" : "share");
    const next = holdings.map((h) => {
      const r = picked.get(h.id);
      if (!r) return h;
      picked.delete(h.id);
      return { ...h, shares: r.shares, costPrice: r.costPrice, unit: unit(r.shares) };
    });
    for (const r of picked.values()) {
      next.push({ id: r.id, stockId: r.stockId, buyDate, unit: unit(r.shares), shares: r.shares, costPrice: r.costPrice, stop: null, initStop: null, tag: null });
    }
    return next;
  }

  const api = { decode, parse, plan, apply };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.BrokerImport = api;
})(typeof window !== "undefined" ? window : globalThis);
