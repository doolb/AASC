#!/usr/bin/env bash
# 默认只启动回环夹具和模拟手机，不接触用户桌面、系统剪贴板或已配对的 Android 设备。
set -euo pipefail
ulimit -c 0
cd "$(dirname "$0")/.."
base="$PWD"
case "${1:-all}" in
  --unit|all|--stress) ;;
  *) echo "用法 npm run test:native-desktop -- [--unit|--stress]" >&2; exit 2 ;;
esac
export PYTHONDONTWRITEBYTECODE=1 DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
mkdir -p "$base/../../tmp/ai"
work="$(mktemp -d "$base/../../tmp/ai/vd-verify-XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
export TMPDIR="$work"
unset VD_TEST_PROBE VD_TEST_READONLY VD_TEST_GW VD_TEST_WINE_CLIENT VD_TEST_TUNNEL VD_SC_CASE VD_FAKE
unset VD_TEST_RFB_NAME VD_NATIVE_TARGETS VD_PROBE_SERIAL VD_PROBE_DISPLAY
dotnet run --project tests/NativeDesktopSmoke -p:NuGetAudit=false
if [[ "${1:-}" == --unit ]]; then exit 0; fi
gateway="../virtual-desktop-streamer/tools/BrowserMedia"
host="../virtual-desktop-streamer-rebuild/tools/LinuxUnifiedHost"
dotnet build "$gateway/BrowserMedia.csproj" -c Release -p:NuGetAudit=false
dotnet build "$host/LinuxUnifiedHost.csproj" -c Release -p:NuGetAudit=false
python3 scripts/native_gateway_test.py
VD_TEST_LINUX_HOST="$base/$host/bin/Release/net10.0/LinuxUnifiedHost" python3 scripts/test-native-admin.py
python3 scripts/test-native-vnc.py
VD_TEST_TUNNEL=1 python3 scripts/test-native-vnc.py
if [[ -z "${VD_TEST_FREERDP_SOURCE:-}" && -d artifacts/native-rdp/work/FreeRDP-3.35.1 ]]; then
  export VD_TEST_FREERDP_SOURCE="$base/artifacts/native-rdp/work/FreeRDP-3.35.1"
fi
if [[ -z "${VD_TEST_FREERDP_SOURCE:-}" ]]; then
  echo "未提供 FreeRDP Sample 源码，跳过 NLA 成功登录用例，仍会检查阻止降级"
fi
python3 scripts/test-native-rdp.py
python3 scripts/test-native-phone.py
if [[ "${1:-}" == --stress ]]; then python3 scripts/test-native-phone.py phone-slow-release phone-switch; fi
echo "PASS 原生桌面和手机网关测试。实机验收需单独运行。"
