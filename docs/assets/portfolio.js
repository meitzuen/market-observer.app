// 持股試算的計算與存取：預估費用、打到停損的風險、產業集中度、賣出與已實現損益。
// 畫面在 portfolio.html。沒登入時存在瀏覽器（key 與舊版相同，舊持股不用轉換），登入後存到帳號。
(function (root) {
  "use strict";

  const KEYS = { holdings: "portfolio_holdings", trades: "portfolio_trades", settings: "portfolio_settings", account: "portfolio_account" };
  const FEE = 0.001425;
  const FEW = 30; // 少於 30 筆就提醒樣本太少
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
  // 小數股價乘股數會有 0.1+0.2 的誤差，先修掉再無條件捨去
  const floor = (v) => Math.floor(v + 1e-6);

  // 手續費：每邊至少 minFee 元；discount 是折數（10＝不打折）
  function fee(amount, s) {
    if (!(amount > 0)) return 0;
    return Math.max(floor(amount * FEE * (s.discount / 10)), s.minFee);
  }

  // 證交稅率：股票 0.3%、當沖 0.15%、ETF／ETN／存託憑證／權證 0.1%、債券 ETF 停徵（2026-12-22 三讀再延 10 年）
  function taxRate(id, info, buyDate, sellDate) {
    const kind = (info && info.industry) || "";
    if (/^00\d+B$/.test(id) || (/^00\d+D$/.test(id) && sellDate >= "2027-01-01")) return 0;
    if (/^01\d{3}T$/.test(id)) return 0; // REITs 免徵
    if (info && info.warrant) return 0.001;
    if (/ETF|ETN|存託憑證/.test(kind) || /^00\d{2}/.test(id)) return 0.001;
    return buyDate === sellDate ? 0.0015 : 0.003;
  }

  // 買進手續費＋賣出手續費＋證交稅
  function costs({ stockId, info, shares, buy, sell, buyDate, sellDate }, s) {
    const out = shares * sell;
    return fee(shares * buy, s) + fee(out, s) + floor(out * taxRate(stockId, info, buyDate, sellDate));
  }

  // 每一筆持股在 price 這個價位的狀況。price 為 null 代表查無價格。
  function evaluate(h, info, price, date, s) {
    const cost = h.shares * h.costPrice;
    if (!isNum(price)) return { h, info, price: null, cost, value: null, pl: null, plPct: null, risk: null, state: isNum(h.stop) ? "noprice" : "nostop" };
    const value = h.shares * price;
    // 未實現損益用一般賣出稅率，不因基準日剛好是買進日就當成當沖
    const pl = value - cost - costs({ stockId: h.stockId, info, shares: h.shares, buy: h.costPrice, sell: price, buyDate: "", sellDate: date }, s);
    const row = { h, info, price, cost, value, pl, plPct: cost > 0 ? (100 * pl) / cost : null, risk: null, state: "nostop" };
    if (isNum(h.stop)) {
      row.state = price <= h.stop ? "hit" : "ok";
      row.risk = Math.max(0, price - h.stop) * h.shares;
    }
    return row;
  }

  // 整體風險。capital 沒填時，比例都是 null。
  function summarize(rows, capital) {
    const priced = rows.filter((r) => r.value != null);
    const value = sum(priced, (r) => r.value);
    const cap = capital > 0 ? capital : null;
    const risk = sum(rows, (r) => r.risk || 0);
    const complete = priced.length === rows.length;
    const by = new Map();
    for (const r of priced) {
      const g = (r.info && r.info.industry) || "未分類";
      by.set(g, (by.get(g) || 0) + r.value);
    }
    const base = cap || value;
    const groups = [...by].map(([name, v]) => ({ name, value: v, share: base ? v / base : null })).sort((a, b) => b.value - a.value);
    return {
      cost: sum(rows, (r) => r.cost),
      value,
      complete,
      pl: complete ? sum(rows, (r) => r.pl) : null,
      risk,
      riskShare: cap ? risk / cap : null,
      cash: cap && complete ? cap - value : null,
      groups,
      noStop: rows.filter((r) => r.state === "nostop").length,
      hit: rows.filter((r) => r.state === "hit").length,
      noPrice: rows.length - priced.length,
    };
  }

  // 賣出 shares 股：回傳新的持股與交易紀錄，不改傳進來的陣列。
  function sell(holdings, trades, id, { shares, price, date, cost, tradeId }) {
    const h = holdings.find((x) => x.id === id);
    if (!h) throw new Error("找不到這筆持股");
    if (!(shares > 0) || shares > h.shares) throw new Error(`賣出股數要在 1 到 ${h.shares} 之間`);
    if (!(price > 0)) throw new Error("請輸入有效的賣出價");
    if (!date || date < h.buyDate) throw new Error("賣出日期不能早於買入日期");
    if (!isNum(cost) || cost < 0) throw new Error("請輸入有效的手續費與稅");
    const rest = h.shares - shares;
    const { shares: _all, ...lot } = h; // 買進資訊整份留著，還原時用
    return {
      holdings: rest > 0 ? holdings.map((x) => (x === h ? { ...h, shares: rest } : x)) : holdings.filter((x) => x !== h),
      trades: [...trades, { id: tradeId, lot, shares, sellPrice: price, sellDate: date, cost }],
    };
  }

  // 還原一筆賣出：原持股還在就把股數加回去，不在就整筆放回來
  function undo(holdings, trades, tradeId) {
    const t = trades.find((x) => x.id === tradeId);
    if (!t) return { holdings, trades };
    const found = holdings.some((h) => h.id === t.lot.id);
    return {
      holdings: found
        ? holdings.map((h) => (h.id === t.lot.id ? { ...h, shares: h.shares + t.shares } : h))
        : [...holdings, { ...t.lot, shares: t.shares }],
      trades: trades.filter((x) => x !== t),
    };
  }

  // 已實現損益；R＝損益 ÷ 進場時願意賠的金額（買入均價到初始停損）
  function result(t) {
    const cost = t.lot.costPrice * t.shares;
    const pl = t.sellPrice * t.shares - cost - t.cost;
    const stop = t.lot.initStop;
    const unit = isNum(stop) && stop < t.lot.costPrice ? (t.lot.costPrice - stop) * t.shares : null;
    return { t, pl, pct: cost > 0 ? (100 * pl) / cost : null, r: unit ? pl / unit : null };
  }

  function stats(results) {
    const win = results.filter((x) => x.pl > 0);
    const loss = results.filter((x) => x.pl < 0);
    const avg = (a) => sum(a, (x) => x.pl) / a.length;
    return {
      count: results.length,
      pl: sum(results, (x) => x.pl),
      winRate: results.length ? win.length / results.length : null,
      payoff: win.length && loss.length ? avg(win) / -avg(loss) : null,
      few: results.length < FEW,
    };
  }

  function byStrategy(results) {
    const m = new Map();
    for (const x of results) {
      const k = x.t.lot.tag || "未分類";
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(x);
    }
    return [...m].map(([name, a]) => ({ name, ...stats(a) })).sort((a, b) => b.count - a.count || b.pl - a.pl);
  }

  function readArray(storage, key) {
    try {
      const v = JSON.parse(storage.getItem(key) || "[]");
      return Array.isArray(v) ? v : [];
    } catch (e) {
      return [];
    }
  }

  // 沒登入：存在這台瀏覽器
  function store(storage) {
    return {
      load() {
        let s = {};
        try {
          s = JSON.parse(storage.getItem(KEYS.settings) || "{}") || {}; // storage 是 null（瀏覽器不允許）也走 catch
        } catch (e) {
          s = {};
        }
        return {
          holdings: readArray(storage, KEYS.holdings),
          trades: readArray(storage, KEYS.trades).filter((t) => t && t.lot),
          settings: {
            capital: s.capital > 0 ? s.capital : null,
            discount: s.discount > 0 && s.discount <= 10 ? s.discount : 10,
            minFee: isNum(s.minFee) && s.minFee >= 0 ? s.minFee : 20,
          },
        };
      },
      save(d) {
        // 先寫交易紀錄：中途失敗時寧可多一筆，也不要讓賣掉的持股憑空消失
        storage.setItem(KEYS.trades, JSON.stringify(d.trades));
        storage.setItem(KEYS.holdings, JSON.stringify(d.holdings));
        storage.setItem(KEYS.settings, JSON.stringify(d.settings));
      },
      clear() {
        for (const k of [KEYS.trades, KEYS.holdings, KEYS.settings]) storage.removeItem(k);
      },
    };
  }

  // 登入後：存在帳號。每次存都帶讀到的版本，別的裝置先改過就會被後端擋下（409）。
  // auth 是 UIAuth；失敗時丟出帶 status 的 Error。
  function accountStore(auth) {
    const url = auth.API_BASE + "/api/mktobs/portfolio";
    let rev = 0;
    async function call(init) {
      const res = await auth.sessionFetch(url, init);
      if (!res.ok) throw Object.assign(new Error("HTTP " + res.status), { status: res.status });
      const d = await res.json();
      rev = d.rev;
      return { holdings: d.holdings, trades: d.trades, settings: d.settings };
    }
    return {
      load: () => call({ cache: "no-store" }),
      save: (d) =>
        call({
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ holdings: d.holdings, trades: d.trades, settings: d.settings, rev }),
        }),
    };
  }

  // 把瀏覽器的紀錄併進帳號：帳號已有的 id 不重複加；帳號有填總資金就沿用帳號的設定
  function merge(account, local) {
    const add = (a, b) => [...a, ...b.filter((x) => !a.some((y) => y.id === x.id))];
    return {
      holdings: add(account.holdings, local.holdings),
      trades: add(account.trades, local.trades),
      settings: account.settings.capital || account.holdings.length || account.trades.length ? account.settings : local.settings,
    };
  }

  const api = { KEYS, fee, taxRate, costs, evaluate, summarize, sell, undo, result, stats, byStrategy, store, accountStore, merge };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.Portfolio = api;
})(typeof window !== "undefined" ? window : globalThis);
