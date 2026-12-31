"""選股日誌（docs/journal.html）的全市場等權基準，寫 docs/data/journal/。

- calendar.json：{"dates": [...]}，START 起的交易日。
- market/{YYYY-MM}.json：{"paths": {進場日: [第 1、2、3…個交易日收盤的報酬 %]}}。

每個進場日：所有上市櫃普通股都在當天開盤等額買進後放著（不再平衡），逐日取平均
報酬，未扣成本。算法和前端 journal.js 算單一個股時相同：除權息用 adj_factor 還原，
停牌沿用最後收盤，整天鎖在漲停（買不到）的不計。每個進場日最多算 KEEP_DAYS 日。
下市股票仍在 stock_history 裡，不會只留下活著的。
"""

import argparse
import json
import os
import re

import numpy as np

MARKETS = ("twse", "tpex")
STOCK_FILE = re.compile(r"^((?!00)\d{4})\.json$")
START = "2026-12-01"  # 日誌上線前夕；更早的進場日不會有紀錄
KEEP_DAYS = 250
MIN_STOCKS = 500  # 當天成交檔數太少就不是正常交易日（資料不完整）
LIMIT_UP = 1.095


def _load(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(path + ".tmp", path)


def adjusted(rows, events):
    """[(日期, 還原開盤, 還原收盤, 整天鎖漲停)]，由舊到新；開收盤無效的列略過。"""
    out, prev = [], None
    for r in sorted(rows, key=lambda r: r["date"]):
        o, h, low, c = (r.get(k) for k in ("open", "high", "low", "close"))
        if not all(isinstance(v, (int, float)) and v > 0 for v in (o, h, low, c)):
            continue
        f = 1.0
        for e in events:
            if r["date"] < e[0]:
                f *= e[1]
        locked = o == h == low == c and prev is not None and c * f >= prev * LIMIT_UP
        out.append((r["date"], o * f, c * f, locked))
        prev = c * f
    return out


def load_stocks(data_dir):
    stocks = []
    for market in MARKETS:
        events = (_load(os.path.join(data_dir, market, "adj_factor.json")) or {}).get("events", {})
        folder = os.path.join(data_dir, market, "stock_history")
        for name in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
            m = STOCK_FILE.match(name)
            rows = _load(os.path.join(folder, name)) if m else None
            if rows:
                stocks.append(adjusted(rows, events.get(m.group(1), [])))
    return stocks


def compute(stocks, start=START, min_stocks=MIN_STOCKS, keep=KEEP_DAYS):
    """回傳 (交易日, {進場日: [報酬 %]})。"""
    counts = {}
    for rows in stocks:
        for d, *_ in rows:
            if d >= start:
                counts[d] = counts.get(d, 0) + 1
    dates = sorted(d for d, n in counts.items() if n >= min_stocks)
    index = {d: i for i, d in enumerate(dates)}
    opens = np.full((len(stocks), len(dates)), np.nan)
    closes = np.full((len(stocks), len(dates)), np.nan)
    for s, rows in enumerate(stocks):
        for d, o, c, locked in rows:
            i = index.get(d)
            if i is None:
                continue
            closes[s, i] = c
            if not locked:
                opens[s, i] = o
    for i in range(1, len(dates)):  # 停牌沿用最後收盤
        gap = np.isnan(closes[:, i])
        closes[gap, i] = closes[gap, i - 1]
    paths = {}
    for i, d in enumerate(dates):
        ok = ~np.isnan(opens[:, i])
        if ok.any():
            r = closes[ok, i : i + keep] / opens[ok, i][:, None] - 1
            paths[d] = [round(float(v), 2) for v in 100 * r.mean(axis=0)]
    return dates, paths


def build(data_dir, **kw):
    dates, paths = compute(load_stocks(data_dir), **kw)
    if not dates:
        raise SystemExit("stock_history 沒有可用的交易日")
    months = {}
    for d, p in paths.items():
        months.setdefault(d[:7], {})[d] = p
    out = os.path.join(data_dir, "journal")
    for month, p in months.items():
        _write(os.path.join(out, "market", f"{month}.json"), {"paths": p})
    _write(os.path.join(out, "calendar.json"), {"dates": dates})
    print(f"journal: {len(dates)} days, {dates[0]} ~ {dates[-1]}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ap.add_argument("--data-dir", default=os.path.join(root, "docs", "data"))
    build(ap.parse_args().data_dir)
