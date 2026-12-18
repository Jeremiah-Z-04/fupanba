# -*- coding: utf-8 -*-
"""爆量龙：近 N 个交易日里「两日量能加速 + 3日内有涨停 + 流通市值分档」的股票池。

口径（用户拍板 2026-12-13；2026-12-17 把阈值从 1.7 上调到 2.0）：
  1. 量能：任取连续 3 个交易日 d1/d2/d3，若「后两日合计(d2+d3) > 前两日合计(d1+d2) × 2.0」
     → 记为一次触发（触发日 = d3）。d2 同时出现在两个窗口是刻意的：d2 已放量时
     d3 要更猛才达标，保证是「连续两日」而不是单日脉冲。
     上调依据：强筹码(≥60)内 大成功 13.3%→16.0%、连板≥2 9.9%→11.8%，1.7~2.0 档最弱。
  2. 涨停：这 3 天内该股在涨停池里出现过即可——封板、炸板、集合竞价一字板都算
     （daily_zt_pool.sealed ∈ {0,1}；sealed=2 的创/科异动不在口径内）。
  3. 市值：按「触发日当天」的全市场成交额分档（daily_volume.amount 汇总，
     2026-12-16 用户改：原看前一日）：
     < 1.4 万亿 → 流通市值 30-120 亿；≥ 1.4 万亿 → 30-200 亿。
     流通市值取 3 日内最近一条涨停记录的 float_mv，缺失时用该股最近已知值兜底。
  4. 窗口：近 30 个交易日内的所有触发都记录；一股多次触发按「触发次数」降序排在前面。
  5. 剔除：创/科/ST；以及两条兑现/破位规则（锚点 = 最近一次触发日）：
     ① 触发日当天或其后出现连板（lianban_height>=2）→ 删（已兑现）
     ② 触发日日内最低价 L，其后跌破 L → 删（信号已破位）

纯本地计算：daily_volume + daily_zt_pool 现算，不落库、不联网。
量数据缺天会自动降级为「部分结果」并在 hint 里点名缺哪几天。
"""
from __future__ import annotations

from datetime import date

from src.log import get_logger
from src.storage.volume_repo import VolumeRepo

log = get_logger(__name__)


# ------------------------------------------------------------------ 配置

def dcfg(cfg) -> dict:
    """把爆量龙相关配置读成一个 dict（金额统一换成元）。"""
    return {
        "days": int(cfg.get("volume.dragon_days", 30)),
        "ratio": float(cfg.get("volume.dragon_ratio", 2.0)),
        "turnover_line": float(cfg.get("volume.dragon_turnover_line", 1.4)) * 1e12,
        "mv_min": float(cfg.get("volume.dragon_mv_min", 30)) * 1e8,
        "mv_quiet": float(cfg.get("volume.dragon_mv_quiet", 120)) * 1e8,
        "mv_active": float(cfg.get("volume.dragon_mv_active", 200)) * 1e8,
        "min_total": int(cfg.get("volume.min_total", 4000)),
    }


# ------------------------------------------------------------------ 窗口

def dragon_window(cal, trade_date: date, days: int,
                  base_n: int = 2) -> tuple[list[str], list[str]]:
    """返回 (触发窗口, 含基准的完整窗口)，均为升序 ISO 日期。

    触发窗口 = 截至 trade_date（含）的最近 days 个交易日；
    完整窗口 = 再往前 base_n=2 个交易日（3日量能窗口的 d1/d2 会落到这里）。
    日历不够长时返回 ([], [])。
    """
    if days <= 0 or base_n < 0:
        return [], []
    hist = [d for d in cal.days() if d <= trade_date]
    need = days + base_n
    if len(hist) < need:
        return [], []
    all_days = [d.isoformat() for d in hist[-need:]]
    return all_days[base_n:], all_days


# ------------------------------------------------------------------ 取数

def _zt_rows(db, window: list[str]) -> list[dict]:
    """窗口内「有过涨停」的记录：封板(sealed=1)与炸板(sealed=0)都算。

    只收主板非 ST（创业板30x/科创板68x/ST 剔除，用户拍板 2026-11-20）。
    float_mv = 当日流通市值（元），市值分档和展示都用它。
    """
    if not window:
        return []
    ph = ",".join("?" * len(window))
    return [dict(r) for r in db.query(
        f"SELECT code, trade_date, name, reason, lianban_height, zt_time, "
        f"       is_st, is_yizi, sealed, float_mv "
        f"FROM daily_zt_pool WHERE sealed IN (0,1) AND trade_date IN ({ph}) "
        f"AND is_st = 0 AND substr(code,1,2) NOT IN ('30','68')",
        tuple(window))]


