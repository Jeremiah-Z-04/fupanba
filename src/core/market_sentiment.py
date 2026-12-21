# -*- coding: utf-8 -*-
"""短线市场情绪原始指标（给「短线市场好坏」小组件供数）。

这里只算**原始指标**，不算温度分：
  - 权重、分段打分、状态阈值、信号阈值全部放在小组件 CONFIG 里，
    方便回测时只改前端配置，不用动后端。
  - 每个交易日返回一行，默认 9 个交易日（5 日展示 + 前 4 日给 5 日均线做平滑）。

七项指标口径：
  1. 全市场成交额      daily_volume.amount 按日求和；分位 = 截至当日在过去 N 个交易日中的分位
  2. 涨停/跌停比       涨停 = daily_zt_pool.sealed=1；跌停 = limit_down_pool.code<>''
  3. 炸板率            炸板 = daily_zt_pool.sealed=0；炸板 / (涨停 + 炸板) × 100
  4. 最高连板高度      主板非 ST 最高连板；创/科单列，不跨制度比较
  5. 昨日涨停今日均涨幅 昨日封板股今日涨跌幅均值（daily_volume close/prev_close，缺则用今日池 high_pct）
  6. 连板晋级率        昨日连板（>=2 板）今日继续封板的比例
  7. 跌停家数          limit_down_pool 当日跌停只数
另外附带状态/信号需要的辅助字段：
  - topBoardBroke / topBoardName / topBoardHeight：昨日主板最高板今日是否断板
  - prevBoardPerfByHeight：昨日各连板高度今日平均涨幅（判断「高标 A 杀」）
  - ladder：今日主板连板梯队分布（判断「中位梯队断层」）
  - firstBoardClusters：今日首板集群（题材维度，按家数降序）
"""
from __future__ import annotations

from datetime import date, datetime, time
from typing import Any

from src.log import get_logger

log = get_logger(__name__)

MAIN_PREFIX = ("60", "00")
TECH_PREFIX = ("30", "68")


# ---------------------------------------------------------------- 小工具
def _num(v: Any) -> float | None:
    try:
        if v is None or v == "":
            return None
        f = float(v)
        if f != f:  # NaN
            return None
        return f
    except (TypeError, ValueError):
        return None


def _round(v: float | None, n: int = 2) -> float | None:
    return None if v is None else round(float(v), n)


def _is_st(row: dict) -> bool:
    if int(row.get("is_st") or 0):
        return True
    return "ST" in str(row.get("name") or "").upper()


def _board(code: str) -> str:
    code = str(code or "")
    if code.startswith(TECH_PREFIX):
        return "tech"
    if code.startswith(MAIN_PREFIX):
        return "main"
    return "other"          # 北交所等，不参与主板/创科最高板比较


# ---------------------------------------------------------------- 数据读取
def _trade_dates(db, end: str) -> list[str]:
    rows = db.query(
        "SELECT DISTINCT trade_date FROM daily_zt_pool WHERE trade_date<=? "
        "ORDER BY trade_date", (end,),
    )
    return [r["trade_date"] for r in rows]


def _amount_series(db, start: str, end: str) -> list[tuple[str, float]]:
    """start..end 的逐日全市场成交额（元），升序。限定范围走主键索引，避免全表扫。"""
    rows = db.query(
        "SELECT trade_date, SUM(amount) AS amount FROM daily_volume "
        "WHERE trade_date BETWEEN ? AND ? AND amount>0 "
        "GROUP BY trade_date ORDER BY trade_date",
        (start, end),
    )
    return [(r["trade_date"], float(r["amount"] or 0)) for r in rows]


def _limit_down_count(db, ds: str) -> int | None:
    """当日跌停家数。表里整天没有行 → None（缺失）；有行但仅空标记 → 0。"""
    rows = db.query(
        "SELECT COUNT(*) AS total, "
        "SUM(CASE WHEN code<>'' THEN 1 ELSE 0 END) AS c "
        "FROM limit_down_pool WHERE trade_date=?", (ds,),
    )
    if not rows or not rows[0]["total"]:
        return None
    return int(rows[0]["c"] or 0)


def _ensure_limit_down(db, target: str, latest: str, enabled: bool = True) -> None:
    """最新交易日的跌停池缺失时，补拉一次（失败不影响其他指标）。"""
    if not enabled or target != latest:
        return
    if _limit_down_count(db, target) is not None:
        return
    try:
        from src.core import limit_down as ld
        ld.sync(db, target, n=2)
    except Exception as e:  # pragma: no cover - 网络/接口异常只降级
        log.warning("[market_sentiment] 跌停池补拉失败 %s: %s", target, e)


def _load_zt(db, ds: str, sealed: int) -> list[dict]:
    rows = db.query(
        "SELECT * FROM daily_zt_pool WHERE trade_date=? AND sealed=?",
        (ds, sealed),
    )
    return [dict(r) for r in rows]


