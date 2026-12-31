// 布林通道回測選股：純計算，不碰 DOM，方便在 node 裡做單元測試。
//
// 名詞
// - 中軌 = 月線 = N 日收盤簡單平均（預設 20 日）
// - 上軌 / 下軌 = 中軌 ± K × N 日收盤標準差（母體標準差，預設 K = 2）
// - 上半通道 = 中軌 ≤ 收盤 ≤ 上軌；下半通道 = 下軌 ≤ 收盤 < 中軌
//
// 「回測」：在觀察期間內，股價碰到所在半通道的邊界，但收盤守在半通道內。
// 半通道寬 = 上緣 − 下緣（= 1 倍 K 個標準差，會隨股票波動自動縮放）。
// - 支撐回測（回測下緣）：最低價 ≤ 下緣 + 容許 × 半通道寬，且收盤 ≥ 下緣
//   上半通道的下緣是月線，下半通道的下緣是下軌。
// - 壓力測試（測上緣）：最高價 ≥ 上緣 − 容許 × 半通道寬，且收盤 ≤ 上緣
//   上半通道的上緣是上軌，下半通道的上緣是月線。
// 一次回測之後，收盤要先離開邊界至少「拉開」× 半通道寬，再碰到邊界才算下一次；
// 貼著邊界走的那幾天只算一次。
(function (root) {
  "use strict";

  const DEFAULTS = {
    period: 20, // 布林週期（月線）
    k: 2, // 標準差倍數
    lookback: 20, // 觀察期間（交易日，含最後一天）
    tolerance: 0.1, // 觸碰容許：半通道寬的比例
    rebound: 0.3, // 兩次回測之間至少拉開：半通道寬的比例
    minTests: 2, // 至少回測次數
    minInZone: 0.6, // 觀察期間收盤落在同一半通道的最低比例
    mode: "support", // support | resistance | either
    squeezeDays: 5, //
  };

  // 權證小哥公開提過的布林條件（CMoney〈選股＝夾娃娃 布林通道一翹就賺〉）。
  // A：帶寬 ≤ 5% 收窄整理後開始往上翹，斜率 ≥ 1%
  //    「斜率」原文沒說是哪條線；這裡用上軌的日變化率 (上軌今 / 上軌昨 − 1)。
  // C：月線斜率 ≥ 0.4%（月線日變化率），股價在月線與上軌之間 → 多頭
  const XIAOGE = {
    maxBandwidth: 5, // %
    minUpperSlope: 1, // %
    minMidSlope: 0.4, // %
  };

  const DIRECT = {
    maxDays: 10, // 下軌走到上軌最多幾個交易日
    maxPullback: 0.3, // 途中收盤最多拉回：半通道寬的比例
    maxAgo: 2, // 碰上軌的那天距離選定日最多幾個交易日（0 = 當天）
  };

  function pctChange(a, b) {
    return b > 0 ? (a / b - 1) * 100 : 0;
  }

  // A：前 squeezeDays 天裡帶寬曾 ≤ maxBandwidth，且當天上軌斜率 ≥ minUpperSlope。
  function isSqueezeBreakout(r, p) {
    const q = Object.assign({}, XIAOGE, p || {});
    return r.minBandwidth != null && r.minBandwidth <= q.maxBandwidth && r.upperSlope >= q.minUpperSlope;
  }

  function round(x, d) {
    const p = Math.pow(10, d);
    return Math.round(x * p) / p;
  }

  // 每天的布林值；前 period-1 天沒有值（null）。
  function bands(closes, period, k) {
    const out = new Array(closes.length).fill(null);
    for (let i = period - 1; i < closes.length; i++) {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += closes[j];
      const mid = sum / period;
      let v = 0;
      for (let j = i - period + 1; j <= i; j++) v += (closes[j] - mid) ** 2;
      const sd = Math.sqrt(v / period);
      out[i] = { mid, upper: mid + k * sd, lower: mid - k * sd, sd };
    }
    return out;
  }

  // "upper" | "lower" | "above"（超過上軌）| "below"（跌破下軌）
  function zoneOf(close, b) {
    if (close > b.upper) return "above";
    if (close >= b.mid) return "upper";
    if (close >= b.lower) return "lower";
    return "below";
  }

  function edges(zone, b) {
    const e =
      zone === "upper"
        ? { floor: b.mid, ceil: b.upper }
        : { floor: b.lower, ceil: b.mid };
    e.width = e.ceil - e.floor;
    return e;
  }

  // 每天的狀態：touch = 碰到邊界且收盤守住；away = 收盤已離開邊界夠遠。
  function supportState(bar, zone, b, o) {
    const { floor, width } = edges(zone, b);
    return {
      touch: bar.low <= floor + o.tolerance * width && bar.close >= floor,
      away: bar.close >= floor + o.rebound * width,
    };
  }

  function resistanceState(bar, zone, b, o) {
    const { ceil, width } = edges(zone, b);
    return {
      touch: bar.high >= ceil - o.tolerance * width && bar.close <= ceil,
      away: bar.close <= ceil - o.rebound * width,
    };
  }

  // states: [{touch, away} | null]，null 代表那天不在同一半通道（不算、也不重新計數）。
  // 回傳每次回測的日期。碰到後要先出現 away 的一天，下一次 touch 才算新的一次。
  function countEpisodes(states, dates) {
    const out = [];
    let armed = true;
    for (let i = 0; i < states.length; i++) {
      const st = states[i];
      if (!st) continue;
      if (st.touch) {
        if (armed) {
          out.push(dates[i]);
          armed = false;
        }
      } else if (st.away) {
        armed = true;
      }
    }
    return out;
  }

  // bars: 依日期由舊到新 [{date, open, high, low, close, volume}]
  // 回傳 null 代表資料不足；否則回傳這檔股票在最後一天的分析結果。
  function analyze(bars, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const need = o.period + o.lookback - 1;
    if (!bars || bars.length < need) return null;
    const closes = bars.map((b) => b.close);
    const bb = bands(closes, o.period, o.k);
    const last = bars.length - 1;
    const lastBand = bb[last];
    const zone = zoneOf(bars[last].close, lastBand);
    const prevBand = bb[last - 1];
    const bwAt = (b) => (b.mid > 0 ? ((b.upper - b.lower) / b.mid) * 100 : 0);
    const recentBw = [];
    for (let i = Math.max(o.period - 1, last - o.squeezeDays); i < last; i++) recentBw.push(bwAt(bb[i]));
    const common = {
      zone,
      close: bars[last].close,
      mid: round(lastBand.mid, 2),
      upper: round(lastBand.upper, 2),
      lower: round(lastBand.lower, 2),
      midSlope: round(pctChange(lastBand.mid, prevBand.mid), 2),
      upperSlope: round(pctChange(lastBand.upper, prevBand.upper), 2),
      bandwidth: round(bwAt(lastBand), 2),
      minBandwidth: recentBw.length ? round(Math.min(...recentBw), 2) : null,
    };
    const from0 = bars.length - o.lookback;
    common.periodReturn =
      bars[from0].close > 0 ? round(((bars[last].close - bars[from0].close) / bars[from0].close) * 100, 2) : 0;
    const span0 = lastBand.upper - lastBand.lower;
    common.pctB = round(span0 > 0 ? (bars[last].close - lastBand.lower) / span0 : 0.5, 3);
    if (zone !== "upper" && zone !== "lower") {
      return Object.assign(common, {
        qualified: false,
        tests: 0,
        supportTests: 0,
        resistanceTests: 0,
        supportDates: [],
        resistanceDates: [],
        lastTest: null,
        inZone: 0,
        inZoneRatio: 0,
      });
    }

    const from = bars.length - o.lookback;
    const sup = [];
    const res = [];
    const dates = [];
    let inZone = 0;
    for (let i = from; i <= last; i++) {
      const bar = bars[i];
      const b = bb[i];
      const z = zoneOf(bar.close, b);
      dates.push(bar.date);
      if (z !== zone) {
        sup.push(null);
        res.push(null);
        continue;
      }
      inZone++;
      sup.push(supportState(bar, zone, b, o));
      res.push(resistanceState(bar, zone, b, o));
    }
    const supportDates = countEpisodes(sup, dates);
    const resistanceDates = countEpisodes(res, dates);
    const testDates =
      o.mode === "resistance"
        ? resistanceDates
        : o.mode === "either"
          ? [...supportDates, ...resistanceDates].sort()
          : supportDates;
    const tests = testDates.length;
    const inZoneRatio = inZone / o.lookback;
    const lastTest = testDates[tests - 1] || null;

    return Object.assign(common, {
      qualified: tests >= o.minTests && inZoneRatio >= o.minInZone,
      tests,
      supportTests: supportDates.length,
      resistanceTests: resistanceDates.length,
      supportDates,
      resistanceDates,
      lastTest,
      inZone,
      inZoneRatio,
    });
  }

  // 直攻上軌：碰到下軌後，途中沒有再碰下軌、也沒有大幅拉回，就走到上軌。
  // - 起點 = 碰上軌之前最後一次碰下軌的那天（最低價 ≤ 下軌 + 容許 × 半通道寬）
  // - 終點 = 起點之後第一次碰上軌的那天（最高價 ≥ 上軌 − 容許 × 半通道寬），不能和起點同一天
  // - 途中回檔 = 起點到終點之間，收盤從先前最高收盤拉回的幅度 ÷ 當天半通道寬，取最大值
  // 每天都用當天的布林值，不用之後的資料。只看最近一次；碰上軌後又跌回下軌就作廢。
  // 回傳 null 代表資料不足或沒有這種走勢；天數以交易日計，起點、終點相差幾天就是幾天。
  function directRun(bars, opts) {
    const o = Object.assign({}, DEFAULTS, DIRECT, opts || {});
    const last = (bars ? bars.length : 0) - 1;
    // 起點最早可能落在 maxAgo + maxDays 天前，那天也要有布林值
    if (last < o.period - 1 + o.maxAgo + o.maxDays) return null;
    const bb = bands(bars.map((b) => b.close), o.period, o.k);
    let start = -1;
    let peak = 0;
    let pullback = 0;
    let run = null;
    for (let i = last - o.maxAgo - o.maxDays; i <= last; i++) {
      const { upper, mid, lower } = bb[i];
      const half = mid - lower;
      if (!(half > 0)) {
        start = -1; // 通道寬為 0，上下軌重疊，無法判斷方向
        continue;
      }
      const { high, low, close } = bars[i];
      if (low <= lower + o.tolerance * half) {
        start = i;
        peak = close;
        pullback = 0;
        run = null;
        continue;
      }
      if (start < 0) continue;
      peak = Math.max(peak, close);
      pullback = Math.max(pullback, (peak - close) / half);
      if (high >= upper - o.tolerance * half) {
        run = { start, end: i, pullback };
        start = -1;
      }
    }
    if (!run) return null;
    const days = run.end - run.start;
    const ago = last - run.end;
    if (days > o.maxDays || ago > o.maxAgo || run.pullback > o.maxPullback) return null;
    const from = bars[run.start];
    const to = bars[run.end];
    return {
      startDate: from.date,
      endDate: to.date,
      days,
      ago,
      pullback: round(run.pullback * 100, 1), // % 半通道
      gain: round(pctChange(to.close, from.close), 2), // 起點收盤 → 終點收盤
    };
  }

  // snapshots: 依日期由舊到新 [{date, rows: daily_price 陣列}]
  // 把全市場每日快照轉成每檔股票的 K 線序列，只保留每天都有有效價格的股票。
  function seriesFromSnapshots(snapshots) {
    const n = snapshots.length;
    const map = new Map();
    snapshots.forEach((snap, di) => {
      for (const r of snap.rows || []) {
        const ok = [r.open, r.high, r.low, r.close].every(
          (x) => typeof x === "number" && x > 0,
        );
        if (!ok) continue;
        let s = map.get(r.id);
        if (!s) {
          s = { id: r.id, name: r.name, bars: [], lastIdx: -1 };
          map.set(r.id, s);
        }
        if (s.lastIdx !== di - 1) {
          // 中間缺一天 → 序列不連續，整檔跳過
          s.broken = true;
        }
        s.lastIdx = di;
        s.name = r.name || s.name;
        s.bars.push({
          date: snap.date,
          open: r.open,
          high: r.high,
          low: r.low,
          close: r.close,
          volume: r.volume || 0,
        });
      }
    });
    const out = [];
    for (const s of map.values()) {
      if (s.broken || s.bars.length !== n) continue;
      out.push({ id: s.id, name: s.name, bars: s.bars });
    }
    return out;
  }

  function avgVolume(bars, days) {
    const slice = bars.slice(-days);
    if (!slice.length) return 0;
    return slice.reduce((a, b) => a + (b.volume || 0), 0) / slice.length;
  }

  function taiexTrend(history, date) {
    const closes = new Map();
    for (const row of history) {
      const [y, m, d] = row.date.split("/").map(Number);
      const iso = [y + 1911, String(m).padStart(2, "0"), String(d).padStart(2, "0")].join("-");
      if (iso <= date) closes.set(iso, row.index);
    }
    const values = [...closes.keys()].sort().slice(-20).map((day) => closes.get(day));
    if (!closes.has(date) || values.length < 20 || !values.every((v) => Number.isFinite(v) && v > 0)) return null;
    const close = closes.get(date);
    const mid = values.reduce((a, b) => a + Math.round(b * 100), 0) / 2000;
    return { close, mid, above: close > mid };
  }

  // A + M1 的個股條件。斜率以分為單位計算，避免用表格的四捨五入值篩選。
  function firstPullback(stock, trend, limit) {
    const { bars, id } = stock;
    if (!trend?.above || !/^(?!00)\d{4}$/.test(id) || bars.length !== 39) return null;
    const last = bars[38];
    const amount = last.close * last.volume;
    if (amount < 50000000) return null;
    const avg = avgVolume(bars, 20);
    const volumeRatio = last.volume * 100 / avg;
    if (volumeRatio > limit) return null;
    const cents = bars.slice(-21).map((bar) => Math.round(bar.close * 100));
    const midSlope = (cents[20] - cents[0]) * 100 / cents.slice(0, 20).reduce((a, b) => a + b, 0);
    if (midSlope < 1.2 || midSlope >= 1.5) return null;
    const r = analyze(bars, { minTests: 1 });
    if (!r.qualified || r.zone !== "upper" || r.supportTests !== 1 || r.lastTest !== last.date) return null;
    return { ...r, volumeRatio, midSlope, amount };
  }

  const api = {
    firstPullback,
    taiexTrend,
    DEFAULTS,
    XIAOGE,
    isSqueezeBreakout,
    bands,
    zoneOf,
    countEpisodes,
    analyze,
    DIRECT,
    directRun,
    seriesFromSnapshots,
    avgVolume,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.Bollinger = api;
})(typeof window !== "undefined" ? window : globalThis);
