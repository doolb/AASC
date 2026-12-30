'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const excluded = new Set(['bin', 'obj', 'node_modules', 'artifacts', '.gradle', 'build', 'dist']);

// 同时检查项目清单、界面和源文件，避免删除按钮后仍把已退出的连接器编入客户端。
// 校验旧入口用完整标识符，保留通用游戏手柄桌面模式、插件截图和原协议转发。
const retired = /独立桌面|StandaloneDesktop|Desktop(?:Connection|Path|RoutePlan|ChannelStream|Displays|RtpTracks|RtpReceiver)|["']Desktop["']|desktop\.(?:monitor|displays)|vd-desktop-(?:go|pin)|desktopOnly|enableDesktop/i;
async function* files(folder) {
  for (const item of await fs.readdir(folder, { withFileTypes: true })) {
    const name = path.join(folder, item.name);
    if (item.isDirectory() && !excluded.has(item.name)) yield* files(name);
    if (item.isFile() && /\.(?:cs|csproj|xaml|xml|m?js|html|gradle)$/.test(item.name)) yield name;
  }
}

async function main() {
  let count = 0;
  for (const folder of ['src', 'android', 'web', 'tests']) {
    for await (const filename of files(path.join(root, folder))) {
      const name = path.relative(root, filename);
      assert.doesNotMatch(name, retired, name);
      assert.doesNotMatch(await fs.readFile(filename, 'utf8'), retired, name);
      count++;
    }
  }
  const navigation = await fs.readFile(path.join(root, 'src/Shared/ClientNavigation.cs'), 'utf8');
  assert.match(navigation, /enum ClientPage\s*\{\s*Devices,\s*Forward,\s*Workspace\s*\}/);
  const required = new Map([
    ['src/Shared/OriginalTunnelClient.cs', ['Messaging', 'Input', 'Video', 'Audio', 'Discovery', 'Plugin', 'ForwardTcp', 'ForwardUdp', 'rtc.original.offer']],
    ['src/Client.Wpf/NativeVideoWindow.xaml', ['原协议直连', '原协议 UDP 聚合', '插件连接', 'LanForwardConnect']],
    // 本地与公网按钮共享一份设备卡模板。分别核对入口标识、分流和转发，不依赖旧页签。
    ['src/Client.Wpf/NativeVideoWindow.Devices.cs', ['publicConnectHost', 'publicOfficeHost', 'publicForwardOnly',
      'localConnectHost', 'localOfficeHost', 'confirmLocal', 'DeviceRow.Join']],
    ['src/Client.Wpf/NativeVideoWindow.PublicRelay.cs', ['PublicActionAllowed', 'ConnectPublicAsync']],
    ['src/Client.Wpf/NativeVideoWindow.DeviceConnections.cs', ['RouteAsync', 'ConnectPublicAsync', 'DeviceRoute.Original']],
    ['android/UnifiedActivity.Devices.cs', ['DeviceRow.Join', 'StartDeviceAsync', 'LaunchPublicPortForward']],
    ['android/UnifiedActivity.DeviceConnections.cs', ['RouteAsync', 'StartPublicDevice', 'DeviceRoute.Original']],
    ['android/UnifiedActivity.cs', ['开始原生视频', 'UDP 聚合视频', 'PluginSessionClient', 'typeof(MainActivity)']],
    ['android/UnifiedActivity.Relay.cs', ['typeof(MainActivity)', 'Relay']],
    ['android/UnifiedActivity.Navigation.cs', ['ClientPage.Forward', 'PortForwardPage']]
  ]);
  for (const [file, markers] of required) {
    const source = await fs.readFile(path.join(root, file), 'utf8');
    for (const marker of markers) assert.ok(source.includes(marker), file + ' 缺少 ' + marker);
  }
  console.log('通过  统一入口、插件、原协议隧道和转发，检查文件数 ' + count);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
