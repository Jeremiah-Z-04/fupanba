"""市场情绪聚合接口口径测试（离线，合成小库）"""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from src.core.market_sentiment import build_payload
from src.storage.db import DB

D = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]


def zt(code, name, h, sealed=1, is_st=0, pct=10.0):
    return (code, name, h, sealed, is_st, pct)


class MarketSentimentTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = DB(Path(self.tmp.name) / "ms.db")
        self._seed()

    def tearDown(self):
        self.db.close()
        self.tmp.cleanup()

    def _seed(self):
        db = self.db
        # 5 个交易日，每日总成交额 100/200/300/400/500 亿（10 只股票各占 1/10）
        for i, ds in enumerate(D):
            total = (i + 1) * 100 * 1e8
            for k in range(10):
                db.execute(
                    "INSERT INTO daily_volume (trade_date, code, volume, amount, close, prev_close) "
                    "VALUES (?,?,?,?,?,?)",
                    (ds, f"6009{k:02d}", 1e6, total / 10, 10.0, 10.0),
                )

        # 前 3 日各放 1 只封板股，让 5 个交易日都进入交易日序列（不影响 12-17/18 的断言）
        for ds in D[:3]:
            db.execute(
                "INSERT INTO daily_zt_pool (trade_date, code, name, sealed, lianban_height) "
                "VALUES (?,?,?,?,?)",
                (ds, "600999", "样例", 1, 1),
            )

        # D4（12-17）封板：600001 二板、000002 三板（最高）、300001 创业板二板、600003 首板
        d4 = [
            zt("600001", "甲", 2), zt("000002", "乙", 3),
            zt("300001", "创甲", 2), zt("600003", "丙", 1),
        ]
        for code, name, h, sealed, st, pct in d4:
            db.execute(
                "INSERT INTO daily_zt_pool (trade_date, code, name, sealed, lianban_height, is_st, high_pct) "
                "VALUES (?,?,?,?,?,?,?)",
                ("2026-12-17", code, name, sealed, h, st, pct),
            )

        # D5（12-18）封板 8 只：甲三板、创甲三板、丁首板、ST 五板、机器人 4 只首板（加丁共 5 只集群）
        d5 = [
            zt("600001", "甲", 3), zt("300001", "创甲", 3),
            zt("600004", "丁", 1), zt("600005", "ST戊", 5, is_st=1),
        ] + [zt(f"60001{i}", f"机{i}", 1) for i in range(4)]
        for code, name, h, sealed, st, pct in d5:
            db.execute(
                "INSERT INTO daily_zt_pool (trade_date, code, name, sealed, lianban_height, is_st, high_pct) "
                "VALUES (?,?,?,?,?,?,?)",
                ("2026-12-18", code, name, sealed, h, st, pct),
            )
        # D5 炸板 2 只
        for code, name in [("600006", "炸一"), ("600007", "炸二")]:
            db.execute(
                "INSERT INTO daily_zt_pool (trade_date, code, name, sealed, lianban_height) "
                "VALUES (?,?,?,?,?)",
                ("2026-12-18", code, name, 0, 0),
            )

        # D5 跌停池 3 只
        for code in ["000901", "000902", "000903"]:
            db.execute(
                "INSERT INTO limit_down_pool (trade_date, code, name) VALUES (?,?,?)",
                ("2026-12-18", code, "跌" + code[-1]),
            )

        # D5 今日涨跌幅：甲 +10%、乙 -5%、创甲 +20%、丙 +1%
        pcts = {
            "600001": (11.0, 10.0), "000002": (9.5, 10.0),
            "300001": (12.0, 10.0), "600003": (10.1, 10.0),
        }
        for code, (close, prev) in pcts.items():
            db.execute(
                "INSERT OR REPLACE INTO daily_volume "
                "(trade_date, code, volume, amount, close, prev_close) VALUES (?,?,?,?,?,?)",
                ("2026-12-18", code, 1e6, 0, close, prev),
            )

        # D5 首板集群：机器人 5 只；算力 2 只（低于 5 家）
        for code in ["600004"] + [f"60001{i}" for i in range(4)]:
            db.execute(
                "INSERT INTO leader_result (trade_date, theme_name, code, name, lianban_height) "
                "VALUES (?,?,?,?,?)",
                ("2026-12-18", "机器人", code, "股" + code[-1], 1),
            )
        for code in ["600004", "600010"]:
            db.execute(
                "INSERT INTO leader_result (trade_date, theme_name, code, name, lianban_height) "
                "VALUES (?,?,?,?,?)",
                ("2026-12-18", "算力", code, "股" + code[-1], 1),
            )

        # 盘中快照标记 + 宽度采集时间
        db.execute("INSERT INTO meta VALUES ('snapshot:2026-12-18', '2026-12-18T11:20:00')")
        db.execute(
            "INSERT INTO market_breadth (trade_date, up_99, limit_up, tech_10, total, captured_at) "
            "VALUES (?,?,?,?,?,?)",
            ("2026-12-18", 0, 8, 0, 0, "2026-12-18 11:25:00"),
        )

    def test_latest_day_metrics(self):
        p = build_payload(self.db, "2026-12-18", days=5, window=5, ensure_limit_down=False)
        self.assertTrue(p["ok"])
        self.assertEqual(p["date"], "2026-12-18")
        self.assertTrue(p["isIntraday"])
        self.assertEqual(p["asOf"], "2026-12-18 11:25")
        self.assertEqual(len(p["days"]), 5)
        d = p["days"][-1]
        self.assertEqual(d["amountYi"], 500.0)
        self.assertEqual(d["amountPercentile"], 90.0)   # 5 天里最高： (4 + 0.5) / 5
        self.assertEqual(d["amountSamples"], 5)
        self.assertEqual(d["limitUp"], 8)
        self.assertEqual(d["broken"], 2)
        self.assertEqual(d["limitDown"], 3)
        self.assertEqual(d["brokenRate"], 20.0)          # 2 / (8 + 2)
        # 主板非 ST 最高 3 板；ST 五板、创甲三板都不进主板口径
        self.assertEqual(d["maxBoardMain"], 3)
        self.assertEqual(d["maxBoardTech"], 3)
        self.assertEqual(d["ladder"], [
            {"height": 1, "count": 5}, {"height": 2, "count": 0}, {"height": 3, "count": 1},
        ])
        self.assertEqual(d["prevLimitUpAvgPct"], 6.5)   # (10 - 5 + 20 + 1) / 4
        self.assertEqual(d["prevBoardCount"], 3)
        self.assertEqual(d["promotedCount"], 2)
        self.assertEqual(d["prevBoardPromotePct"], 66.7)
        self.assertEqual(d["prevBoardPerfByHeight"], [
            {"height": 2, "count": 2, "avgPct": 15.0},
            {"height": 3, "count": 1, "avgPct": -5.0},
        ])
        self.assertTrue(d["topBoardBroke"])
        self.assertEqual(d["topBoardName"], "乙")
        self.assertEqual(d["topBoardHeight"], 3)
        self.assertEqual(d["firstBoardClusters"], [
            {"theme": "机器人", "count": 5}, {"theme": "算力", "count": 2},
        ])

    def test_history_and_missing(self):
        p = build_payload(self.db, "2026-12-18", days=5, window=5, ensure_limit_down=False)
        first = p["days"][0]
        self.assertEqual(first["date"], "2026-12-14")
        self.assertIsNone(first["prevLimitUpAvgPct"])      # 没有更早一天
        self.assertIsNone(first["limitDown"])              # 整表无行 = 缺失，不是 0
        d4 = p["days"][-2]
        self.assertEqual(d4["amountPercentile"], 87.5)     # 当时只有 4 天样本：(3 + 0.5) / 4
        self.assertIsNone(d4["limitDown"])

    def test_holiday_falls_back_to_previous_day(self):
        p = build_payload(self.db, "2026-12-19", days=5, window=5, ensure_limit_down=False)
        self.assertEqual(p["date"], "2026-12-18")

    def test_empty_db(self):
        with tempfile.TemporaryDirectory() as td:
            db = DB(Path(td) / "empty.db")
            p = build_payload(db, "2026-12-18", ensure_limit_down=False)
            db.close()
        self.assertFalse(p["ok"])
        self.assertEqual(p["days"], [])


if __name__ == "__main__":
    unittest.main()
