'use strict';

const fs = require('node:fs');
const path = require('node:path');

// 只考虑本版本的本地依赖副本。不把账号后缀、生产安装目录或任意其他版本写成默认值。
// 同时存在多个副本时必须明确选择，避免分析或验证了另一份补丁。
function dependencyFolder(configured = process.env.VD_STREAMER_DEPENDENCIES,
  root = process.platform === 'win32' ? 'Z:\\' : '/mnt') {
  if (configured?.trim()) return path.resolve(configured);
  const choices = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true })
    .filter(item => item.isDirectory() && item.name.startsWith('VirtualDesktop_1.34.19.0_'))
    .map(item => path.join(root, item.name, 'Virtual Desktop Streamer'))
    .filter(folder => fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) : [];
  if (choices.length !== 1) {
    throw new Error('未找到唯一的 1.34.19.0 副本，请用 VD_STREAMER_DEPENDENCIES 指定依赖目录');
  }
  return choices[0];
}

function originalFile(root, preferPatch = true) {
  if (process.env.VD_ORIGINAL_EXE) return process.env.VD_ORIGINAL_EXE;
  const patch = path.join(root, 'artifacts', 'original', 'patched-latest', 'VirtualDesktop.Streamer.exe');
  if (preferPatch && fs.existsSync(patch)) return patch;
  return path.join(dependencyFolder(), 'VirtualDesktop.Streamer-src.exe');
}

module.exports = { dependencyFolder, originalFile };
