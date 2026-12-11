const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.join(__dirname, '..');
const testProject = path.join(root, 'tests/StunInterop/StunInterop.csproj');
const testAssembly = path.join(root, 'tests/StunInterop/bin/Debug/net10.0/StunInterop.dll');
const worker = path.join(root, '../virtual-desktop-streamer/tools/BrowserMedia/bin/Release/net10.0/BrowserMedia.dll');
const build = spawnSync('dotnet', ['build', testProject, '--no-restore'], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);
// 所有虚拟网卡只存在于短生命周期的独立命名空间，不修改当前主机网络。
const script = `set -e
ip link set lo up
ip link add aascprobe0 type dummy
ip addr add 10.254.0.1/24 dev aascprobe0
ip link set aascprobe0 up
exec dotnet "$1" --original-pipe-test "$2"`;
const result = spawnSync('unshare', ['--user', '--map-root-user', '--net', 'sh', '-c', script, '--', testAssembly, worker], { stdio: 'inherit', timeout: 90000 });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
