import os
import sys
from datetime import date

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import fetch_market_chips as m  # noqa: E402

D = date(2026, 12, 28)


def test_num():
    assert m.num("1,234") == 1234 and m.num("-0.78%") == -0.78 and m.num("-") is None and m.num("") is None


def test_oi_and_wrong_header():
    text = "日期,身份別,多空未平倉口數淨額\n2026/12/28,外資及陸資,-98632\n2026/12/28,投信,98317\n"
    assert m.parse_oi(text) == {"2026-12-28": {"oi": {"foreign": -98632, "trust": 98317}}}
    with pytest.raises(m.FetchError):
        m.parse_oi("<html>維護中</html>")


def test_oi_placeholder_zeros_are_not_data():
    text = "日期,身份別,多空未平倉口數淨額\n2026/12/28,投信,5\n2026/12/29,投信,0\n2026/12/29,外資及陸資,0\n"
    assert list(m.parse_oi(text)) == ["2026-12-28"]


def test_taifex_end_date_shrinks_until_published(monkeypatch):
    asked = []

    def fake(session, method, url, data):
        asked.append(data["queryEndDate"])
        text = "日期,身份別,多空未平倉口數淨額\n2026/12/28,投信,5\n".encode("cp950")
        if data["queryEndDate"] > "2026/12/28":
            text = 'alert("日期時間錯誤 DateTime error");'.encode()
        elif data["queryEndDate"] < "2026/12/20":
            text = 'alert("查無資料");'.encode()
        return type("R", (), {"content": text})

    monkeypatch.setattr(m, "request", fake)
    get = lambda a, b: m.fetch_taifex(None, "x", {}, m.parse_oi, a, b)  # noqa: E731
    assert get(date(2026, 12, 21), date(2026, 12, 30)) == {"2026-12-28": {"oi": {"trust": 5}}}
    assert asked == ["2026/12/30", "2026/12/29", "2026/12/28"]
    assert get(date(2026, 12, 29), date(2026, 12, 30)) == {}
    assert get(date(2026, 12, 12), date(2026, 12, 13)) == {}
    with pytest.raises(m.FetchError):
        get(date(2026, 12, 21), date(2027, 1, 20))


def test_futures_takes_front_month_and_skips_spreads():
    head = "交易日期,契約,到期月份(週別),收盤價,漲跌價,漲跌%,交易時段\n"
    rows = [
        "2026/12/28,TX,202702  ,38100,-300,-0.78%,一般",
        "2026/12/28,TX,202701  ,37980,-307,-0.80%,一般",
        "2026/12/28,TX,202701/202702,120,-,-,一般",
        "2026/12/28,TX,202701W1,37970,-300,-0.79%,一般",
        "2026/12/28,TX,202701  ,37988,-299,-0.78%,盤後",
    ]
    got = m.parse_futures(head + "\n".join(rows))["2026-12-28"]
    assert got["fut"] == {"close": 37980, "change": -307, "pct": -0.8}
    assert got["night"]["close"] == 37988


def test_inst_sums_dealers_and_rejects_wrong_day():
    rows = [["自營商(自行買賣)", "", "", "-1,000"], ["自營商(避險)", "", "", "-200"], ["投信", "", "", "50"],
            ["外資及陸資(不含外資自營商)", "", "", "700"], ["外資自營商", "", "", "0"]]
    doc = {"stat": "OK", "date": "20261228", "data": rows}
    assert m.parse_twse_inst(doc, D) == {"foreign": 700, "trust": 50, "dealer": -1200}
    assert m.parse_twse_inst({"stat": "很抱歉，沒有符合條件的資料!"}, D) is None
    with pytest.raises(m.FetchError):
        m.parse_twse_inst({**doc, "date": "20261224"}, D)


def test_us_drops_unfinished_and_null_bars():
    doc = {"chart": {"result": [{
        "meta": {"gmtoffset": -18000, "currentTradingPeriod": {"regular": {"start": 1798468200, "end": 1798491600}}},
        "timestamp": [1798036200, 1798122600, 1798468200],
        "indicators": {"quote": [{"close": [9831.269, None, 9900.0]}]}}]}}
    assert m.parse_us(doc, 1798470000) == [["2026-12-23", 9831.27]]
    assert m.parse_us(doc, 1798491600)[-1] == ["2026-12-28", 9900.0]


def test_margin_uses_next_days_confirmed_value(monkeypatch):
    calls = []

    def fake(session, url, **kw):
        calls.append(url)
        return url

    monkeypatch.setattr(m, "get_json", fake)
    monkeypatch.setattr(m, "DAILY_SOURCES", [("margin", "twse", "{d}", lambda doc, d: (100, 90))])
    days = {d: {"date": d} for d in ("2026-12-24", "2026-12-28")}
    assert m.fetch_daily(None, days, sorted(days), 0, lambda: None, float("inf")) == []
    assert days["2026-12-28"]["margin"]["twse"] == 100 and days["2026-12-24"]["margin"]["twse"] == 90
    assert len(calls) == 1


def test_failed_source_keeps_the_others(monkeypatch):
    def fake(session, url, **kw):
        if url == "bad":
            raise m.FetchError("HTTP 307")
        return url

    monkeypatch.setattr(m, "get_json", fake)
    monkeypatch.setattr(m, "DAILY_SOURCES", [("inst", "twse", "bad", None), ("inst", "tpex", "ok", lambda doc, d: {"trust": 1})])
    days = {"2026-12-28": {"date": "2026-12-28"}}
    errors = m.fetch_daily(None, days, list(days), 0, lambda: None, float("inf"))
    assert len(errors) == 1 and days["2026-12-28"]["inst"] == {"tpex": {"trust": 1}}


def test_save_and_load_round_trip(tmp_path):
    p = str(tmp_path / "x" / "market_chips.json")
    assert m.load(p) == ({}, {})
    m.save({"2026-12-28": {"date": "2026-12-28", "pcr": 44.2}}, {"vix": 1}, m.datetime.now(m.TAIPEI), p)
    assert m.load(p) == ({"2026-12-28": {"date": "2026-12-28", "pcr": 44.2}}, {"vix": 1})
