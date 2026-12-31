import json
import os
import sys
from datetime import date, datetime

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import fetch_etf_prices as m  # noqa: E402

COLS = ["證券代號", "證券名稱", "收盤價", "最後揭示買價"]


def table(*rows, fields=COLS):
    return {"tables": [{}, {"title": "115年 每日收盤行情(ETF)", "fields": fields, "data": list(rows)}]}


def row(price):
    return {"name": "正2", "market": "twse", "price": price}


def test_parse_keeps_long_etf_codes_only():
    got = m.parse(table(["00663L", "正2", "68.85", "68.80"], ["00999", "沒成交", "--", "9.5"], ["0050", "台灣50", "60", "60"], ["079999", "權證", "1", "1"]), "twse", COLS)
    assert {c: r["price"] for c, r in got.items()} == {"00663L": 68.85, "00999": -9.5}
    with pytest.raises(m.FetchError):
        m.parse(table(["x"], fields=["改版"]), "twse", COLS)


def test_closed_day_and_missing_tpex(monkeypatch):
    monkeypatch.setattr(m, "get_json", lambda *_a, **_k: {"stat": "很抱歉，沒有符合條件的資料!"})
    assert m.fetch_day(None, date(2026, 12, 31)) is None
    monkeypatch.setattr(m, "get_json", lambda _s, url, **_k: table(["00663L", "正2", "1", "1"]) if "MI_INDEX" in url else {"tables": []})
    with pytest.raises(m.FetchError):
        m.fetch_day(None, date(2026, 12, 30))


def test_merge_trims_and_drops_delisted(monkeypatch):
    monkeypatch.setattr(m, "KEEP_DATES", 2)
    old = m.merge({}, {"2026-12-28": {"00663L": row(1), "00998": row(5)}})
    new = m.merge(old, {"2026-12-30": {"00663L": row(3)}, "2026-12-29": {"00663L": row(-2)}})
    assert new == {"dates": ["2026-12-29", "2026-12-30"], "items": {"00663L": {"name": "正2", "market": "twse", "p": [-2, 3]}}}


def test_update_skips_known_days(tmp_path, monkeypatch):
    asked = []
    monkeypatch.setattr(m.time, "sleep", lambda _s: None)
    monkeypatch.setattr(m, "fetch_day", lambda _s, d: asked.append(d.day) or (None if d.day == 31 else {"00663L": row(1.5)}))
    now, path = datetime(2026, 12, 31, 7, 30, tzinfo=m.TAIPEI), str(tmp_path / "etf_prices.json")
    assert m.update(None, now, 2, path) == (["2026-12-29", "2026-12-30"], [])
    assert json.loads(open(path, encoding="utf-8").read())["items"]["00663L"]["p"] == [1.5, 1.5]
    asked.clear()
    assert m.update(None, now, 2, path) == ([], []) and asked == [31]
