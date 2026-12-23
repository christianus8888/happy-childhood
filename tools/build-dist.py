#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""打包可独立发布的静态站点到 dist/
只收运行必需的文件：不带 data/（孩子隐私数据）、不带 android-build/、不带 2MB 以上的未引用原图。
"""
import os
import shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "dist")

FILES = [
    "index.html",
    "app.js",
    "styles.css",
    "version.json",
    "sw.js",
    "manifest.webmanifest",
    "manifest-parent.webmanifest",
    # v1.90.0：iOS 原生壳打进包内的资源必须齐全，否则「学习乐园」在 iPad 上缺脚本
    "popcorn.js",
    "local-popcorn.js",
    "popcorn.css",
    "popcorn-icon.webp",
    "apk-bootstrap.js",
]

DIRS = ["vendor"]

ASSETS = [
    "assets/app-icon-167.png",
    "assets/app-icon-180.png",
    "assets/app-icon-192.png",
    "assets/app-icon-512.png",
    "assets/app-icon-512-maskable.png",
    "assets/bgm.mp3",
    # 弹窗底图只带 webp：@font-face / 图片的回退位（dialog-frame.png 1.9MB、
    # KNMaiyuan-Regular.ttf 7.8MB）是给不支持 webp/woff2 的老浏览器用的，
    # iPad / 现代手机都不会走到，带上只是白占 11MB。
    "assets/dialog-frame.webp",
    "assets/dialog-frame-tall.webp",
    "assets/logo.webp",
    "assets/review-frame.jpg",
    "assets/voucher-card.webp",
    "assets/wheel.webp",
    "assets/fonts/KNMaiyuan-Regular.woff2",
    "assets/fonts/ZCOOLKuaiLe-Regular.ttf",
]

ASSET_DIRS = ["assets/domain", "assets/nav"]


def main():
    if os.path.isdir(DIST):
        shutil.rmtree(DIST)
    os.makedirs(DIST)

    for f in FILES:
        src = os.path.join(ROOT, f)
        if not os.path.isfile(src):
            raise SystemExit("缺少文件: " + f)
        shutil.copy2(src, os.path.join(DIST, f))

    for d in DIRS:
        shutil.copytree(os.path.join(ROOT, d), os.path.join(DIST, d))

    for a in ASSETS:
        src = os.path.join(ROOT, a)
        if not os.path.isfile(src):
            raise SystemExit("缺少资源: " + a)
        dst = os.path.join(DIST, a)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(src, dst)

    for d in ASSET_DIRS:
        shutil.copytree(os.path.join(ROOT, d), os.path.join(DIST, d))

    total = 0
    count = 0
    for base, _dirs, files in os.walk(DIST):
        for f in files:
            total += os.path.getsize(os.path.join(base, f))
            count += 1
    print("dist 打包完成：%d 个文件，%.2f MB" % (count, total / 1024 / 1024))

    for base, _dirs, files in os.walk(DIST):
        rel = os.path.relpath(base, DIST)
        for f in sorted(files):
            p = os.path.join(base, f)
            print("  %-52s %7.1f KB" % (os.path.join(rel, f) if rel != "." else f,
                                        os.path.getsize(p) / 1024))


if __name__ == "__main__":
    main()
