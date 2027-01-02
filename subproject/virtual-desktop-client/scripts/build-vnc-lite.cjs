// 构建 .NET Framework 4.7.1 独立单 EXE 轻量 VNC 客户端（方案 B：内嵌压缩 BouncyCastle.Cryptography.dll）。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const projDir = path.join(root, 'src', 'VncLite');
const objDir = path.join(projDir, 'obj');
const outDir = path.join(root, 'artifacts', 'vnc-lite');
const nugetRoot = process.env.NUGET_PACKAGES || path.join(os.homedir(), '.nuget', 'packages');
const bcDll = path.join(nugetRoot, 'bouncycastle.cryptography', '2.7.0', 'lib', 'net461', 'BouncyCastle.Cryptography.dll');

if (!fs.existsSync(bcDll)) {
  throw new Error('未找到 BouncyCastle.Cryptography 2.7.0 net461 程序集: ' + bcDll);
}

fs.mkdirSync(objDir, { recursive: true });
const rawBc = fs.readFileSync(bcDll);
const gzBc = zlib.gzipSync(rawBc, { level: 9 });
const gzTarget = path.join(objDir, 'BouncyCastle.Cryptography.dll.gz');
fs.writeFileSync(gzTarget, gzBc);
console.log(`Embedded BouncyCastle.Cryptography.dll: ${rawBc.length} B -> ${gzBc.length} B (gzip)`);

const dotnet = process.env.DOTNET || 'dotnet';
execFileSync(dotnet, ['build', path.join(projDir, 'VncLite.csproj'), '-c', 'Release'], {
  cwd: root,
  stdio: 'inherit',
});

const builtExe = path.join(projDir, 'bin', 'Release', 'net471', 'VDVncLite.exe');
if (!fs.existsSync(builtExe)) throw new Error('构建产物缺失: ' + builtExe);

fs.mkdirSync(outDir, { recursive: true });
const finalExe = path.join(outDir, 'virtual-desktop-vnc-lite-win.exe');
fs.copyFileSync(builtExe, finalExe);
const exeBytes = fs.readFileSync(finalExe);
const sha256 = crypto.createHash('sha256').update(exeBytes).digest('hex');

console.log(JSON.stringify({
  file: finalExe,
  bytes: exeBytes.length,
  sha256,
}, null, 2));
