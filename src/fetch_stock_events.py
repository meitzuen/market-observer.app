"""個股事件：重大訊息、除權息、停券、停止先賣後買當沖、月營收。

資料來源：證交所 OpenAPI（上市）與櫃買中心 OpenAPI（上櫃），都是公開資料。
OpenAPI 只給「最新一份」，歷史靠每天累積：

- 重大訊息：檔案內是前一天的發言，保留 NEWS_DAYS 天；漏抓的日子無法從這裡補。
- 月營收：保留 REVENUE_MONTHS 個月。

輸出：
- ``events/{代號前兩碼}.json``：{"stocks": {代號: {"news": [{date,time,title,clause}],
  "revenue": [{month,value,mom,yoy,ytd}]}}}（value 單位仟元，其餘 %）
- ``events/upcoming.json``：{"updated", "events": [{id,name,market,type,date,end?,note}]}，
  type：exdiv 除權息、short 停券、daytrade 停止先賣後買

    python src/fetch_stock_events.py
"""

import json
import os
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone

import requests

TWSE = "https://openapi.twse.com.tw/v1"
TPEX = "https://www.tpex.org.tw/openapi/v1"
HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
NEWS_DAYS = 90
REVENUE_MONTHS = 25
KEEP_PAST_DAYS = 30  # upcoming.json 也留最近過去的，行事曆往前翻才看得到
STOCK_RE = re.compile(r"^\d{4,6}[A-Z]?$")
TAIPEI = timezone(timedelta(hours=8))

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "docs", "data", "events")

SOURCES = {
    "news": {"twse": f"{TWSE}/opendata/t187ap04_L", "tpex": f"{TPEX}/mopsfin_t187ap04_O"},
    "revenue": {"twse": f"{TWSE}/opendata/t187ap05_L", "tpex": f"{TPEX}/mopsfin_t187ap05_O"},
    "exdiv": {"twse": f"{TWSE}/exchangeReport/TWT48U_ALL", "tpex": f"{TPEX}/tpex_exright_prepost"},
    "short": {"twse": f"{TWSE}/exchangeReport/BFI84U", "tpex": f"{TPEX}/tpex_margin_trading_term"},
    "daytrade": {"twse": f"{TWSE}/exchangeReport/TWTBAU1", "tpex": f"{TPEX}/tpex_intraday_trading_pre"},
}


class FetchError(RuntimeError):
    pass


def roc(raw):
    """'1151228' → '2026-12-28'；不合法回傳 None。"""
    m = re.match(r"^(\d{3})(\d{2})(\d{2})$", str(raw or "").strip())
    if not m:
        return None
    try:
        return date(int(m[1]) + 1911, int(m[2]), int(m[3])).isoformat()
    except ValueError:
        return None


def pick(row, *keys):
    """上市、上櫃欄名不同；證交所的『主旨 』還帶空白。"""
    for k, v in row.items():
        if k.strip() in keys:
            return str(v).strip()
    raise FetchError(f"找不到欄位 {keys}：{list(row)[:8]}")


def code_of(row):
    code = pick(row, "公司代號", "SecuritiesCompanyCode", "Code")
    return code if STOCK_RE.match(code) else None


def pct(raw):
    try:
        return round(float(raw), 2)
    except ValueError:
        return None


def parse_news(rows):
    out = {}
    for r in rows:
        code, day = code_of(r), roc(pick(r, "發言日期"))
        if not code or not day:
            continue
        t = pick(r, "發言時間").zfill(6)
        out.setdefault(code, []).append(
            {
                "date": day,
                "time": f"{t[:2]}:{t[2:4]}",
                "title": re.sub(r"\s+", " ", pick(r, "主旨"))[:200],
                "clause": pick(r, "符合條款"),
            }
        )
    return out


def parse_revenue(rows):
    out = {}
    for r in rows:
        code, ym = code_of(r), pick(r, "資料年月")
        if not code or not re.match(r"^\d{5}$", ym):
            continue
        try:
            value = int(pick(r, "營業收入-當月營收"))
        except ValueError:
            continue
        out[code] = [
            {
                "month": f"{int(ym[:3]) + 1911}-{ym[3:]}",
                "value": value,
                "mom": pct(pick(r, "營業收入-上月比較增減(%)")),
                "yoy": pct(pick(r, "營業收入-去年同月增減(%)")),
                "ytd": pct(pick(r, "累計營業收入-前期比較增減(%)")),
            }
        ]
    return out


def _amount(raw):
    try:
        v = float(raw)
    except ValueError:
        return None
    return f"{v:.4f}".rstrip("0").rstrip(".") if v > 0 else None


def parse_exdiv(rows):
    out = []
    for r in rows:
        code, day = code_of(r), roc(pick(r, "Date", "ExRrightsExDividendDate"))
        if not code or not day:
            continue
        kind = pick(r, "Exdividend", "ExRrightsExDividend").replace("除", "")
        cash, stock = _amount(pick(r, "CashDividend")), _amount(pick(r, "StockDividendRatio"))
        note = "、".join(filter(None, [cash and f"現金 {cash} 元", stock and f"配股率 {stock}"]))
        name = pick(r, "Name", "CompanyName")
        out.append({"id": code, "name": name, "type": "exdiv", "date": day, "note": f"除{kind}" + (f"：{note}" if note else "，金額未公告")})
    return out


