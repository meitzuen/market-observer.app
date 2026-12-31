"""權證與五碼以上 ETF 的每日價格：每日個股資料（daily_price）沒有收這兩類，持股試算算市值用。

資料來源（公開網站，不經 market.smallplum.xyz）：

- 權證、ETF 的收盤價與最後買價：證交所 ``afterTrading/MI_INDEX``、櫃買中心 ``afterTrading/otc``
- 權證的標的、履約價、行使比例、到期日：證交所 OpenAPI ``t187ap37_L``、櫃買中心 OpenAPI ``tpex_warrant_issue``

輸出：

- ``quotes/{代號前三碼}.json``：{"dates": [日期], "items": {代號: {"name", "market", "kind": 購|售,
  "uid": 標的代號, "uname": 標的名稱, "strike", "ratio": 每單位可換股數, "last": 最後交易日（上市）,
  "exp": 到期日, "p": [價格]}}}
- ``quotes/index.json``：{"updated", "dates"}

ETF 只有 name、market 和 p。``p`` 和 ``dates`` 等長：正數＝收盤價；負數＝當天沒成交，絕對值是最後買價；null＝沒有買價或還沒上市。
只有上市、上櫃同一天都抓到才寫入，頁面不會看到半套。

    python src/fetch_quotes.py            # 補最近 10 個日曆天
    python src/fetch_quotes.py --days 60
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
from fetch_stock_events import roc

KEEP_DATES = 40
CODE_RE = re.compile(r"^((0[3-8]\d{3}|7[0-3]\d{3})[0-9A-Z]|00\d{3}[A-Z]?)$")  # 權證、ETF
TWSE_TYPES = {"0999": "購", "0999P": "售", "0099P": None}  # 0099P 是 ETF；牛熊證只有幾十檔，沒收
TWSE_INFO = "https://openapi.twse.com.tw/v1/opendata/t187ap37_L"
TPEX_INFO = "https://www.tpex.org.tw/openapi/v1/tpex_warrant_issue"

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "docs", "data", "quotes")


def price(close, bid):
    """收盤價；沒成交就用最後買價並標成負數；都沒有回傳 None。"""
    c, b = num(close), num(bid)
    if c:
        return c
    return -b if b else None


def table_rows(tables, want, required):
    """找到標題含 want 的表，轉成 dict。欄名去掉空白；欄位對不上就報錯，不要抓錯欄。"""
    for t in tables or []:
        if want in (t.get("title") or "") and t.get("data"):
            fields = [re.sub(r"\s", "", f) for f in t["fields"]]
            if any(c not in fields for c in required):
                raise FetchError(f"{t['title']} 欄位與預期不符：{fields[:6]}")
            return [dict(zip(fields, (str(c).strip() for c in r))) for r in t["data"]]
    return []


def parse_twse(data, kind):
    need = ["證券代號", "證券名稱", "收盤價", "最後揭示買價"] + (["標的代號", "標的名稱"] if kind else [])
    rows = table_rows(data.get("tables"), "每日收盤行情", need)
    return {
        r["證券代號"]: {
            "name": r["證券名稱"],
            "market": "twse",
            **({"kind": kind, "uid": r["標的代號"], "uname": r["標的名稱"]} if kind else {}),
            "price": price(r["收盤價"], r["最後揭示買價"]),
        }
        for r in rows
        if CODE_RE.match(r["證券代號"])
    }


def parse_tpex(data):
    rows = table_rows(data.get("tables"), "每日收盤行情", ["代號", "名稱", "收盤", "最後買價"])
    return {
        r["代號"]: {"name": r["名稱"], "market": "tpex", "price": price(r["收盤"], r["最後買價"])}
        for r in rows
        if CODE_RE.match(r["代號"])
    }


def fetch_day(session, day):
    """一天的所有權證與 ETF；休市或還沒收盤回傳 None。"""
    ymd = day.strftime("%Y%m%d")
    out = {}
    for i, (code, kind) in enumerate(TWSE_TYPES.items()):
        if i:
            time.sleep(6)
        data = get_json(session, f"{TWSE}/afterTrading/MI_INDEX?date={ymd}&type={code}&response=json", tries=5, wait=10)
        got = parse_twse(data, kind)
        if code == "0999" and not got:
            if data.get("stat") == "OK" and any(t.get("data") for t in data.get("tables") or []):
                raise FetchError(f"{day} 上市權證行情找不到資料表")
            return None
        if not got:
            raise FetchError(f"{day} 上市行情（{code}）是空的")
        out.update(got)
    # AL＝所有證券，一次拿到權證與 ETF
    tpex = parse_tpex(get_json(session, f"{TPEX}/afterTrading/otc?date={day:%Y/%m/%d}&type=AL&response=json", tries=5, wait=10))
    if not tpex:
        raise FetchError(f"{day} 上市有行情、上櫃沒有")
    out.update(tpex)
    return out


def ymd_iso(raw):
    m = re.match(r"^(\d{4})(\d{2})(\d{2})$", str(raw or "").strip())
    return "-".join(m.groups()) if m else None


def parse_info(twse, tpex):
    """代號 → 名稱、標的、履約價、每單位可換股數、日期。"""
    out = {}
    for r in twse:
        ratio = num(r["最新標的履約配發數量(每仟單位權證)"])
        out[r["權證代號"].strip()] = {
            "name": r["權證簡稱"].strip(),
            "strike": num(r["最新履約價格(元)/履約指數"]),
            "ratio": round(ratio / 1000, 6) if ratio else None,
            "last": roc(r["最後交易日"]),
            "exp": roc(r["履約截止日"]),
        }
    for r in tpex:
        out[r["Code"].strip()] = {
            "name": r["Name"].strip(),
            "kind": r["Type"].strip()[-1:],
            "uid": r["UnderlyingStockCode"].strip(),
            "uname": r["UnderlyingStock"].strip(),
            "strike": num(r["LatestExercisePrice"]),
            "ratio": num(r["Latest ExerciseRatio"]),
            "exp": ymd_iso(r["ExpiryDate"]),
        }
    return out


def merge(shards, days, info):
    """把新的日子併進舊資料，只留最近 KEEP_DATES 個交易日、最新一天還在掛牌的。

    代號會回收給新權證用：名稱變了就當成另一檔，不沿用舊價格。
    """
    old = {}
    for s in shards.values():
        for code, it in s["items"].items():
            old[code] = (it, dict(zip(s["dates"], it["p"])))
    have = {d for s in shards.values() for d in s["dates"]}
    dates = sorted(have | set(days))[-KEEP_DATES:]
    newest = max(days)
    # 補的全是舊日子時，掛牌名單仍以原本最新那天為準
    live = days[newest] if newest == dates[-1] else {c: it for c, (it, _) in old.items()}
    out = {}
    for code, row in live.items():
        prev, prices = old.get(code, ({}, {}))
        same = prev.get("name") == row["name"]
        prices = dict(prices) if same else {}
        for d, rows in days.items():
            if code in rows and rows[code]["name"] == row["name"]:
                prices[d] = rows[code]["price"]
        item = {k: v for k, v in (prev if same else {}).items() if k != "p"}
        item.update({k: v for k, v in row.items() if k not in ("price", "p")})
        extra = info.get(code)
        if extra and extra["name"] == row["name"]:
            item.update({k: v for k, v in extra.items() if v})
        item["p"] = [prices.get(d) for d in dates]
        out.setdefault(code[:3], {"dates": dates, "items": {}})["items"][code] = item
    return out, dates


def load(out_dir):
    shards = {}
    if os.path.isdir(out_dir):
        for name in os.listdir(out_dir):
            if re.match(r"^\d{3}\.json$", name):
                with open(os.path.join(out_dir, name), encoding="utf-8") as f:
                    shards[name[:3]] = json.load(f)
    return shards


def write(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


def update(session, now, back, out_dir=OUT):
    shards = load(out_dir)
    have = {d for s in shards.values() for d in s["dates"]}
    days, errors = {}, []
    today = now.date()
    for n in range(back, -1, -1):
        d = today - timedelta(days=n)
        if d.weekday() >= 5 or d.isoformat() in have:
            continue
        try:
            rows = fetch_day(session, d)
        except FetchError as e:
            errors.append(str(e))
            continue
        if rows:
            days[d.isoformat()] = rows
    if not days:
        return [], errors
    try:
        info = parse_info(get_json(session, TWSE_INFO), get_json(session, TPEX_INFO))
    except (FetchError, KeyError) as e:
        # 價格照樣更新；標的與到期日沿用上一份
        errors.append(f"權證基本資料取不到：{e}")
        info = {}
    out, dates = merge(shards, days, info)
    os.makedirs(out_dir, exist_ok=True)
    # 整組都下市的前三碼也要改寫成空的，否則舊檔會一直留著
    for key in set(shards) | set(out):
        write(os.path.join(out_dir, f"{key}.json"), out.get(key, {"dates": dates, "items": {}}))
    write(os.path.join(out_dir, "index.json"), {"updated": now.isoformat(timespec="minutes"), "dates": dates})
    return sorted(days), errors


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=10, help="往回檢查幾個日曆天")
    a = ap.parse_args(argv)
    added, errors = update(requests.Session(), datetime.now(TAIPEI), a.days)
    print(f"權證與 ETF 行情新增 {len(added)} 天：{'、'.join(added) or '沒有新的交易日'}")
    for e in errors:
        print(f"::warning::{e}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
