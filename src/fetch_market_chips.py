"""大盤籌碼與夜盤：寫 ``market_chips.json``（首頁「大盤籌碼」用）。

資料來源（都是公開網站，不經 market.smallplum.xyz）：

- 三大法人買賣金額：證交所 ``fund/BFI82U``、櫃買中心 ``insti/summary``（元）
- 融資餘額：證交所 ``marginTrading/MI_MARGN``、櫃買中心 ``margin/balance``（仟元）
- 美股收盤（那斯達克、費城半導體、台積電 ADR、VIX）：Yahoo Finance（非官方介面，失敗時沿用上一份）
- 臺股期貨三大法人未平倉、選擇權 Put/Call 比、臺股期貨日盤與夜盤、美元兌新台幣：期交所

期交所的「盤後」掛在下一個交易日：12/28 的盤後＝12/28 日盤開盤前結束的那一段夜盤。

    {"updated": "...", "days": [{"date": "2026-12-28",
      "inst": {"twse": {"foreign": 元, "trust": 元, "dealer": 元}, "tpex": {...}},
      "margin": {"twse": 仟元, "tpex": 仟元}, "oi": {"foreign": 口, "trust": 口, "dealer": 口},
      "pcr": %, "usdtwd": 33.031, "fut": {"close", "change", "pct"}, "night": {同 fut}}],
     "us": {"ixic": {"name", "days": [["2026-12-24", 收盤], ...]}, ...}}  （美國交易日，只收已收盤的）

還沒公布的欄位不會出現，頁面顯示「尚未公布」，不補值。

    python src/fetch_market_chips.py             # 補最近 10 天缺的欄位
    python src/fetch_market_chips.py --days 120  # 第一次回補
"""

import argparse
import csv
import json
import os
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone

import requests

TWSE = "https://www.twse.com.tw/rwd/zh"
TPEX = "https://www.tpex.org.tw/www/zh-tw"
TAIFEX = "https://www.taifex.com.tw/cht/3"
HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
US_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?range=3mo&interval=1d"
US = {"ixic": ("%5EIXIC", "那斯達克"), "sox": ("%5ESOX", "費城半導體"), "tsm": ("TSM", "台積電 ADR"), "vix": ("%5EVIX", "VIX")}
KEEP_DAYS = 250
CHUNK = 28  # 期交所一次最多查一個月
MAX_UNPUBLISHED = 3  # 迄日還沒公布時，最多往前縮幾天
TAIPEI = timezone(timedelta(hours=8))

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "docs", "data", "market_chips.json")


class FetchError(RuntimeError):
    pass


def num(raw):
    """'1,234'、'-0.78%' → 數字；空白或 '-' → None。"""
    s = str(raw).replace(",", "").replace("%", "").strip()
    try:
        v = float(s)
    except ValueError:
        return None
    return int(v) if v.is_integer() and "." not in s else v


def request(session, method, url, tries=4, wait=5, **kw):
    """證交所連續查詢會回 307，等一等再試。"""
    last = None
    for i in range(tries):
        if i:
            time.sleep(wait * i)
        try:
            res = session.request(method, url, headers=HEADERS, timeout=30, allow_redirects=False, **kw)
            if res.status_code == 200:
                return res
            last = f"HTTP {res.status_code}"
        except requests.RequestException as e:
            last = e
    raise FetchError(f"{url.split('?')[0]} 取不到：{last}")


def get_json(session, url, **kw):
    try:
        return request(session, "GET", url, **kw).json()
    except ValueError as e:
        raise FetchError(f"{url.split('?')[0]} 回應不是 JSON") from e


# ---- 期交所（CSV，cp950） ---------------------------------------------------


def taifex_rows(text, required):
    rows = list(csv.reader(text.splitlines()))
    if not rows:
        raise FetchError("期交所回應是空的")
    head = [h.strip() for h in rows[0]]
    if any(c not in head for c in required):
        raise FetchError(f"期交所欄位與預期不符：{head[:6]}")
    return [
        dict(zip(head, (c.strip() for c in r)))
        for r in rows[1:]
        if r and re.match(r"^\d{4}/\d{2}/\d{2}$", r[0].strip())
    ]


def iso(slashed):
    return slashed.replace("/", "-")


INVESTORS = {"外資及陸資": "foreign", "投信": "trust", "自營商": "dealer"}


def parse_oi(text):
    out = {}
    for r in taifex_rows(text, ["日期", "身份別", "多空未平倉口數淨額"]):
        who = INVESTORS.get(r["身份別"])
        v = num(r["多空未平倉口數淨額"])
        if who and v is not None:
            out.setdefault(iso(r["日期"]), {})[who] = v
    # 收盤後、正式公布前，期交所會先給一列全是 0 的未平倉
    return {d: {"oi": v} for d, v in out.items() if any(v.values())}


def parse_pcr(text):
    col = "買賣權未平倉量比率%"
    rows = taifex_rows(text, ["日期", col])
    return {iso(r["日期"]): {"pcr": num(r[col])} for r in rows if num(r[col]) is not None}


