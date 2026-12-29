'use strict';
// Windows 网关和 WPF 使用完全一致的传输可执行文件。禁止把本地开发路径、私钥和 VCS 状态写进二进制。
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);

async function main() {
  const rid = process.argv[2] || 'win-x64';
  const mobile = rid === 'android-arm64';
  const target = /^(win|linux|linux-musl|osx|android)-(x64|arm64|x86)$/.exec(rid);
  if (target?.[1] === 'android' && !mobile) throw new Error('手机办公目前仅打包 arm64');
  if (!target) throw new Error('不支持的办公传输平台 ' + rid);
  const os = { win: 'windows', linux: 'linux', 'linux-musl': 'linux', osx: 'darwin', android: 'android' }[target[1]];
  const arch = { x64: 'amd64', arm64: 'arm64', x86: '386' }[target[2]];
  const env = { ...process.env, GOOS: os, GOARCH: arch, CGO_ENABLED: '0', GOWORK: 'off' };
  // Android 以应用内原生库使用同一 ICE/QUIC 端点，不依赖可执行的外部目录。
  const flags = [];
  if (mobile) {
    const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
    const ndk = process.env.ANDROID_NDK_ROOT || process.env.ANDROID_NDK_HOME ||
      (sdk && path.join(sdk, 'ndk', '28.2.13676358'));
    if (!ndk) throw new Error('请设置 ANDROID_NDK_ROOT 指向已安装的 Android NDK');
    const host = { linux: 'linux-x86_64', darwin: 'darwin-x86_64', win32: 'windows-x86_64' }[process.platform];
    const cc = path.join(ndk, 'toolchains', 'llvm', 'prebuilt', host, 'bin', 'clang' + (process.platform === 'win32' ? '.exe' : ''));
    await fs.access(cc);
    Object.assign(env, { CGO_ENABLED: '1', CC: '"' + cc + '" --target=aarch64-linux-android28',
      CGO_LDFLAGS: '-Wl,-z,max-page-size=16384' });
    flags.push('-buildmode=c-shared');
  }
  const cwd = path.resolve(__dirname, '../tools/OfficeTransport');
  const run = async args => (await execFile('go', args, { cwd, env, maxBuffer: 4 * 1024 * 1024 })).stdout.trim();
  const dir = path.resolve(__dirname, '../artifacts/office-transport', rid);
  await fs.mkdir(dir, { recursive: true });
  const program = path.join(dir, mobile ? 'libaasc_office.so' : 'OfficeTransport' + (os === 'windows' ? '.exe' : ''));
  const licenses = path.join(dir, 'OfficeTransport-LICENSES.txt');
  const temp = program + '.tmp-' + process.pid + (mobile ? '.so' : '');
  try {
    // 仅 Android 的 Pion 间接依赖 anet v0.0.5 需要访问 Go 的 IPv6 网卡缓存。
    // 遵循其 Go 1.23+ 构建说明，其他目标保留工具链默认的链接校验。
    const linker = mobile ? '-ldflags=-s -w -checklinkname=0' : '-ldflags=-s -w';
    await run(['build', ...flags, '-mod=readonly', '-trimpath', '-buildvcs=false', linker, '-o', temp, '.']);
    // 只归集本次目标实际链接的模块及 Go 运行时。许可缺失会中止发布。
    const modules = await run(['list', '-mod=readonly', '-deps', '-f',
      '{{if .Module}}{{if not .Module.Main}}{{.Module.Path}}@{{.Module.Version}}{{"\\t"}}{{.Module.Dir}}{{end}}{{end}}', '.']);
    const names = new Set(modules.split(/\r?\n/).filter(Boolean));
    // Arch Linux 将 Go 许可安装到系统许可目录，官方工具链放在 GOROOT。
    const goLicense = await fs.readFile(path.join(await run(['env', 'GOROOT']), 'LICENSE'), 'utf8')
      .catch(error => {
        if (error.code !== 'ENOENT' || process.platform !== 'linux') throw error;
        return fs.readFile('/usr/share/licenses/go/LICENSE', 'utf8');
      });
    const notices = ['Go runtime\n' + goLicense];
    for (const line of [...names].sort()) {
      const [name, folder] = line.split('\t');
      if (!folder) throw new Error('无法定位模块许可 ' + name);
      notices.push(name + '\n' + await fs.readFile(path.join(folder, 'LICENSE'), 'utf8'));
    }
    await fs.writeFile(temp + '.txt', notices.join('\n\n'));
    await fs.rename(temp, program);
    await fs.rename(temp + '.txt', licenses);
    console.log('OfficeTransport ' + rid + ' · ' + names.size + ' 个第三方模块');
  } finally {
    if (mobile) await fs.rm(temp.slice(0, -3) + '.h', { force: true });
    for (const name of [temp, temp + '.txt']) await fs.rm(name, { force: true });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
