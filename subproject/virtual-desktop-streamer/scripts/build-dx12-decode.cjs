const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'tools/Dx12DecodeProbe');
const output = path.join(root, 'artifacts/dx12-decode');
async function run(command, args) {
    await new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd: root, stdio: 'inherit', shell: false });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${command}: ${code}`)));
    });
}
async function main() {
    await fs.mkdir(output, { recursive: true });
    const common = ['-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror'];
    await run('g++', [...common, path.join(source, 'reference-test.cpp'), '-o', path.join(output, 'reference-test')]);
    // 每次从源码重建输入，再由独立FFmpeg解码逐像素核对，避免依赖某次实机遗留文件。
    const fixtures = path.join(output, 'fixtures');
    await run('g++', [...common, path.join(root, 'tools/Dx12ComputeProbe/intra-fixtures.cpp'), '-o', path.join(output, 'fixtures-generator')]);
    await run(path.join(output, 'fixtures-generator'), [fixtures]);
    for (const name of (await fs.readdir(fixtures)).filter(name => name.endsWith('.h264')).sort()) {
        const input = path.join(fixtures, name);
        const metadata = JSON.parse(await fs.readFile(input.replace(/\.h264$/, '.json'), 'utf8'));
        await run(path.join(output, 'reference-test'), [input, `${input}.expected.i420`, String(metadata.width), String(metadata.height)]);
    }
    await run(process.execPath, [path.join(root, 'scripts/test-dx12-h264.cjs'), fixtures]);
    if (process.argv[2] === 'test') return;
    await run('x86_64-w64-mingw32-g++', [...common, '-static', path.join(source, 'main.cpp'), '-o', path.join(output, 'Dx12DecodeProbe.exe'),
        '-ld3d12', '-ld3d11', '-ldxgi', '-ld3dcompiler_47', '-lbcrypt', '-lole32', '-luuid']);
    const shaders = path.join(output, 'shaders');
    await fs.mkdir(shaders, { recursive: true });
    for (const name of ['decode.hlsl', 'decode-core.h']) await fs.copyFile(path.join(source, 'shaders', name), path.join(shaders, name));
    await fs.copyFile(path.join(root, 'tools/Dx12ComputeProbe/shaders/intra-core.h'), path.join(shaders, 'intra-core.h'));
    const tables = (await fs.readFile(path.join(root, 'tools/Dx12ComputeProbe/cavlc-tables.h'), 'utf8'))
        .replace('#pragma once', '').replace('#include <cstdint>', '').replace('namespace probe::h264 {', '').replace(/}\s*$/, '')
        .replaceAll('inline constexpr uint8_t', 'static const uint').replaceAll('(uint8_t)', '(uint)');
    await fs.writeFile(path.join(shaders, 'cavlc-tables.hlsl'), tables);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
