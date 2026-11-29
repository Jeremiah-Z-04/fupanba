# -*- coding: utf-8 -*-
"""爆量龙：近 N 个交易日里出现过「封住涨停 且 量 ≥ 前5日最高量 × M」的股票池。

与爆量题材（volume_surge.py，逐日扫描、基准取前5日**最低**量）的区别：
  - 这是**滚动窗口股票池**：窗口内任意一天命中就入池，收集近一个月真正动过的票
  - 基准 = 前 base_window(5) 个交易日中**最高**那天的成交量（门槛远高于爆量题材）
  - 命中要求当天**封住涨停**（daily_zt_pool.sealed=1，炸板不计）
  - **只收主板非 ST**：剔除创业板(30x)/科创板(68x)/ST（用户拍板 2026-11-20）
  - **流通市值 30-100 亿**（daily_zt_pool.float_mv，命中日当天的值，用户拍板 2026-11-28）
  - 一股可多次命中，返回「符合条件的日期」列表
  - **两条兑现/破位剔除**（以最近一次命中日为锚点）：
    ① 信号日当天或其后出现连板（lianban_height>=2）→ 删（已兑现，
      含「和爆量那天一起走连板」与「断开后才出现连板」两种形态）
    ② 信号日日内最低价 L，其后跌破 L → 删（信号已破位）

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
    """把爆量龙相关配置读成一个 dict。"""
    return {
        "days": int(cfg.get("volume.dragon_days", 30)),
        "mult": float(cfg.get("volume.dragon_mult", 2.0)),
        "base_window": int(cfg.get("volume.base_window", 5)),
        "min_total": int(cfg.get("volume.min_total", 4000)),
        # 流通市值窗口（亿 → 元）：只收 30-100 亿的票（用户拍板 2026-11-28）
        "mv_min": float(cfg.get("volume.dragon_mv_min", 30)) * 1e8,
        "mv_max": float(cfg.get("volume.dragon_mv_max", 100)) * 1e8,
    }


# ------------------------------------------------------------------ 窗口

def dragon_window(cal, trade_date: date, days: int,
                  base_n: int) -> tuple[list[str], list[str]]:
    """返回 (命中窗口, 含基准的完整窗口)，均为升序 ISO 日期。

    命中窗口 = 截至 trade_date（含）的最近 days 个交易日；
    完整窗口 = 再往前 base_n 个交易日（算「前5日最高量」的基准）。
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

def _zt_hits(db, window: list[str]) -> list[dict]:
    """窗口内封住涨停的记录（一个 code 一天可有一条）。

    只收主板非 ST：剔除创业板(30x)/科创板(68x)/ST（2026-11-20 用户拍板），
    北交所等其余板块按代码前缀口径不受影响。
    float_mv = 当日流通市值（元），市值过滤和展示都用它。
    """
    if not window:
        return []
    ph = ",".join("?" * len(window))
    return [dict(r) for r in db.query(
        f"SELECT code, trade_date, name, reason, lianban_height, zt_time, "
        f"       is_st, is_yizi, float_mv "
        f"FROM daily_zt_pool WHERE sealed=1 AND trade_date IN ({ph}) "
        f"AND is_st = 0 AND substr(code,1,2) NOT IN ('30','68')",
        tuple(window))]


def _mv_fallback(db, cache: dict[str, float], code: str) -> float:
    """命中行缺流通市值（个别补录日）时，取该股最近一次已知值兜底。"""
    if code not in cache:
        r = db.query(
            "SELECT float_mv FROM daily_zt_pool WHERE code=? AND float_mv>0 "
            "ORDER BY trade_date DESC LIMIT 1", (code,))
        cache[code] = float(r[0]["float_mv"]) if r else 0.0
    return cache[code]


