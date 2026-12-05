// 从用户指定的本地 DLL 中提取 LSFG 3.1 的标准和性能模式资源。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function readResources(filename, includeLs1) {
  const bytes = fs.readFileSync(filename);
  const check = (offset, size) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || size < 0 || offset + size > bytes.length) {
      throw new Error('PE 文件结构越界');
    }
  };
  const u16 = offset => { check(offset, 2); return bytes.readUInt16LE(offset); };
  const u32 = offset => { check(offset, 4); return bytes.readUInt32LE(offset); };
  if (bytes.toString('ascii', 0, 2) !== 'MZ') throw new Error('不是 PE 文件');
  const pe = u32(0x3c);
  check(pe, 24);
  if (bytes.toString('binary', pe, pe + 4) !== 'PE\0\0') throw new Error('PE 签名无效');
  const sectionCount = u16(pe + 6);
  const optionalSize = u16(pe + 20);
  const optional = pe + 24;
  check(optional, optionalSize);
  const magic = u16(optional);
  const directory = magic === 0x20b ? 112 : magic === 0x10b ? 96 : 0;
  if (!directory || optionalSize < directory + 24) throw new Error('PE 可选头无效');
  const sectionTable = optional + optionalSize;
  check(sectionTable, sectionCount * 40);
  const fileOffset = rva => {
    for (let index = 0; index < sectionCount; index++) {
      const section = sectionTable + index * 40;
      const virtualSize = u32(section + 8);
      const start = u32(section + 12);
      const rawSize = u32(section + 16);
      const rawOffset = u32(section + 20);
      if (rva >= start && rva - start < Math.max(virtualSize, rawSize)) {
        if (rva - start >= rawSize) throw new Error('资源不在文件数据内');
        return rawOffset + rva - start;
      }
    }
    throw new Error('资源地址不在 PE 区段内');
  };
  const resourceRva = u32(optional + directory + 16);
  const resourceSize = u32(optional + directory + 20);
  if (!resourceRva || resourceSize < 16) throw new Error('PE 不包含资源表');
  const root = fileOffset(resourceRva);
  check(root, resourceSize);
  const resourceOffset = (relative, size) => {
    if (relative < 0 || relative + size > resourceSize) throw new Error('资源表越界');
    check(root + relative, size);
    return root + relative;
  };
  const entries = relative => {
    const pos = resourceOffset(relative, 16);
    const count = u16(pos + 12) + u16(pos + 14);
    resourceOffset(relative + 16, count * 8);
    return Array.from({ length: count }, (_, index) => ({
      name: u32(pos + 16 + index * 8), value: u32(pos + 20 + index * 8)
    }));
  };
  const subdirectory = (entry, label) => {
    if (!entry || !(entry.value & 0x80000000)) throw new Error(`${label} 缺失或目录无效`);
    return entry.value & 0x7fffffff;
  };
  const type = subdirectory(entries(0).find(entry => entry.name === 10), 'RCDATA');
  const resources = [];
  const ids = Array.from({ length: 48 }, (_, index) => index + 255);
  if (includeLs1) ids.unshift(...Array.from({ length: 21 }, (_, index) => index + 141));
  for (const id of ids) {
    const names = entries(type);
    const languages = subdirectory(names.find(entry => entry.name === id), `资源 ${id}`);
    const language = entries(languages)[0];
    if (!language || (language.value & 0x80000000)) throw new Error(`资源 ${id} 语言项无效`);
    const dataEntry = resourceOffset(language.value, 16);
    const start = fileOffset(u32(dataEntry));
    const size = u32(dataEntry + 4);
    check(start, size);
    const data = bytes.subarray(start, start + size);
    if (size < 32 || data.toString('ascii', 0, 4) !== 'DXBC' || data.readUInt32LE(24) !== size) {
      throw new Error(`资源 ${id} 的 DXBC 容器无效`);
    }
    const chunks = data.readUInt32LE(28);
    if (chunks > Math.floor((size - 32) / 4)) throw new Error(`资源 ${id} 分块表越界`);
    for (let index = 0; index < chunks; index++) {
      const chunk = data.readUInt32LE(32 + index * 4);
      if (chunk > size - 8 || data.readUInt32LE(chunk + 4) > size - chunk - 8) {
        throw new Error(`资源 ${id} 分块越界`);
      }
    }
    resources.push({ id, data, size, sha256: crypto.createHash('sha256').update(data).digest('hex') });
  }
  return { sha256: crypto.createHash('sha256').update(bytes).digest('hex'), resources };
}

try {
  const [filename, directory, option] = process.argv.slice(2);
  if (!filename || !directory || (option && option !== '--include-ls1')) throw new Error('用法：node scripts/extract-lsfg-resources.cjs <Lossless.dll> <新目录> [--include-ls1]');
  const result = readResources(filename, option === '--include-ls1');
  fs.mkdirSync(directory);
  for (const resource of result.resources) {
    fs.writeFileSync(path.join(directory, `${resource.id}.dxbc`), resource.data, { flag: 'wx' });
  }
  const shaders = result.resources.map(({ id, size, sha256 }) => ({ id, size, sha256 }));
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ source_sha256: result.sha256, include_ls1: option === '--include-ls1', shaders }, null, 2), { flag: 'wx' });
  process.stdout.write(`已提取 ${shaders.length} 个 DXBC 资源到 ${directory}。\n`);
} catch (error) {
  process.stderr.write(`提取失败：${error.message}\n`);
  process.exitCode = 1;
}