def _amount_rank(series: list[tuple[str, float]], ds: str, window: int) -> tuple[float | None, int]:
    """当日成交额在截至当日的过去 window 个交易日中的分位（0-100）。"""
    vals = [amt for d, amt in series if d <= ds][-window:]
    if not vals:
        return None, 0
    today = next((amt for d, amt in series if d == ds), None)
    if today is None:
        return None, len(vals)
    less = sum(1 for v in vals if v < today)
    equal = sum(1 for v in vals if v == today)
    return round((less + 0.5 * equal) / len(vals) * 100.0, 1), len(vals)


# ---------------------------------------------------------------- 单日指标
def _day_metrics(
    db,
    ds: str,
    prev_ds: str | None,
    amount_series: list[tuple[str, float]],
    *,
    zt: list[dict],
    zb: list[dict],
    limit_down: int | None,
    amount_pct: float | None,
    amount_samples: int,
) -> dict:
    zt_n = len(zt)
    zb_n = len(zb)
    broken_rate = round(zb_n / (zt_n + zb_n) * 100.0, 1) if (zt_n + zb_n) else 0.0
    amount_yi = None
    for d, amt in reversed(amount_series):
        if d == ds:
            amount_yi = amt / 1e8
            break

    # 最高板：主板非 ST 与创/科分开；只统计封板股
    main_rows = [r for r in zt if _board(r.get("code", "")) == "main" and not _is_st(r)]
    tech_rows = [r for r in zt if _board(r.get("code", "")) == "tech" and not _is_st(r)]
    max_main = max((int(r.get("lianban_height") or 0) for r in main_rows), default=0)
    max_tech = max((int(r.get("lianban_height") or 0) for r in tech_rows), default=0)

    ladder: list[dict] = []
    if max_main:
        counts: dict[int, int] = {}
        for r in main_rows:
            h = int(r.get("lianban_height") or 0)
            if h > 0:
                counts[h] = counts.get(h, 0) + 1
        ladder = [{"height": h, "count": counts.get(h, 0)} for h in range(1, max_main + 1)]

    out: dict[str, Any] = {
        "date": ds,
        "amountYi": _round(amount_yi, 2),
        "amountPercentile": amount_pct,
        "amountSamples": amount_samples,
        "limitUp": zt_n,
        "limitDown": limit_down,
        "broken": zb_n,
        "brokenRate": broken_rate,
        "maxBoardMain": max_main,
        "maxBoardTech": max_tech,
        "prevLimitUpAvgPct": None,
        "prevBoardPromotePct": None,
        "prevBoardCount": None,
        "promotedCount": None,
        "premiumCovered": 0,
        "premiumTotal": 0,
        "topBoardBroke": None,
        "topBoardName": "",
        "topBoardHeight": None,
        "prevBoardPerfByHeight": [],
        "ladder": ladder,
        "firstBoardClusters": [],
    }

    # 首板集群：题材维度，只算当日封板的首板股（含 1 板及以下）
    cluster_rows = db.query(
        "SELECT l.theme_name AS theme, COUNT(DISTINCT l.code) AS c "
        "FROM leader_result l "
        "JOIN daily_zt_pool z ON z.trade_date=l.trade_date AND z.code=l.code "
        "  AND z.sealed=1 "
        "WHERE l.trade_date=? AND l.is_removed=0 AND z.lianban_height<=1 "
        "GROUP BY l.theme_name HAVING COUNT(DISTINCT l.code)>=2 "
        "ORDER BY c DESC, l.theme_name LIMIT 12",
        (ds,),
    )
    out["firstBoardClusters"] = [
        {"theme": r["theme"], "count": int(r["c"] or 0)} for r in cluster_rows
    ]

    if not prev_ds:
        return out

    prev_zt = [dict(r) for r in db.query(
        "SELECT * FROM daily_zt_pool WHERE trade_date=? AND sealed=1", (prev_ds,)
    )]
    if not prev_zt:
        return out

    today_sealed_codes = {r["code"] for r in zt if r.get("code")}
    today_all = {r["code"]: dict(r) for r in db.query(
        "SELECT code, high_pct FROM daily_zt_pool WHERE trade_date=?", (ds,)
    ) if r["code"]}
    dv = {r["code"]: dict(r) for r in db.query(
        "SELECT code, close, prev_close FROM daily_volume WHERE trade_date=?", (ds,)
    ) if r["code"]}

    def _today_pct(code: str) -> float | None:
        q = dv.get(code)
        if q and _num(q.get("prev_close")) and float(q["prev_close"]) > 0 \
                and _num(q.get("close")) and float(q["close"]) > 0:
            return (float(q["close"]) / float(q["prev_close"]) - 1.0) * 100.0
        row = today_all.get(code)
        if row is not None:
            return _num(row.get("high_pct"))
        return None

    # 昨日涨停今日均涨幅
    precs: list[float] = []
    for r in prev_zt:
        p = _today_pct(r["code"])
        if p is not None:
            precs.append(p)
    out["premiumCovered"] = len(precs)
    out["premiumTotal"] = len(prev_zt)
    out["prevLimitUpAvgPct"] = _round(sum(precs) / len(precs), 2) if precs else None

    # 今日首板 / 连板晋级：昨日连板（>=2）今日继续封板
    prev_boards = [r for r in prev_zt if int(r.get("lianban_height") or 0) >= 2]
    promoted = [r for r in prev_boards if r["code"] in today_sealed_codes]
    out["prevBoardCount"] = len(prev_boards)
    out["promotedCount"] = len(promoted)
    if prev_boards:
        out["prevBoardPromotePct"] = round(len(promoted) / len(prev_boards) * 100.0, 1)

    # 昨日各连板高度今日平均涨幅（高标 A 杀判断）
    perf: dict[int, list[float]] = {}
    for r in prev_boards:
        p = _today_pct(r["code"])
        if p is not None:
            perf.setdefault(int(r["lianban_height"]), []).append(p)
    out["prevBoardPerfByHeight"] = [
        {"height": h, "count": len(v), "avgPct": round(sum(v) / len(v), 2)}
        for h, v in sorted(perf.items())
    ]

    # 昨日最高板（主板非 ST；没有主板则退回全部昨日封板）今日是否断板
    prev_main = [r for r in prev_zt
                 if _board(r.get("code", "")) == "main" and not _is_st(r)]
    scope = prev_main or prev_zt
    top_h = max(int(r.get("lianban_height") or 0) for r in scope)
    tops = [r for r in scope if int(r.get("lianban_height") or 0) == top_h]
    out["topBoardHeight"] = top_h
    out["topBoardName"] = "、".join(str(r.get("name") or r.get("code")) for r in tops[:2])
    out["topBoardBroke"] = not any(r["code"] in today_sealed_codes for r in tops)

    return out