def _vol_series(db, codes: list[str], days: list[str]) -> dict[str, dict[str, tuple]]:
    """code -> {date: (volume, low)}。只取涨停过的票（~千只 × 35 天），量级很小。

    只收 volume>0 的行：停牌/缺数据的那天直接缺席，
    后面基准窗口完整性检查会把它们挡掉（复牌不必然爆量）。
    low 允许为 0（老数据没回填低点），规则2会跳过/兜底。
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
    """以「最近一次命中日」sig_date 为锚点判剔除，返回 ''（留）或死因标记。

    规则1 连板兑现（用户拍板 2026-11-25 改）：
      信号日**当天或其后**出现连板（sealed 且 lianban_height>=2）→ 删。
      覆盖两种形态（用户原话口径）：
        ①「和爆量那天一起走连板」——信号日已是 2 板以上，或次日直接走出 2 连板；
        ②「爆量后没有马上二连板、断开后出现连板」——隔了几天的新连板也算。
      等价于：只留「首板爆量、其后没连板」的票。
    规则2 跌破信号低点：
      信号日日内最低价 L，其后任一日最低价 < L → 删。
      后续行缺低点数据时用收盘价兜底（收盘 < L 则最低价必然 < L）。
    anchor = 查询日；信号日就是查询日时只有规则1的「当天」部分生效。
    """
    if db.query(
            "SELECT 1 FROM daily_zt_pool WHERE code=? AND trade_date>=? "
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


# ------------------------------------------------------------------ 主流程

def dragon_payload(db, cal, cfg, trade_date: date) -> dict:
    """截至 trade_date 的爆量龙完整 payload（API 与静态导出共用）。"""
    c = dcfg(cfg)
    ds = trade_date.isoformat()
    window, all_days = dragon_window(cal, trade_date, c["days"], c["base_window"])
    desc = _desc(c)
    if not window:
        return {"date": ds, "ready": False, "stocks": [], "total": 0,
                "window": [], "window_days": c["days"], "mult": c["mult"],
                "base_n": c["base_window"], "lack": [], "desc": desc,
                "filtered": {"lianban": 0, "break_low": 0},
                "hint": "交易日历不足 %d 个交易日，无法开窗"
                        % (c["days"] + c["base_window"])}

    # 覆盖检查：命中窗口 + 基准窗口里量数据不全的交易日
    cov = VolumeRepo(db).coverage(all_days)
    lack = [d for d in all_days if cov.get(d, 0) < c["min_total"]]

    hits = _zt_hits(db, window)
    codes = sorted({h["code"] for h in hits})
    series = _vol_series(db, codes, all_days)

    idx_of = {d: i for i, d in enumerate(all_days)}
    base_n = c["base_window"]
    mult = c["mult"]

    per_stock: dict[str, dict] = {}
    mv_cache: dict[str, float] = {}
    for h in hits:
        code, day = h["code"], h["trade_date"]
        s = series.get(code) or {}
        v = s.get(day)
        if not v:
            continue                       # 命中日没量数据，判不了
        vol, day_low = v
        mv = float(h["float_mv"] or 0) or _mv_fallback(db, mv_cache, code)
        if mv <= 0 or not (c["mv_min"] <= mv <= c["mv_max"]):
            continue                       # 流通市值不在窗口（或完全未知）
        i = idx_of[day]
        prev = [s.get(all_days[j]) for j in range(i - base_n, i)]
        if any(x is None for x in prev):
            continue                       # 基准窗口不全（停牌/缺数据）
        max5 = max(x[0] for x in prev)
        ratio = vol / max5 if max5 > 0 else 0.0
        if ratio < mult:
            continue
        st = per_stock.setdefault(code, {"code": code, "name": h["name"] or code,
                                         "hits": []})
        st["hits"].append({
            "date": day, "ratio": round(ratio, 3), "volume": vol,
            "max5_volume": max5, "low": day_low, "mv": mv,
            "lianban": int(h["lianban_height"] or 0),
            "zt_time": h["zt_time"] or "", "reason": (h["reason"] or "")[:200],
            "is_st": bool(h["is_st"]), "is_yizi": bool(h["is_yizi"]),
        })

    stocks = []
    for st in per_stock.values():
        st["hits"].sort(key=lambda x: x["date"], reverse=True)
        top = st["hits"][0]
        stocks.append({
            "code": st["code"], "name": st["name"],
            "is_st": top["is_st"], "is_yizi": top["is_yizi"],
            "hit_count": len(st["hits"]),
            "max_ratio": max(x["ratio"] for x in st["hits"]),
            "last_date": top["date"],
            "sig_low": top["low"],
            "mv": top["mv"],
            "lianban": top["lianban"], "zt_time": top["zt_time"],
            "reason": top["reason"],
            "hits": st["hits"],
        })
    stocks.sort(key=lambda x: (x["last_date"], x["hit_count"], x["max_ratio"]),
                reverse=True)

    # 剔除已兑现/已破位的票：以最近一次命中日为锚点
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
        hint = ("缺 %s 的全市场成交量，这些天连同其后 5 个交易日无法判定，"
                "结果可能不全，请到「更多 → 爆量回补」补一次" % "、".join(lack))
    log.info("[%s] 爆量龙: 窗口 %s ~ %s，%d 只留下（剔除连板 %d / 破位 %d，缺量 %d 天）",
             ds, window[0], window[-1], len(stocks),
             dead["lianban"], dead["break_low"], len(lack))
    return {
        "date": ds, "ready": True, "stocks": stocks, "total": len(stocks),
        "window": window, "window_days": c["days"], "mult": c["mult"],
        "base_n": c["base_window"], "lack": lack, "desc": desc, "hint": hint,
        "filtered": dead,
    }


def _desc(c: dict) -> str:
    return ("近 %d 个交易日 · 涨停日成交量 ≥ 前 %d 日最高量 × %g · 流通市值 %g-%g 亿"
            " · 剔除创/科/ST · 剔除连板兑现/破信号低点"
            % (c["days"], c["base_window"], c["mult"],
               c["mv_min"] / 1e8, c["mv_max"] / 1e8))


# ------------------------------------------------------------------ 导出

def export_codes(db, cal, cfg, trade_date: date,
                 hit_date: str | None = None) -> list[dict]:
    """爆量龙池 -> [{code, theme}]，同花顺导入/剪贴板共用（单一分组）。

    hit_date 只导「那天命中过」的票（前端左栏按命中日期筛选时传入），
    空 = 整池。theme 带命中日后缀，导出的 txt/图片文件名天然可区分。
    """
    p = dragon_payload(db, cal, cfg, trade_date)
    hit_date = (hit_date or "").strip() or None
    tag = "爆量龙" + (f"-{hit_date[5:]}" if hit_date else "")
    out = []
    for s in p.get("stocks") or []:
        if hit_date and not any(h["date"] == hit_date for h in s.get("hits") or []):
            continue
        out.append({"code": s["code"], "theme": tag})
    return out