def market_turnover(db, days: list[str]) -> dict[str, float]:
    """各交易日全市场成交额（元）。成交额由快照/日K落库，全市场求和即大盘成交额。"""
    if not days:
        return {}
    ph = ",".join("?" * len(days))
    return {r["trade_date"]: float(r["amt"] or 0) for r in db.query(
        f"SELECT trade_date, SUM(amount) amt FROM daily_volume "
        f"WHERE trade_date IN ({ph}) GROUP BY trade_date", tuple(days))}


def _mv_fallback(db, cache: dict[str, float], code: str) -> float:
    """涨停行缺流通市值（个别补录日）时，取该股最近一次已知值兜底。"""
    if code not in cache:
        r = db.query(
            "SELECT float_mv FROM daily_zt_pool WHERE code=? AND float_mv>0 "
            "ORDER BY trade_date DESC LIMIT 1", (code,))
        cache[code] = float(r[0]["float_mv"]) if r else 0.0
    return cache[code]


def _vol_series(db, codes: list[str], days: list[str]) -> dict[str, dict[str, tuple]]:
    """code -> {date: (volume, low)}。只取涨停过的票（~千只 × 32 天），量级很小。

    只收 volume>0 的行：停牌/缺数据的那天直接缺席，3日窗口完整性检查会挡掉。
    low 允许为 0（老数据没回填低点），规则②会跳过/用收盘兜底。
    """
    out: dict[str, dict[str, tuple]] = {}
    if not codes or not days:
        return out
    day_ph = ",".join("?" * len(days))
    for i in range(0, len(codes), 400):
        batch = codes[i:i + 400]
        code_ph = ",".join("?" * len(batch))
        for r in db.query(
                f"SELECT code, trade_date, volume, low FROM daily_volume "
                f"WHERE code IN ({code_ph}) AND trade_date IN ({day_ph}) "
                f"AND volume > 0", (*batch, *days)):
            out.setdefault(r["code"], {})[r["trade_date"]] = (
                float(r["volume"]), float(r["low"] or 0))
    return out


# ------------------------------------------------------------------ 剔除规则

def _death_reason(db, code: str, sig_date: str, anchor: str) -> str:
    """以「最近一次触发日」sig_date 为锚点判剔除，返回 ''（留）或死因标记。

    规则1 连板兑现（2026-12-17 按回测口径改为「触发日之后」）：
      触发日之后才出现连板（sealed 且 lianban_height>=2）→ 删。
      触发日当天已经是 2 板及以上的保留：回测里触发时 2 板大成功 9.0%、
      3 板 12.3%、≥4 板 24.2%（基准 6.7%），旧规则把最强的一段误删了。
    规则2 跌破信号低点：
      触发日日内最低价 L，其后任一日最低价 < L → 删。
      后续行缺低点数据时用收盘价兜底（收盘 < L 则最低价必然 < L）。
    """
    if db.query(
            "SELECT 1 FROM daily_zt_pool WHERE code=? AND trade_date>? "
            "AND trade_date<=? AND sealed=1 AND lianban_height>=2 LIMIT 1",
            (code, sig_date, anchor)):
        return "lianban"
    row = db.query(
        "SELECT low FROM daily_volume WHERE code=? AND trade_date=?",
        (code, sig_date))
    sig_low = float(row[0]["low"] or 0) if row else 0.0
    if sig_low > 0:
        for r in db.query(
                "SELECT low, close FROM daily_volume "
                "WHERE code=? AND trade_date>? AND trade_date<=?",
                (code, sig_date, anchor)):
            lo = float(r["low"] or 0)
            cl = float(r["close"] or 0)
            if (lo > 0 and lo < sig_low) or (lo <= 0 and 0 < cl < sig_low):
                return "break_low"
    return ""




# ------------------------------------------------------------------ 筹码分

def _chip_grade(score: float) -> str:
    """筹码分档位：≥60 强 / ≥40 中 / 其余 弱。"""
    if score is None:
        return ""
    return "强" if score >= 60 else ("中" if score >= 40 else "弱")