def parse_fx(text):
    col = "美元／新台幣"
    rows = taifex_rows(text, ["日期", col])
    return {iso(r["日期"]): {"usdtwd": num(r[col])} for r in rows if num(r[col]) is not None}


def parse_futures(text):
    """每天每個時段取最近月的 TX（價差單、週別合約不算）。"""
    best = {}
    for r in taifex_rows(text, ["交易日期", "契約", "到期月份(週別)", "收盤價", "漲跌價", "漲跌%", "交易時段"]):
        month = r["到期月份(週別)"]
        key = {"一般": "fut", "盤後": "night"}.get(r["交易時段"])
        if r["契約"] != "TX" or not key or not re.match(r"^\d{6}$", month) or num(r["收盤價"]) is None:
            continue
        day = best.setdefault(iso(r["交易日期"]), {})
        if key not in day or month < day[key][0]:
            day[key] = (month, r)
    return {
        d: {k: {"close": num(r["收盤價"]), "change": num(r["漲跌價"]), "pct": num(r["漲跌%"])} for k, (_, r) in v.items()}
        for d, v in best.items()
    }


TAIFEX_SOURCES = [
    ("futContractsDateDown", {"commodityId": "TXF"}, parse_oi),
    ("pcRatioDown", {}, parse_pcr),
    ("dailyFXRateDown", {}, parse_fx),
    ("futDataDown", {"down_type": "1", "commodity_id": "TX"}, parse_futures),
]


def fetch_taifex(session, path, params, parser, start, end):
    """三大法人未平倉的迄日只要還沒公布（例如早上查當天），整段都回錯誤網頁，所以往前縮再查。"""
    for back in range(MAX_UNPUBLISHED + 1):
        last = end - timedelta(days=back)
        if last < start:
            return {}
        span = {"queryStartDate": f"{start:%Y/%m/%d}", "queryEndDate": f"{last:%Y/%m/%d}"}
        raw = request(session, "POST", f"{TAIFEX}/{path}", data={**params, **span}).content
        page = raw.decode("utf-8", errors="replace")  # 錯誤網頁是 UTF-8，CSV 是 cp950
        if "查無資料" in page:
            return {}
        if "DateTime error" not in page:
            return parser(raw.decode("cp950", errors="replace"))
    raise FetchError(f"往前縮 {MAX_UNPUBLISHED} 天仍回日期錯誤")


# ---- 證交所、櫃買中心（每天一個請求） ----------------------------------------


def _amounts(rows):
    return {str(r[0]).strip(): num(r[3]) for r in rows if len(r) > 3}


def parse_twse_inst(doc, day):
    if doc.get("stat") != "OK" or not doc.get("data"):
        return None
    if str(doc.get("date")) != f"{day:%Y%m%d}":
        raise FetchError(f"BFI82U 要 {day}，回應卻是 {doc.get('date')}")
    a = _amounts(doc["data"])
    try:
        return {
            "foreign": a["外資及陸資(不含外資自營商)"] + a["外資自營商"],
            "trust": a["投信"],
            "dealer": a["自營商(自行買賣)"] + a["自營商(避險)"],
        }
    except (KeyError, TypeError) as e:
        raise FetchError(f"BFI82U 欄位與預期不符：{list(a)}") from e


def _tpex_table(doc, day, name):
    table = (doc.get("tables") or [{}])[0]
    if not table.get("data"):
        return None
    y, m, d = (int(x) for x in str(table.get("date")).split("/"))
    if date(y + 1911, m, d) != day:
        raise FetchError(f"{name} 要 {day}，回應卻是 {table.get('date')}")
    return table


def parse_tpex_inst(doc, day):
    table = _tpex_table(doc, day, "insti/summary")
    if not table:
        return None
    a = _amounts(table["data"])
    try:
        return {"foreign": a["外資及陸資合計"], "trust": a["投信"], "dealer": a["自營商合計"]}
    except KeyError as e:
        raise FetchError(f"insti/summary 欄位與預期不符：{list(a)}") from e


def parse_twse_margin(doc, day):
    """→ (當日餘額, 前一交易日的確定值)。交易所註明以隔天的「前日餘額」為準。"""
    if doc.get("stat") != "OK" or str(doc.get("date")) != f"{day:%Y%m%d}":
        return None
    for t in doc.get("tables") or []:
        for r in t.get("data") or []:
            if str(r[0]).startswith("融資金額"):
                return num(r[5]), num(r[4])
    return None


def parse_tpex_margin(doc, day):
    table = _tpex_table(doc, day, "margin/balance")
    for r in (table or {}).get("summary") or []:
        if str(r[1]).startswith("融資金"):
            return num(r[6]), num(r[2])
    return None


DAILY_SOURCES = [
    ("inst", "twse", TWSE + "/fund/BFI82U?type=day&response=json&dayDate={d:%Y%m%d}", parse_twse_inst),
    ("inst", "tpex", TPEX + "/insti/summary?type=Daily&response=json&date={d:%Y/%m/%d}", parse_tpex_inst),
    ("margin", "twse", TWSE + "/marginTrading/MI_MARGN?selectType=MS&response=json&date={d:%Y%m%d}", parse_twse_margin),
    ("margin", "tpex", TPEX + "/margin/balance?response=json&date={d:%Y/%m/%d}", parse_tpex_margin),
]


