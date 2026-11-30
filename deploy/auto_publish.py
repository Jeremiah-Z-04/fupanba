# -*- coding: utf-8 -*-
"""无人值守一键发布：供 Windows 任务计划调用（pythonw.exe 无窗口运行）。

与 daily_publish.bat 同一条链：采集复盘 -> 发布框架 -> 导静态 -> 推送。
区别：无控制台窗口（不会被误关）、不 pause，失败以退出码返回。
控制台输出同时落 data/logs/auto_publish.log，方便事后排查。
"""
from __future__ import annotations

import subprocess
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOG = ROOT / "data" / "logs" / "auto_publish.log"

_EXE = Path(sys.executable)
PY = str(_EXE.with_name("python.exe")) if _EXE.name.lower() == "pythonw.exe" else str(_EXE)
NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0


def log(msg: str) -> None:
    line = f"{datetime.now():%Y-%m-%d %H:%M:%S} {msg}"
    try:
        LOG.parent.mkdir(parents=True, exist_ok=True)
        with LOG.open("a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def run(args: list[str], abort_on_fail: bool = True) -> int:
    log(f"$ {' '.join(args)}")
    r = subprocess.run(args, cwd=ROOT, creationflags=NO_WINDOW)
    if r.returncode != 0:
        log(f"  exit={r.returncode}")
        if abort_on_fail:
            log("  失败中止")
    return r.returncode


def main() -> int:
    log("==== auto_publish 开始 ====")
    rc = run([PY, "main.py", "run", "--no-clip"])
    if rc:
        return rc
    # 框架失败不阻断数据发布（与 daily_publish.bat 行为一致）
    run([PY, "deploy/publish_framework.py"], abort_on_fail=False)
    rc = run([PY, "deploy/export_static.py"])
    if rc:
        return rc
    rc = run([PY, "deploy/publish_static.py"])
    log(f"==== auto_publish 结束 exit={rc} ====")
    return rc


if __name__ == "__main__":
    sys.exit(main())