def _chip_map(db, upto: str) -> dict:
    """(trade_date, code) -> chip_daily 行。表不存在时返回空字典（老库/测试库不报错）。"""
    try:
        rows = db.query(
            "SELECT trade_date, code, score, profit, premium, pos250, vacuum, conc90, "
            "       ret20, turn_t FROM chip_daily WHERE trade_date <= ?", (upto,))
    except Exception:  # noqa: BLE001
        return {}
    return {(r["trade_date"], r["code"]): dict(r) for r in rows}


# ------------------------------------------------------------------ 主流程

def dragon_payload(db, cal, cfg, trade_date: date) -> dict:
    """截至 trade_date 的爆量龙完整 payload（API 与静态导出共用）。"""
    c = dcfg(cfg)
    ds = trade_date.isoformat()
    window, all_days = dragon_window(cal, trade_date, c["days"], 2)
    desc = _desc(c)
    if not window:
        return {"date": ds, "ready": False, "stocks": [], "total": 0,
                "window": [], "window_days": c["days"], "ratio": c["ratio"],
                "lack": [], "desc": desc, "filtered": {"lianban": 0, "break_low": 0},
                "hint": "交易日历不足 %d 个交易日，无法开窗" % (c["days"] + 2)}

    # 覆盖检查：触发窗口 + 前置基准日里量数据不全的交易日
    cov = VolumeRepo(db).coverage(all_days)
    lack = [d for d in all_days if cov.get(d, 0) < c["min_total"]]

    zt_rows = _zt_rows(db, window)
    turnover = market_turnover(db, all_days)
    zt_by = {(r["code"], r["trade_date"]): r for r in zt_rows}
    codes = sorted({r["code"] for r in zt_rows})
    series = _vol_series(db, codes, all_days)

    # 每只票窗口内最近一条涨停（行级展示：连板/上板时间/原因）
    latest_zt: dict[str, dict] = {}
    for r in zt_rows:
        cur = latest_zt.get(r["code"])
        if not cur or r["trade_date"] > cur["trade_date"]:
            latest_zt[r["code"]] = r

    win_set = set(window)
    ratio_min = c["ratio"]
    mv_cache: dict[str, float] = {}
    per_stock: dict[str, dict] = {}

    for code in codes:
        s = series.get(code) or {}
        for i in range(2, len(all_days)):
            d3 = all_days[i]
            if d3 not in win_set:
                continue
            cell = [s.get(all_days[i - 2]), s.get(all_days[i - 1]), s.get(d3)]
            if any(x is None for x in cell):
                continue                    # 三日窗口不全（停牌/缺数据）
            (v1, _), (v2, _), (v3, low3) = cell
            base_pair, tail_pair = v1 + v2, v2 + v3
            if base_pair <= 0 or tail_pair <= ratio_min * base_pair:
                continue                    # 后两日合计没到前两日合计的 ratio 倍
            # 3 日内要有过涨停（封板/炸板/竞价一字都算）
            zt_hit = None
            for j in (i, i - 1, i - 2):
                z = zt_by.get((code, all_days[j]))
                if z:
                    zt_hit = z
                    break
            if not zt_hit:
                continue
            # 市值分档：看触发日当天的全市场成交额（12-16 用户改为「当天」，原看前一日）
            active = turnover.get(all_days[i], 0.0) >= c["turnover_line"]
            band_hi = c["mv_active"] if active else c["mv_quiet"]
            mv = float(zt_hit["float_mv"] or 0) or _mv_fallback(db, mv_cache, code)
            if mv <= 0 or not (c["mv_min"] <= mv <= band_hi):
                continue
            st = per_stock.setdefault(code, {"code": code,
                                             "name": zt_hit["name"] or code,
                                             "hits": []})
            st["hits"].append({
                "date": d3, "ratio": round(tail_pair / base_pair, 3),
                "v1": v1, "v2": v2, "v3": v3,
                "low": low3, "mv": mv, "band": "active" if active else "quiet",
                "zt_date": zt_hit["trade_date"],
                "zt_sealed": int(zt_hit["sealed"] or 0),
                "zt_time": zt_hit["zt_time"] or "",
                "is_yizi": bool(zt_hit["is_yizi"]),
            })

    stocks = []
    for st in per_stock.values():
        st["hits"].sort(key=lambda x: x["date"], reverse=True)
        top = st["hits"][0]
        last = latest_zt.get(st["code"]) or {}
        stocks.append({
            "code": st["code"], "name": st["name"],
            "hit_count": len(st["hits"]),
            "max_ratio": max(x["ratio"] for x in st["hits"]),
            "last_date": top["date"],
            "sig_low": top["low"],
            "mv": top["mv"], "band": top["band"],
            "lianban": int(last.get("lianban_height") or 0),
            "zt_time": last.get("zt_time") or "",
            "reason": (last.get("reason") or "")[:200],
            "hits": st["hits"],
        })
    # 筹码分：按触发日挂到每只票（最近一次触发日为主）；没有 chip_daily 表/该日无数据则不挂
    chip = _chip_map(db, ds)
    for st in stocks:
        for h in st["hits"]:
            ch = chip.get((h["date"], st["code"]))
            if ch:
                h["chip_score"] = ch["score"]
        ch = chip.get((st["last_date"], st["code"]))
        if ch:
            st["chip_score"] = ch["score"]
            st["chip_grade"] = _chip_grade(ch["score"])
            st["chip"] = {
                "score": ch["score"], "profit": ch["profit"], "premium": ch["premium"],
                "pos250": ch["pos250"], "vacuum": ch["vacuum"], "conc90": ch["conc90"],
                "ret20": ch["ret20"], "turn_t": ch["turn_t"],
            }

    # 触发次数降序（用户要求），同次数按最近触发日、最大量比降序
    stocks.sort(key=lambda x: (x["hit_count"], x["last_date"], x["max_ratio"]),
                reverse=True)

    # 剔除已兑现/已破位的票：以最近一次触发日为锚点
    dead = {"lianban": 0, "break_low": 0}
    alive = []
    for st in stocks:
        why = _death_reason(db, st["code"], st["last_date"], ds)
        if why:
            dead[why] += 1
        else:
            alive.append(st)
    stocks = alive

    hint = ""
    if lack:
        hint = ("缺 %s 的全市场成交量，这些天及相邻的 3 日窗口无法判定，"
                "结果可能不全，请到「更多 → 爆量回补」补一次" % "、".join(lack))
    log.info("[%s] 爆量龙: 窗口 %s ~ %s，%d 只留下（剔除连板 %d / 破位 %d，缺量 %d 天）",
             ds, window[0], window[-1], len(stocks),
             dead["lianban"], dead["break_low"], len(lack))
    return {
        "date": ds, "ready": True, "stocks": stocks, "total": len(stocks),
        "window": window, "window_days": c["days"], "ratio": c["ratio"],
        "mv_quiet": c["mv_quiet"], "mv_active": c["mv_active"],
        "turnover_line": c["turnover_line"],
        "lack": lack, "desc": desc, "hint": hint, "filtered": dead,
    }


