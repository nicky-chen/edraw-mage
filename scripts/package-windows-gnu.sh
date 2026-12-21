#!/usr/bin/env bash
# 交叉编译后的 x64 便携包。正式安装程序使用 build-windows.ps1 在 Windows 构建。
set -euo pipefail
cd "$(dirname "$0")/.."
base="${CARGO_TARGET_DIR:-target}/x86_64-pc-windows-gnu/release"
app=edraw-mage.exe
loader=WebView2Loader.dll
out=edraw-mage-windows-x64.zip
cd "$base"
test -s "$app" && test -s "$loader" || { echo "Missing executable or WebView2 loader" >&2; exit 1; }
info=$(x86_64-w64-mingw32-objdump -p "$app")
for field in pei-x86-64 'Windows GUI' WebView2Loader.dll DCompositionCreateDevice2; do
  grep -Fqi "$field" <<<"$info" || { echo "Missing PE entry $field" >&2; exit 1; }
done
tmp=$(mktemp -d .portable.XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
# 只拷贝可执行文件与运行时加载库，不带本地数据、日志或调试配置。
x86_64-w64-mingw32-strip --strip-debug -o "$tmp/$app" "$app"
cp "$loader" "$tmp/"
(cd "$tmp"; zip -q "$out" "$app" "$loader"; unzip -t "$out")
mv "$tmp/$out" .
shasum -a 256 "$out"
