# -*- coding: utf-8 -*-
"""首板·强筹码：当日所有首板（主板非ST、封板）按启动前一日（T-1）的筹码分排序。

数据表 first_board_daily（research/chip_dragon/build_fb_daily.py 生成）：
  trade_date, code, name, score(0~100), profit, premium, pos250, vacuum, conc90,
  ret20, cost_slope10, turn_t, zt60, float_mv_yi, reason
分数口径与爆量龙筹码分一致：8 项特征相对 2026-03~12 爆量龙触发池的百分位均值；
强筹码 = score >= 60（历史约 Top20%）。
表不存在 / 当日无数据时返回空 payload，不影响其他视图。
"""
from __future__ import annotations

from datetime import date


def _grade(score) -> str:
    if score is None:
        return ""
    return "强" if score >= 60 else ("中" if score >= 40 else "弱")


def board_payload(db, trade_date: date) -> dict:
    ds = trade_date.isoformat()
    sql = ("SELECT trade_date, code, name, score, profit, premium, pos250, vacuum, conc90, "
           "       ret20, cost_slope10, turn_t, zt60, float_mv_yi, reason "
           "FROM first_board_daily WHERE trade_date=? ORDER BY score DESC")
    try:
        rows = [dict(r) for r in db.query(sql, (ds,))]
        if not rows:
            # 当日还没有首板表数据（盘中/未刷新）→ 回退到最近一个有数据的交易日
            r = db.query("SELECT MAX(trade_date) AS d FROM first_board_daily WHERE trade_date <= ?", (ds,))
            if r and r[0]["d"]:
                ds = r[0]["d"]
                rows = [dict(x) for x in db.query(sql, (ds,))]
        dts = [dict(r) for r in db.query(
            "SELECT trade_date, COUNT(*) AS n, "
            "       SUM(CASE WHEN score >= 60 THEN 1 ELSE 0 END) AS s "
            "FROM first_board_daily GROUP BY trade_date ORDER BY trade_date DESC LIMIT 30")]
    except Exception:  # noqa: BLE001
        rows, dts = [], []

    stocks = []
    for r in rows:
        sc = r.get("score")
        stocks.append({
            "code": r["code"], "name": r["name"], "trade_date": r["trade_date"],
            "score": sc, "grade": _grade(sc),
            "profit": r["profit"], "premium": r["premium"], "pos250": r["pos250"],
            "vacuum": r["vacuum"], "conc90": r["conc90"], "ret20": r["ret20"],
            "cost_slope10": r["cost_slope10"], "turn_t": r["turn_t"], "zt60": r["zt60"],
            "mv": r["float_mv_yi"], "reason": r["reason"] or "",
        })
    strong = sum(1 for s in stocks if (s["score"] or 0) >= 60)
    return {
        "date": ds, "ready": bool(stocks), "stocks": stocks, "total": len(stocks),
        "strong": strong, "dates": dts,
        "desc": "当日首板（主板非ST·封板）按启动前 T-1 筹码分排序 · 强筹码 = 分数≥60",
        "hint": "" if stocks else f"{ds} 没有首板数据（先跑首板表刷新）",
    }


def export_codes(db, trade_date: date, strong_only: bool = False) -> list[dict]:
    p = board_payload(db, trade_date)
    tag = "首板强筹-" + trade_date.isoformat()[5:]
    out = []
    for s in p.get("stocks") or []:
        if strong_only and (s.get("score") or 0) < 60:
            continue
        out.append({"code": s["code"], "theme": tag})
    return out
