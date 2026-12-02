# -*- coding: utf-8 -*-
"""生成应用内更新包 + update.json（发布到静态站点即可让朋友的 exe 自动更新）。

用法:
    python publish_update.py                     # 全量构建 + 生成更新包
    python publish_update.py --no-build          # 直接用现有 dist/复盘吧
    python publish_update.py --notes "修复题材归并"

产物:
    dist/update_site/update.json               # 版本清单（含 sha256/size）
    dist/update_site/themehunter_update.zip    # 只含 exe + _internal + version.json
                                               # 不含 data/、config/、.env（更新时保留用户数据）

发布:
    把 dist/update_site 整个目录发布成静态站点，把 URL 填到
    config/default.yaml 的 update.manifest_url（朋友包里的配置）。
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist"


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def build(name: str) -> None:
    print("[1/3] 构建发布包…")
    subprocess.run([sys.executable, str(ROOT / "build_release.py"), "--name", name],
                   cwd=ROOT, check=True)


def make_update_zip(name: str) -> Path:
    print("[2/3] 打包更新包…")
    app = DIST / name
    site = DIST / "update_site" if name == "复盘吧" else DIST / f"update_site_{name}"
    payload = [f"{name}.exe", "_internal", "version.json"]
    if not (app / "version.json").exists():
        raise SystemExit(f"缺少 dist/{name}/version.json，先执行 python build_release.py --name {name}")
    missing = [p for p in payload if not (app / p).exists()]
    if missing:
        raise SystemExit(f"发布目录缺少文件: {missing}")

    site.mkdir(parents=True, exist_ok=True)
    out = site / "themehunter_update.zip"
    if out.exists():
        out.unlink()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for rel in payload:
            p = app / rel
            if p.is_dir():
                for f in sorted(p.rglob("*")):
                    if f.is_file():
                        z.write(f, f.relative_to(app))
            else:
                z.write(p, p.name)
    return out


def write_manifest(zip_path: Path, notes: str) -> dict:
    print("[3/3] 生成 update.json…")
    site = zip_path.parent
    name = site.name.replace("update_site_", "") if site.name != "update_site" else "复盘吧"
    version = json.loads((DIST / name / "version.json").read_text(encoding="utf-8"))
    manifest = {
        "version": version.get("version", ""),
        "url": zip_path.name,               # 相对路径，跟着站点地址走
        "sha256": sha256_of(zip_path),
        "size": zip_path.stat().st_size,
        "published_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "notes": notes,
    }
    (zip_path.parent / "update.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return manifest


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-build", action="store_true", help="跳过构建，用现有 dist/<名字>")
    ap.add_argument("--notes", default="", help="更新说明")
    ap.add_argument("--name", default="复盘吧", help="品牌名，与 build_release 对应")
    args = ap.parse_args()

    if not args.no_build:
        build(args.name)
    zip_path = make_update_zip(args.name)
    manifest = write_manifest(zip_path, args.notes)

    print(f"\n版本: {manifest['version']}")
    print(f"更新包: {zip_path}  ({manifest['size']/1024/1024:.1f} MB)")
    print(f"sha256: {manifest['sha256']}")
    print(f"清单: {zip_path.parent / 'update.json'}")
    print("\n下一步：把 update_site 目录发布成静态站点，")
    print("把站点地址 + /update.json 填到 config/default.yaml 的 update.manifest_url")
    return 0


if __name__ == "__main__":
    sys.exit(main())
