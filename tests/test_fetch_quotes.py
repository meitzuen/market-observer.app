import json
import os
import sys
from datetime import datetime

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import fetch_quotes as w  # noqa: E402

FIELDS = ["證券代號", "證券名稱", "收盤價", "最後揭示買價", "標的代號", "標的名稱"]


def twse(*rows):
    return {"stat": "OK", "tables": [{}, {"title": "115年 每日收盤行情(認購權證)", "fields": FIELDS, "data": list(rows)}]}


def row(price, name="甲元大61購01"):
    return {"name": name, "market": "twse", "kind": "購", "uid": "1101", "uname": "甲", "price": price}


def test_etf_rows_have_no_underlying():
    data = {"tables": [{"title": "每日收盤行情(ETF)", "fields": FIELDS[:4], "data": [["00663L", "正2", "68.85", "68.80"], ["0050", "台灣50", "60", "60"]]}]}
    assert w.parse_twse(data, None) == {"00663L": {"name": "正2", "market": "twse", "price": 68.85}}


def test_price_marks_bid_only_days():
    assert w.price("1.07", "1.10") == 1.07
    assert w.price("--", "1.10") == -1.1
    assert w.price("----", "0.00") is None


def test_parse_and_wrong_columns():
    got = w.parse_twse(twse(["079999", "甲元大61購01", "--", "0.5", "1101", "甲"], ["2330", "股票", "1", "1", "", ""]), "購")
    assert got == {"079999": row(-0.5)}
    tpex = {"tables": [{"title": "上櫃股票每日收盤行情", "fields": ["代號", "名稱", "收盤 ", "最後買價"], "data": [["71999U", "乙售", "0.3", "0.2"]]}]}
    assert w.parse_tpex(tpex)["71999U"]["price"] == 0.3
    with pytest.raises(w.FetchError):
        w.parse_twse({"tables": [{"title": "每日收盤行情", "fields": ["改版"], "data": [["x"]]}]}, "購")


def test_info_uses_shares_per_unit():
    a = {"權證代號": "079999", "權證簡稱": "甲元大61購01", "最新標的履約配發數量(每仟單位權證)": "23.00", "最新履約價格(元)/履約指數": "427.5000", "最後交易日": "1160308", "履約截止日": "1160310"}
    b = {"Code": "719999", "Name": "乙統一61售01", "Type": "認售", "UnderlyingStockCode": "3491", "UnderlyingStock": "乙", "LatestExercisePrice": "1987.88", "Latest ExerciseRatio": "0.002", "ExpiryDate": "20270709"}
    got = w.parse_info([a], [b])
    assert got["079999"] == {"name": "甲元大61購01", "strike": 427.5, "ratio": 0.023, "last": "2027-03-08", "exp": "2027-03-10"}
    assert got["719999"]["kind"] == "售" and got["719999"]["ratio"] == 0.002 and got["719999"]["exp"] == "2027-07-09"


def test_merge_keeps_history_and_drops_delisted():
    first, _ = w.merge({}, {"2026-12-29": {"079999": row(1.0), "079998": row(2.0)}}, {})
    second, dates = w.merge(first, {"2026-12-30": {"079999": row(-0.9)}}, {"079999": {"name": "甲元大61購01", "exp": "2027-03-10", "strike": None}})
    assert dates == ["2026-12-29", "2026-12-30"]
    assert list(second["079"]["items"]) == ["079998"][:0] + ["079999"]
    it = second["079"]["items"]["079999"]
    assert it["p"] == [1.0, -0.9] and it["exp"] == "2027-03-10" and it["uid"] == "1101" and "strike" not in it
    # 回補更早的日子，不會把目前的掛牌名單換掉
    third, dates = w.merge(second, {"2026-12-28": {"079998": row(3.0), "079999": row(1.2)}}, {})
    assert dates[0] == "2026-12-28" and third["079"]["items"]["079999"]["p"] == [1.2, 1.0, -0.9]
    assert "079998" not in third["079"]["items"]


def test_reused_code_starts_over():
    first, _ = w.merge({}, {"2026-12-29": {"079999": row(1.0)}}, {})
    second, _ = w.merge(first, {"2026-12-30": {"079999": row(0.5, "丙凱基71購09")}}, {"079999": {"name": "甲元大61購01", "exp": "2026-12-29"}})
    it = second["079"]["items"]["079999"]
    assert it["p"] == [None, 0.5] and "exp" not in it


def test_update_skips_known_and_closed_days(tmp_path, monkeypatch):
    asked = []

    def day(_s, d):
        asked.append(d.isoformat())
        return None if d.day == 31 else {"079999": row(1.0), "719999": {**row(2.0), "market": "tpex"}}

    monkeypatch.setattr(w, "fetch_day", day)
    monkeypatch.setattr(w, "get_json", lambda *_a, **_k: [])
    now = datetime(2026, 12, 31, 7, 30, tzinfo=w.TAIPEI)
    added, errors = w.update(None, now, 2, str(tmp_path))
    assert added == ["2026-12-29", "2026-12-30"] and errors == []
    assert json.loads((tmp_path / "index.json").read_text())["dates"] == added
    assert json.loads((tmp_path / "719.json").read_text())["items"]["719999"]["p"] == [2.0, 2.0]
    asked.clear()
    assert w.update(None, now, 2, str(tmp_path)) == ([], []) and asked == ["2026-12-31"]


def test_missing_tpex_is_an_error(monkeypatch):
    monkeypatch.setattr(w.time, "sleep", lambda _s: None)
    monkeypatch.setattr(w, "get_json", lambda _s, url, **_k: twse(["079999", "甲", "1", "1", "1101", "甲"]) if "MI_INDEX" in url else {"tables": []})
    with pytest.raises(w.FetchError):
        w.fetch_day(None, datetime(2026, 12, 30).date())
