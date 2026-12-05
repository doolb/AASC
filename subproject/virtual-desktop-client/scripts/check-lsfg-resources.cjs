// 只验证用户自行准备的着色器容器，不读取或复制原程序文件。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

try {
  const directory = process.argv[2];
  if (!directory) throw new Error('用法：node scripts/check-lsfg-resources.cjs <资源目录>');
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  const expected = Array.from({ length: 48 }, (_, i) => i + 255);
  if (manifest.include_ls1 === true) expected.unshift(...Array.from({ length: 21 }, (_, i) => i + 141));
  if (!Array.isArray(manifest.shaders) || manifest.shaders.length !== expected.length) throw new Error('资源清单数量不正确');
  for (const id of expected) {
    const matches = manifest.shaders.filter(item => item.id === id);
    if (matches.length !== 1) throw new Error(`资源 ${id} 缺失或重复`);
    const item = matches[0];
    const data = fs.readFileSync(path.join(directory, `${id}.dxbc`));
    const digest = crypto.createHash('sha256').update(data).digest('hex');
    if (data.length !== item.size || digest !== item.sha256) throw new Error(`资源 ${id} 大小或摘要不匹配`);
    if (data.length < 32 || data.toString('ascii', 0, 4) !== 'DXBC' || data.readUInt32LE(24) !== data.length) throw new Error(`资源 ${id} DXBC 头无效`);
    const count = data.readUInt32LE(28);
    if (count > Math.floor((data.length - 32) / 4)) throw new Error(`资源 ${id} 分块表越界`);
    for (let index = 0; index < count; index++) {
      const offset = data.readUInt32LE(32 + index * 4);
      if (offset > data.length - 8 || data.readUInt32LE(offset + 4) > data.length - offset - 8) throw new Error(`资源 ${id} 分块 ${index} 越界`);
    }
  }
  process.stdout.write(`已核验 ${expected.length} 个 DXBC 资源的大小、摘要和容器边界；未验证 GPU 执行。\n`);
} catch (error) {
  process.stderr.write(`资源校验失败：${error.message}\n`);
  process.exitCode = 1;
}
