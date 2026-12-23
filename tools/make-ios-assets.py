#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 iOS 原生工程所需的图标与启动屏（v1.68.0）

iOS 的两条硬规则：
  1. AppIcon 必须是 1024x1024 的 PNG，且**不能带 alpha 通道**，否则 App Store /
     安装时会报 "Invalid Image - alpha channel"。
  2. 启动屏（LaunchScreen）用 storyboard + 图片，Capacitor 模板里自带的是
     Capacitor 官方 logo，会闪一下别人的品牌，必须换成自己的。
"""
import os
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "assets", "logo.webp")
ICON_DIR = os.path.join(ROOT, "ios-build", "ios", "App", "App", "Assets.xcassets", "AppIcon.appiconset")
SPLASH_DIR = os.path.join(ROOT, "ios-build", "ios", "App", "App", "Assets.xcassets", "Splash.imageset")

BG = (219, 240, 222)  # #dbf0de，与 PWA 图标同底色


def icon():
    src = Image.open(SRC).convert("RGBA")
    size = 1024
    canvas = Image.new("RGB", (size, size), BG)          # RGB = 无 alpha
    inner = int(round(size * 0.84))
    art = src.resize((inner, inner), Image.LANCZOS)
    off = (size - inner) // 2
    canvas.paste(art, (off, off), art)
    out = os.path.join(ICON_DIR, "AppIcon-512@2x.png")
    canvas.save(out, "PNG", optimize=True)
    print("图标  %dx%d  %.1f KB  %s" % (size, size, os.path.getsize(out) / 1024, os.path.basename(out)))


def splash():
    """2732x2732 兜住 iPad Pro 12.9 横竖屏；logo 居中，四周留白。"""
    src = Image.open(SRC).convert("RGBA")
    size = 2732
    inner = int(round(size * 0.22))
    art = src.resize((inner, inner), Image.LANCZOS)
    for name in ("splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"):
        canvas = Image.new("RGB", (size, size), BG)
        off = (size - inner) // 2
        canvas.paste(art, (off, off), art)
        out = os.path.join(SPLASH_DIR, name)
        canvas.save(out, "PNG", optimize=True)
        print("启动屏 %dx%d  %.1f KB  %s" % (size, size, os.path.getsize(out) / 1024, name))


if __name__ == "__main__":
    icon()
    splash()