def _desc(c: dict) -> str:
    return ("近 %d 个交易日 · 3日内后两日合计量 > 前两日合计×%g 且 3日内有涨停"
            "（含炸板/竞价） · 流通市值：当日成交额<%g万亿取 %g-%g 亿，"
            "≥%g万亿取 %g-%g 亿 · 剔除创/科/ST · 剔除连板兑现/破信号低点"
            % (c["days"], c["ratio"],
               c["turnover_line"] / 1e12, c["mv_min"] / 1e8, c["mv_quiet"] / 1e8,
               c["turnover_line"] / 1e12, c["mv_min"] / 1e8, c["mv_active"] / 1e8))


# ------------------------------------------------------------------ 导出

def export_codes(db, cal, cfg, trade_date: date,
                 hit_date: str | None = None, strong_only: bool = False) -> list[dict]:
    """爆量龙池 -> [{code, theme}]，同花顺导入/剪贴板共用（单一分组）。

    hit_date 只导「那天触发过」的票（前端左栏按触发日期筛选时传入），
    空 = 整池。theme 带触发日后缀，导出的 txt/图片文件名天然可区分。
    """
    p = dragon_payload(db, cal, cfg, trade_date)
    hit_date = (hit_date or "").strip() or None
    tag = "爆量龙" + (f"-{hit_date[5:]}" if hit_date else "")
    out = []
    for s in p.get("stocks") or []:
        if hit_date and not any(h["date"] == hit_date for h in s.get("hits") or []):
            continue
        if strong_only and (s.get("chip_score") or 0) < 60:
            continue
        out.append({"code": s["code"], "theme": tag})
    return out
