'use strict';

const fs = require('node:fs');

// 只读本地管理员指定的普通文件。同一描述符核对身份、长度和权限，限制读入大小，避免检查后被替换。
function privateMaterial(file, maximum, code) {
  let fd;
  try {
    const before = fs.lstatSync(file);
    if (!before.isFile()) throw new Error(code);
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino ||
        stat.size < 1 || stat.size > maximum || (process.platform !== 'win32' && (stat.mode & 0o077))) throw new Error(code);
    const bytes = Buffer.alloc(stat.size + 1);
    const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
    if (count !== stat.size) {
      bytes.fill(0);
      throw new Error(code);
    }
    return bytes.subarray(0, count);
  } catch {
    throw new Error(code);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
module.exports = { privateMaterial };
