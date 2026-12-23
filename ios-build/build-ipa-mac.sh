#!/usr/bin/env bash
# 在 macOS 上一键生成 iOS 安装包（.ipa）
# 前置：Xcode（App Store 安装）+ CocoaPods（brew install cocoapods）+ python3
# 用法：bash ios-build/build-ipa-mac.sh [版本号]
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PROJ="$(cd "$HERE/.." && pwd)"
VER="${1:-1.68.0}"
cd "$HERE"

echo "==> 1/6 同步网页资源"
bash "$HERE/sync-web.sh"

echo "==> 2/6 安装 npm 依赖"
if [ ! -d node_modules ]; then
  npm install --no-audit --no-fund
fi

echo "==> 3/6 重建图标与启动屏"
python3 "$PROJ/tools/make-ios-assets.py" || echo "    （跳过，沿用工程里已有的图标）"

echo "==> 4/6 安装 Pods"
cd "$HERE/ios/App"
pod install

echo "==> 5/6 编译（不签名，Release）"
xcodebuild \
  -workspace App.xcworkspace \
  -scheme App \
  -configuration Release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -derivedDataPath build \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGN_ENTITLEMENTS="" \
  PROVISIONING_PROFILE_SPECIFIER="" \
  -quiet

APP="$HERE/ios/App/build/Build/Products/Release-iphoneos/App.app"
if [ ! -d "$APP" ]; then
  echo "编译产物不存在：$APP" >&2
  exit 1
fi

echo "==> 6/6 打成 .ipa"
OUT="$HERE/output"
mkdir -p "$OUT"
PKG="$(mktemp -d)"
mkdir -p "$PKG/Payload"
cp -R "$APP" "$PKG/Payload/"
# ditto 才能保住 .app 里的符号链接与文件权限，用 zip 会做出装不上的包
( cd "$PKG" && ditto -c -k --sequesterRsrc --keepParent Payload "$OUT/HappyChildhood-$VER-unsigned.ipa" )
rm -rf "$PKG"

echo
echo "完成：$OUT/HappyChildhood-$VER-unsigned.ipa"
echo "下一步：在 Windows 上用 Sideloadly 载入这个 ipa，用你的 Apple ID 签名后装到 iPad。"
