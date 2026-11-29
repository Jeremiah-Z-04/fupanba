# -*- coding: utf-8 -*-
"""爆量龙算法测试。

重点验证九个容易算错的地方：
  1. 入池 = 当天封住涨停 且 量 >= 前5日「最高」量 × 2（不是最低量，不是只要涨停）
  2. 炸板（sealed=0）不入池
  3. 创业板(30x)/科创板(68x)/ST 即使达标也不入池（只收主板非 ST）
  4. 一股多天命中要合成一条，命中日期按降序列出
  5. 基准窗口不足 5 天（停牌/缺数据）必须被挡掉，否则复牌必「爆量」
  6. 量是前5日最高量的 1.9 倍（哪怕远超最低量）不入池
  7. 窗口外的命中日不计
  8. 连板兑现/破信号低点剔除：信号日当天或其后出现连板、或其后跌破信号日最低价 → 删
  9. 流通市值 30-100 亿之外不入池（边界含端点）
"""
from __future__ import annotations

import tempfile
import unittest
from datetime import date
from pathlib import Path

from src.core import volume_dragon as vd
from src.storage.db import DB

# 14 个交易日：窗口=最后 3 天，基准=前 5 天；
# 前面 4 天（10-13~10-16）只在「窗口外命中」用例里被扩窗用到
PRE = ["2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16"]
DAYS = PRE + ["2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23",
              "2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30"]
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
    base = {"volume.dragon_days": 3, "volume.dragon_mult": 2.0,
            "volume.base_window": 5, "volume.min_total": 0}
    base.update(kw)
    return FakeCfg(**base)


def _mkdb(tmpdir: str) -> DB:
    return DB(Path(tmpdir) / "t.db")


class DragonPayloadTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = _mkdb(self.tmp.name)

        # 量数据：DAYS 全量铺满（每只股 14 天），具体倍数在用例里按需调整
        # 默认窗口 = 10-28 / 10-29 / 10-30，基准区 = 10-21 ~ 10-27
        def vols(code, series):
            """series 给 DAYS[4:]（10-19 起）的量，前 4 天统一补小量占位。"""
            full = [30, 40, 50, 60] + list(series)
            return [(d, code, v, v * 10.0, 10.0, 10.0, 5.0)
                    for d, v in zip(DAYS, full)]

        self._vols = vols
        rows = []
        # 甲：10-30 涨停日量 700，前5日(10-23,26,27,28,29) 100/200/150/300/250
        #    最高 300 -> 700/300 = 2.33x，入池
        rows += vols("600001", [50, 60, 80, 90, 100, 200, 150, 300, 250, 700])
        # 乙：10-30 涨停日量 2100，前5日最高 1250 -> 1.68x（低于2，不入池）
        rows += vols("600002", [50, 60, 80, 90, 1000, 1200, 1100, 1300, 1250, 2100])
        # 丙：10-30 炸板日量 5000，前5日最高 1000 -> 5x（但炸板，不入池）
        rows += vols("600003", [50, 60, 80, 90, 1000, 1000, 1000, 1000, 1000, 5000])
        # 丁：没涨停，10-30 量 5000 -> 5x（但没涨停，不入池）
        rows += vols("600004", [50, 60, 80, 90, 1000, 1000, 1000, 1000, 1000, 5000])
        # 戊：10-28 与 10-30 都命中（双命中）
        #    10-28: 前5日(10-21..10-27) 最高 200 -> 500/200 = 2.5x
        #    10-30: 前5日(10-23..10-29) 最高 500(10-28 那根) -> 1000/500 = 2.0x
        rows += vols("600005", [50, 60, 80, 120, 150, 200, 180, 500, 400, 1000])
        # 己：10-30 涨停但基准窗口内只有 2 天量数据（停牌复牌），必须被窗口完整性挡掉
        rows += [(d, "600006", v, v * 10.0, 10.0, 10.0, 5.0)
                 for d, v in zip(DAYS, [0] * 11 + [800, 900, 5000])]
        # 庚：只在 10-20（默认窗口外）涨停，当日量 500 = 前5日最高 100 的 5 倍
        rows += vols("600007", [100, 500, 300, 250, 200, 150, 120, 110, 100, 90])
        # 辛/壬/癸：量能都够（同甲 2.33x），但分别属于 创业板/科创板/ST —— 都要剔除
        rows += vols("300001", [50, 60, 80, 90, 100, 200, 150, 300, 250, 700])
        rows += vols("688001", [50, 60, 80, 90, 100, 200, 150, 300, 250, 700])
        rows += vols("600008", [50, 60, 80, 90, 100, 200, 150, 300, 250, 700])
        # 600010~600014 / 600020~600023：命中日都在 10-28（量 500 / 前5日最高 200 = 2.5x），
        # 用来验证剔除规则（后面 10-29/10-30 的行为各自不同）
        for code in ("600010", "600011", "600012", "600013", "600014",
                     "600020", "600021", "600022", "600023"):
            rows += vols(code, [50, 60, 80, 120, 150, 200, 180, 500, 400, 300])
        # 量=0 的行不算（己的停牌期）
        rows = [r for r in rows if r[2] > 0]
        self.db.executemany(
            "INSERT OR REPLACE INTO daily_volume "
            "(trade_date, code, volume, amount, close, prev_close, low, source) "
            "VALUES (?,?,?,?,?,?,?,'kline')", rows)
        # 规则2场景：600011 在 10-30 跌破信号日低点（默认低点都是 5.0）；
        # 600013 在 10-30 缺低点但收盘 3.0 < 5.0 —— 收盘兜底也该判破位
        self.db.execute(
            "UPDATE daily_volume SET low=4.0 WHERE code='600011' AND trade_date='2026-10-30'")
        self.db.execute(
            "UPDATE daily_volume SET low=0, close=3.0 "
            "WHERE code='600013' AND trade_date='2026-10-30'")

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
                zt("600002", TODAY, sealed=1, lb=1, name="乙"),
                zt("600003", TODAY, sealed=0, lb=1, name="丙"),   # 炸板
                zt("600005", "2026-10-28", sealed=1, lb=1, name="戊", reason="低空"),
                zt("600005", TODAY, sealed=1, lb=1, name="戊", reason="低空+军工"),
                zt("600006", TODAY, sealed=1, lb=1, name="己"),
                zt("600007", "2026-10-20", sealed=1, lb=1, name="庚"),
                zt("300001", TODAY, sealed=1, lb=1, name="辛"),   # 创业板
                zt("688001", TODAY, sealed=1, lb=1, name="壬"),   # 科创板
                zt("600008", TODAY, sealed=1, lb=1, name="癸", is_st=1),  # ST
                # 600010~600014：信号日都是 10-28，验证两条剔除规则
                zt("600010", "2026-10-28", sealed=1, lb=1, name="连板甲"),
                zt("600010", "2026-10-29", sealed=1, lb=2, name="连板甲"),  # 信号后连板
                zt("600011", "2026-10-28", sealed=1, lb=1, name="破位乙"),
                zt("600012", "2026-10-28", sealed=1, lb=1, name="完好丙"),
                zt("600013", "2026-10-28", sealed=1, lb=1, name="兜底丁"),
                zt("600014", "2026-10-28", sealed=1, lb=2, name="二板戊"),  # 信号日当天已是2板
                # 600020~600023：命中日都在 10-28，只验流通市值窗口（默认 30-100 亿）
                zt("600020", "2026-10-28", sealed=1, lb=1, name="小盘外", mv=20e8),
                zt("600021", "2026-10-28", sealed=1, lb=1, name="大盘外", mv=150e8),
                zt("600022", "2026-10-28", sealed=1, lb=1, name="边界下", mv=30e8),
                zt("600023", "2026-10-28", sealed=1, lb=1, name="边界上", mv=100e8),
            ])

    def tearDown(self):
        self.db.close()
        self.tmp.cleanup()

    def _payload(self, **kw):
        return vd.dragon_payload(self.db, FakeCal(), _cfg(**kw), date(2026, 10, 30))

    def test_hit_needs_limit_up_and_double_max(self):
        p = self._payload()
        codes = {s["code"] for s in p["stocks"]}
        self.assertIn("600001", codes)      # 涨停 + 2.33x
        self.assertIn("600005", codes)      # 双命中
        self.assertNotIn("600002", codes)   # 1.68x < 2
        self.assertNotIn("600003", codes)   # 炸板
        self.assertNotIn("600004", codes)   # 没涨停
        self.assertNotIn("600006", codes)   # 窗口不全

    def test_exclude_tech_board_and_st(self):
        """创/科/ST 即使涨停+2倍也不入池（用户拍板 2026-11-20）。"""
        p = self._payload()
        codes = {s["code"] for s in p["stocks"]}
        self.assertNotIn("300001", codes)   # 创业板
        self.assertNotIn("688001", codes)   # 科创板
        self.assertNotIn("600008", codes)   # ST
        self.assertIn("600001", codes)      # 主板非 ST 照常入池

    def test_dead_when_lianban_at_or_after_signal(self):
        """连板兑现 → 剔除：信号后走出连板、信号日当天已是连板，两种形态都删。"""
        p = self._payload()
        codes = {s["code"] for s in p["stocks"]}
        self.assertNotIn("600010", codes)   # 10-28 命中，10-29 走出 2 连板（断开后形态）
        self.assertNotIn("600014", codes)   # 信号日当天已是 2 连板（和爆量那天一起走形态）
        self.assertIn("600012", codes)      # 首板爆量、其后没连板
        self.assertEqual(p["filtered"]["lianban"], 2)

    def test_dead_when_break_signal_low(self):
        """信号日日内最低价是止损线，后面跌破 → 剔除（缺低点用收盘兜底）。"""
        p = self._payload()
        codes = {s["code"] for s in p["stocks"]}
        self.assertNotIn("600011", codes)   # 10-30 low 4.0 < 信号日低点 5.0
        self.assertNotIn("600013", codes)   # 10-30 缺低点但收盘 3.0 < 5.0
        self.assertIn("600012", codes)      # 其后低点都在 5.0（触线不破）
        st = next(s for s in p["stocks"] if s["code"] == "600012")
        self.assertEqual(st["sig_low"], 5.0)
        self.assertEqual(st["hits"][0]["low"], 5.0)
        self.assertEqual(p["filtered"]["break_low"], 2)

    def test_mv_range_filter(self):
        """流通市值 30-100 亿之外不入池（边界含端点）。"""
        p = self._payload()
        codes = {s["code"] for s in p["stocks"]}
        self.assertNotIn("600020", codes)   # 20 亿 < 下限
        self.assertNotIn("600021", codes)   # 150 亿 > 上限
        self.assertIn("600022", codes)      # 30 亿 = 下限，含
        self.assertIn("600023", codes)      # 100 亿 = 上限，含
        st = next(s for s in p["stocks"] if s["code"] == "600022")
        self.assertEqual(st["mv"], 30e8)
        self.assertEqual(st["hits"][0]["mv"], 30e8)

    def test_export_codes_for_ths(self):
        """同花顺导出：整池单一分组；按命中日筛选只导那天的票。"""
        rows = vd.export_codes(self.db, FakeCal(), _cfg(), date(2026, 10, 30))
        codes = [r["code"] for r in rows]
        self.assertIn("600012", codes)
        self.assertEqual({r["theme"] for r in rows}, {"爆量龙"})
        # 只导 10-28 命中过的：600012 在，甲（只在 10-30 命中）不在
        rows = vd.export_codes(self.db, FakeCal(), _cfg(), date(2026, 10, 30), "2026-10-28")
        codes = [r["code"] for r in rows]
        self.assertIn("600012", codes)
        self.assertIn("600005", codes)      # 戊双命中，两个日期都在
        self.assertNotIn("600001", codes)
        self.assertEqual({r["theme"] for r in rows}, {"爆量龙-10-28"})

    def test_ratio_uses_max_not_min(self):
        """乙的量远超前5日最低量（21x），但只到最高量的 1.68 倍——不能入池。"""
        p = self._payload()
        self.assertNotIn("600002", {s["code"] for s in p["stocks"]})
        # 反过来：把门槛降到 1.5 就该入池（证明确实是「最高量」口径在卡）
        p = self._payload(**{"volume.dragon_mult": 1.5})
        self.assertIn("600002", {s["code"] for s in p["stocks"]})

    def test_multiple_hits_dates_desc(self):
        p = self._payload()
        st = next(s for s in p["stocks"] if s["code"] == "600005")
        self.assertEqual(st["hit_count"], 2)
        self.assertEqual([h["date"] for h in st["hits"]],
                         ["2026-10-30", "2026-10-28"])
        self.assertEqual(st["last_date"], "2026-10-30")
        self.assertEqual(st["max_ratio"], 2.5)
        self.assertEqual(st["lianban"], 1)          # 以最近一次命中的连板为准
        self.assertEqual(st["reason"], "低空+军工")
        # 甲：单命中，倍数 700/300
        st1 = next(s for s in p["stocks"] if s["code"] == "600001")
        self.assertAlmostEqual(st1["hits"][0]["ratio"], 700 / 300, places=3)
        self.assertEqual(st1["hits"][0]["max5_volume"], 300)

    def test_hit_outside_window_ignored(self):
        """庚只在 10-20（默认窗口外）涨停过，窗口内不该出现。"""
        p = self._payload()
        self.assertNotIn("600007", {s["code"] for s in p["stocks"]})
        # 窗口扩到 9 天（10-20 ~ 10-30，含命中日）才该出现
        p = self._payload(**{"volume.dragon_days": 9})
        self.assertIn("600007", {s["code"] for s in p["stocks"]})

    def test_incomplete_base_window_excluded(self):
        """己复牌只有 3 天量数据，基准窗口不全 -> 判不了，不入池。"""
        p = self._payload()
        self.assertNotIn("600006", {s["code"] for s in p["stocks"]})

    def test_missing_day_reported_in_lack(self):
        """整段量数据缺一天 -> lack 点名 + hint 提示。"""
        self.db.execute("DELETE FROM daily_volume WHERE trade_date='2026-10-28'")
        p = self._payload(**{"volume.min_total": 1})
        self.assertIn("2026-10-28", p["lack"])
        self.assertTrue(p["hint"])
        # 10-28 缺量后：戊在 10-28 的命中判不了，10-30 的基准（含 10-28）也判不了
        codes = {s["code"] for s in p["stocks"]}
        self.assertNotIn("600005", codes)

    def test_window_and_desc(self):
        p = self._payload()
        self.assertEqual(p["window"], DAYS[-3:])
        self.assertTrue(p["ready"])
        self.assertIn("前 5 日最高量", p["desc"])
        self.assertEqual(p["total"], len(p["stocks"]))

    def test_sorted_by_last_date(self):
        p = self._payload()
        dates = [s["last_date"] for s in p["stocks"]]
        self.assertEqual(dates, sorted(dates, reverse=True))


class DragonWindowTest(unittest.TestCase):
    def test_window_split(self):
        win, all_days = vd.dragon_window(FakeCal(), date(2026, 10, 30), 3, 5)
        self.assertEqual(win, ["2026-10-28", "2026-10-29", "2026-10-30"])
        self.assertEqual(all_days, DAYS[-8:])

    def test_not_enough_history(self):
        win, all_days = vd.dragon_window(FakeCal(), date(2026, 10, 30), 30, 5)
        self.assertEqual(win, [])
        self.assertEqual(all_days, [])


if __name__ == "__main__":
    unittest.main()
