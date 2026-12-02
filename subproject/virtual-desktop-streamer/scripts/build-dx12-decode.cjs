const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'tools/Dx12DecodeProbe');
const { prepareDxc } = require('./prepare-dxc.cjs');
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
    await run('g++', [...common, path.join(root, 'tools/Dx12ComputeProbe/intra-fixtures.cpp'), '-o', path.join(output, 'fixtures-generator')]);
    for (const bands of [false, true]) {
    const fixtures = path.join(output, bands ? 'band-fixtures' : 'fixtures');
    await run(path.join(output, 'fixtures-generator'), bands ? [fixtures, 'bands'] : [fixtures]);
    for (const name of (await fs.readdir(fixtures)).filter(name => name.endsWith('.h264')).sort()) {
        const input = path.join(fixtures, name);
        const metadata = JSON.parse(await fs.readFile(input.replace(/\.h264$/, '.json'), 'utf8'));
        await run(path.join(output, 'reference-test'), [input, `${input}.expected.i420`, String(metadata.width), String(metadata.height)]);
    }
    await run(process.execPath, [path.join(root, 'scripts/test-dx12-h264.cjs'), fixtures]);
    }
    if (process.argv[2] === 'test') return;
    const dxc = await prepareDxc(root);
    await run('x86_64-w64-mingw32-g++', [...common, '-static', '-isystem', path.join(dxc, 'inc'), path.join(source, 'main.cpp'), '-o', path.join(output, 'Dx12DecodeProbe.exe'),
        '-ld3d12', '-ld3d11', '-ldxgi', '-ld3dcompiler_47', '-lbcrypt', '-lole32', '-luuid']);
    await fs.mkdir(path.join(output, 'dxc'), { recursive: true });
    for (const file of ['dxcompiler.dll', 'dxil.dll']) await fs.copyFile(path.join(dxc, 'bin/x64', file), path.join(output, 'dxc', file));
    for (const file of ['LICENSE-LLVM.txt', 'LICENSE-MS.txt']) await fs.copyFile(path.join(dxc, file), path.join(output, 'dxc', file));
    const shaders = path.join(output, 'shaders');
    await fs.mkdir(shaders, { recursive: true });
    for (const name of ['decode.hlsl', 'decode-core.h', 'picture-core.h', 'picture-storage.h', 'intra-predict.h', 'entropy-cabac.h', 'cabac-tables.h', 'deblock.h', 'deblock-tables.h', 'decode-settings.h']) await fs.copyFile(path.join(source, 'shaders', name), path.join(shaders, name));
    await fs.copyFile(path.join(root, 'tools/Dx12ComputeProbe/shaders/intra-core.h'), path.join(shaders, 'intra-core.h'));
    for (const file of ['openh264-LICENSE.txt', 'third-party-notices.txt']) await fs.copyFile(path.join(source, file), path.join(output, file));
    const tables = (await fs.readFile(path.join(root, 'tools/Dx12ComputeProbe/cavlc-tables.h'), 'utf8'))
        .replace('#pragma once', '').replace('#include <cstdint>', '').replace('namespace probe::h264 {', '').replace(/}\s*$/, '')
        .replaceAll('inline constexpr uint8_t', 'static const uint').replaceAll('(uint8_t)', '(uint)');
    await fs.writeFile(path.join(shaders, 'cavlc-tables.hlsl'), tables);
    await fs.copyFile(path.join(root, 'tools/Dx12ComputeProbe/minih264-CC0.txt'), path.join(output, 'minih264-CC0.txt'));
    for (const name of ['test-dx12-decode-windows.ps1', 'test-dx12-nvenc-decode-windows.ps1']) await fs.copyFile(path.join(root, 'scripts', name), path.join(output, name));
    const names = ['Dx12DecodeProbe.exe', 'third-party-notices.txt', 'openh264-LICENSE.txt', 'minih264-CC0.txt', 'test-dx12-decode-windows.ps1', 'test-dx12-nvenc-decode-windows.ps1'];
    for (const directory of ['shaders', 'dxc']) for (const name of await fs.readdir(path.join(output, directory))) {
        if (directory === 'shaders' && !/\.(h|hlsl)$/.test(name)) continue;
        names.push(`${directory}/${name}`);
    }
    const files = [];
    for (const name of names.sort()) {
        const bytes = await fs.readFile(path.join(output, name));
        files.push({ path: name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    await fs.writeFile(path.join(output, 'manifest.json'), JSON.stringify({ schemaVersion: 2, scope: 'h264-main-baseline-idr-compute', shaderModel: 'cs_6_0', compiler: 'DXC v1.9.2609', files }, null, 2) + '\n');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
