import json
import os
import sys
from datetime import date, datetime

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import fetch_stock_events as s  # noqa: E402

TODAY = date(2026, 12, 28)


def test_roc():
    assert s.roc("1151228") == "2026-12-28"
    assert s.roc("") is None and s.roc("1151340") is None


def test_news_handles_trailing_space_in_field_name():
    row = {"發言日期": "1151227", "發言時間": "70002", "公司代號": "2330", "主旨 ": "公告\r\n某事", "符合條款": "第6款"}
    assert s.parse_news([row]) == {"2330": [{"date": "2026-12-27", "time": "07:00", "title": "公告 某事", "clause": "第6款"}]}
    with pytest.raises(s.FetchError):
        s.parse_news([{"公司代號": "2330"}])


def test_exdiv_both_markets():
    twse = {"Date": "1151230", "Code": "7631", "Name": "聚賢", "Exdividend": "息", "StockDividendRatio": "", "CashDividend": "1.986552"}
    tpex = {"ExRrightsExDividendDate": "1160111", "SecuritiesCompanyCode": "5536", "CompanyName": "聖暉*",
            "ExRrightsExDividend": "除息", "StockDividendRatio": "0.00000000", "CashDividend": "12.00000000"}
    got = s.parse_exdiv([twse, tpex, {**twse, "CashDividend": ""}])
    assert [e["note"] for e in got] == ["除息：現金 1.9866 元", "除息：現金 12 元", "除息，金額未公告"]
    assert got[1]["date"] == "2027-01-11"


def test_daytrade_resume_day_becomes_last_day():
    tpex = {"SecuritiesCompanyCode": "00950B", "CompanyName": "x", "FirstDayToSuspendSellThenBuy": "1151229",
            "DayOfReinstatingSellThenBuy": "1160106", "Reason": "分配收益"}
    twse = {"Code": "00406A", "Name": "y", "StartDate": "1151229", "EndDate": "1160105", "Reason": "分配收益"}
    assert [e["end"] for e in s.PARSERS["daytrade"]([tpex, twse])] == ["2027-01-05", "2027-01-05"]


def ev(type_, id_, day, market="twse", **kw):
    return {"type": type_, "id": id_, "date": day, "market": market, **kw}


def test_upcoming_replaces_future_but_keeps_past_and_failed_sources():
    old = [ev("exdiv", "1", "2027-01-05"), ev("exdiv", "2", "2026-12-20"), ev("exdiv", "3", "2026-10-01"),
           ev("short", "4", "2027-01-05"), ev("exdiv", "5", "2027-01-05", "tpex")]
    got = s.merge_upcoming(old, [ev("exdiv", "1", "2027-01-08")], {("exdiv", "twse")}, TODAY)
    assert [(e["id"], e["date"]) for e in got] == [("2", "2026-12-20"), ("4", "2027-01-05"), ("5", "2027-01-05"), ("1", "2027-01-08")]


class Session:
    def __init__(self, fail=()):
        self.fail = fail

    def get(self, url, **kw):
        kind = next(k for k, v in s.SOURCES.items() if url in v.values())
        if kind in self.fail:
            raise s.requests.ConnectionError("down")
        rows = []
        if url == s.SOURCES["revenue"]["twse"]:
            rows = [{"公司代號": "2330", "資料年月": "11511", "營業收入-當月營收": "561906541", "營業收入-上月比較增減(%)": "-4.26",
                     "營業收入-去年同月增減(%)": "", "累計營業收入-前期比較增減(%)": "45.29"}]
        return type("R", (), {"raise_for_status": lambda self: None, "json": lambda self: rows})()


def test_update_accumulates_and_survives_a_failed_source(tmp_path, monkeypatch):
    monkeypatch.setattr(s.time, "sleep", lambda _: None)
    now = datetime(2026, 12, 28, 22, 45, tzinfo=s.TAIPEI)
    old = {"updated": "", "stocks": {"2330": {"news": [{"date": "2026-12-01", "time": "07:00", "title": "舊", "clause": ""},
                                                        {"date": "2026-01-01", "time": "07:00", "title": "太舊", "clause": ""}],
                                              "revenue": [{"month": "2026-10", "value": 1}]}}}
    (tmp_path / "23.json").write_text(json.dumps(old), encoding="utf-8")
    _, errors = s.update(Session(fail=("news",)), now, str(tmp_path))
    assert len(errors) == 2
    got = json.loads((tmp_path / "23.json").read_text(encoding="utf-8"))["stocks"]["2330"]
    assert [n["title"] for n in got["news"]] == ["舊"]
    assert [(r["month"], r.get("yoy")) for r in got["revenue"]] == [("2026-11", None), ("2026-10", None)]