def last_day(row, *keys):
    """上櫃當沖表給的是『恢復日』，換成最後一個停止日，和上市的『迄日』一致。"""
    for k, v in row.items():
        if k.strip() == "DayOfReinstatingSellThenBuy" and roc(v):
            return (date.fromisoformat(roc(v)) - timedelta(days=1)).isoformat()
    return roc(pick(row, *keys))


def _parse_span(kind, start_keys, end_keys):
    def parse(rows):
        out = []
        for r in rows:
            code, start, end = code_of(r), roc(pick(r, *start_keys)), last_day(r, *end_keys)
            if code and start:
                out.append(
                    {"id": code, "name": pick(r, "Name", "CompanyName"), "type": kind, "date": start, "end": end, "note": pick(r, "Reason")}
                )
        return out

    return parse


PARSERS = {
    "news": parse_news,
    "revenue": parse_revenue,
    "exdiv": parse_exdiv,
    "short": _parse_span("short", ("StartDate", "ShortSaleSuspensionStartDate"), ("EndDate", "ShortSaleSuspensionEndDate")),
    "daytrade": _parse_span("daytrade", ("StartDate", "FirstDayToSuspendSellThenBuy"), ("EndDate", "DayOfReinstatingSellThenBuy")),
}


def fetch(session, url, tries=4, wait=5):
    last = None
    for i in range(tries):
        if i:
            time.sleep(wait * i)
        try:
            res = session.get(url, headers=HEADERS, timeout=40)
            res.raise_for_status()
            rows = res.json()
            if isinstance(rows, list):
                return rows
            last = "回應不是陣列"
        except (requests.RequestException, ValueError) as e:
            last = e
    raise FetchError(f"{url} 取不到：{last}")


def merge_list(old, new, key, keep):
    """同 key 以新的為準，由新到舊。"""
    seen = {key(x): x for x in old}
    seen.update({key(x): x for x in new})
    return [x for x in sorted(seen.values(), key=key, reverse=True) if keep(x)]


def load_stocks(out=OUT):
    stocks = {}
    for name in sorted(os.listdir(out)) if os.path.isdir(out) else []:
        if re.match(r"^\d{2}\.json$", name):
            with open(os.path.join(out, name), encoding="utf-8") as f:
                stocks.update(json.load(f)["stocks"])
    return stocks


def write(path, doc):
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(path + ".tmp", path)


def merge_stocks(stocks, news, revenue, today):
    oldest = (today - timedelta(days=NEWS_DAYS)).isoformat()
    for code in set(stocks) | set(news) | set(revenue):
        s = stocks.setdefault(code, {})
        s["news"] = merge_list(
            s.get("news", []), news.get(code, []), lambda x: (x["date"], x["time"], x["title"]), lambda x: x["date"] >= oldest
        )
        s["revenue"] = merge_list(s.get("revenue", []), revenue.get(code, []), lambda x: x["month"], lambda x: True)[:REVENUE_MONTHS]
    return stocks


def merge_upcoming(old, new, fetched, today):
    """未來的事件整批換成新的（公司可能改期）；已經過去的保留 KEEP_PAST_DAYS 天。

    fetched：這次有抓到的 (type, market)；沒抓到的來源保留舊資料。
    """
    iso, oldest = today.isoformat(), (today - timedelta(days=KEEP_PAST_DAYS)).isoformat()
    kept = [e for e in old if (e["type"], e["market"]) not in fetched or e["date"] < iso]
    merged = {(e["type"], e["id"], e["date"]): e for e in kept + new}
    return [e for _, e in sorted(merged.items(), key=lambda kv: (kv[0][2], kv[0][1], kv[0][0])) if (e.get("end") or e["date"]) >= oldest]


def update(session, now, out=OUT):
    os.makedirs(out, exist_ok=True)
    per_stock = {"news": {}, "revenue": {}}
    events, fetched, errors, counts = [], set(), [], {}
    for kind, urls in SOURCES.items():
        for market, url in urls.items():
            try:
                parsed = PARSERS[kind](fetch(session, url))
            except FetchError as e:
                errors.append(f"{kind}/{market}：{e}")
                continue
            counts[f"{kind}/{market}"] = len(parsed)
            if kind in per_stock:
                per_stock[kind].update(parsed)
            else:
                fetched.add((kind, market))
                events += [{**e, "market": market} for e in parsed]
    today = now.date()
    path = os.path.join(out, "upcoming.json")
    old = []
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            old = json.load(f)["events"]
    stamp = now.isoformat(timespec="minutes")
    write(path, {"updated": stamp, "events": merge_upcoming(old, events, fetched, today)})
    shards = {}
    for code, s in merge_stocks(load_stocks(out), per_stock["news"], per_stock["revenue"], today).items():
        shards.setdefault(code[:2], {})[code] = s
    for key, stocks in shards.items():
        write(os.path.join(out, f"{key}.json"), {"updated": stamp, "stocks": stocks})
    return counts, errors


def main():
    counts, errors = update(requests.Session(), datetime.now(TAIPEI))
    print("、".join(f"{k} {v}" for k, v in counts.items()))
    for e in errors:
        print(f"::warning::{e}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
