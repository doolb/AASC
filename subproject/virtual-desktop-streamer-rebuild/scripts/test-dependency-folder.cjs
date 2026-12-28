'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { dependencyFolder } = require('./dependency-folder.cjs');

// 只在本进程独占的新建临时目录中建立空目录，不需要厂商文件，也不接触真实的本地副本。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-dependency-'));
const empty = path.join(root, 'VirtualDesktop_1.34.19.0_empty');
const folders = ['a', 'b'].map(id =>
  path.join(root, 'VirtualDesktop_1.34.19.0_' + id, 'Virtual Desktop Streamer'));
try {
  fs.mkdirSync(empty);
  assert.throws(() => dependencyFolder('', root), /VD_STREAMER_DEPENDENCIES/);
  fs.mkdirSync(folders[0], { recursive: true });
  assert.equal(dependencyFolder('', root), folders[0]);
  fs.mkdirSync(folders[1], { recursive: true });
  assert.throws(() => dependencyFolder('', root), /VD_STREAMER_DEPENDENCIES/);
  assert.equal(dependencyFolder(folders[1], root), folders[1]);
  console.log('依赖目录选择 4/4 通过');
} finally {
  for (const folder of folders) {
    if (fs.existsSync(folder)) fs.rmdirSync(folder);
    if (fs.existsSync(path.dirname(folder))) fs.rmdirSync(path.dirname(folder));
  }
  if (fs.existsSync(empty)) fs.rmdirSync(empty);
  fs.rmdirSync(root);
}
