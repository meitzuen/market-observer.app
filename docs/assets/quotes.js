// 權證與五碼以上 ETF 的價格（quotes/{代號前三碼}.json，src/fetch_quotes.py 每天產生）。
// 其他股票的價格在 stock_history。
(function (root) {
  "use strict";

  const CODE = /^(0[3-8]\d{3}|7[0-3]\d{3})[0-9A-Z]$/;
  const SOON_DAYS = 30;
  const isWarrant = (id) => CODE.test(id);
  const covers = (id) => isWarrant(id) || /^00\d{3}[A-Z]?$/.test(id);

  // 檔案裡的一檔 → { info, history }。負數的價格代表沒成交，用的是最後買價。
  function read(shard, id) {
    const it = shard && shard.items && shard.items[id];
    if (!it) return null;
    const history = [];
    shard.dates.forEach((date, i) => {
      const p = it.p[i];
      if (p != null) history.push(p < 0 ? { date, close: -p, bid: true } : { date, close: p });
    });
    return { info: { name: it.name, type: it.market, ...(it.kind ? { warrant: it } : {}) }, history };
  }

  // 最後交易日（上市）或到期日（上櫃）與剩餘天數
  function expiry(it, today) {
    const date = it.last || it.exp;
    if (!date) return null;
    const days = Math.round((Date.parse(date) - Date.parse(today)) / 86400000);
    return { label: it.last ? "最後交易日" : "到期日", date, days, state: days < 0 ? "over" : days <= SOON_DAYS ? "soon" : "ok" };
  }

  const api = { isWarrant, covers, read, expiry };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.Quotes = api;
})(typeof window !== "undefined" ? window : globalThis);
