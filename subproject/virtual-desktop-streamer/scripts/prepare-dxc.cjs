// 固定微软正式版及下载散列；仅构建阶段下载，不在解码或性能循环中联网/写盘。
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const version = 'v1.9.2609';
const digest = 'ad31b1fc8443175d204f77a611fdb3ef2ec42759bdc2f1167368de24a4a7e7f1';
async function prepareDxc(root) {
    const directory = path.join(root, 'artifacts/dxc');
    const archive = path.join(directory, 'dxc_2026_09_29.zip');
    await fs.mkdir(directory, { recursive: true });
    let bytes;
    try { bytes = await fs.readFile(archive); } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const response = await fetch(`https://github.com/microsoft/DirectXShaderCompiler/releases/download/${version}/dxc_2026_09_29.zip`);
        if (!response.ok) throw new Error(`DXC download: HTTP ${response.status}`);
        bytes = Buffer.from(await response.arrayBuffer());
    }
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('DXC archive SHA-256 mismatch');
    await fs.writeFile(archive, bytes);
    // 上游ZIP使用Windows反斜线；只提取明确列出的普通文件，禁止任意路径和符号链接。
    const script = `import pathlib,sys,zipfile,stat
archive,output=sys.argv[1:]
allowed=['inc/dxcapi.h','bin/x64/dxcompiler.dll','bin/x64/dxil.dll','LICENSE-LLVM.txt','LICENSE-MS.txt']
with zipfile.ZipFile(archive) as z:
 for name in allowed:
  info=z.getinfo(name.replace('/',chr(92)) if '/' in name else name)
  if stat.S_ISLNK(info.external_attr>>16): raise RuntimeError('DXC symlink rejected')
  target=pathlib.Path(output,name)
  target.parent.mkdir(parents=True,exist_ok=True)
  target.write_bytes(z.read(info))
`;
    await run('python3', ['-c', script, archive, path.join(directory, 'release')]);
    return path.join(directory, 'release');
}
module.exports = { prepareDxc };
if (require.main === module) prepareDxc(path.resolve(__dirname, '..')).catch(error => { console.error(error.message); process.exitCode = 1; });
