'use strict';
// Windows 网关和 WPF 使用完全一致的传输可执行文件。禁止把本地开发路径、私钥和 VCS 状态写进二进制。
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);

async function main() {
  const rid = process.argv[2] || 'win-x64';
  const target = /^(win|linux|linux-musl|osx)-(x64|arm64|x86)$/.exec(rid);
  if (!target) throw new Error('不支持的办公传输平台 ' + rid);
  const os = { win: 'windows', linux: 'linux', 'linux-musl': 'linux', osx: 'darwin' }[target[1]];
  const arch = { x64: 'amd64', arm64: 'arm64', x86: '386' }[target[2]];
  const env = { ...process.env, GOOS: os, GOARCH: arch, CGO_ENABLED: '0', GOWORK: 'off' };
  const cwd = path.resolve(__dirname, '../tools/OfficeTransport');
  const run = async args => (await execFile('go', args, { cwd, env, maxBuffer: 4 * 1024 * 1024 })).stdout.trim();
  const dir = path.resolve(__dirname, '../artifacts/office-transport', rid);
  await fs.mkdir(dir, { recursive: true });
  const program = path.join(dir, 'OfficeTransport' + (os === 'windows' ? '.exe' : ''));
  const licenses = path.join(dir, 'OfficeTransport-LICENSES.txt');
  const temp = program + '.tmp-' + process.pid;
  try {
    await run(['build', '-mod=readonly', '-trimpath', '-buildvcs=false', '-ldflags=-s -w', '-o', temp, '.']);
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
    for (const name of [temp, temp + '.txt']) await fs.rm(name, { force: true });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