def _is_intraday(db, ds: str, today: date) -> bool:
    snap = db.query("SELECT value FROM meta WHERE key=?", (f"snapshot:{ds}",))
    if snap:
        return True
    return ds == today.isoformat() and datetime.now().time() < time(15, 0)


def _as_of(db, ds: str, today: date) -> str:
    row = db.query(
        "SELECT captured_at FROM market_breadth WHERE trade_date=?", (ds,)
    )
    cap = str(row[0]["captured_at"] or "") if row else ""
    if cap:
        return cap[:16]
    snap = db.query("SELECT value FROM meta WHERE key=?", (f"snapshot:{ds}",))
    if snap and snap[0]["value"]:
        try:
            return datetime.fromisoformat(str(snap[0]["value"])).strftime("%Y-%m-%d %H:%M")
        except ValueError:
            pass
    if ds == today.isoformat():
        return datetime.now().strftime("%Y-%m-%d %H:%M")
    return f"{ds} 15:00"


# ---------------------------------------------------------------- 对外入口
def build_payload(
    db,
    trade_date: date | str | None = None,
    *,
    days: int = 9,
    window: int = 60,
    ensure_limit_down: bool = True,
) -> dict:
    """构造小组件所需 JSON。

    Args:
        db: src.storage.db.DB 实例
        trade_date: 目标日期；休市/无数据时自动落到 <= 该日的最近有数据交易日
        days: 返回的交易日数（默认 9：展示 5 日 + 前 4 日给 MA5）
        window: 成交额分位窗口（默认 60 个交易日）
        ensure_limit_down: 最新交易日跌停池缺失时允许补拉一次
    """
    if isinstance(trade_date, str):
        try:
            trade_date = date.fromisoformat(trade_date)
        except ValueError:
            trade_date = None
    days = max(3, min(int(days or 9), 15))
    window = max(5, min(int(window or 60), 120))
    today = date.today()
    end = (trade_date or today).isoformat()
    now_iso = datetime.now().isoformat(timespec="seconds")

    dates = _trade_dates(db, end)
    if not dates:
        return {
            "ok": False, "error": "NO_DATA", "message": "库中没有可用交易日数据",
            "date": None, "asOf": now_iso, "generatedAt": now_iso,
            "isIntraday": False, "source": "复盘吧 · 本地行情库", "days": [],
        }

    target = dates[-1]
    _ensure_limit_down(db, target, dates[-1], ensure_limit_down)

    # 多取一天用于「昨日」对比；返回最后 days 天
    window_dates = dates[-(days + 1):]
    # 每个窗口日的分位都要回看 window 天，所以成交额多取 window+1 天
    start_idx = max(0, len(dates) - (days + 1) - (window + 1))
    amount_series = _amount_series(db, dates[start_idx], target)

    items: list[dict] = []
    for i, ds in enumerate(window_dates):
        prev_ds = window_dates[i - 1] if i > 0 else None
        zt = _load_zt(db, ds, 1)
        zb = _load_zt(db, ds, 0)
        amount_pct, amount_samples = _amount_rank(amount_series, ds, window)
        meta = _day_metrics(
            db, ds, prev_ds, amount_series,
            zt=zt, zb=zb,
            limit_down=_limit_down_count(db, ds),
            amount_pct=amount_pct, amount_samples=amount_samples,
        )
        items.append(meta)

    days_out = items[-days:]
    return {
        "ok": True,
        "date": target,
        "asOf": _as_of(db, target, today),
        "generatedAt": now_iso,
        "isIntraday": _is_intraday(db, target, today),
        "source": "复盘吧 · 本地行情库",
        "window": {"amountWindow": window, "returnedDays": len(days_out)},
        "days": days_out,
    }
