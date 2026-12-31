import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import build_journal_market as jm  # noqa: E402

DAYS = ["2026-12-01", "2026-12-02", "2026-12-03"]


def bar(d, o, c, h=None, low=None):
    return {"date": d, "open": o, "high": h or max(o, c), "low": low or min(o, c), "close": c, "volume": 1}


class JournalMarketTest(unittest.TestCase):
    def test_equal_weight_buy_and_hold_from_the_open(self):
        a = jm.adjusted([bar(DAYS[0], 100, 110), bar(DAYS[1], 110, 121), bar(DAYS[2], 121, 200)], [])
        b = jm.adjusted([bar(DAYS[0], 50, 45), bar(DAYS[1], 45, 40), bar(DAYS[2], 40, 50)], [])
        dates, paths = jm.compute([a, b], min_stocks=1)
        self.assertEqual(dates, DAYS)
        self.assertEqual(paths[DAYS[0]], [0.0, 0.5, 50.0])  # (+10,−10)、(+21,−20)、(+100,0)
        self.assertEqual(len(paths[DAYS[2]]), 1)

    def test_dividend_is_not_a_loss(self):
        rows = jm.adjusted([bar(DAYS[0], 100, 100), bar(DAYS[1], 90, 90)], [[DAYS[1], 0.9]])
        self.assertEqual(jm.compute([rows], min_stocks=1)[1][DAYS[0]], [0.0, 0.0])

    def test_halted_stock_keeps_its_last_close(self):
        a = jm.adjusted([bar(DAYS[0], 100, 120)], [])
        b = jm.adjusted([bar(d, 10, 10) for d in DAYS], [])
        self.assertEqual(jm.compute([a, b], min_stocks=1)[1][DAYS[0]], [10.0, 10.0, 10.0])

    def test_locked_limit_up_cannot_be_bought(self):
        a = jm.adjusted([bar(DAYS[0], 100, 100), bar(DAYS[1], 110, 110), bar(DAYS[2], 121, 140)], [])
        b = jm.adjusted([bar(d, 10, 10) for d in DAYS], [])
        self.assertEqual(jm.compute([a, b], min_stocks=1)[1][DAYS[1]], [0.0, 0.0])

    def test_incomplete_days_are_dropped_and_length_is_capped(self):
        a = jm.adjusted([bar(d, 10, 10) for d in DAYS], [])
        b = jm.adjusted([bar(d, 10, 10) for d in DAYS[1:]], [])
        self.assertEqual(jm.compute([a, b], min_stocks=2)[0], DAYS[1:])
        self.assertEqual(len(jm.compute([a, b], min_stocks=2, keep=1)[1][DAYS[1]]), 1)

    def test_build_writes_months_and_ignores_etfs(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = os.path.join(tmp, "twse", "stock_history")
            os.makedirs(folder)
            for sid, rows in (("2330", [bar(DAYS[0], 10, 11), bar("2027-01-04", 11, 12)]), ("0050", [bar(DAYS[0], 1, 9)])):
                with open(os.path.join(folder, sid + ".json"), "w") as f:
                    json.dump(rows, f)
            jm.build(tmp, min_stocks=1)
            with open(os.path.join(tmp, "journal", "market", "2026-12.json")) as f:
                self.assertEqual(json.load(f), {"paths": {DAYS[0]: [10.0, 20.0]}})
            with open(os.path.join(tmp, "journal", "calendar.json")) as f:
                self.assertEqual(json.load(f), {"dates": [DAYS[0], "2027-01-04"]})


if __name__ == "__main__":
    unittest.main()
