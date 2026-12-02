# -*- coding: utf-8 -*-
"""把「开盘啦题材框架」截图整理文本解析成结构化配置。

用法:
    python build_kpl_framework.py [源文件路径]

源文件格式: 一级题材|细分1,细分2（没有细分的只写题材名）
输出: config/kpl_framework.yaml + 控制台统计报告

只做「忠实还原 + 必要清洗」，不做任何语义归纳——细分词是聚类锚点，
被合并或改名都会让归类结果偏离开盘啦原意。
"""
from __future__ import annotations

import re
import sys
from datetime import datetime
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "config" / "kpl_framework.yaml"
DEFAULT_SRC = Path(
    r"E:\微信缓存\xwechat_files\wxid_cnaf06cqlyyk22_e20f\msg\file"
    r"\2026-10\开盘啦题材框架\开盘啦题材框架\开盘啦题材框架-可导入.txt"
)

# 截图 OCR 造成的缺陷，按「一级题材」整体覆盖（人工确认过原文）
FIXUPS = {
    # 「足球概念户外运动」两词粘连
    "体育产业": "足球概念,户外运动,冰雪产业",
    # 「Mini/Micro 」被截断且有尾随空格
    "面板": "OLED,Mini/Micro LED",
    # 「装配式建筑水泥」两词粘连
    "基础建设": "民用爆破,水利,建筑节能,工程机械,公路运营,装配式建筑,水泥,乌克兰概念",
    # 「金属饸」应为「金属铪」（元素周期表无“饸”）
    "有色金属": ("金属铪,金属镁,金属锆,金属铋,金属铜,金属铟,金属钨,金属钴,金属钼,"
             "金属铝,金属镍,金属铅,金属锗,金属锌,金属锰,白银,金属锑,金属锡"),
}

SPLIT_SUB = re.compile(r"[,，]")  # 源文件里有一行用了中文逗号（黄金）

# 只认精确、禁止做包含匹配的 2 字泛词（横跨多个一级题材，会制造噪音）
GENERIC_TWO_CHAR = {
    "汽车", "电子", "材料", "设备", "电池", "电力", "金融", "智能",
    "数据", "软件", "通信", "工业", "化工", "医药", "环保", "物流",
    "证券", "保险", "银行", "地产", "食品", "家电", "机械", "能源",
}


def parse(src: Path) -> tuple[dict[str, list[str]], list[str]]:
    themes: dict[str, list[str]] = {}
    problems: list[str] = []
    for lineno, raw in enumerate(src.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if "|" not in line:
            problems.append(f"L{lineno} 缺分隔符，已跳过: {line[:40]}")
            continue
        name, _, subs = line.partition("|")
        name = name.strip()
        if not name:
            problems.append(f"L{lineno} 一级题材名为空，已跳过")
            continue
        if name in FIXUPS:
            subs = FIXUPS[name]
        items = []
        for part in SPLIT_SUB.split(subs):
            w = part.strip()
            if not w:
                continue
            if w in items:
                problems.append(f"L{lineno} 「{name}」重复细分已去重: {w}")
                continue
            items.append(w)
        if name in themes:
            problems.append(f"L{lineno} 一级题材重复「{name}」，细分已合并")
            themes[name].extend(x for x in items if x not in themes[name])
        else:
            themes[name] = items
    return themes, problems


def main() -> None:
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SRC
    if not src.exists():
        raise SystemExit(f"源文件不存在: {src}")

    themes, problems = parse(src)
    sub_total = sum(len(v) for v in themes.values())
    # 细分词 -> 一级题材 的反向索引（同名词只保留首次出现，冲突单独报）
    reverse: dict[str, str] = {}
    conflicts: list[str] = []
    for name, subs in themes.items():
        for w in subs:
            if w in reverse and reverse[w] != name:
                conflicts.append(f"「{w}」同时属于「{reverse[w]}」和「{name}」")
                continue
            reverse.setdefault(w, name)

    data = {
        "meta": {
            "source": src.name,
            "generated": datetime.now().strftime("%Y-%m-%d %H:%M"),
            "theme_count": len(themes),
            "sub_count": sub_total,
            "note": "由 build_kpl_framework.py 生成，勿手工编辑；改框架请改源文件后重跑",
        },
        "themes": themes,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        yaml.safe_dump(data, f, allow_unicode=True, sort_keys=False, width=200)

    empty = [n for n, s in themes.items() if not s]
    biggest = sorted(themes.items(), key=lambda kv: -len(kv[1]))[:5]
    print(f"源文件 : {src}")
    print(f"输出   : {OUT}")
    print(f"一级题材: {len(themes)} 个（无细分 {len(empty)} 个）")
    print(f"细分词  : {sub_total} 个（去重后 {len(reverse)} 个）")
    print("细分最多:", "、".join(f"{n}({len(s)})" for n, s in biggest))
    if problems:
        print(f"\n清洗记录 {len(problems)} 条:")
        for p in problems[:20]:
            print("  -", p)
    if conflicts:
        print(f"\n⚠ 细分词归属冲突 {len(conflicts)} 条（保留首次出现）:")
        for c in conflicts[:20]:
            print("  -", c)
    print("\n2 字泛词（禁止包含匹配）:", "、".join(sorted(GENERIC_TWO_CHAR)))


if __name__ == "__main__":
    main()
