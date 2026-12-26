const { spawnSync } = require('node:child_process');
const path = require('node:path');
const root = path.join(__dirname, '..');
const project = path.join(root, 'tests/OriginalPluginInterop/OriginalPluginInterop.csproj');
const assembly = path.join(root, 'tests/OriginalPluginInterop/bin/Debug/net10.0/OriginalPluginInterop.dll');
const worker = path.join(root, '../virtual-desktop-streamer/tools/BrowserMedia/bin/Release/net10.0/BrowserMedia');
const build = spawnSync('dotnet', ['build', project], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);
// 所有地址及固定测试端口均在独立网络命名空间，不碰用户主机网络。
const script = `set -e
ip link set lo up
ip link add aascprobe0 type dummy
ip addr add 10.254.0.1/24 dev aascprobe0
ip link set aascprobe0 up
dotnet "$1" "$2"
exec dotnet "$1" --plugin-tunnel-test "$2"`;
const result = spawnSync('unshare', ['--user', '--map-root-user', '--net', 'sh', '-c', script, '--', assembly, worker], { stdio: 'inherit', timeout: 180000 });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
