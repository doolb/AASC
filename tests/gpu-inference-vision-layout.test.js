'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('原图网格保持方向并受预算约束，多模态位置按最长边推进', t => {
    const compiler = spawnSync('c++', ['--version'], { stdio: 'ignore' });
    if (compiler.error?.code === 'ENOENT') return t.skip('没有安装 C++ 编译器');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aasc-vision-layout-'));
    try {
        const source = path.join(directory, 'layout.cpp');
        const binary = path.join(directory, process.platform === 'win32' ? 'layout.exe' : 'layout');
        fs.writeFileSync(source, `#include "vision-layout.h"
#include <cassert>
int main() {
    using namespace aasc_gpu;
    auto square = chooseVisionGrid(1000, 1000);
    auto wide = chooseVisionGrid(1920, 1080);
    auto tall = chooseVisionGrid(1080, 1920);
    auto extreme = chooseVisionGrid(1000000, 1);
    assert(square.width == 13 && square.height == 13);
    assert(wide.width > wide.height && tall.height > tall.width);
    assert(wide.width == tall.height && wide.height == tall.width);
    for (auto grid : {square, wide, tall, extreme}) {
        assert(grid.width > 0 && grid.height > 0);
        assert(grid.width * grid.height <= 169);
        assert(grid.width <= 48 && grid.height <= 48);
    }
    assert(advanceVisionPosition(7, {16, 9}) == 23);
    assert(advanceVisionPosition(7, {9, 16}) == 23);
    bool invalid = false; try { chooseVisionGrid(0, 1); } catch (...) { invalid = true; }
    assert(invalid);
}`);
        const result = spawnSync('c++', ['-std=c++17', '-I', path.resolve(__dirname, '../src/native/gpu-inference'), source, '-o', binary], { encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        const run = spawnSync(binary, [], { encoding: 'utf8' });
        assert.equal(run.status, 0, run.stderr);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
