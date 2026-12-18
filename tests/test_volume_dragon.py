# -*- coding: utf-8 -*-
"""爆量龙算法测试（2026-12-13 新口径）。

重点验证：
  1. 触发 = 后两日合计量 > 前两日合计 × 1.7（等于 1.7 不算），触发日 = 第三天
  2. 3 日内要有涨停：封板、炸板都算（集合竞价/一字板在封板里，接口层已含）
  3. 涨停不在 3 日窗口内不算
  4. 流通市值分档：触发日当天大盘成交额 <1.4万亿 → 30-120 亿；≥1.4万亿 → 30-200 亿（12-16 改为当天）
  5. 创业板/科创板/ST 剔除
  6. 触发次数排序（次数多在前），多触发日期降序列出
  7. 连板兑现（触发日之后才走出的连板）/ 破信号低点 剔除
  8. 同花顺导出按触发日筛选
"""
from __future__ import annotations

import tempfile
import unittest
from datetime import date
from pathlib import Path

from src.core import volume_dragon as vd
from src.storage.db import DB

# 14 个交易日；默认窗口=最后 3 天（10-28/29/30），3日量能窗口会用到前 2 天
DAYS = ["2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16",
        "2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22",
        "2026-10-23", "2026-10-26", "2026-10-27", "2026-10-28",
        "2026-10-29", "2026-10-30"]
TODAY = "2026-10-30"


class FakeCal:
    def days(self):
        return [date.fromisoformat(d) for d in DAYS]


class FakeCfg:
    def __init__(self, **kw):
        self.d = kw

    def get(self, key, default=None):
        return self.d.get(key, default)


def _cfg(**kw) -> FakeCfg:
    base = {"volume.dragon_days": 3, "volume.dragon_ratio": 1.7,
            "volume.dragon_turnover_line": 1.4, "volume.dragon_mv_min": 30,
            "volume.dragon_mv_quiet": 120, "volume.dragon_mv_active": 200,
            "volume.min_total": 0}
    base.update(kw)
    return FakeCfg(**base)


def _mkdb(tmpdir: str) -> DB:
    return DB(Path(tmpdir) / "t.db")


class DragonPayloadTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = _mkdb(self.tmp.name)

        def vols(code, tail5):
            """tail5 = 10-26/27/28/29/30 五天的量；前 9 天统一 100。"""
            full = [100] * 9 + list(tail5)
            return [(d, code, v, v * 10.0, 10.0, 10.0, 5.0)
                    for d, v in zip(DAYS, full)]

        rows = []
        # 甲：10-30 触发（(100+300)/(100+100)=2.0），当日封板 → 入池
        rows += vols("600001", [100, 100, 100, 100, 300])
        # 乙：量同甲，但 10-29 只是炸板（sealed=0）→ 3日内有过涨停，也算
        rows += vols("600002", [100, 100, 100, 100, 300])
        # 丙：量够但窗口内从没涨停 → 不入池
        rows += vols("600003", [100, 100, 100, 100, 300])
        # 丁：正好 1.7 倍（(100+240)/200）→ 必须不算
        rows += vols("600004", [100, 100, 100, 100, 240])
        # 戊：10-29 与 10-30 各触发一次（2.33 / 2.57）→ 触发次数=2
        rows += vols("600005", [100, 100, 50, 300, 600])
        # 己：量够，但涨停在 10-26（不在任何 3 日窗口里）→ 不入池
        rows += vols("600006", [100, 100, 100, 100, 300])
        # 庚/辛/壬：量够+当日封板，只差流通市值（130 / 210 / 110 亿）
        rows += vols("600007", [100, 100, 100, 100, 300])
        rows += vols("600008", [100, 100, 100, 100, 300])
        rows += vols("600009", [100, 100, 100, 100, 300])
        # 癸：10-29 触发且当日已是 2 连板 → 保留（2026-12-17 改：触发日已有连板不算兑现）
        rows += vols("600010", [100, 100, 50, 300, 200])
        # 丑：10-29 触发（当日 1 板），10-30 才走出 2 连板 → 连板兑现剔除
        rows += vols("600012", [100, 100, 50, 300, 200])
        # 子：10-29 触发，10-30 跌破触发日低点 → 破位剔除
        rows += vols("600011", [100, 100, 50, 300, 200])
        # 创业板 / 科创板 / ST：条件全够也不入池
        rows += vols("300001", [100, 100, 100, 100, 300])
        rows += vols("688001", [100, 100, 100, 100, 300])
        rows += vols("600020", [100, 100, 100, 100, 300])
        self.db.executemany(
            "INSERT OR REPLACE INTO daily_volume "
            "(trade_date, code, volume, amount, close, prev_close, low, source) "
            "VALUES (?,?,?,?,?,?,?,'kline')", rows)
        # 子的触发日低点 5.0，次日 10-30 砸到 4.0 → 破位
        self.db.execute(
            "UPDATE daily_volume SET low=4.0 WHERE code='600011' AND trade_date='2026-10-30'")

        def zt(code, day, sealed=1, lb=1, name="X", reason="", is_st=0, mv=50e8):
            return (day, code, name, "09:30", "", 0.0, 0.0, mv, 0.0, 0,
                    0.0, 0.0, "", is_st, 0, 0, sealed, "test", reason, lb)

        self.db.executemany(
            "INSERT OR REPLACE INTO daily_zt_pool "
            "(trade_date, code, name, zt_time, last_zt_time, fengdan_amt, amount,"
            " float_mv, turnover, zhaban_count, high_pct, fall_pct, industry,"
            " is_st, is_yizi, is_bj, sealed, source, reason, lianban_height) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
                zt("600001", TODAY, sealed=1, lb=1, name="甲", reason="机器人"),
                zt("600002", "2026-10-29", sealed=0, lb=0, name="乙"),   # 炸板
                zt("600005", "2026-10-27", sealed=1, lb=1, name="戊", reason="低空"),
                zt("600005", "2026-10-29", sealed=1, lb=1, name="戊", reason="低空+军工"),
                zt("600006", "2026-10-26", sealed=1, lb=1, name="己"),
                zt("600007", TODAY, sealed=1, lb=1, name="庚", mv=130e8),
                zt("600008", TODAY, sealed=1, lb=1, name="辛", mv=210e8),
                zt("600009", TODAY, sealed=1, lb=1, name="壬", mv=110e8),
                zt("600010", "2026-10-29", sealed=1, lb=2, name="癸"),
                zt("600012", "2026-10-29", sealed=1, lb=1, name="丑"),
                zt("600012", "2026-10-30", sealed=1, lb=2, name="丑"),
                zt("600011", "2026-10-29", sealed=1, lb=1, name="子"),
                zt("300001", TODAY, sealed=1, lb=1, name="创板"),
                zt("688001", TODAY, sealed=1, lb=1, name="科板"),
                zt("600020", TODAY, sealed=1, lb=1, name="ST股", is_st=1),
            ])

    def tearDown(self):
        self.db.close()
        self.tmp.cleanup()

    def _payload(self, **kw):
        return vd.dragon_payload(self.db, FakeCal(), _cfg(**kw), date(2026, 10, 30))

    def test_trigger_needs_ratio_and_zt(self):
        p = self._payload()
        codes = {s["code"] for s in p["stocks"]}
        self.assertIn("600001", codes)      # 2.0 倍 + 当日封板
        self.assertIn("600002", codes)      # 炸板也算「有过涨停」
        self.assertNotIn("600003", codes)   # 量够但没涨停
        self.assertNotIn("600004", codes)   # 正好 1.7 倍不算（须严格大于）
        self.assertNotIn("600006", codes)   # 涨停不在 3 日窗口内

    def test_multi_trigger_count_and_sort(self):
        p = self._payload()
        st = next(s for s in p["stocks"] if s["code"] == "600005")
        self.assertEqual(st["hit_count"], 2)
        self.assertEqual([h["date"] for h in st["hits"]],
                         ["2026-10-30", "2026-10-29"])
        self.assertAlmostEqual(st["hits"][0]["ratio"], 900 / 350, places=3)
        # 触发次数排序：戊(2次)必须排在所有 1 次的票前面
        self.assertEqual(p["stocks"][0]["code"], "600005")

    def test_mv_band_quiet(self):
        """默认行情（成交额很小 → 缩量档）：130 亿出局，110 亿保留。"""
        p = self._payload()
        codes = {s["code"] for s in p["stocks"]}
        self.assertNotIn("600007", codes)   # 130 亿 > 120 亿上限
        self.assertIn("600009", codes)      # 110 亿 ≤ 120 亿
        self.assertNotIn("600008", codes)   # 210 亿 > 120 亿

    def test_mv_band_active(self):
        """触发日当天全市场成交额 ≥1.4 万亿（放量档）：130 亿可以进，210 亿仍出局。"""
        self.db.execute(
            "INSERT OR REPLACE INTO daily_volume "
            "(trade_date, code, volume, amount, close, prev_close, low, source) "
            "VALUES ('2026-10-30','999999',1000000,1.5e12,10,10,5,'kline')")
        p = self._payload()
        codes = {s["code"] for s in p["stocks"]}
        self.assertIn("600007", codes)      # 130 亿 ≤ 200 亿（放量档）
        self.assertNotIn("600008", codes)   # 210 亿 > 200 亿
        st = next(s for s in p["stocks"] if s["code"] == "600007")
        self.assertEqual(st["band"], "active")
        self.assertEqual(st["mv"], 130e8)

    def test_exclude_tech_board_and_st(self):
        p = self._payload()
        codes = {s["code"] for s in p["stocks"]}
        self.assertNotIn("300001", codes)   # 创业板
        self.assertNotIn("688001", codes)   # 科创板
        self.assertNotIn("600020", codes)   # ST

    def test_death_rules(self):
        p = self._payload()
        codes = {s["code"] for s in p["stocks"]}
        self.assertIn("600010", codes)      # 触发日当天已是 2 连板 → 保留
        self.assertNotIn("600012", codes)   # 触发日之后才走出 2 连板 → 兑现剔除
        self.assertNotIn("600011", codes)   # 次日跌破触发日低点 → 破位
        self.assertEqual(p["filtered"]["lianban"], 1)
        self.assertEqual(p["filtered"]["break_low"], 1)

    def test_payload_meta(self):
        p = self._payload()
        self.assertTrue(p["ready"])
        self.assertEqual(p["window"], DAYS[-3:])
        self.assertAlmostEqual(p["ratio"], 1.7)
        self.assertIn("后两日合计量", p["desc"])
        self.assertEqual(p["total"], len(p["stocks"]))

    def test_export_codes_for_ths(self):
        rows = vd.export_codes(self.db, FakeCal(), _cfg(), date(2026, 10, 30))
        codes = [r["code"] for r in rows]
        self.assertIn("600001", codes)
        self.assertEqual({r["theme"] for r in rows}, {"爆量龙"})
        # 只导 10-29 触发过的：戊在，甲（只在 10-30 触发）不在
        rows = vd.export_codes(self.db, FakeCal(), _cfg(), date(2026, 10, 30), "2026-10-29")
        codes = [r["code"] for r in rows]
        self.assertIn("600005", codes)
        self.assertNotIn("600001", codes)
        self.assertEqual({r["theme"] for r in rows}, {"爆量龙-10-29"})


class DragonWindowTest(unittest.TestCase):
    def test_window_split(self):
        win, all_days = vd.dragon_window(FakeCal(), date(2026, 10, 30), 3)
        self.assertEqual(win, ["2026-10-28", "2026-10-29", "2026-10-30"])
        self.assertEqual(all_days, DAYS[-5:])    # 多带 2 天给 3 日窗口的 d1/d2

    def test_not_enough_history(self):
        win, all_days = vd.dragon_window(FakeCal(), date(2026, 10, 30), 30)
        self.assertEqual(win, [])
        self.assertEqual(all_days, [])


if __name__ == "__main__":
    unittest.main()
