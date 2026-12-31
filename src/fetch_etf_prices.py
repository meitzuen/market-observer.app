"""五碼以上 ETF（00663L、00878…）的每日收盤價：寫 ``etf_prices.json``，持股試算算市值用。

每日個股資料（daily_price）只有四碼的 ETF，其他的在這裡補。
資料來源（公開網站，不經 market.smallplum.xyz）：證交所 ``afterTrading/MI_INDEX``、櫃買中心 ``afterTrading/otc``。

    {"updated": "...", "dates": [日期], "items": {代號: {"name", "market", "p": [價格]}}}

``p`` 和 ``dates`` 等長：正數＝收盤價；負數＝當天沒成交，絕對值是最後買價；null＝查無價格。
上市、上櫃同一天都抓到才寫入，頁面不會看到半套。

    python src/fetch_etf_prices.py            # 補最近 10 個日曆天
    python src/fetch_etf_prices.py --days 60
"""

import argparse
import json
import os
import re
import sys
import time
from datetime import datetime, timedelta

import requests

from fetch_market_chips import TAIPEI, TPEX, TWSE, FetchError, get_json, num

KEEP_DATES = 60
CODE_RE = re.compile(r"^00\d{3}[A-Z]?$")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "docs", "data", "etf_prices.json")


def price(close, bid):
    """收盤價；沒成交就用最後買價並標成負數；都沒有回傳 None。"""
    c, b = num(close), num(bid)
    if c:
        return c
    return -b if b else None


def parse(data, market, cols):
    """cols：代號、名稱、收盤、買價的欄名。欄位對不上就報錯，不要抓錯欄。"""
    for t in data.get("tables") or []:
        if "每日收盤行情" in (t.get("title") or "") and t.get("data"):
            fields = [re.sub(r"\s", "", f) for f in t["fields"]]
            if any(c not in fields for c in cols):
                raise FetchError(f"{t['title']} 欄位與預期不符：{fields[:6]}")
            at = [fields.index(c) for c in cols]
            rows = ([str(r[i]).strip() for i in at] for r in t["data"])
            return {r[0]: {"name": r[1], "market": market, "price": price(r[2], r[3])} for r in rows if CODE_RE.match(r[0])}
    return {}


def fetch_day(session, day):
    """一天的所有 ETF；休市或還沒收盤回傳 None。"""
    # 0099P、EE 都是只列 ETF
    url = f"{TWSE}/afterTrading/MI_INDEX?date={day:%Y%m%d}&type=0099P&response=json"
    data = get_json(session, url, tries=5, wait=10)
    twse = parse(data, "twse", ["證券代號", "證券名稱", "收盤價", "最後揭示買價"])
    if not twse:
        if any(t.get("data") for t in data.get("tables") or []):
            raise FetchError(f"{day} 上市 ETF 行情找不到資料表")
        return None
    url = f"{TPEX}/afterTrading/otc?date={day:%Y/%m/%d}&type=EE&response=json"
    tpex = parse(get_json(session, url, tries=5, wait=10), "tpex", ["代號", "名稱", "收盤", "最後買價"])
    if not tpex:
        raise FetchError(f"{day} 上市有 ETF 行情、上櫃沒有")
    return {**twse, **tpex}


def merge(old, days):
    """併進新的日子，只留最近 KEEP_DATES 個交易日；整段都沒有價格的（下市）不留。"""
    prices = {c: dict(zip(old.get("dates", []), it["p"])) for c, it in old.get("items", {}).items()}
    meta = {c: {"name": it["name"], "market": it["market"]} for c, it in old.get("items", {}).items()}
    for d in sorted(days):
        for code, r in days[d].items():
            prices.setdefault(code, {})[d] = r["price"]
            meta[code] = {"name": r["name"], "market": r["market"]}
    dates = sorted(set(old.get("dates", [])) | set(days))[-KEEP_DATES:]
    items = {c: {**meta[c], "p": [prices[c].get(d) for d in dates]} for c in sorted(prices)}
    return {"dates": dates, "items": {c: it for c, it in items.items() if any(it["p"])}}


def update(session, now, back, path=OUT):
    old = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
    days, errors = {}, []
    for n in range(back, -1, -1):
        d = now.date() - timedelta(days=n)
        if d.weekday() >= 5 or d.isoformat() in old.get("dates", []):
            continue
        try:
            rows = fetch_day(session, d)
        except FetchError as e:
            errors.append(str(e))
            continue
        if rows:
            days[d.isoformat()] = rows
        time.sleep(5)  # 證交所連續查詢會擋
    if days:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path + ".tmp", "w", encoding="utf-8") as f:
            json.dump({"updated": now.isoformat(timespec="minutes"), **merge(old, days)}, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(path + ".tmp", path)
    return sorted(days), errors


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=10, help="往回檢查幾個日曆天")
    a = ap.parse_args(argv)
    added, errors = update(requests.Session(), datetime.now(TAIPEI), a.days)
    print(f"ETF 收盤價新增 {len(added)} 天：{'、'.join(added) or '沒有新的交易日'}")
    for e in errors:
        print(f"::warning::{e}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
