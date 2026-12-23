#!/usr/bin/env bash
# 把网页资源同步进 iOS 原生壳的 www/ 目录（Mac / Linux / Git Bash 均可运行）
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PROJ="$(cd "$HERE/.." && pwd)"

# Windows 的 Git Bash 里通常只有 python，macOS 上只有 python3
PY="$(command -v python3 || command -v python || true)"
if [ -z "$PY" ]; then
  echo "找不到 python，无法生成 dist/" >&2
  exit 1
fi

echo "==> 生成静态站点 dist/"
if [ ! -f "$PROJ/tools/build-dist.py" ]; then
  echo "找不到 tools/build-dist.py" >&2
  exit 1
fi
"$PY" "$PROJ/tools/build-dist.py"

echo "==> 复制到 ios-build/www/"
rm -rf "$HERE/www"
mkdir -p "$HERE/www"
cp -R "$PROJ/dist/." "$HERE/www/"

# iOS 13 的 WKWebView 不支持 webp，补两张 png 回退图，避免弹窗背景空白。
# 字体只带 woff2（iOS 10 起支持），ttf 那份 7.6MB 不带。
cp "$PROJ/assets/dialog-frame.png" "$HERE/www/assets/"
cp "$PROJ/assets/dialog-frame-tall.png" "$HERE/www/assets/"

# 原生壳的 scheme 不是 https，index.html 里根本不会注册 Service Worker，
# 资源本来就在包里，删掉它省体积。
rm -f "$HERE/www/sw.js"

echo "==> 完成，www/ 体积：$(du -sh "$HERE/www" | cut -f1)"
