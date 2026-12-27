'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const [rid, output, lockPath] = process.argv.slice(2);
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const baseline = json('src/Server/packages.lock.json').dependencies['net10.0'];
const resolved = json(lockPath).dependencies['net10.0'];
const assets = json('src/Server/obj/project.assets.json');
const licenses = path.join(output, 'licenses');
const windows = rid === 'win-x64';
const machine = { 'linux-x64': 62, 'linux-arm64': 183, 'win-x64': 0x8664 }[rid];
if (!machine) throw new Error('不支持此 RID');

// 同时检查启动器和 CoreCLR，避免目标目录混入另一架构的运行库。
for (const file of windows ? ['vd-server.exe', 'coreclr.dll'] : ['vd-server', 'libcoreclr.so']) {
  const header = Buffer.alloc(windows ? 4096 : 20);
  const handle = fs.openSync(path.join(output, file), 'r');
  try { fs.readSync(handle, header, 0, header.length, 0); } finally { fs.closeSync(handle); }
  if (windows) {
    const pe = header.readUInt32LE(0x3c);
    if (header.readUInt16LE() !== 0x5a4d || pe < 0x40 || pe + 26 > header.length ||
        header.readUInt32LE(pe) !== 0x4550 || header.readUInt16LE(pe + 4) !== machine || header.readUInt16LE(pe + 24) !== 0x20b)
      throw new Error('PE 架构不符 ' + file);
    continue;
  }
  if (header.readUInt32BE() !== 0x7f454c46 || header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== machine)
    throw new Error('ELF 架构不符 ' + file);
}
if (!windows) fs.accessSync(path.join(output, 'vd-server'), fs.constants.X_OK);
if (windows) {
  const launcher = fs.readFileSync(path.join(output, 'vd-server.exe'));
  if (!launcher.includes('PerMonitorV2,PerMonitor') || !launcher.includes('level="asInvoker"'))
    throw new Error('Windows 启动器缺少 DPI 或普通用户运行清单');
}
// 本机发布时直接启动打包目录中的程序，不访问配置、凭据或图形桌面。
const nativeRid = (process.platform === 'win32' ? 'win' : process.platform) + '-' + process.arch;
if (rid === nativeRid) {
  const executable = path.resolve(output, windows ? 'vd-server.exe' : 'vd-server');
  const help = execFileSync(executable, ['--help'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (!help.startsWith('vd-server setup') || !help.includes('vd-server doctor') || !help.includes('桌面默认关闭'))
    throw new Error('发布程序命令或中文输出校验失败');
}
for (const entry of fs.readdirSync(output, { recursive: true })) {
  const stat = fs.lstatSync(path.join(output, entry));
  if ((!stat.isFile() && !stat.isDirectory()) || /(^|[\\/])(server\.json|desktop-settings\.json|ffmpeg(\.exe)?|VirtualDesktop\..*\.dll|.*\.(key|pem|pfx|p12|pdb|log))$/i.test(entry))
    throw new Error('发布目录包含异常文件 ' + entry);
}

const notices = [];
fs.mkdirSync(licenses, { recursive: true });
for (const [name, expected] of Object.entries(baseline)) {
  const actual = resolved[name];
  if (!actual || actual.resolved !== expected.resolved || actual.contentHash !== expected.contentHash)
    throw new Error('依赖锁不符 ' + name);
  const key = name + '/' + actual.resolved;
  const relative = assets.libraries[key]?.path;
  if (!relative) throw new Error('缺少依赖路径 ' + key);
  const root = Object.keys(assets.packageFolders).map(folder => path.join(folder, relative)).find(fs.existsSync);
  const spec = fs.readFileSync(path.join(root, name.toLowerCase() + '.nuspec'), 'utf8');
  const notice = spec.match(/<license\b[^>]*>([^<]+)<\/license>/)?.[1] || spec.match(/<licenseUrl>([^<]+)<\/licenseUrl>/)?.[1];
  notices.push(key + '  ' + (notice || 'https://www.nuget.org/packages/' + key));
  for (const file of fs.readdirSync(root)) {
    if (!/^(licen[cs]e|third[-_]?party[-_]?notices|dotnet_library_license)(\..+)?$/i.test(file)) continue;
    if (!fs.statSync(path.join(root, file)).isFile()) continue;
    const filename = path.extname(file) ? file : file + '.txt';
    fs.copyFileSync(path.join(root, file), path.join(licenses, name + '-' + filename));
  }
}
fs.writeFileSync(path.join(licenses, 'dependencies.txt'), notices.join('\n') + '\n');
for (const file of ['SIPSorcery-LICENSE.md', 'Concentus-LICENSE.txt']) fs.accessSync(path.join(licenses, file));
console.log('已核对架构、依赖锁与许可', rid, notices.length);
