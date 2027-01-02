#!/usr/bin/env bash
# 生成只供网关使用的窄接口键盘组件，不打包 APK，不连接手机。
set -euo pipefail
cd "$(dirname "$0")/.."
sdk="${ANDROID_HOME:-/opt/android-sdk}"
jar="$sdk/platforms/android-34/android.jar"
d8="$sdk/build-tools/36.0.0/d8"
mkdir -p ../../tmp/ai artifacts/dex-keyboard
dir="$(mktemp -d "$PWD/../../tmp/ai/vd-dex-XXXXXXXX")"
trap 'rm -rf -- "$dir"' EXIT
export JAVA_TOOL_OPTIONS="-Xmx384m -XX:ActiveProcessorCount=2 -Djava.io.tmpdir=$dir"
javac --release 8 -g:none -d "$dir" -cp "$jar" tools/DexKeyboard/DexKeyboard.java
"$d8" --min-api 28 --release --lib "$jar" --output "$dir" "$dir"/com/aasc/vd/dex/*.class
install -m644 "$dir/classes.dex" artifacts/dex-keyboard/VD.DexKeyboard.dex
sha256sum artifacts/dex-keyboard/VD.DexKeyboard.dex
