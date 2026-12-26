'use strict';

const fs = require('node:fs');
const path = require('node:path');
const [rid, output, lockPath] = process.argv.slice(2);
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const baseline = json('src/Server/packages.lock.json').dependencies['net10.0'];
const resolved = json(lockPath).dependencies['net10.0'];
const assets = json('src/Server/obj/project.assets.json');
const licenses = path.join(output, 'licenses');
const machine = { 'linux-x64': 62, 'linux-arm64': 183 }[rid];
if (!machine) throw new Error('不支持此 RID');

// 同时检查启动器和 CoreCLR，避免目标目录混入另一架构的运行库。
for (const file of ['vd-server', 'libcoreclr.so']) {
  const header = Buffer.alloc(20);
  const handle = fs.openSync(path.join(output, file), 'r');
  try { fs.readSync(handle, header, 0, header.length, 0); } finally { fs.closeSync(handle); }
  if (header.readUInt32BE() !== 0x7f454c46 || header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== machine)
    throw new Error('ELF 架构不符 ' + file);
}
fs.accessSync(path.join(output, 'vd-server'), fs.constants.X_OK);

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
console.log('已核对 ELF、依赖锁与许可', rid, notices.length);