def fetch_daily(session, days, trading, delay, checkpoint, deadline):
    """由新到舊補 trading 裡缺的欄位；回傳錯誤訊息。同一個來源失敗就不再試它。"""
    errors = []
    # 櫃買中心常要 10～40 秒才回應，放後面；每補完一個來源就存檔
    for field, market, url, parser in sorted(DAILY_SOURCES, key=lambda s: s[1] == "tpex"):
        for i in range(len(trading) - 1, -1, -1):
            d = trading[i]
            if market in days[d].get(field, {}):
                continue
            if time.monotonic() > deadline:
                print("時間到，先存已抓到的；重跑會接續")
                return errors
            try:
                got = parser(get_json(session, url.format(d=date.fromisoformat(d))), date.fromisoformat(d))
            except (FetchError, ValueError, IndexError, AttributeError) as e:
                errors.append(f"{field}/{market} {d}：{e}")
                break
            time.sleep(delay)
            if got is None:
                continue
            if field == "margin":
                got, final_prev = got
                if final_prev is not None and i:  # 前日餘額才是確定值，也省下前一天的請求
                    days[trading[i - 1]].setdefault(field, {})[market] = final_prev
            if got is not None:
                days[d].setdefault(field, {})[market] = got
        checkpoint()
    return errors


# ---- 美股 --------------------------------------------------------------------


def parse_us(doc, now_ts):
    """→ [[美國日期, 收盤]]；還在交易的那一根不算收盤價，丟掉。"""
    try:
        res = doc["chart"]["result"][0]
        period = res["meta"]["currentTradingPeriod"]["regular"]
        closes = res["indicators"]["quote"][0]["close"]
        out = {}
        for ts, close in zip(res["timestamp"], closes):
            if close is None or (ts >= period["start"] and now_ts < period["end"]):
                continue
            day = datetime.fromtimestamp(ts + res["meta"]["gmtoffset"], timezone.utc).date().isoformat()
            out[day] = round(close, 2)
    except (KeyError, IndexError, TypeError) as e:
        raise FetchError(f"Yahoo 回應格式與預期不符：{e!r}") from e
    if not out:
        raise FetchError("Yahoo 沒有任何收盤價")
    return [[d, out[d]] for d in sorted(out)]


def fetch_us(session, us, now_ts):
    errors = []
    for key, (symbol, name) in US.items():
        try:
            us[key] = {"name": name, "days": parse_us(get_json(session, US_URL.format(symbol=symbol)), now_ts)}
        except FetchError as e:
            errors.append(f"us/{key}：{e}")
    return errors


def load(path=OUT):
    """→ ({日期: 當天資料}, 美股)。"""
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
    except FileNotFoundError:
        return {}, {}
    return {d["date"]: d for d in doc["days"]}, doc.get("us", {})


def save(days, us, now, path=OUT):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    doc = {"updated": now.isoformat(timespec="minutes"), "days": [days[d] for d in sorted(days)[-KEEP_DAYS:]], "us": us}
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(path + ".tmp", path)


def update(days, lookback, today, session, delay=2.5, checkpoint=lambda: None, max_minutes=60):
    errors = []
    deadline = time.monotonic() + max_minutes * 60
    first = today - timedelta(days=lookback)
    for path, params, parser in TAIFEX_SOURCES:
        start = first
        while start <= today:
            end = min(start + timedelta(days=CHUNK), today)
            try:
                for d, fields in fetch_taifex(session, path, params, parser, start, end).items():
                    days.setdefault(d, {"date": d}).update(fields)
            except FetchError as e:
                errors.append(f"{path} {start}～{end}：{e}")
            start = end + timedelta(days=1)
    # 有日盤期貨收盤價的日子才是已收盤的交易日
    trading = [d for d in sorted(days) if d >= first.isoformat() and "fut" in days[d]]
    checkpoint()
    return errors + fetch_daily(session, days, trading, delay, checkpoint, deadline)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--days", type=int, default=10, help="往回檢查幾個日曆天")
    ap.add_argument("--max-minutes", type=float, default=60, help="超過就先存檔結束")
    args = ap.parse_args(argv)
    now = datetime.now(TAIPEI)
    days, us = load()
    session = requests.Session()
    errors = fetch_us(session, us, now.timestamp())
    errors += update(
        days,
        args.days,
        now.date(),
        session,
        checkpoint=lambda: save(days, us, now) if days else None,
        max_minutes=args.max_minutes,
    )
    for e in errors:
        print(f"::warning::{e}")
    if not days:
        print("::error::一天都沒有抓到")
        return 1
    save(days, us, now)
    last = days[max(days)]
    print(f"共 {len(days)} 天，最新 {last['date']}，欄位：{'、'.join(k for k in last if k != 'date')}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
