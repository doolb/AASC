'use strict';
// 使用同一仓库锁验证临时 RID 锁。打包只取新输出，避免历史产物或运行目录混入分发包。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const artifacts = path.join(root, 'artifacts');
const rid = 'win-x64';
const name = 'vd-server-' + rid;
const archive = name + '.zip';
fs.mkdirSync(artifacts, { recursive: true });
const work = fs.mkdtempSync(path.join(artifacts, '.windows-'));
const run = (file, args, cwd = root) => execFileSync(file, args, { stdio: 'inherit', cwd });
const checksum = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
try {
  const lock = path.join(work, 'windows.lock.json');
  const out = path.join(work, name);
  fs.copyFileSync(path.join(root, 'src/Server/packages.lock.json'), lock);
  run('dotnet', ['publish', 'src/Server/VirtualDesktop.Server.csproj', '-c', 'Release', '-r', rid,
    '--self-contained', 'true', '-p:PublishTrimmed=false', '-p:DebugType=None', '-p:DebugSymbols=false',
    '-p:NuGetLockFilePath=' + lock, '--output', out]);
  run(process.execPath, ['scripts/verify-publish.cjs', rid, out, lock]);
  for (const file of ['standalone-desktop.md', 'linux-server.md'])
    fs.copyFileSync(path.join(root, 'docs/usage', file), path.join(out, file));
  if (process.platform === 'win32') {
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; Compress-Archive -LiteralPath vd-server-win-x64 -DestinationPath vd-server-win-x64.zip; " +
      "Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
      "$zip=[IO.Compression.ZipFile]::OpenRead((Resolve-Path vd-server-win-x64.zip).Path); " +
      "try { foreach ($item in $zip.Entries) { $file=$item.Open(); try { $file.CopyTo([IO.Stream]::Null) } finally { $file.Dispose() } } } finally { $zip.Dispose() }"], work);
  } else {
    run('zip', ['-q', '-r', archive, name], work);
    run('unzip', ['-tq', archive], work);
  }
  const hash = checksum(path.join(work, archive));
  fs.writeFileSync(path.join(work, archive + '.sha256'), hash + '  ' + archive + '\n');
  for (const file of [archive, archive + '.sha256']) fs.renameSync(path.join(work, file), path.join(artifacts, file));
  if (checksum(path.join(artifacts, archive)) !== hash) throw new Error('发布文件校验失败');
  console.log(archive, hash);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
