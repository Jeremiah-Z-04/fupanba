# -*- coding: utf-8 -*-
"""跌停池 + 连续跌停（领跌品种 / 情绪冰点）。

同花顺跌停池本身不带连板数，所以按日把跌停池落库（limit_down_pool 表），
再用「交易日窗口内连续出现」算连跌停数。

口径（2026-12-11 用户确认）：
  - 连跌停 >= 2 → 进入「领跌品种」
  - 出现 连跌停 >= 3 → 提示「情绪冰点」
"""
from __future__ import annotations

import time
from datetime import date

from src.datasources import fuyao_api as fy
from src.log import get_logger

log = get_logger(__name__)

WINDOW = 12          # 回看交易日数（够算 3~5 连跌停）
_POOL_SIZE = 200


def _ymd(d: str | date) -> str:
    s = d.isoformat() if isinstance(d, date) else str(d)
    return s.replace("-", "")


def _dash(ymd: str) -> str:
    return f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:8]}"


def _window(d: str | date, n: int = WINDOW) -> list[str]:
    """截至 d 的最近 n 个交易日（yyyyMMdd，升序）。"""
    days = fy.trading_days() or []
    ymd = _ymd(d)
    picked = [x for x in days if x <= ymd]
    if not picked:
        return [ymd]
    return picked[-n:]


def _fetch_pool(ymd: str) -> list[dict]:
    """拉某一交易日的跌停池（已封死口径）。"""
    date_ms = fy.sh_date_ms(_dash(ymd))
    out: list[dict] = []
    page = 1
    while page <= 5:
        data = fy._request(
            "/api/a-share/special-data/limit-down-pool",
            {"date_ms": date_ms, "page": page, "size": _POOL_SIZE},
            timeout=12, ttl_group="pool", force=True,
        )
        if not data:
            break
        batch = data.get("item") or []
        out.extend(batch)
        pages = int((data.get("pagination") or {}).get("pages") or 1)
        if page >= pages or not batch:
            break
        page += 1
    return out


def sync(db, trade_date: str | date, n: int = WINDOW) -> list[str]:
    """把窗口内缺失的交易日跌停池补进库，返回库中实际可用的日期列表。"""
    dates = _window(trade_date, n)
    present = {
        r["trade_date"] for r in db.query(
            "SELECT DISTINCT trade_date FROM limit_down_pool WHERE trade_date>=?",
            (_dash(dates[0]),),
        )
    }
    for ymd in dates:
        ds = _dash(ymd)
        if ds in present:
            continue
        items = _fetch_pool(ymd)
        rows = []
        for it in items:
            rows.append((
                ds,
                str(it.get("ticker") or ""),
                str(it.get("name") or ""),
                float(it.get("price_change_ratio_pct") or 0),
                str(it.get("first_limit_time") or ""),
                str(it.get("last_limit_time") or ""),
                float(it.get("turnover_ratio_pct") or 0),
            ))
        if rows:
            db.executemany(
                "INSERT OR REPLACE INTO limit_down_pool "
                "(trade_date, code, name, pct, first_time, last_time, turnover_pct) "
                "VALUES (?,?,?,?,?,?,?)", rows,
            )
        elif items == []:
            # 当天确实没有跌停：也记一条空标记，避免每次重拉
            db.execute(
                "INSERT OR REPLACE INTO limit_down_pool "
                "(trade_date, code, name, pct) VALUES (?, '', '', 0)", (ds,),
            )
        time.sleep(0.05)
    return [_dash(x) for x in dates]


def analyze(db, trade_date: str | date, n: int = WINDOW) -> dict:
    """算当日跌停股的连续跌停天数，给出领跌品种与情绪冰点。"""
    dates = sync(db, trade_date, n)
    today = dates[-1]
    by_date: dict[str, set[str]] = {}
    for r in db.query(
        "SELECT trade_date, code FROM limit_down_pool "
        "WHERE trade_date>=? AND code<>''", (dates[0],),
    ):
        by_date.setdefault(r["trade_date"], set()).add(r["code"])

    today_rows = db.query(
        "SELECT code, name, pct, first_time, last_time, turnover_pct "
        "FROM limit_down_pool WHERE trade_date=? AND code<>'' ORDER BY code",
        (today,),
    )
    items = []
    for r in today_rows:
        code = r["code"]
        streak = 0
        start = today
        for d in reversed(dates):                 # 从今天往前数
            if code in by_date.get(d, set()):
                streak += 1
                start = d
            else:
                break
        items.append({
            "code": code,
            "name": r["name"],
            "days": streak,
            "pct": round(float(r["pct"] or 0), 2),
            "first_time": r["first_time"],
            "last_time": r["last_time"],
            "turnover_pct": round(float(r["turnover_pct"] or 0), 2),
            "start_date": start,
        })

    items.sort(key=lambda x: (-x["days"], x["pct"]))
    leaders = [x for x in items if x["days"] >= 2]
    ice_codes = [x for x in items if x["days"] >= 3]
    counts: dict[int, int] = {}
    for x in leaders:
        counts[x["days"]] = counts.get(x["days"], 0) + 1

    return {
        "date": today,
        "ready": True,
        "total_down": len(items),
        "total_leader": len(leaders),
        "counts": {str(k): v for k, v in sorted(counts.items(), reverse=True)},
        "items": leaders,
        "ice": {
            "triggered": bool(ice_codes),
            "max_days": max([x["days"] for x in items], default=0),
            "codes": [x["code"] for x in ice_codes],
            "names": [x["name"] for x in ice_codes],
        },
        "window": [dates[0], today],
        "desc": "连跌停 ≥2 进领跌品种；出现 ≥3 连跌停提示情绪冰点",
    }
