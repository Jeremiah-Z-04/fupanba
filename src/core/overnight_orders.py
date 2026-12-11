# -*- coding: utf-8 -*-
"""全市场「隔夜单」扫描。

口径（2026-12-10 与用户确认）：
  隔夜单 = 集合竞价结束后**买方未匹配量**（涨停价挂单没被撮合掉的那部分），
  金额 = 未匹配手数 × 100（手→股）× 竞价价格。
  这等价于「竞价封单」，是短线圈看隔夜单最接近的口径。
  同时保留 `auction_amount`（竞价成交额）供参考，但排序不用它。

数据源：同花顺 fuyao `GET /api/a-share/auction/snapshot`，
  单次最多 100 个 thscode，全市场约 5600 只 → 56 批，顺序拉约 14s。
  `stage=live` 用于 09:15-09:25 实时，`final` 用于 09:25 之后终态。
"""
from __future__ import annotations

import threading
import time
from datetime import datetime, timedelta, timezone

from src.datasources import fuyao_api as fy
from src.log import get_logger

log = get_logger(__name__)

_SH_TZ = timezone(timedelta(hours=8))
_BATCH = 100
_LOT = 100  # 1 手 = 100 股

_cache: dict = {"at": 0.0, "key": "", "val": None}
_lock = threading.Lock()


def auto_stage(now: datetime | None = None) -> str:
    """09:15-09:25 用实时，其余用终态。"""
    now = now or datetime.now(_SH_TZ)
    t = now.hour * 60 + now.minute
    return "live" if 9 * 60 + 15 <= t < 9 * 60 + 25 else "final"


def _num(v, default=0.0) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _enrich(it: dict) -> dict | None:
    price = _num(it.get("auction_price"))
    if price <= 0:
        return None                      # 停牌/无竞价
    unmatched = _num(it.get("auction_unmatched"))
    buy_lots = unmatched if unmatched > 0 else 0.0   # 只取买方剩余
    amt = buy_lots * _LOT * price                    # 元
    mv = _num(it.get("float_market_cap"))
    ratio = (amt / mv * 100) if mv > 0 else 0.0
    return {
        "code": str(it.get("ticker") or ""),
        "name": str(it.get("name") or ""),
        "price": round(price, 2),
        "pct": round(_num(it.get("auction_pct")), 2),
        "unmatched_lots": int(buy_lots),
        "order_amt": round(amt, 2),
        "mv": round(mv, 2),
        "ratio_pct": round(ratio, 4),
        "auction_amount": round(_num(it.get("auction_amount")), 2),
        "volume_ratio": round(_num(it.get("auction_volume_ratio")), 2),
    }


def scan(limit: int = 0, stage: str | None = None, force: bool = False) -> dict:
    """扫全市场。limit=0 表示不限条数（返回所有有隔夜买单的）。

    返回按金额 / 按市值占比两套完整排序；前端再按门槛做过滤，
    这样行情好时不会被人为的固定条数截断。
    """
    stage = stage or auto_stage()
    limit = int(limit or 0)
    key = f"{stage}:{limit}"
    ttl = 8 if stage == "live" else 120
    with _lock:
        if (not force and _cache["val"] is not None and _cache["key"] == key
                and time.time() - _cache["at"] < ttl):
            return _cache["val"]

    codes = fy.all_a_share_codes()
    if not codes:
        return {"ready": False, "hint": "取不到全市场代码表（同花顺接口不可用）"}

    items: list[dict] = []
    failed = 0
    started = time.time()
    for i in range(0, len(codes), _BATCH):
        batch = codes[i:i + _BATCH]
        data = fy.auction_snapshot(batch, stage=stage)
        if not data:
            failed += 1
            continue
        for it in (data.get("item") or []):
            row = _enrich(it)
            if row:
                items.append(row)
        time.sleep(0.02)                 # 轻限速，避免瞬时并发

    if not items:
        return {"ready": False, "hint": "集合竞价数据未就绪（非交易时段或尚未生成）",
                "stage": stage}

    # 只保留真有隔夜买单的（amount>0），零头/零值不进榜
    pos = [x for x in items if x["order_amt"] > 0]
    srt_amt = sorted(pos, key=lambda x: -x["order_amt"])
    srt_ratio = sorted(pos, key=lambda x: -x["ratio_pct"])
    total_pos = len(pos)
    if limit > 0:
        srt_amt = srt_amt[:limit]
        srt_ratio = srt_ratio[:limit]
    for idx, x in enumerate(srt_amt, 1):
        x["rank_amt"] = idx
    for idx, x in enumerate(srt_ratio, 1):
        x["rank_ratio"] = idx

    out = {
        "ready": True,
        "stage": stage,
        "phase": (data or {}).get("auction_phase", ""),
        "status": (data or {}).get("data_status", ""),
        "updated": datetime.now(_SH_TZ).strftime("%H:%M:%S"),
        "elapsed": round(time.time() - started, 1),
        "total": len(items),
        "positive": total_pos,
        "failed_batches": failed,
        "by_amount": srt_amt,
        "by_ratio": srt_ratio,
        "desc": ("集合竞价未匹配买量 × 竞价价 = 隔夜封单金额；"
                 "占比 = 隔夜单 / 流通市值"),
    }
    with _lock:
        _cache.update({"at": time.time(), "key": key, "val": out})
    log.info("[隔夜单] 扫描 %d 只（%s），失败批次 %d，耗时 %.1fs",
             len(items), stage, failed, out["elapsed"])
    return out
